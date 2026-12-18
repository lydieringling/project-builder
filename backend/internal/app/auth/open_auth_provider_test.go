package auth

import (
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/myonku/project-builder/internal/config"
)

func TestOpenAuthAdmitRequiresTheVerifiedSubject(t *testing.T) {
	const (
		clientID       = "worklane"
		oidcSubject    = "verified-member"
		nonce          = "test-nonce"
		registrationID = "registration"
		admitRequestID = "fac52919-95c6-46a8-bf37-4ba43d5616e0"
	)
	signingKey, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	encode := base64.RawURLEncoding.EncodeToString
	for _, tc := range []struct {
		name    string
		subject string
		wantErr error
	}{
		{name: "matched", subject: oidcSubject},
		{name: "different subject", subject: "other-member", wantErr: errOpenAuthRejected},
	} {
		t.Run(tc.name, func(t *testing.T) {
			mux := http.NewServeMux()
			server := httptest.NewUnstartedServer(mux)
			defer server.Close()
			issuer := "http://" + server.Listener.Addr().String()
			now := time.Now().UTC()
			claims, err := json.Marshal(map[string]any{
				"iss": issuer, "sub": oidcSubject, "aud": clientID,
				"iat": now.Unix(), "exp": now.Add(5 * time.Minute).Unix(), "nonce": nonce,
			})
			if err != nil {
				t.Fatal(err)
			}
			unsigned := encode([]byte(`{"alg":"RS256","kid":"test-key"}`)) + "." + encode(claims)
			digest := sha256.Sum256([]byte(unsigned))
			signature, err := rsa.SignPKCS1v15(rand.Reader, signingKey, crypto.SHA256, digest[:])
			if err != nil {
				t.Fatal(err)
			}
			idToken := unsigned + "." + encode(signature)
			writeJSON := func(w http.ResponseWriter, value any) {
				w.Header().Set("Content-Type", "application/json")
				if err := json.NewEncoder(w).Encode(value); err != nil {
					t.Error(err)
				}
			}
			mux.HandleFunc("GET /.well-known/openid-configuration", func(w http.ResponseWriter, _ *http.Request) {
				writeJSON(w, map[string]any{
					"issuer": issuer, "authorization_endpoint": issuer + "/authorize",
					"token_endpoint": issuer + "/token", "jwks_uri": issuer + "/jwks",
					"id_token_signing_alg_values_supported": []string{"RS256"},
				})
			})
			mux.HandleFunc("GET /jwks", func(w http.ResponseWriter, _ *http.Request) {
				writeJSON(w, map[string]any{"keys": []map[string]string{{
					"kty": "RSA", "kid": "test-key", "alg": "RS256", "use": "sig",
					"n": encode(signingKey.N.Bytes()), "e": encode(big.NewInt(int64(signingKey.E)).Bytes()),
				}}})
			})
			mux.HandleFunc("POST /token", func(w http.ResponseWriter, _ *http.Request) {
				writeJSON(w, map[string]any{
					"access_token": "test-access-token", "token_type": "Bearer", "id_token": idToken,
				})
			})
			mux.HandleFunc("POST /v2/application/admissions", func(w http.ResponseWriter, _ *http.Request) {
				w.Header().Set("X-Request-ID", admitRequestID)
				writeJSON(w, openAuthAdmission{
					openAuthIdentity: openAuthIdentity{Issuer: issuer, Subject: tc.subject},
					RegistrationID:   registrationID,
					Policy:           autonomousPolicy,
					ConfirmedAt:      now,
					ExpiresAt:        now.Add(2 * time.Minute),
				})
			})
			server.Start()

			provider := openAuthProvider{
				cfg: config.OpenAuthConfig{
					Issuer: issuer, ClientID: clientID, ClientSecret: "test-client-secret",
					RegistrationID: registrationID, ApplicationCredential: "test-application-credential",
					CallbackURL: issuer + "/callback",
				},
				http: server.Client(),
			}
			var verified openAuthIdentity
			admission, err := provider.admit(t.Context(), "test-state", "test-code",
				openAuthFlow{Verifier: "test-verifier", Nonce: nonce}, func(identity openAuthIdentity) {
					verified = identity
				})
			if err != tc.wantErr {
				t.Fatalf("Admit error = %v, want %v", err, tc.wantErr)
			}
			if verified != (openAuthIdentity{Issuer: issuer, Subject: oidcSubject}) {
				t.Fatalf("verified identity = %+v", verified)
			}
			if admission.RequestID != admitRequestID {
				t.Fatalf("Admit request ID = %q, want %q", admission.RequestID, admitRequestID)
			}
		})
	}
}

func TestOpenAuthDisplayUsesCurrentAuthorizedSubject(t *testing.T) {
	for _, tc := range []struct{ body, want string }{
		{`{"sub":"member","eligibility":true,"display_name":"A"}`, "A"},
		{`{"sub":"other","eligibility":true,"display_name":"A"}`, ""},
		{`{"sub":"member","eligibility":false,"display_name":"A"}`, ""},
		{`{"sub":"member","eligibility":true}`, ""},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/v2/application/subjects/member" {
				t.Error("unexpected path")
			}
			w.Write([]byte(tc.body))
		}))
		p := openAuthProvider{cfg: config.OpenAuthConfig{Issuer: server.URL}, http: server.Client()}
		if got := p.displayName(t.Context(), openAuthIdentity{Issuer: server.URL, Subject: "member"}); got != tc.want {
			t.Errorf("got %q, want %q", got, tc.want)
		}
		server.Close()
	}
}
