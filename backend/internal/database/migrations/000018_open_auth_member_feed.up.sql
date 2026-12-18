-- A private replica, intentionally independent of users, bindings and business permissions.
CREATE TABLE open_auth_member_progress (
    issuer TEXT NOT NULL,
    registration_id UUID NOT NULL,
    epoch UUID NOT NULL,
    seq BIGINT NOT NULL DEFAULT 0 CHECK (seq >= 0),
    phase TEXT NOT NULL CHECK (phase IN ('subjects','history','catchup','live')),
    page_after TEXT NOT NULL DEFAULT '',
    profile_events BOOLEAN NOT NULL,
    history_events BOOLEAN NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (issuer, registration_id),
    CHECK (profile_events OR history_events)
);

CREATE TABLE open_auth_member_replica (
    issuer TEXT NOT NULL,
    registration_id UUID NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('profile','membership')),
    record_id TEXT NOT NULL,
    projection JSONB NOT NULL CHECK (jsonb_typeof(projection)='object'),
    PRIMARY KEY (issuer, registration_id, kind, record_id),
    FOREIGN KEY (issuer, registration_id)
      REFERENCES open_auth_member_progress(issuer, registration_id) ON DELETE CASCADE
);
