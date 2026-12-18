ALTER TABLE users ADD COLUMN open_auth_binding_version BIGINT NOT NULL DEFAULT 0;

CREATE TABLE open_auth_bindings (
    id UUID PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    revoked_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX uq_open_auth_active_user ON open_auth_bindings(user_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX uq_open_auth_active_identity ON open_auth_bindings(issuer, subject) WHERE revoked_at IS NULL;
