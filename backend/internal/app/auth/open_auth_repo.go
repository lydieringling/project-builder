package auth

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/myonku/project-builder/internal/app/apperr"
	"github.com/myonku/project-builder/internal/domain"
)

type openAuthBinding struct {
	openAuthIdentity
	ID        string
	UserID    string
	CreatedAt time.Time
}

type openAuthAccount struct {
	ID             string
	Username       string
	Status         string
	PasswordHash   string
	SessionVersion int
	BindingVersion int64
}

func (r *Repository) openAuthAccount(ctx context.Context, db apperr.Querier, userID string, lock bool) (openAuthAccount, error) {
	query := `SELECT id, username, status, password_hash, session_version, open_auth_binding_version FROM users WHERE id=$1`
	if lock {
		query += ` FOR UPDATE`
	}
	var account openAuthAccount
	err := db.QueryRow(ctx, query, userID).Scan(&account.ID, &account.Username, &account.Status,
		&account.PasswordHash, &account.SessionVersion, &account.BindingVersion)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && account.Status != domain.UserStatusActive) {
		return openAuthAccount{}, errOpenAuthRejected
	}
	if err != nil {
		return openAuthAccount{}, domain.ErrInternal.WithCause(err)
	}
	return account, nil
}

func readOpenAuthBinding(row pgx.Row) (openAuthBinding, error) {
	var binding openAuthBinding
	err := row.Scan(&binding.ID, &binding.UserID, &binding.CreatedAt, &binding.Issuer, &binding.Subject)
	if errors.Is(err, pgx.ErrNoRows) {
		return openAuthBinding{}, nil
	}
	if err != nil {
		return openAuthBinding{}, domain.ErrInternal.WithCause(err)
	}
	return binding, nil
}

func (r *Repository) openAuthBindingByUser(ctx context.Context, id string) (openAuthBinding, error) {
	return readOpenAuthBinding(r.pool.QueryRow(ctx, `SELECT id,user_id,created_at,issuer,subject FROM open_auth_bindings WHERE user_id=$1 AND revoked_at IS NULL`, id))
}

func (r *Repository) openAuthBindingByIdentity(ctx context.Context, identity openAuthIdentity) (openAuthBinding, error) {
	return readOpenAuthBinding(r.pool.QueryRow(ctx, `SELECT id,user_id,created_at,issuer,subject FROM open_auth_bindings WHERE issuer=$1 AND subject=$2 AND revoked_at IS NULL`, identity.Issuer, identity.Subject))
}

func (r *Repository) openAuthBindingActive(ctx context.Context, db apperr.Querier, userID, bindingID string) (bool, error) {
	var active bool
	err := db.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM open_auth_bindings WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL)`, bindingID, userID).Scan(&active)
	if err != nil {
		return false, domain.ErrInternal.WithCause(err)
	}
	return active, nil
}

func (r *Repository) createOpenAuthBinding(ctx context.Context, tx apperr.Querier, id, userID string, identity openAuthIdentity) error {
	_, err := tx.Exec(ctx, `INSERT INTO open_auth_bindings (id,user_id,issuer,subject) VALUES ($1,$2,$3,$4)`, id, userID, identity.Issuer, identity.Subject)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && (pgErr.ConstraintName == "uq_open_auth_active_user" || pgErr.ConstraintName == "uq_open_auth_active_identity") {
		return errOpenAuthBinding
	}
	return err
}

func (r *Repository) revokeOpenAuthBinding(ctx context.Context, tx apperr.Querier, userID string) (string, error) {
	var id string
	err := tx.QueryRow(ctx, `UPDATE open_auth_bindings SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL RETURNING id`, userID).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", errOpenAuthBinding
	}
	return id, err
}
