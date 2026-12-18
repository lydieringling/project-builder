package auth

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/myonku/project-builder/internal/domain"
	"github.com/myonku/project-builder/internal/httpapi"
)

const openAuthResultPage = "/auth/open-auth"
const openAuthRequestIDKey = "open_auth_request_id"

func (h *Handler) registerOpenAuthRoutes(api, auth *gin.RouterGroup) {
	group := auth.Group("/open-auth", openAuthHeaders)
	group.GET("/config", func(c *gin.Context) {
		httpapi.RespondOK(c, gin.H{"enabled": h.openAuthAvailable(c.Request.Context())})
	})
	group.GET("/start", h.openAuthStart)
	group.GET("/launch", h.openAuthStart)
	group.GET("/callback", h.openAuthCallback)
	group.GET("/confirm", h.openAuthConfirmation)
	group.POST("/confirm", h.openAuthConfirm)

	binding := api.Group("/users/me/open-auth", openAuthHeaders)
	binding.GET("", h.openAuthBindingStatus)
	binding.POST("", h.openAuthStartBinding)
	binding.DELETE("", h.openAuthUnlink)
}

func openAuthHeaders(c *gin.Context) {
	c.Header("Cache-Control", "no-store")
	c.Header("Referrer-Policy", "no-referrer")
}

func (h *Handler) openAuthEnabled() bool {
	return h.service.openAuth != nil && h.service.openAuth.enabled
}

