package memberfeed

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"testing"

	"github.com/jackc/pgx/v5"
)

func TestValidateBatch(t *testing.T) {
	p := progress{seq: 2, policy: policy{Profiles: true}}
	e := event{Type: "profile_changed", Seq: 3, Subject: "s", Fields: []string{"employee_number"}}
	if err := validate([]event{e, {Type: "watermark", Seq: 4}}, p, 4); err != nil {
		t.Fatal(err)
	}
	for _, batch := range [][]event{
		{e, e}, {{Type: "watermark", Seq: 4}}, {{Type: "future", Seq: 3}}, {{Type: "profile_changed", Seq: 3, Subject: "s"}},
		{{Type: "membership_changed", Seq: 3, Membership: "m", Org: "o"}},
	} {
		if validate(batch, p, 4) == nil {
			t.Fatal("unsafe batch accepted")
		}
	}
}

func TestProjectionExcludesUnrelatedFields(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Member-Epoch") != "epoch" {
			t.Error("missing epoch")
		}
		_, _ = w.Write([]byte(`{"sub":"s","eligibility":true,"account_kind":"standard","display_name":"name","extra":"private","instant_cutoff":"23"}`))
	}))
	defer server.Close()
	c := client{http: server.Client(), base: server.URL}
	row, err := c.subject(t.Context(), "epoch", "s")
	if err != nil {
		t.Fatal(err)
	}
	data, _ := json.Marshal(row.value)
	if string(data) != `{"display_name":"name"}` {
		t.Fatal("unexpected persisted fields")
	}
	if _, err = c.subject(t.Context(), "epoch", "other"); err == nil {
		t.Fatal("subject substitution")
	}
}

// A failed batch must roll back both the new values and the cursor. Use
// session-local copies of the real migrated table shapes.
func TestCheckpointAtomicity(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_DSN")
	if dsn == "" {
		t.Skip("requires migrated PostgreSQL")
	}
	ctx := t.Context()
	db, err := pgx.Connect(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close(context.Background())
	const id = "00000000-0000-4000-8000-000000000011"
	_, err = db.Exec(ctx, `CREATE TEMP TABLE open_auth_member_progress (LIKE public.open_auth_member_progress INCLUDING ALL);
 CREATE TEMP TABLE open_auth_member_replica (LIKE public.open_auth_member_replica INCLUDING ALL)`)
	if err != nil {
		t.Fatal(err)
	}
	_, err = db.Exec(ctx, `INSERT INTO open_auth_member_progress(issuer,registration_id,epoch,phase,profile_events,history_events) VALUES ('source',$1,$1,'catchup',true,false)`, id)
	if err != nil {
		t.Fatal(err)
	}
	w := worker{db: db, issuer: "source", client: client{registration: id}}
	p := progress{epoch: id, phase: "live", seq: 1}
	batch := []change{{"profile", "s", profile{Name: "test"}}, {"invalid", "s", profile{}}}
	if w.save(ctx, p, batch) == nil {
		t.Fatal("expected constraint failure")
	}
	check := func(n int) {
		var seq, rows int
		if err := db.QueryRow(ctx, "SELECT seq,(SELECT count(*) FROM open_auth_member_replica) FROM open_auth_member_progress").Scan(&seq, &rows); err != nil || seq != n || rows != n {
			t.Fatalf("seq=%d rows=%d err=%v", seq, rows, err)
		}
	}
	check(0)
	if err = w.save(ctx, p, batch[:1]); err != nil {
		t.Fatal(err)
	}
	check(1)
}
