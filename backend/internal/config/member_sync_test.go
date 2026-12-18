package config

import "testing"

func TestMemberSyncProductionSettings(t *testing.T) {
	t.Chdir(t.TempDir())
	for k, v := range map[string]string{"APP_ENV": "production", "DATABASE_URL": "postgres://worker@db/worklane", "OPEN_AUTH_ENABLED": "true", "OPEN_AUTH_ISSUER": "https://auth.example.test", "OPEN_AUTH_REGISTRATION_ID": "registration", "OPEN_AUTH_APPLICATION_CREDENTIAL": "credential", "SECURITY_SESSION_SECRET": ""} {
		t.Setenv(k, v)
	}
	if _, err := LoadMemberSync("", ""); err != nil {
		t.Fatal(err)
	}
	if _, err := Load("", ""); err == nil {
		t.Fatal("API accepted missing session secret")
	}
	t.Setenv("OPEN_AUTH_ISSUER", "http://localhost")
	if _, err := LoadMemberSync("", ""); err == nil {
		t.Fatal("production accepted HTTP")
	}
}
