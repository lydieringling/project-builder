package projects

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"time"

	"github.com/myonku/project-builder/internal/app/apperr"
	"github.com/myonku/project-builder/internal/domain"
	"github.com/myonku/project-builder/internal/platform/clock"
)

type LifecycleOptions struct {
	AutoStart   bool
	AutoArchive bool
	Location    *time.Location
	Interval    time.Duration
	BatchSize   int
}

type Lifecycle struct {
	repo   *Repository
	clock  clock.Clock
	logger *slog.Logger
	opts   LifecycleOptions
}

func NewLifecycle(repo *Repository, clk clock.Clock, logger *slog.Logger, opts LifecycleOptions) *Lifecycle {
	return &Lifecycle{repo: repo, clock: clk, logger: logger, opts: opts}
}

type lifecycleRule struct {
	operation, reason, previousStatus, nextStatus string
	column, condition                             string
	cutoff                                        time.Time
	enabled                                       bool
}

func (l *Lifecycle) rules(at time.Time) []lifecycleRule {
	return []lifecycleRule{
		{
			operation: "auto_start", reason: "planned_start_reached",
			previousStatus: domain.ProjectStatusNotStarted, nextStatus: domain.ProjectStatusInProgress,
			column: "start_date", cutoff: domain.ProjectDay(at, l.opts.Location), enabled: l.opts.AutoStart,
			condition: `status = 'not_started' AND archived_at IS NULL AND NOT auto_start_blocked
				AND NOT has_tasks AND start_date <= $1::date`,
		},
		{
			operation: "auto_archive", reason: "completed_for_168_hours",
			previousStatus: domain.ProjectStatusCompleted, nextStatus: domain.ProjectStatusArchived,
			column: "completed_at", cutoff: at.Add(-domain.ProjectArchiveGrace), enabled: l.opts.AutoArchive,
			condition: `status = 'completed' AND archived_at IS NULL AND auto_archive_exempt_at IS NULL
				AND completed_at <= $1::timestamptz`,
		},
	}
}

type lifecycleCandidate struct {
	ProjectID string
	Key       time.Time
}

func (l *Lifecycle) candidates(ctx context.Context, rule lifecycleRule, after *lifecycleCandidate) ([]lifecycleCandidate, error) {
	args := []any{rule.cutoff, l.opts.BatchSize}
	query := fmt.Sprintf("SELECT id, %s FROM projects WHERE %s", rule.column, rule.condition)
	if after != nil {
		query += fmt.Sprintf(" AND (%s, id) > ($3, $4)", rule.column)
		args = append(args, after.Key, after.ProjectID)
	}
	query += fmt.Sprintf(" ORDER BY %s, id LIMIT $2", rule.column)
	rows, err := l.repo.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var result []lifecycleCandidate
	for rows.Next() {
		var item lifecycleCandidate
		if err := rows.Scan(&item.ProjectID, &item.Key); err != nil {
			return nil, err
		}
		result = append(result, item)
	}
	return result, rows.Err()
}

func (l *Lifecycle) candidateSummary(ctx context.Context, rule lifecycleRule) (int, *time.Time, error) {
	var count int
	var earliest *time.Time
	query := fmt.Sprintf("SELECT count(*), min(%s) FROM projects WHERE %s", rule.column, rule.condition)
	err := l.repo.pool.QueryRow(ctx, query, rule.cutoff).Scan(&count, &earliest)
	if earliest != nil && rule.operation == "auto_archive" {
		due := earliest.Add(domain.ProjectArchiveGrace)
		earliest = &due
	}
	return count, earliest, err
}

// Preview reports the eligible projects without executing either job.
func (l *Lifecycle) Preview(ctx context.Context) error {
	for _, rule := range l.rules(l.clock.Now()) {
		count, earliest, err := l.candidateSummary(ctx, rule)
		if err != nil {
			return err
		}
		l.logger.Info("项目维护候选", "operation", rule.operation, "enabled", rule.enabled, "candidates", count, "earliest", earliest)
		var after *lifecycleCandidate
		for {
			items, err := l.candidates(ctx, rule, after)
			if err != nil {
				return err
			}
			for _, item := range items {
				due := item.Key
				if rule.operation == "auto_archive" {
					due = due.Add(domain.ProjectArchiveGrace)
				}
				l.logger.Info("项目维护预览", "operation", rule.operation, "project_id", item.ProjectID, "eligible_at", due)
			}
			if len(items) < l.opts.BatchSize {
				break
			}
			after = &items[len(items)-1]
		}
	}
	return nil
}

func (l *Lifecycle) transition(ctx context.Context, rule lifecycleRule, projectID string, at time.Time) (bool, error) {
	applied := false
	err := apperr.InTx(clock.WithTime(ctx, at), l.repo.pool, func(ctx context.Context, tx apperr.Querier) error {
		query := "SELECT completed_at FROM projects WHERE id = $2 AND " + rule.condition + " FOR UPDATE"
		var completedAt *time.Time
		if err := tx.QueryRow(ctx, query, rule.cutoff, projectID).Scan(&completedAt); err != nil {
			if apperr.IsNoRows(err) {
				return nil
			}
			return err
		}
		if rule.operation == "auto_archive" {
			if err := archiveLockedProject(ctx, tx, projectID, at, "automatic"); err != nil {
				return err
			}
		} else if _, err := tx.Exec(ctx, `UPDATE projects SET status = 'in_progress',
			updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond') WHERE id = $1`, projectID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO project_system_operations (
			project_id, operation, reason, previous_status, next_status, completed_at, occurred_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
			projectID, rule.operation, rule.reason, rule.previousStatus, rule.nextStatus, completedAt, at)
		applied = err == nil
		return err
	})
	return applied && err == nil, err
}

func (l *Lifecycle) runRule(ctx context.Context, rule lifecycleRule, at time.Time) error {
	count, earliest, err := l.candidateSummary(ctx, rule)
	if err != nil {
		return err
	}
	var after *lifecycleCandidate
	var firstFailure error
	applied, failures := 0, 0
	for count > 0 {
		items, err := l.candidates(ctx, rule, after)
		if err != nil {
			return errors.Join(firstFailure, err)
		}
		for _, item := range items {
			changed, err := l.transition(ctx, rule, item.ProjectID, at)
			if err != nil {
				failures++
				if firstFailure == nil {
					firstFailure = err
				}
				l.logger.Error("项目维护失败", "operation", rule.operation, "project_id", item.ProjectID, "error", err)
			} else if changed {
				applied++
			}
		}
		if len(items) < l.opts.BatchSize {
			break
		}
		after = &items[len(items)-1]
	}
	l.logger.Info("项目维护完成", "operation", rule.operation, "candidates", count,
		"earliest", earliest, "applied", applied, "failed", failures)
	return firstFailure
}

func (l *Lifecycle) RunOnce(ctx context.Context) error {
	at := l.clock.Now()
	var err error
	for _, rule := range l.rules(at) {
		if rule.enabled {
			err = errors.Join(err, l.runRule(ctx, rule, at))
		}
	}
	return err
}

func (l *Lifecycle) Run(ctx context.Context) {
	ticker := time.NewTicker(l.opts.Interval)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if err := l.RunOnce(ctx); err != nil && ctx.Err() == nil {
			l.logger.Error("项目维护轮次失败", "error", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
