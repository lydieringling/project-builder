package memberfeed

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/myonku/project-builder/internal/config"
)

const batchSize = 20

type progress struct {
	epoch, phase, after string
	seq                 int64
	policy
}

type change struct {
	kind, key string
	value     any // nil removes a record that left the authorized projection.
}

type worker struct {
	client
	db     *pgx.Conn
	issuer string
}

// Run holds one session advisory lock across HTTP reads, commits and ACKs.
// The connection is never pooled. Process exit also releases the lock.
func Run(ctx context.Context, cfg config.Config, managed, once bool) error {
	base, ok := cfg.OpenAuth.MemberEndpoint(!config.IsProduction(cfg.Env))
	if !ok {
		return errors.New("member worker configuration incomplete")
	}
	policy := "autonomous"
	if managed {
		policy = "managed"
	}
	db, err := pgx.Connect(ctx, cfg.Database.DSN())
	if err != nil {
		return errors.New("member database unavailable")
	}
	defer db.Close(context.Background())
	w := worker{issuer: cfg.OpenAuth.Issuer, db: db, client: client{
		base: base, token: cfg.OpenAuth.ApplicationCredential, registration: cfg.OpenAuth.RegistrationID, policy: policy,
		http: &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }},
	}}
	defer w.http.CloseIdleConnections()
	var acquired bool
	if err := db.QueryRow(ctx, "SELECT pg_try_advisory_lock(hashtextextended($1,0))", "worklane-member/"+w.issuer+"/"+w.registration).Scan(&acquired); err != nil || !acquired {
		return errors.New("member worker lock unavailable")
	}
	for {
		err := w.sync(ctx)
		if err != nil || once {
			return err
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
}

func (w worker) sync(ctx context.Context) error {
	for attempt := 0; attempt < 2; attempt++ {
		err := w.check(ctx)
		if err == nil {
			err = w.drain(ctx)
		}
		if !errors.Is(err, errDenied) && !errors.Is(err, errRebuild) {
			return err
		}
		// Permission loss removes both the checkpoint and its rows, including
		// incomplete baselines. Transient transport failures keep both intact.
		if _, e := w.db.Exec(ctx, "DELETE FROM open_auth_member_progress WHERE issuer=$1 AND registration_id=$2", w.issuer, w.registration); e != nil {
			return e
		}
		if errors.Is(err, errDenied) {
			return err
		}
	}
	return errRebuild
}

func (w worker) drain(ctx context.Context) error {
	var p progress
	err := w.db.QueryRow(ctx, `SELECT epoch::text,seq,phase,page_after,profile_events,history_events FROM open_auth_member_progress
 WHERE issuer=$1 AND registration_id=$2`, w.issuer, w.registration).Scan(&p.epoch, &p.seq, &p.phase, &p.after, &p.Profiles, &p.History)
	if errors.Is(err, pgx.ErrNoRows) {
		start, err := w.post(ctx, "start", p, map[string]any{})
		if err != nil {
			return err
		}
		if *start.High != 0 || *start.Ack != 0 {
			return errProtocol
		}
		p.epoch, p.policy, p.phase = start.Epoch, start.Policy, "subjects"
		if !p.Profiles {
			p.phase = "history"
		}
		if _, err = w.db.Exec(ctx, `INSERT INTO open_auth_member_progress(issuer,registration_id,epoch,phase,profile_events,history_events)
 VALUES($1,$2,$3,$4,$5,$6)`, w.issuer, w.registration, p.epoch, p.phase, p.Profiles, p.History); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	for p.phase == "subjects" || p.phase == "history" {
		if err := w.baseline(ctx, &p); err != nil {
			return err
		}
	}
	for {
		out, err := w.post(ctx, "pull", p, map[string]any{"limit": batchSize})
		if err != nil {
			return err
		}
		// Local commit succeeded, but the ACK may never have reached OpenAuth.
		if *out.Ack < p.seq {
			if err := w.ack(ctx, p); err != nil {
				return err
			}
			continue
		}
		if len(out.Events) == 0 {
			if *out.High != p.seq {
				return errRebuild
			}
			if p.phase == "live" {
				return nil
			}
			p.phase = "live"
			return w.save(ctx, p, nil)
		}
		if err := validate(out.Events, p, *out.High); err != nil {
			return err
		}
		changes, err := w.refresh(ctx, p, out.Events)
		if err != nil {
			return err
		}
		p.seq = out.Events[len(out.Events)-1].Seq
		if err = w.save(ctx, p, changes); err != nil {
			return err
		}
		if err = w.ack(ctx, p); err != nil {
			return err
		}
	}
}

func (w worker) ack(ctx context.Context, p progress) error {
	out, err := w.post(ctx, "ack", p, map[string]any{"ack_seq": strconv.FormatInt(p.seq, 10)})
	if err != nil {
		return err
	}
	if *out.Ack != p.seq {
		return errProtocol
	}
	return nil
}

func (w worker) baseline(ctx context.Context, p *progress) error {
	out, err := w.post(ctx, p.phase, *p, map[string]any{"limit": batchSize, "after": p.after})
	if err != nil {
		return err
	}
	if out.Next != "" && out.Next <= p.after {
		return errProtocol
	}
	var changes []change
	if p.phase == "subjects" {
		for _, sub := range out.Subjects {
			row, err := w.subject(ctx, p.epoch, sub)
			if err != nil {
				return err
			}
			changes = append(changes, row)
		}
	} else {
		for _, m := range out.Memberships {
			if !m.valid() {
				return errProtocol
			}
			changes = append(changes, change{"membership", m.ID, m})
		}
	}
	p.after = out.Next
	if p.after == "" {
		if p.phase == "subjects" && p.History {
			p.phase = "history"
		} else {
			p.phase = "catchup"
		}
	}
	return w.save(ctx, *p, changes)
}

func (m membership) valid() bool {
	return m.ID != "" && m.Org != "" && m.Person != "" && m.Version > 0 && !m.Start.IsZero() && (m.End == nil || m.End.After(m.Start))
}

func validate(events []event, p progress, high int64) error {
	for i, e := range events {
		if e.Seq != p.seq+int64(i)+1 || e.Seq > high {
			return errProtocol
		}
		switch e.Type {
		case "profile_changed", "profile_refresh":
			if !p.Profiles || e.Subject == "" || e.Type == "profile_changed" && len(e.Fields) == 0 {
				return errProtocol
			}
		case "membership_changed":
			if !p.History || e.Membership == "" || e.Org == "" {
				return errProtocol
			}
		case "watermark":
		default:
			return errProtocol
		}
	}
	return nil
}

// A batch contains invalidations, never historical values. Re-read each key once.
func (w worker) refresh(ctx context.Context, p progress, events []event) ([]change, error) {
	seen := map[string]bool{}
	var changes []change
	for _, e := range events {
		if e.Type == "watermark" {
			continue
		}
		if e.Type == "membership_changed" {
			key := "m/" + e.Membership
			if seen[key] {
				continue
			}
			seen[key] = true
			out, err := w.post(ctx, "history", p, map[string]any{"membership_id": e.Membership})
			if err != nil {
				return nil, err
			}
			row := change{kind: "membership", key: e.Membership}
			if len(out.Memberships) > 1 || out.Next != "" {
				return nil, errProtocol
			}
			if len(out.Memberships) == 1 {
				m := out.Memberships[0]
				if !m.valid() || m.ID != e.Membership || m.Org != e.Org {
					return nil, errProtocol
				}
				row.value = m
			}
			changes = append(changes, row)
		} else {
			key := "s/" + e.Subject
			if seen[key] {
				continue
			}
			seen[key] = true
			row, err := w.subject(ctx, p.epoch, e.Subject)
			if err != nil {
				return nil, err
			}
			changes = append(changes, row)
		}
	}
	return changes, nil
}

func (w worker) save(ctx context.Context, p progress, changes []change) error {
	return pgx.BeginFunc(ctx, w.db, func(tx pgx.Tx) error {
		for _, row := range changes {
			if row.value == nil {
				if _, err := tx.Exec(ctx, `DELETE FROM open_auth_member_replica WHERE issuer=$1 AND registration_id=$2 AND kind=$3 AND record_id=$4`, w.issuer, w.registration, row.kind, row.key); err != nil {
					return err
				}
				continue
			}
			data, err := json.Marshal(row.value)
			if err != nil {
				return err
			}
			if _, err = tx.Exec(ctx, `INSERT INTO open_auth_member_replica(issuer,registration_id,kind,record_id,projection)
 VALUES($1,$2,$3,$4,$5) ON CONFLICT(issuer,registration_id,kind,record_id) DO UPDATE SET projection=excluded.projection`, w.issuer, w.registration, row.kind, row.key, data); err != nil {
				return err
			}
		}
		tag, err := tx.Exec(ctx, `UPDATE open_auth_member_progress SET phase=$4,page_after=$5,seq=$6,updated_at=now()
 WHERE issuer=$1 AND registration_id=$2 AND epoch=$3`, w.issuer, w.registration, p.epoch, p.phase, p.after, p.seq)
		if err != nil {
			return err
		}
		if tag.RowsAffected() != 1 {
			return errRebuild
		}
		return nil
	})
}
