package auth

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/coreos/go-oidc/v3/oidc"
	"golang.org/x/oauth2"

	"github.com/myonku/project-builder/internal/config"
	"github.com/myonku/project-builder/internal/domain"
)

const autonomousPolicy = "autonomous"

var (
	errOpenAuthUnavailable = domain.New(domain.CodePermissionDenied, "OpenAuth 入口暂不可用，请稍后重试或使用本地登录")
	errOpenAuthRejected    = domain.New(domain.CodePermissionDenied, "无法使用此 OpenAuth 身份完成操作")
	errOpenAuthExpired     = domain.New(domain.CodeConflict, "OpenAuth 操作已结束或过期，请重新发起")
	errOpenAuthBinding     = domain.New(domain.CodeConflict, "当前无法绑定此 OpenAuth 身份，请检查个人账号的绑定状态")
)

type openAuthProvider struct {
	cfg  config.OpenAuthConfig
	http *http.Client
}

type openAuthIdentity struct {
	Issuer  string `json:"issuer"`
	Subject string `json:"sub"`
}

type openAuthAdmission struct {
	openAuthIdentity
	RegistrationID string    `json:"registration_id"`
	Policy         string    `json:"session_policy"`
	ConfirmedAt    time.Time `json:"confirmed_at"`
	ExpiresAt      time.Time `json:"expires_at"`
	RequestID      string    `json:"-"`
}

func (p openAuthProvider) discover(ctx context.Context) (*oidc.Provider, oauth2.Config, error) {
	provider, err := oidc.NewProvider(oidc.ClientContext(ctx, p.http), p.cfg.Issuer)
	if err != nil {
		return nil, oauth2.Config{}, errOpenAuthUnavailable
	}
	endpoint := provider.Endpoint()
	var metadata struct {
		JWKS string `json:"jwks_uri"`
	}
	if err := provider.Claims(&metadata); err != nil {
		return nil, oauth2.Config{}, errOpenAuthUnavailable
	}
	issuer, _ := url.Parse(p.cfg.Issuer)
	for _, raw := range []string{endpoint.AuthURL, endpoint.TokenURL, metadata.JWKS} {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != issuer.Scheme || u.Host != issuer.Host || u.User != nil || u.Fragment != "" {
			return nil, oauth2.Config{}, errOpenAuthUnavailable
		}
	}
	endpoint.AuthStyle = oauth2.AuthStyleInHeader
	return provider, oauth2.Config{
		ClientID: p.cfg.ClientID, ClientSecret: p.cfg.ClientSecret,
		Endpoint: endpoint, RedirectURL: p.cfg.CallbackURL, Scopes: []string{oidc.ScopeOpenID},
	}, nil
}

func (p openAuthProvider) checkRegistration(ctx context.Context) error {
	var status struct {
		RegistrationID string `json:"registration_id"`
		State          string `json:"state"`
		Policy         string `json:"session_policy"`
	}
	if _, err := p.applicationRequest(ctx, http.MethodGet, "/status", "", nil, &status); err != nil {
		return err
	}
	if status.RegistrationID != p.cfg.RegistrationID || status.State != "active" || status.Policy != autonomousPolicy {
		return errOpenAuthUnavailable
	}
	return nil
}

