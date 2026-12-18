package auth_test

import (
	"net/http"
	"testing"

	"github.com/myonku/project-builder/internal/app/auth"
	"github.com/myonku/project-builder/internal/domain"
	"github.com/myonku/project-builder/internal/testsupport"
)

func TestOpenAuthUnlinkRevokesOnlyLinkedSessionsWithEntryDisabled(t *testing.T) {
	h := testsupport.NewHarness(t)
	h.Auth.ConfigureOpenAuth(h.Users, h.Redis.Client, h.Config)
	ctx := t.Context()
	const identifier = "linked-member"
	const password = "correct horse battery"
	registered := request(h.Router, http.MethodPost, testsupport.URL("/auth/register"), registrationBody(identifier, "linked@example.com"), nil)
	requireStatus(t, registered, http.StatusCreated)
	userID := dataOf(t, registered)["id"].(string)
	passwordLogin := request(h.Router, http.MethodPost, testsupport.URL("/auth/login"), map[string]string{
		"identifier": identifier, "password": password,
	}, nil)
	requireStatus(t, passwordLogin, http.StatusOK)
	cookieName := h.Config.Security.SessionCookieName
	local := map[string]string{"Cookie": cookieName + "=" + sessionCookie(t, passwordLogin, cookieName)}
	account, err := h.Users.FindByID(ctx, userID)
	if err != nil {
		t.Fatal(err)
	}
	bindingID := h.IDs.MustUUID()
	if _, err := h.Pool.Exec(ctx, `INSERT INTO open_auth_bindings (id,user_id,issuer,subject) VALUES ($1,$2,'https://open-auth.local','member')`, bindingID, userID); err != nil {
		t.Fatal(err)
	}
	store := auth.NewRedisSessionStore(h.Redis.Client, true, h.Clock)
	token, err := h.IDs.Token()
	if err != nil {
		t.Fatal(err)
	}
	token = "oa_" + token
	now := h.Clock.Now()
	if err := store.Save(ctx, auth.Session{Token: token, UserID: userID, BindingID: bindingID, LoginMethod: "open_auth",
		SessionVersion: account.SessionVersion, CreatedAt: now, ExpiresAt: now.Add(h.Config.Security.SessionTTL())}); err != nil {
		t.Fatal(err)
	}
	if count, err := h.Redis.Client.Exists(ctx, "pb:session:"+token).Result(); err != nil || count != 0 {
		t.Fatalf("old Worklane binary must be unable to read OpenAuth sessions, count=%d, err=%v", count, err)
	}
	linked := map[string]string{"Cookie": cookieName + "=" + token}
	me := testsupport.URL("/auth/me")
	binding := testsupport.URL("/users/me/open-auth")
	requireStatus(t, request(h.Router, http.MethodGet, me, nil, linked), http.StatusOK)
	status := request(h.Router, http.MethodGet, binding, nil, local)
	requireStatus(t, status, http.StatusOK)
	if data := dataOf(t, status); data["enabled"] != false || data["bound"] != true {
		t.Fatalf("expected existing binding with entry disabled, got %v", data)
	}
	invalid := request(h.Router, http.MethodDelete, binding, map[string]string{"password": "incorrect"}, local)
	requireStatus(t, invalid, http.StatusUnauthorized)
	requireErrorCode(t, invalid, domain.CodeInvalidCredentials)
	requireStatus(t, request(h.Router, http.MethodGet, me, nil, linked), http.StatusOK)

	unlinked := request(h.Router, http.MethodDelete, binding, map[string]string{"password": password}, local)
	requireStatus(t, unlinked, http.StatusOK)
	if data := dataOf(t, unlinked); data["session_ended"] != false {
		t.Fatalf("unlink unexpectedly ended the password session, got %v", data)
	}
	requireStatus(t, request(h.Router, http.MethodGet, me, nil, linked), http.StatusUnauthorized)
	requireStatus(t, request(h.Router, http.MethodGet, me, nil, local), http.StatusOK)
}
