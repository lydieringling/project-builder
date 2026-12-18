// Package memberfeed maintains a private OpenAuth projection. No Worklane business
// object or authorization decision depends on the replica.
package memberfeed

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"time"
)

var (
	errDenied   = errors.New("member authorization denied")
	errRebuild  = errors.New("member baseline invalid")
	errProtocol = errors.New("invalid member response")
	errOffline  = errors.New("member endpoint unavailable")
	ErrLimited  = errors.New("OpenAuth rate limit")
)

type client struct {
	base, token, registration, policy string
	http                              *http.Client
}

type policy struct {
	Profiles bool `json:"profile_events"`
	History  bool `json:"history_events"`
}

type event struct {
	Seq        int64    `json:"seq,string"`
	Type       string   `json:"type"`
	Subject    string   `json:"sub"`
	Fields     []string `json:"changed_fields"`
	Membership string   `json:"membership_id"`
	Org        string   `json:"org_id"`
}

type membership struct {
	ID      string     `json:"membership_id"`
	Org     string     `json:"org_id"`
	Person  string     `json:"person_id"`
	Start   time.Time  `json:"valid_from"`
	End     *time.Time `json:"valid_until,omitempty"`
	Version int64      `json:"version,string"`
}

type profile struct {
	Name     string `json:"display_name,omitempty"`
	Employee string `json:"employee_number,omitempty"`
	Avatar   []byte `json:"avatar_thumbnail,omitempty"`
	Zone     string `json:"time_zone,omitempty"`
}

type page struct {
	Epoch       string       `json:"stream_epoch"`
	Policy      policy       `json:"member_sharing"`
	Ack         *int64       `json:"acked_seq,string"`
	High        *int64       `json:"committed_seq,string"`
	Next        string       `json:"next"`
	Subjects    []string     `json:"subjects"`
	Memberships []membership `json:"memberships"`
	Events      []event      `json:"events"`
}

func (c client) call(ctx context.Context, path, epoch string, body any, dst any) error {
	method := http.MethodGet
	var data []byte
	if body != nil {
		method = http.MethodPost
		var err error
		data, err = json.Marshal(body)
		if err != nil {
			return errProtocol
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, bytes.NewReader(data))
	if err != nil {
		return errProtocol
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if path == "/status" {
		req.Header.Set("X-Member-Sync", "1")
	}
	if epoch != "" {
		req.Header.Set("X-Member-Epoch", epoch)
	}
	response, err := c.http.Do(req)
	if err != nil {
		return errOffline
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case 401, 403:
		return errDenied
	case 409:
		return errRebuild
	case 429:
		return ErrLimited
	case 200:
	default:
		return errOffline
	}
	const maxBytes = 1 << 20
	raw, err := io.ReadAll(io.LimitReader(response.Body, maxBytes+1))
	if err != nil {
		return errOffline
	}
	if len(raw) > maxBytes || json.Unmarshal(raw, dst) != nil {
		return errProtocol
	}
	return nil
}

func (c client) check(ctx context.Context) error {
	var s struct {
		ID     string `json:"registration_id"`
		State  string `json:"state"`
		Policy string `json:"session_policy"`
	}
	if err := c.call(ctx, "/status", "", nil, &s); err != nil {
		return err
	}
	if s.ID != c.registration || s.Policy != c.policy || s.State != "active" {
		return errDenied
	}
	return nil
}

func (c client) post(ctx context.Context, action string, p progress, input map[string]any) (page, error) {
	var out page
	if p.epoch != "" {
		input["stream_epoch"] = p.epoch
	}
	if err := c.call(ctx, "/members/"+action, "", input, &out); err != nil {
		return out, err
	}
	if out.Epoch == "" || out.Epoch == "00000000-0000-0000-0000-000000000000" || out.Ack == nil || out.High == nil || *out.Ack < 0 || *out.High < *out.Ack {
		return out, errProtocol
	}
	if out.Policy.History && c.policy != "managed" || !out.Policy.History && !out.Policy.Profiles {
		return out, errDenied
	}
	if p.epoch != "" && (out.Epoch != p.epoch || p.policy != out.Policy || *out.Ack > p.seq || *out.High < p.seq) {
		return out, errRebuild
	}
	return out, nil
}

func (c client) subject(ctx context.Context, epoch, sub string) (change, error) {
	change := change{kind: "profile", key: sub}
	if sub == "" || sub == "." || sub == ".." {
		return change, errProtocol
	}
	var s struct {
		profile
		Sub      string `json:"sub"`
		Eligible *bool  `json:"eligibility"`
		Kind     string `json:"account_kind"`
	}
	if err := c.call(ctx, "/subjects/"+url.PathEscape(sub), epoch, nil, &s); err != nil {
		return change, err
	}
	if s.Sub != sub || s.Eligible == nil {
		return change, errProtocol
	}
	if *s.Eligible && s.Kind != "" {
		change.value = s.profile
	}
	return change, nil
}

func Reason(err error) string {
	switch err {
	case errDenied, errProtocol, errRebuild, errOffline, ErrLimited:
		return err.Error()
	default:
		return "成员同步存储或独占锁不可用"
	}
}
