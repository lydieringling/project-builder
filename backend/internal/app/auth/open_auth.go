package auth

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"path"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"github.com/redis/go-redis/v9"
	"golang.org/x/oauth2"

	"github.com/myonku/project-builder/internal/app/apperr"
	"github.com/myonku/project-builder/internal/config"
	"github.com/myonku/project-builder/internal/domain"
)

const (
	openAuthTTL    = 5 * time.Minute
	openAuthLogin  = "login"
	openAuthQuick  = "quick"
	openAuthBind   = "bind"
	openAuthSwitch = "switch"
)

type openAuthService struct {
	auth      *Service
	repo      *Repository
	redis     *redis.Client
	provider  openAuthProvider
	namespace string
	secure    bool
	enabled   bool
}

// ConfigureOpenAuth 装配可选入口，同时为既有自治会话保留解绑检查。
func (s *Service) ConfigureOpenAuth(repo *Repository, client *redis.Client, cfg config.Config) {
	settings := cfg.OpenAuth
	s.openAuth = &openAuthService{auth: s, repo: repo, redis: client}
	if client == nil || !settings.Usable("/api/v"+cfg.APIVersion+"/auth/open-auth/callback", !config.IsProduction(cfg.Env)) {
		if settings.Enabled {
			s.logger.Warn("OpenAuth 接入配置不完整，已关闭统一认证入口")
		}
		return
	}
	namespace, _ := json.Marshal(settings)
	s.openAuth = &openAuthService{auth: s, repo: repo, redis: client, namespace: fingerprint(string(namespace)), enabled: true,
		secure: strings.HasPrefix(settings.CallbackURL, "https://"),
		provider: openAuthProvider{cfg: settings, http: &http.Client{
			Timeout:       5 * time.Second,
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		}},
	}
}

type openAuthFlow struct {
	Kind               string           `json:"kind"`
	SessionFingerprint string           `json:"session_fingerprint"`
	ReturnTo           string           `json:"return_to"`
	Nonce              string           `json:"nonce,omitempty"`
	Verifier           string           `json:"verifier,omitempty"`
	UserID             string           `json:"user_id,omitempty"`
	UserVersion        int              `json:"user_version"`
	BindingVersion     int64            `json:"binding_version"`
	BindingID          string           `json:"binding_id,omitempty"`
	AdmitRequestID     string           `json:"admit_request_id,omitempty"`
	Identity           openAuthIdentity `json:"identity"`
	ExpiresAt          time.Time        `json:"expires_at"`
}

