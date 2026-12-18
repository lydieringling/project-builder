package config

import (
	"net"
	"net/url"
	"strings"
)

// OpenAuthConfig 开关与登记凭证均由服务端掌握。
type OpenAuthConfig struct {
	Enabled               bool   `toml:"enabled"`
	Issuer                string `toml:"issuer"`
	ClientID              string `toml:"client_id"`
	ClientSecret          string `toml:"client_secret"`
	RegistrationID        string `toml:"registration_id"`
	ApplicationCredential string `toml:"application_credential"`
	CallbackURL           string `toml:"callback_url"`
	FlowEpoch             string `toml:"flow_epoch"`
}

// Usable 判定接入配置是否完整。配置错误仅关闭统一认证入口，本地登录仍可用。
func (c OpenAuthConfig) Usable(callbackPath string, allowLoopbackHTTP bool) bool {
	if !c.Enabled || c.ClientID == "" || c.ClientSecret == "" || c.RegistrationID == "" || c.ApplicationCredential == "" {
		return false
	}
	issuer := openAuthURL(c.Issuer, allowLoopbackHTTP)
	callback := openAuthURL(c.CallbackURL, allowLoopbackHTTP)
	return issuer != nil && callback != nil && callback.Path == callbackPath && callback.RawPath == "" &&
		!strings.HasSuffix(c.Issuer, "/")
}

func openAuthURL(raw string, allowLoopbackHTTP bool) *url.URL {
	u, err := url.Parse(raw)
	if err != nil || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return nil
	}
	if u.Scheme == "https" {
		return u
	}
	if u.Scheme == "http" && allowLoopbackHTTP && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback()) {
		return u
	}
	return nil
}

// MemberEndpoint uses only application credentials. The worker never exchanges OIDC codes.
func (c OpenAuthConfig) MemberEndpoint(allowLoopbackHTTP bool) (string, bool) {
	issuer := openAuthURL(c.Issuer, allowLoopbackHTTP)
	if !c.Enabled || issuer == nil || strings.HasSuffix(c.Issuer, "/") || c.ApplicationCredential == "" || c.RegistrationID == "" {
		return "", false
	}
	return issuer.Scheme + "://" + issuer.Host + "/v2/application", true
}