func (h *Handler) openAuthAvailable(ctx context.Context) bool {
	if !h.openAuthEnabled() {
		return false
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return h.service.openAuth.provider.checkRegistration(ctx) == nil
}

func (h *Handler) sessionToken(c *gin.Context) string {
	return httpapi.ReadSessionCookie(c, h.service.SessionCookieName())
}

func (h *Handler) openAuthCookieName() string {
	return h.service.SessionCookieName() + "_oa_flow"
}

func (h *Handler) setOpenAuthCookie(c *gin.Context, value string, age int) {
	cookiePath := c.FullPath()
	if group, _, ok := cutAuthRoute(cookiePath); ok {
		cookiePath = group
	}
	http.SetCookie(c.Writer, &http.Cookie{
		Name: h.openAuthCookieName(), Value: value, Path: cookiePath, MaxAge: age, HttpOnly: true,
		Secure: h.service.openAuth.secure, SameSite: http.SameSiteLaxMode,
	})
}

func cutAuthRoute(route string) (string, string, bool) {
	const authRoute = "/auth/open-auth/"
	const userRoute = "/users/me/open-auth"
	if before, after, found := strings.Cut(route, authRoute); found {
		return before + authRoute, after, true
	}
	if before, _, found := strings.Cut(route, userRoute); found {
		return before + authRoute, "", true
	}
	return "", "", false
}

func (h *Handler) redirectOpenAuth(c *gin.Context, key, value string) {
	query := url.Values{key: []string{value}}
	c.Redirect(http.StatusSeeOther, openAuthResultPage+"?"+query.Encode())
}

func (h *Handler) openAuthFailure(c *gin.Context, stage string, err error) {
	h.logOpenAuth(c, stage, "", err)
	result := "failed"
	if err == errOpenAuthUnavailable {
		result = "unavailable"
	}
	h.redirectOpenAuth(c, "result", result)
}

func (h *Handler) logOpenAuth(c *gin.Context, stage, localID string, err error) {
	outcome := "success"
	if err != nil {
		outcome = "rejected"
		if err == errOpenAuthUnavailable {
			outcome = "unavailable"
		}
	}
	h.logger.Info("OpenAuth 操作", slog.String("stage", stage), slog.String("outcome", outcome),
		slog.String("user_id", localID), slog.String("request_id", httpapi.RequestID(c)),
		slog.String(openAuthRequestIDKey, c.GetString(openAuthRequestIDKey)))
}

func (h *Handler) abortOpenAuth(c *gin.Context, stage string, err error) {
	h.logOpenAuth(c, stage, "", err)
	var problem *domain.Error
	if errors.As(err, &problem) && problem.Code != domain.CodeInternalError {
		// Keep credential and SQL causes out of authentication logs.
		httpapi.Abort(c, domain.New(problem.Code, problem.Message))
		return
	}
	httpapi.Abort(c, domain.ErrInternal)
}

func (h *Handler) openAuthStart(c *gin.Context) {
	if !h.openAuthEnabled() {
		h.openAuthFailure(c, "start", errOpenAuthUnavailable)
		return
	}
	flow := openAuthFlow{Kind: openAuthLogin, ReturnTo: openAuthReturnTo(c.Query("return_to"))}
	_, route, _ := cutAuthRoute(c.FullPath())
	launch := ""
	if route == "launch" {
		flow.Kind = openAuthQuick
		values := c.Request.URL.Query()["open_auth_launch"]
		if len(values) != 1 || values[0] == "" || len(values[0]) > 1024 {
			h.openAuthFailure(c, "launch", errOpenAuthRejected)
			return
		}
		launch = values[0]
	}
	authorize, browser, err := h.service.openAuth.start(c.Request.Context(), flow, h.sessionToken(c), launch)
	if err != nil {
		h.openAuthFailure(c, flow.Kind, err)
		return
	}
	h.setOpenAuthCookie(c, browser, int(openAuthTTL.Seconds()))
	c.Redirect(http.StatusSeeOther, authorize)
}

func (h *Handler) openAuthCallback(c *gin.Context) {
	if !h.openAuthEnabled() {
		h.openAuthFailure(c, "callback", errOpenAuthUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	s := h.service.openAuth
	query := c.Request.URL.Query()
	states := query["state"]
	browser := httpapi.ReadSessionCookie(c, h.openAuthCookieName())
	if len(states) != 1 {
		h.openAuthFailure(c, "callback", errOpenAuthExpired)
		return
	}
	state := states[0]
	flow, err := s.readFlow(ctx, "callback", browser, state, true)
	token := h.sessionToken(c)
	if err != nil || flow.SessionFingerprint != fingerprint(token) {
		h.openAuthFailure(c, "callback", errOpenAuthExpired)
		return
	}
	if denied := query["error"]; len(denied) > 0 {
		h.setOpenAuthCookie(c, "", -1)
		if len(denied) == 1 && denied[0] == "access_denied" && len(query["code"]) == 0 {
			h.logOpenAuth(c, flow.Kind+"_cancelled", flow.UserID, nil)
			h.redirectOpenAuth(c, "result", "cancelled")
			return
		}
		h.openAuthFailure(c, flow.Kind, errOpenAuthRejected)
		return
	}
	codes := query["code"]
	if len(codes) != 1 || codes[0] == "" || len(codes[0]) > 4096 ||
		(len(query["iss"]) > 0 && (len(query["iss"]) != 1 || query.Get("iss") != s.provider.cfg.Issuer)) {
		h.openAuthFailure(c, flow.Kind, errOpenAuthRejected)
		return
	}
	var localErr error
	admission, err := s.provider.admit(ctx, state, codes[0], flow, func(identity openAuthIdentity) {
		if flow.Kind != openAuthBind {
			localErr = s.snapshotOpenAuthLogin(ctx, &flow, identity)
		}
	})
	flow.AdmitRequestID = admission.RequestID
	c.Set(openAuthRequestIDKey, admission.RequestID)
	if err != nil {
		h.openAuthFailure(c, flow.Kind, err)
		return
	}
	if localErr != nil {
		h.openAuthFailure(c, flow.Kind, localErr)
		return
	}
	flow.ExpiresAt = minTime(flow.ExpiresAt, admission.ExpiresAt, s.auth.clk.Now().Add(2*time.Minute))
	flow.Identity = admission.openAuthIdentity
	flow.Nonce, flow.Verifier = "", ""
	if err := h.completeOpenAuthCallback(c, ctx, flow, token, browser, state); err != nil {
		h.openAuthFailure(c, flow.Kind, err)
	}
}

func minTime(first time.Time, rest ...time.Time) time.Time {
	for _, t := range rest {
		if t.Before(first) {
			first = t
		}
	}
	return first
}

func (h *Handler) completeOpenAuthCallback(c *gin.Context, ctx context.Context, flow openAuthFlow, token, browser, state string) error {
	s := h.service.openAuth
	if flow.Kind == openAuthBind {
		actor, err := s.auth.CurrentUser(ctx, token)
		if err != nil || actor.ID != flow.UserID || actor.SessionVersion != flow.UserVersion {
			return errOpenAuthExpired
		}
	} else {
		actor, err := h.optionalOpenAuthActor(ctx, token)
		if err != nil {
			return err
		}
		if flow.Kind == openAuthQuick && (actor.ID == "" || actor.ID == flow.UserID) {
			session, err := s.issueSession(ctx, flow)
			if err != nil {
				return err
			}
			h.finishOpenAuthSession(c, session)
			h.logOpenAuth(c, flow.Kind, session.UserID, nil)
			c.Redirect(http.StatusSeeOther, flow.ReturnTo)
			return nil
		}
		if actor.ID != "" && actor.ID != flow.UserID {
			flow.Kind = openAuthSwitch
		}
	}
	if err := s.saveFlow(ctx, "confirm", browser, state, flow); err != nil {
		return err
	}
	h.redirectOpenAuth(c, "transaction", state)
	return nil
}

func (h *Handler) optionalOpenAuthActor(ctx context.Context, token string) (UserRecord, error) {
	actor, err := h.service.CurrentUser(ctx, token)
	if errors.Is(err, domain.ErrAuthenticationRequired) {
		return UserRecord{}, nil
	}
	return actor, err
}

func (h *Handler) finishOpenAuthSession(c *gin.Context, session Session) {
	httpapi.SetSessionCookie(c, h.service.SessionCookieName(), session.Token, h.service.SessionCookieMaxAge(), h.service.SecureCookies())
	h.setOpenAuthCookie(c, "", -1)
}

func (h *Handler) openAuthConfirmation(c *gin.Context) {
	flow, actor, err := h.pendingOpenAuthConfirmation(c, c.Query("transaction"), false)
	if err != nil {
		h.abortOpenAuth(c, "confirmation", err)
		return
	}
	data := gin.H{"kind": flow.Kind, "current_account": actor.Username}
	s := h.service.openAuth
	data["issuer"], data["subject"] = flow.Identity.Issuer, flow.Identity.Subject
	data["display_name"] = s.provider.displayName(c.Request.Context(), flow.Identity)
	if flow.Kind != openAuthBind {
		account, err := s.repo.openAuthAccount(c.Request.Context(), s.repo.pool, flow.UserID, false)
		if err != nil {
			h.abortOpenAuth(c, flow.Kind, err)
			return
		}
		data["target_account"] = account.Username
	}
	httpapi.RespondOK(c, data)
}

func (h *Handler) pendingOpenAuthConfirmation(c *gin.Context, state string, consume bool) (openAuthFlow, UserRecord, error) {
	if !h.openAuthEnabled() {
		return openAuthFlow{}, UserRecord{}, errOpenAuthUnavailable
	}
	ctx := c.Request.Context()
	token := h.sessionToken(c)
	browser := httpapi.ReadSessionCookie(c, h.openAuthCookieName())
	flow, err := h.service.openAuth.readFlow(ctx, "confirm", browser, state, consume)
	if err != nil {
		return openAuthFlow{}, UserRecord{}, err
	}
	if flow.SessionFingerprint != fingerprint(token) {
		return openAuthFlow{}, UserRecord{}, errOpenAuthExpired
	}
	c.Set(openAuthRequestIDKey, flow.AdmitRequestID)
	actor, err := h.optionalOpenAuthActor(ctx, token)
	if err != nil {
		return openAuthFlow{}, UserRecord{}, err
	}
	if actor.ID == "" && flow.Kind != openAuthLogin {
		return openAuthFlow{}, UserRecord{}, errOpenAuthExpired
	}
	if flow.Kind == openAuthBind && (actor.ID != flow.UserID || actor.SessionVersion != flow.UserVersion) {
		return openAuthFlow{}, UserRecord{}, errOpenAuthExpired
	}
	return flow, actor, nil
}

func (h *Handler) openAuthConfirm(c *gin.Context) {
	var request struct {
		Transaction string `json:"transaction" binding:"required"`
		Confirm     *bool  `json:"confirm" binding:"required"`
	}
	if err := bindOpenAuthJSON(c, &request); err != nil {
		httpapi.Abort(c, err)
		return
	}
	flow, actor, err := h.pendingOpenAuthConfirmation(c, request.Transaction, true)
	if err != nil {
		h.abortOpenAuth(c, "confirmation", err)
		return
	}
	h.setOpenAuthCookie(c, "", -1)
	if !*request.Confirm {
		h.logOpenAuth(c, flow.Kind+"_cancelled", actor.ID, nil)
		destination := "/"
		if actor.ID == "" {
			destination = "/login"
		} else if flow.Kind == openAuthBind {
			destination = "/me"
		}
		httpapi.RespondOK(c, gin.H{"return_to": destination})
		return
	}
	s := h.service.openAuth
	ctx := c.Request.Context()
	if flow.Kind == openAuthBind {
		if err := s.confirmBinding(ctx, flow, h.sessionToken(c)); err != nil {
			h.abortOpenAuth(c, "bind", err)
			return
		}
		h.logOpenAuth(c, "bind", actor.ID, nil)
		httpapi.RespondOK(c, gin.H{"return_to": "/me"})
		return
	}
	session, err := s.issueSession(ctx, flow)
	if err != nil {
		h.abortOpenAuth(c, flow.Kind, err)
		return
	}
	h.finishOpenAuthSession(c, session)
	h.logOpenAuth(c, flow.Kind, session.UserID, nil)
	httpapi.RespondOK(c, gin.H{"return_to": flow.ReturnTo})
}

func (h *Handler) openAuthBindingStatus(c *gin.Context) {
	ctx := c.Request.Context()
	actor, err := h.service.CurrentUser(ctx, h.sessionToken(c))
	if err != nil {
		httpapi.Abort(c, err)
		return
	}
	data := gin.H{"enabled": h.openAuthAvailable(ctx), "bound": false}
	if s := h.service.openAuth; s != nil {
		binding, err := s.repo.openAuthBindingByUser(ctx, actor.ID)
		if err != nil {
			h.abortOpenAuth(c, "binding_status", err)
			return
		}
		if binding.ID != "" {
			data["bound"], data["bound_at"] = true, binding.CreatedAt
			data["issuer"], data["subject"] = binding.Issuer, binding.Subject
			if data["enabled"] == true {
				data["display_name"] = s.provider.displayName(ctx, binding.openAuthIdentity)
			}
		}
	}
	httpapi.RespondOK(c, data)
}

func (h *Handler) openAuthStartBinding(c *gin.Context) {
	if !h.openAuthEnabled() {
		h.abortOpenAuth(c, "bind_start", errOpenAuthUnavailable)
		return
	}
	account, ok := h.readOpenAuthPassword(c, "bind_start")
	if !ok {
		return
	}
	s := h.service.openAuth
	ctx := c.Request.Context()
	binding, err := s.repo.openAuthBindingByUser(ctx, account.ID)
	if err != nil || binding.ID != "" {
		if err == nil {
			err = errOpenAuthBinding
		}
		h.abortOpenAuth(c, "bind_start", err)
		return
	}
	flow := openAuthFlow{Kind: openAuthBind, UserID: account.ID, UserVersion: account.SessionVersion,
		BindingVersion: account.BindingVersion, ReturnTo: "/me"}
	authorize, browser, err := s.start(ctx, flow, h.sessionToken(c), "")
	if err != nil {
		h.abortOpenAuth(c, "bind_start", err)
		return
	}
	h.setOpenAuthCookie(c, browser, int(openAuthTTL.Seconds()))
	httpapi.RespondOK(c, gin.H{"authorization_url": authorize})
}

func (h *Handler) openAuthUnlink(c *gin.Context) {
	if h.service.openAuth == nil {
		h.abortOpenAuth(c, "unlink", errOpenAuthUnavailable)
		return
	}
	account, ok := h.readOpenAuthPassword(c, "unlink")
	if !ok {
		return
	}
	token := h.sessionToken(c)
	revoked, err := h.service.openAuth.unlink(c.Request.Context(), token, account)
	if err != nil {
		h.abortOpenAuth(c, "unlink", err)
		return
	}
	if revoked {
		_ = h.service.Logout(c.Request.Context(), token)
		httpapi.ClearSessionCookie(c, h.service.SessionCookieName(), h.service.SecureCookies())
	}
	h.logOpenAuth(c, "unlink", account.ID, nil)
	httpapi.RespondOK(c, gin.H{"session_ended": revoked})
}

func (h *Handler) readOpenAuthPassword(c *gin.Context, stage string) (openAuthAccount, bool) {
	var request struct {
		Password string `json:"password" binding:"required,max=256"`
	}
	if err := bindOpenAuthJSON(c, &request); err != nil {
		httpapi.Abort(c, err)
		return openAuthAccount{}, false
	}
	account, err := h.service.openAuth.verifiedAccount(c.Request.Context(), h.sessionToken(c), request.Password)
	if err != nil {
		h.abortOpenAuth(c, stage, err)
	}
	return account, err == nil
}

func bindOpenAuthJSON(c *gin.Context, target any) error {
	if c.ContentType() != "application/json" {
		return domain.ErrInvalidRequest
	}
	c.Request.Body = http.MaxBytesReader(c.Writer, c.Request.Body, 4096)
	return httpapi.BindJSON(c, target)
}