func fingerprint(value string) string {
	sum := sha256.Sum256([]byte(value))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func validOpenAuthToken(value string) bool {
	if len(value) != 64 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func openAuthReturnTo(value string) string {
	u, err := url.Parse(value)
	if err != nil || u.IsAbs() || u.Host != "" || !strings.HasPrefix(u.Path, "/") || strings.HasPrefix(u.Path, "//") ||
		strings.Contains(u.Path, `\`) || strings.ContainsAny(u.Path, "\r\n\t") ||
		strings.HasPrefix(path.Clean(u.Path), "/api/") || strings.HasPrefix(path.Clean(u.Path), "/auth/open-auth") {
		return "/"
	}
	return u.RequestURI()
}

func (s *openAuthService) flowKey(stage, browser, state string) string {
	return "pb:openauth:" + s.namespace + ":" + stage + ":" + fingerprint(browser) + ":" + state
}

func (s *openAuthService) saveFlow(ctx context.Context, stage, browser, state string, flow openAuthFlow) error {
	ttl := flow.ExpiresAt.Sub(s.auth.clk.Now())
	if ttl <= 0 {
		return errOpenAuthExpired
	}
	payload, err := json.Marshal(flow)
	if err != nil {
		return domain.ErrInternal
	}
	saved, err := s.redis.SetNX(ctx, s.flowKey(stage, browser, state), payload, ttl).Result()
	if err != nil || !saved {
		return errOpenAuthUnavailable
	}
	return nil
}

func (s *openAuthService) readFlow(ctx context.Context, stage, browser, state string, consume bool) (openAuthFlow, error) {
	if !validOpenAuthToken(browser) || !validOpenAuthToken(state) {
		return openAuthFlow{}, errOpenAuthExpired
	}
	key := s.flowKey(stage, browser, state)
	var cmd *redis.StringCmd
	if consume {
		cmd = s.redis.GetDel(ctx, key)
	} else {
		cmd = s.redis.Get(ctx, key)
	}
	payload, err := cmd.Bytes()
	if errors.Is(err, redis.Nil) {
		return openAuthFlow{}, errOpenAuthExpired
	}
	if err != nil {
		return openAuthFlow{}, errOpenAuthUnavailable
	}
	var flow openAuthFlow
	if err := json.Unmarshal(payload, &flow); err != nil {
		return openAuthFlow{}, domain.ErrInternal
	}
	return flow, s.checkExpiry(flow)
}

func (s *openAuthService) checkExpiry(flow openAuthFlow) error {
	if !s.auth.clk.Now().Before(flow.ExpiresAt) {
		return errOpenAuthExpired
	}
	return nil
}

func (s *openAuthService) start(ctx context.Context, flow openAuthFlow, token, launch string) (string, string, error) {
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	if err := s.provider.checkRegistration(ctx); err != nil {
		return "", "", err
	}
	_, oauth, err := s.provider.discover(ctx)
	if err != nil {
		return "", "", err
	}
	browser, err := s.auth.ids.Token()
	if err != nil {
		return "", "", domain.ErrInternal
	}
	state, err := s.auth.ids.Token()
	if err != nil {
		return "", "", domain.ErrInternal
	}
	flow.Nonce = oauth2.GenerateVerifier()
	flow.Verifier = oauth2.GenerateVerifier()
	flow.SessionFingerprint = fingerprint(token)
	flow.ExpiresAt = s.auth.clk.Now().Add(openAuthTTL)
	options := []oauth2.AuthCodeOption{oauth2.S256ChallengeOption(flow.Verifier)}
	if flow.Kind == openAuthQuick {
		flow.Nonce = "oa_launch." + fingerprint(launch) + "." + flow.Nonce
		options = append(options, oauth2.SetAuthURLParam("prompt", "none"), oauth2.SetAuthURLParam("open_auth_launch", launch))
	}
	options = append(options, oidc.Nonce(flow.Nonce))
	if err := s.saveFlow(ctx, "callback", browser, state, flow); err != nil {
		return "", "", err
	}
	return oauth.AuthCodeURL(state, options...), browser, nil
}

func (s *openAuthService) verifiedAccount(ctx context.Context, token, password string) (openAuthAccount, error) {
	actor, err := s.auth.CurrentUser(ctx, token)
	if err != nil {
		return openAuthAccount{}, err
	}
	account, err := s.repo.openAuthAccount(ctx, s.repo.pool, actor.ID, false)
	if err != nil {
		return openAuthAccount{}, err
	}
	if actor.SessionVersion != account.SessionVersion {
		return openAuthAccount{}, errOpenAuthExpired
	}
	matched, err := s.auth.hasher.Verify(password, account.PasswordHash)
	if err != nil || !matched {
		return openAuthAccount{}, domain.ErrInvalidCredentials
	}
	return account, nil
}

func (s *openAuthService) checkBoundActor(ctx context.Context, account openAuthAccount, token string) error {
	session, err := s.auth.store.Get(ctx, token)
	if err != nil {
		return err
	}
	if session.UserID != account.ID || session.SessionVersion != account.SessionVersion {
		return errOpenAuthExpired
	}
	return nil
}

func (s *openAuthService) confirmBinding(ctx context.Context, flow openAuthFlow, token string) error {
	return apperr.InTx(ctx, s.repo.pool, func(ctx context.Context, tx apperr.Querier) error {
		account, err := s.repo.openAuthAccount(ctx, tx, flow.UserID, true)
		if err != nil {
			return err
		}
		if err := s.checkBoundActor(ctx, account, token); err != nil {
			return err
		}
		if account.SessionVersion != flow.UserVersion || account.BindingVersion != flow.BindingVersion {
			return errOpenAuthBinding
		}
		if err := s.checkExpiry(flow); err != nil {
			return err
		}
		bindingID, err := s.auth.ids.UUID()
		if err != nil {
			return domain.ErrInternal
		}
		if err := s.repo.createOpenAuthBinding(ctx, tx, bindingID, account.ID, flow.Identity); err != nil {
			return err
		}
		if err := s.auditBinding(ctx, tx, account.ID, bindingID, "bound"); err != nil {
			return err
		}
		return s.checkExpiry(flow)
	})
}

func (s *openAuthService) unlink(ctx context.Context, token string, expected openAuthAccount) (bool, error) {
	revokeCurrent := false
	err := apperr.InTx(ctx, s.repo.pool, func(ctx context.Context, tx apperr.Querier) error {
		account, err := s.repo.openAuthAccount(ctx, tx, expected.ID, true)
		if err != nil {
			return err
		}
		session, err := s.auth.store.Get(ctx, token)
		if err != nil {
			return err
		}
		if session.UserID != account.ID || session.SessionVersion != account.SessionVersion ||
			account.SessionVersion != expected.SessionVersion || account.BindingVersion != expected.BindingVersion {
			return errOpenAuthExpired
		}
		id, err := s.repo.revokeOpenAuthBinding(ctx, tx, account.ID)
		if err != nil {
			return err
		}
		revokeCurrent = session.BindingID == id
		return s.auditBinding(ctx, tx, account.ID, id, "unbound")
	})
	return revokeCurrent, err
}

func (s *openAuthService) auditBinding(ctx context.Context, tx apperr.Querier, userID, bindingID, outcome string) error {
	if _, err := tx.Exec(ctx, `UPDATE users SET open_auth_binding_version = open_auth_binding_version + 1 WHERE id=$1`, userID); err != nil {
		return err
	}
	return apperr.NewAuditWrite(s.auth.audit, domain.AuditEntry{
		ActorID: userID, ObjectID: userID, ObjectType: domain.AuditObjectUser, Action: domain.AuditActionUpdated,
		Changes: map[string]string{"open_auth_binding": outcome, "binding_id": bindingID},
	}).Flush(ctx, tx)
}

func (s *openAuthService) issueSession(ctx context.Context, flow openAuthFlow) (Session, error) {
	var session Session
	// Serialize local eligibility, unlink, and session creation on the user row.
	err := apperr.InTx(ctx, s.repo.pool, func(ctx context.Context, tx apperr.Querier) error {
		account, err := s.repo.openAuthAccount(ctx, tx, flow.UserID, true)
		if err != nil {
			return err
		}
		active, err := s.repo.openAuthBindingActive(ctx, tx, account.ID, flow.BindingID)
		if err != nil {
			return err
		}
		if !active || account.SessionVersion != flow.UserVersion || account.BindingVersion != flow.BindingVersion {
			return errOpenAuthRejected
		}
		if err := s.checkExpiry(flow); err != nil {
			return err
		}
		now := s.auth.clk.Now()
		if _, err := tx.Exec(ctx, `UPDATE users SET last_login_at=$2, updated_at=now() WHERE id=$1`, account.ID, now); err != nil {
			return err
		}
		token, err := s.auth.ids.Token()
		if err != nil {
			return domain.ErrInternal
		}
		session = Session{Token: openAuthSessionTokenPrefix + token, UserID: account.ID, BindingID: flow.BindingID, LoginMethod: "open_auth",
			SessionVersion: account.SessionVersion, CreatedAt: now, ExpiresAt: now.Add(s.auth.security.SessionTTL())}
		if err := s.auth.store.Save(ctx, session); err != nil {
			return err
		}
		return s.checkExpiry(flow)
	})
	if err == nil {
		err = s.checkExpiry(flow)
	}
	if err != nil && session.Token != "" {
		_ = s.auth.store.Delete(context.WithoutCancel(ctx), session.Token)
	}
	return session, err
}

func (s *openAuthService) snapshotOpenAuthLogin(ctx context.Context, flow *openAuthFlow, identity openAuthIdentity) error {
	binding, err := s.repo.openAuthBindingByIdentity(ctx, identity)
	if err != nil {
		return err
	}
	if binding.ID == "" {
		return errOpenAuthRejected
	}
	account, err := s.repo.openAuthAccount(ctx, s.repo.pool, binding.UserID, false)
	if err != nil {
		return err
	}
	flow.UserID, flow.BindingID = account.ID, binding.ID
	flow.UserVersion, flow.BindingVersion = account.SessionVersion, account.BindingVersion
	return nil
}