func (p openAuthProvider) admit(ctx context.Context, state, code string, flow openAuthFlow, beforeAdmit func(openAuthIdentity)) (openAuthAdmission, error) {
	provider, oauth, err := p.discover(ctx)
	if err != nil {
		return openAuthAdmission{}, err
	}
	ctx = oidc.ClientContext(ctx, p.http)
	token, err := oauth.Exchange(ctx, code, oauth2.VerifierOption(flow.Verifier))
	if err != nil || token.AccessToken == "" || !strings.EqualFold(token.TokenType, "Bearer") {
		return openAuthAdmission{}, errOpenAuthRejected
	}
	raw, _ := token.Extra("id_token").(string)
	verified, err := provider.Verifier(&oidc.Config{ClientID: p.cfg.ClientID, SupportedSigningAlgs: []string{oidc.RS256}}).Verify(ctx, raw)
	if err != nil || verified.Nonce != flow.Nonce || verified.Issuer != p.cfg.Issuer || verified.Subject == "" || len(verified.Subject) > 255 {
		return openAuthAdmission{}, errOpenAuthRejected
	}
	var claims struct {
		AuthorizedParty string `json:"azp"`
	}
	if err := verified.Claims(&claims); err != nil ||
		((len(verified.Audience) != 1 || claims.AuthorizedParty != "") && claims.AuthorizedParty != p.cfg.ClientID) {
		return openAuthAdmission{}, errOpenAuthRejected
	}
	if verified.AccessTokenHash != "" && verified.VerifyAccessToken(token.AccessToken) != nil {
		return openAuthAdmission{}, errOpenAuthRejected
	}
	beforeAdmit(openAuthIdentity{Issuer: verified.Issuer, Subject: verified.Subject})
	body, err := json.Marshal(map[string]string{"access_token": token.AccessToken, "session_policy": autonomousPolicy})
	if err != nil {
		return openAuthAdmission{}, errOpenAuthRejected
	}
	var admit openAuthAdmission
	requestID, err := p.applicationRequest(ctx, http.MethodPost, "/admissions", state, body, &admit)
	admit.RequestID = requestID
	if err != nil {
		return admit, err
	}
	if admit.Issuer != verified.Issuer || admit.Subject != verified.Subject || admit.RegistrationID != p.cfg.RegistrationID ||
		admit.Policy != autonomousPolicy || admit.ConfirmedAt.IsZero() || !admit.ExpiresAt.After(admit.ConfirmedAt) {
		return admit, errOpenAuthRejected
	}
	return admit, nil
}

func (p openAuthProvider) applicationRequest(ctx context.Context, method, path, idempotency string, payload []byte, dest any) (string, error) {
	issuer, _ := url.Parse(p.cfg.Issuer)
	base := (&url.URL{Scheme: issuer.Scheme, Host: issuer.Host}).String()
	req, err := http.NewRequestWithContext(ctx, method, base+"/v2/application"+path, bytes.NewReader(payload))
	if err != nil {
		return "", errOpenAuthUnavailable
	}
	req.Header.Set("Authorization", "Bearer "+p.cfg.ApplicationCredential)
	req.Header.Set("Accept", "application/json")
	if idempotency != "" {
		req.Header.Set("Idempotency-Key", idempotency)
		req.Header.Set("Content-Type", "application/json")
	}
	response, err := p.http.Do(req)
	if err != nil {
		return "", errOpenAuthUnavailable
	}
	defer response.Body.Close()
	requestID := openAuthRequestID(response.Header.Get("X-Request-ID"))
	if response.StatusCode >= 500 || response.StatusCode == http.StatusTooManyRequests {
		return requestID, errOpenAuthUnavailable
	}
	if response.StatusCode < 200 || response.StatusCode >= 300 {
		return requestID, errOpenAuthRejected
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, 64<<10)).Decode(dest); err != nil {
		return requestID, errOpenAuthUnavailable
	}
	return requestID, nil
}

func openAuthRequestID(value string) string {
	if len(value) != 36 || value[8] != '-' || value[13] != '-' || value[18] != '-' || value[23] != '-' || strings.Count(value, "-") != 4 {
		return ""
	}
	if _, err := hex.DecodeString(strings.ReplaceAll(value, "-", "")); err != nil {
		return ""
	}
	return value
}

// Display is optional. Never persist the projection or use it for mapping.
func (p openAuthProvider) displayName(ctx context.Context, identity openAuthIdentity) string {
	if identity.Issuer != p.cfg.Issuer || identity.Subject == "" || identity.Subject == "." || identity.Subject == ".." {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	var current struct {
		Subject     string `json:"sub"`
		Eligible    bool   `json:"eligibility"`
		DisplayName string `json:"display_name"`
	}
	_, err := p.applicationRequest(ctx, http.MethodGet, "/subjects/"+url.PathEscape(identity.Subject), "", nil, &current)
	if err != nil || !current.Eligible || current.Subject != identity.Subject {
		return ""
	}
	return current.DisplayName
}
