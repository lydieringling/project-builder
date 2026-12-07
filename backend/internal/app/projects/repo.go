// Package projects 实现项目的用例、SQL 访问与 HTTP 端点。
package projects

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/myonku/project-builder/internal/app/apperr"
	"github.com/myonku/project-builder/internal/domain"
)

// projectColumns 是 projects 表的显式列清单。
const projectColumns = `p.id, p.name, p.description, p.created_by, p.group_id,
	p.status, p.visibility, p.start_date, p.end_date, p.color, p.archived_at,
	p.created_at, p.updated_at, p.progress, p.has_tasks, p.kind, p.auto_start_blocked,
	p.completed_at, p.auto_archive_exempt_at, p.archive_source, p.pre_archive_status`

// projectReturningColumns 与 projectColumns 相同，但不带表别名。
//
// INSERT/UPDATE 的 RETURNING 子句没有 FROM 别名，写 p.id 会报
// "missing FROM-clause entry for table p"。
const projectReturningColumns = `id, name, description, created_by, group_id,
	status, visibility, start_date, end_date, color, archived_at, created_at, updated_at, progress, has_tasks,
	kind, auto_start_blocked, completed_at, auto_archive_exempt_at, archive_source, pre_archive_status`

const projectViewerColumns = `
	pm.id, pm.project_id, pm.user_id, pm.role, pm.created_at,
	gm.role, gm.status, g.status, COALESCE(actor.system_role, ''),
	owner.user_id, owner_user.display_name, owner_user.username`

const projectViewerJoins = `
	JOIN groups g ON g.id = p.group_id
	LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = $2
	LEFT JOIN group_members gm ON gm.group_id = p.group_id AND gm.user_id = $2
	LEFT JOIN users actor ON actor.id = $2
	LEFT JOIN project_members owner ON owner.project_id = p.id AND owner.role = 'owner'
	LEFT JOIN users owner_user ON owner_user.id = owner.user_id`

// projectDerivedColumns keeps overdue counts request-timezone dependent.
const projectDerivedColumns = `
 COALESCE((SELECT count(*) FROM tasks t WHERE t.project_id=p.id
 AND t.deleted_at IS NULL AND t.end_date < $1
 AND t.status IN ('not_started','in_progress')),0) AS overdue_task_count`

// ProjectRecord 是 projects 表的行记录（含派生字段与当前用户的项目成员关系）。
type ProjectRecord struct {
	ID          string
	Name        string
	Description *string
	CreatedBy   string
	GroupID     string
	Status      string
	Visibility  string
	StartDate   time.Time
	EndDate     *time.Time
	Color       *string
	ArchivedAt  *time.Time
	CreatedAt   time.Time
	UpdatedAt   time.Time

	Progress            int
	HasTasks            bool
	OverdueTaskCount    int
	Kind                string
	Owner               *domain.UserSummary
	AutoStartBlocked    bool
	CompletedAt         *time.Time
	AutoArchiveExemptAt *time.Time
	ArchiveSource       *string
	PreArchiveStatus    *string
	IsOverdue           bool
	CanUploadAttachment bool
	CanCreateTask       bool
	AutoArchiveEnabled  bool

	// ActorActive is used by attachment authorization when a session's user
	// changes status between the start of an upload and the final write.
	ActorActive bool

	// Membership 是当前请求用户在本项目的成员关系；nil 表示不是项目成员。
	Membership *MemberRecord
	// ActorSystemRole 是当前请求用户的系统角色（member / admin）。
	//
	// 由 FindProjectForUser 与 ListProjects **两者**都取出（各自的 `JOIN users actor`）。
	// 权限判定需要它才能对系统管理员放行；早期实现各处只传 domain.User{ID: actorID}，
	// 角色恒为空，于是"管理员放行"写了却从未生效——本仓库把这类缺陷
	// （字段被静默留空）视为最危险的一类，见 backend/docs/B05-进度与验证记录.md 5.12。
	ActorSystemRole string
	// GroupMembership 是当前请求用户在项目归属组中的成员关系；nil 表示不是组员。
	// 组内共享判定完全依赖它，因此必须与项目一起取出，避免两次往返产生不一致快照。
	GroupMembership *GroupMemberRecord
	// GroupStatus 是归属组的状态，用于判断组是否可用。
	GroupStatus string
}

// ToDomain 转换为领域实体。
func (r ProjectRecord) ToDomain() domain.Project {
	return domain.Project{
		ID:               r.ID,
		Name:             r.Name,
		Description:      r.Description,
		CreatedBy:        r.CreatedBy,
		GroupID:          r.GroupID,
		Kind:             r.Kind,
		Status:           r.Status,
		Visibility:       r.Visibility,
		StartDate:        r.StartDate,
		EndDate:          r.EndDate,
		Color:            r.Color,
		ArchivedAt:       r.ArchivedAt,
		Progress:         r.Progress,
		HasTasks:         r.HasTasks,
		OverdueTaskCount: r.OverdueTaskCount,
	}
}

// MemberRecord 是 project_members 的一行，并带上用户展示字段。
type MemberRecord struct {
	ID              string
	ProjectID       string
	UserID          string
	Role            string
	CreatedAt       time.Time
	Username        string
	DisplayName     string
	Email           string
	AvatarUpdatedAt *time.Time
}

// ToDomain 转换为领域实体。
func (r MemberRecord) ToDomain() domain.ProjectMember {
	return domain.ProjectMember{
		ID:        r.ID,
		ProjectID: r.ProjectID,
		UserID:    r.UserID,
		Role:      r.Role,
	}
}

// GroupMemberRecord 是 group_members 的领域投影（仅用于权限判定）。
type GroupMemberRecord struct {
	GroupID string
	UserID  string
	Role    string
	Status  string
}

// ToDomain 转换为领域实体。
func (r GroupMemberRecord) ToDomain() domain.GroupMember {
	return domain.GroupMember{
		GroupID: r.GroupID,
		UserID:  r.UserID,
		Role:    r.Role,
		Status:  r.Status,
	}
}

// CreateProjectParams 是创建项目所需的字段。
type CreateProjectParams struct {
	ID          string
	Name        string
	Description *string
	CreatedBy   string
	GroupID     string
	Visibility  string
	Kind        string
	StartDate   time.Time
	EndDate     *time.Time
	Color       *string
	MemberID    string
	// Audit 是要在同一事务里写下的一条操作记录；nil 表示不记。
	// 由用例层构造（见 apperr.AuditWrite）。
	Audit *apperr.AuditWrite
}

// ProjectUpdateParams 是更新项目的字段。
type ProjectUpdateParams struct {
	Progress        *int
	ID              string
	ActorID         string
	Name            *string
	Description     *string
	DescriptionSet  bool
	Status          *string
	Visibility      *string
	StartDate       *time.Time
	EndDate         *time.Time
	EndDateSet      bool
	Color           *string
	ColorSet        bool
	ExpectedUpdated time.Time
	Today           time.Time
	BusinessDay     time.Time
	// Audit 见 CreateProjectParams 的说明。
	Audit *apperr.AuditWrite
	// ShareAudit 是"共享级别变更"这一条独立记录（契约 4.10 的 shared 动作）。
	// 与 Audit 分开是因为它们是两个事实：项目被改了、以及共享范围被改了；
	// 两条记录由同一个 request_id 串起来。nil 表示这次没有共享变更。
	ShareAudit *apperr.AuditWrite
}

// ListFilter 是项目列表筛选条件。
type ListFilter struct {
	UserID   string
	GroupID  *string
	Statuses []string
	Kinds    []string
	OwnerID  *string
	Name     *string
	// IncludeArchived 控制是否包含归档项目。
	// 需求文档 5.3：归档项目默认不出现在活动列表中，但历史数据可查询。
	IncludeArchived bool
	// Today 用于派生逾期任务数的日期比较基准（UTC 日历日）。
	Today time.Time
}

// MemberFilter 是项目成员列表筛选条件。
type MemberFilter struct {
	ProjectID string
	Role      *string
}

// Repository 是 projects 模块的 SQL 访问层。
type Repository struct {
	pool *pgxpool.Pool
}

// NewRepository 构造仓储。
func NewRepository(pool *pgxpool.Pool) *Repository {
	return &Repository{pool: pool}
}

// Pool 暴露连接池，供用例层开启事务。
func (r *Repository) Pool() *pgxpool.Pool { return r.pool }

// visibleCondition 是"当前用户可见的项目"的筛选条件。
//
// 三种可见来源（需求文档 4.2 / 4.3）：
//  1. 项目成员（含持有者）；
//  2. 项目归属组的活跃成员，且项目共享级别为 group_readonly / group_editable；
//  3. 系统管理员的全局查看在用例层通过传入不同的 userID 处理，不在此处开后门。
//
// shared 参数传入时使用 $2 作为当前用户，否则使用 $1；这样同一个条件可以
// 同时服务"带 owner 筛选"（参数更多）与"不带筛选"的查询。
func visibleCondition(userParam int) string {
	user := fmt.Sprintf("$%d", userParam)
	return fmt.Sprintf(`(
		EXISTS (SELECT 1 FROM project_members pm
		         WHERE pm.project_id = p.id AND pm.user_id = %[1]s)
		OR (
			p.visibility IN ('group_readonly', 'group_editable')
			AND EXISTS (SELECT 1 FROM groups g
			             JOIN group_members gm ON gm.group_id = g.id
			            WHERE g.id = p.group_id AND g.status = 'active'
			              AND gm.user_id = %[1]s AND gm.status = 'active')
		)
		-- 系统管理员可以看到全部项目（需求文档 4.1）。
		-- 用与当前行无关的子查询而不是往 FROM 里加 JOIN：所有调用方共用同一个条件，
		-- 不必为了一个常量判断去改各自的连接子句。
		OR EXISTS (SELECT 1 FROM users au
		            WHERE au.id = %[1]s AND au.system_role = 'admin')
	)`, user)
}

// ownerCondition 生成"持有者筛选"条件。
//
// 关键点：与"当前用户可见性"无关，必须单独 EXISTS。
// 早期实现把 owner_id 与当前用户 ID 挤进同一个 JOIN 谓词，
// 导致"按持有者筛选"与"可见性"互相污染；这里用独立子查询彻底分开。
func ownerCondition(paramIndex int) string {
	return fmt.Sprintf(`EXISTS (SELECT 1 FROM project_members pm_owner
		WHERE pm_owner.project_id = p.id AND pm_owner.role = 'owner' AND pm_owner.user_id = $%d)`, paramIndex)
}

// CreateProjectInTx 在一个事务内创建项目与持有者成员关系。
//
// 与工作组一致采用单一写路径：projects.created_by 与
// project_members(owner) 必须同生共死，否则会出现"项目没有持有者"的不可用状态。
func (r *Repository) CreateProjectInTx(ctx context.Context, params CreateProjectParams) (ProjectRecord, error) {
	var created ProjectRecord

	err := apperr.InTx(ctx, r.pool, func(ctx context.Context, tx apperr.Querier) error {
		const insert = `
			INSERT INTO projects (
				id, name, description, created_by, group_id,
				visibility, start_date, end_date, color, kind
			) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
			RETURNING ` + projectReturningColumns

		if err := tx.QueryRow(ctx, insert,
			params.ID, params.Name, params.Description, params.CreatedBy, params.GroupID,
			params.Visibility, params.StartDate, params.EndDate, params.Color, params.Kind,
		).Scan(created.columns()...); err != nil {
			return apperr.Translate(err, constraintMap)
		}

		const insertOwner = `
			INSERT INTO project_members (id, project_id, user_id, role)
			VALUES ($1, $2, $3, 'owner')`

		if _, err := tx.Exec(ctx, insertOwner, params.MemberID, params.ID, params.CreatedBy); err != nil {
			return apperr.Translate(err, constraintMap)
		}
		var owner domain.UserSummary
		owner.UserID = params.CreatedBy
		if err := tx.QueryRow(ctx, `SELECT display_name, username FROM users WHERE id=$1`, params.CreatedBy).
			Scan(&owner.DisplayName, &owner.Username); err != nil {
			return err
		}
		created.Owner = &owner

		// 审计与业务在同一个事务里：业务回滚则记录也不存在。
		return params.Audit.Flush(ctx, tx)
	})
	if err != nil {
		return ProjectRecord{}, err
	}
	return created, nil
}

func (r *ProjectRecord) columns() []any {
	return []any{
		&r.ID, &r.Name, &r.Description, &r.CreatedBy, &r.GroupID, &r.Status, &r.Visibility,
		&r.StartDate, &r.EndDate, &r.Color, &r.ArchivedAt, &r.CreatedAt, &r.UpdatedAt, &r.Progress,
		&r.HasTasks, &r.Kind, &r.AutoStartBlocked, &r.CompletedAt, &r.AutoArchiveExemptAt,
		&r.ArchiveSource, &r.PreArchiveStatus,
	}
}

func scanProjectForUser(row pgx.Row, userID string) (ProjectRecord, error) {
	var record ProjectRecord
	var memberID, memberProjectID, memberUserID, memberRole *string
	var memberCreatedAt *time.Time
	var groupRole, groupStatus, ownerID, ownerName, ownerUsername *string
	err := row.Scan(append(record.columns(), &record.OverdueTaskCount,
		&memberID, &memberProjectID, &memberUserID, &memberRole, &memberCreatedAt,
		&groupRole, &groupStatus, &record.GroupStatus, &record.ActorSystemRole,
		&ownerID, &ownerName, &ownerUsername, &record.ActorActive)...)
	if err != nil {
		return ProjectRecord{}, err
	}
	if memberID != nil {
		record.Membership = &MemberRecord{
			ID: *memberID, ProjectID: derefString(memberProjectID), UserID: derefString(memberUserID),
			Role: derefString(memberRole), CreatedAt: derefTime(memberCreatedAt),
		}
	}
	if groupRole != nil && groupStatus != nil {
		record.GroupMembership = &GroupMemberRecord{
			GroupID: record.GroupID, UserID: userID, Role: *groupRole, Status: *groupStatus,
		}
	}
	if ownerID != nil {
		record.Owner = &domain.UserSummary{UserID: *ownerID, DisplayName: derefString(ownerName), Username: derefString(ownerUsername)}
	}
	return record, nil
}

// FindProjectForUser queries the project and its viewer-specific permission facts.
func (r *Repository) FindProjectForUser(ctx context.Context, projectID, userID string, today time.Time) (ProjectRecord, error) {
	const query = `SELECT ` + projectColumns + `,` + projectDerivedColumns + `,` +
		projectViewerColumns + `,COALESCE(actor.status = 'active', false) FROM projects p` + projectViewerJoins + ` WHERE p.id = $3`
	record, err := scanProjectForUser(apperr.TransactionReader(ctx, r.pool).QueryRow(ctx, query, today, userID, projectID), userID)
	if apperr.IsNoRows(err) {
		return ProjectRecord{}, notFound()
	}
	if err != nil {
		return ProjectRecord{}, fmt.Errorf("查询项目失败: %w", err)
	}
	return record, nil
}

// CountProjects 统计符合条件的可见项目数量。
func (r *Repository) CountProjects(ctx context.Context, filter ListFilter) (int, error) {
	// 注意：这里只用到一个参数（当前用户），因此不传 Today。
	// 早期版本传了两个参数但 SQL 只引用 $1，PostgreSQL 无法推断 $2 的类型，
	// 直接报 'could not determine data type of parameter $2'（42P18）。
	query := `SELECT count(*) FROM projects p WHERE ` + visibleCondition(1)
	args := []any{filter.UserID}

	if !filter.IncludeArchived {
		query += ` AND p.archived_at IS NULL AND p.status <> 'archived'`
	}
	query, args = appendProjectFilters(query, args, filter)

	var total int
	if err := r.pool.QueryRow(ctx, query, args...).Scan(&total); err != nil {
		return 0, fmt.Errorf("统计项目失败: %w", err)
	}
	return total, nil
}

// ListProjects 分页查询可见项目。
//
// 关键保证：
//   - 分页在 SQL 层完成（LIMIT/OFFSET），不把全量结果载入内存后切片；
//   - orderBy 来自 listquery 白名单，列名硬编码。
func (r *Repository) ListProjects(ctx context.Context, filter ListFilter, orderBy string, limit, offset int) ([]ProjectRecord, error) {
	query := `SELECT ` + projectColumns + `,` + projectDerivedColumns + `,` +
		projectViewerColumns + `,COALESCE(actor.status = 'active', false) FROM projects p` + projectViewerJoins +
		` WHERE ` + visibleCondition(2)
	args := []any{filter.Today, filter.UserID}

	if !filter.IncludeArchived {
		query += ` AND p.archived_at IS NULL AND p.status <> 'archived'`
	}
	query, args = appendProjectFilters(query, args, filter)

	args = append(args, limit, offset)
	query += fmt.Sprintf(" ORDER BY %s LIMIT $%d OFFSET $%d", orderBy, len(args)-1, len(args))

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("查询项目列表失败: %w", err)
	}
	defer rows.Close()

	var records []ProjectRecord
	for rows.Next() {
		record, err := scanProjectForUser(rows, filter.UserID)
		if err != nil {
			return nil, fmt.Errorf("读取项目行失败: %w", err)
		}
		records = append(records, record)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历项目列表失败: %w", err)
	}
	return records, nil
}

// lockForManagement loads permission facts after acquiring the project lock
// shared by the scheduler, task writers and attachment commits.
func (r *Repository) lockForManagement(ctx context.Context, tx apperr.Querier, id, actorID string, today, expected time.Time) (ProjectRecord, error) {
	var lockedID string
	if err := tx.QueryRow(ctx, `SELECT id FROM projects WHERE id = $1 FOR UPDATE`, id).Scan(&lockedID); err != nil {
		if apperr.IsNoRows(err) {
			return ProjectRecord{}, notFound()
		}
		return ProjectRecord{}, err
	}
	record, err := r.FindProjectForUser(apperr.WithTransactionReader(ctx, tx), id, actorID, today)
	if err != nil {
		return ProjectRecord{}, err
	}
	if !domain.CanManageProject(record.ToDomain(), actorOf(record, actorID), membershipOf(record)) {
		return ProjectRecord{}, domain.ErrPermissionDenied
	}
	if !record.UpdatedAt.Equal(expected) {
		return ProjectRecord{}, domain.ErrVersionConflict
	}
	return record, nil
}

func (r *Repository) UpdateProject(ctx context.Context, params ProjectUpdateParams) (ProjectRecord, error) {
	const query = `
		UPDATE projects
		   SET name = COALESCE($2, name),
		       status = $3::varchar,
		       archived_at = CASE WHEN $3::varchar = 'archived' THEN archived_at END,
		       visibility = COALESCE($4, visibility),
		       start_date = $5,
		       end_date = $6,
		       description = CASE WHEN $7 THEN $8 ELSE description END,
		       color = CASE WHEN $9 THEN $10 ELSE color END,
		       progress = COALESCE($11, progress),
		       precise_progress = COALESCE($11::numeric, precise_progress),
		       auto_start_blocked = $12,
		       updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond')
		 WHERE id = $1`

	var record ProjectRecord
	err := apperr.InTx(ctx, r.pool, func(ctx context.Context, tx apperr.Querier) error {
		current, err := r.lockForManagement(ctx, tx, params.ID, params.ActorID, params.Today, params.ExpectedUpdated)
		if err != nil {
			return err
		}
		archived := current.ToDomain().IsArchived()
		if archived && (params.Status == nil || *params.Status == domain.ProjectStatusArchived || params.Progress != nil ||
			params.Name != nil || params.DescriptionSet || params.Visibility != nil ||
			params.StartDate != nil || params.EndDateSet || params.ColorSet) {
			return domain.ArchivedError()
		}
		if current.Kind == domain.ProjectKindOpenEnded && params.Progress != nil {
			return domain.ErrValidation.WithField("progress", "无期限项目没有项目百分比")
		}
		if current.HasTasks && (params.Progress != nil || (params.Status != nil && !archived)) {
			if current.Kind == domain.ProjectKindOpenEnded {
				return domain.ErrValidation.WithField("status", "状态由一级任务汇总，不可手工修改")
			}
			return domain.ErrValidation.WithField("progress", "状态和进度由一级任务汇总，不可手工修改")
		}

		start, end := current.StartDate, current.EndDate
		if params.StartDate != nil {
			start = *params.StartDate
		}
		if params.EndDateSet {
			end = params.EndDate
		}
		if err := domain.ValidateProjectDateRange(current.Kind, start, end); err != nil {
			return err
		}

		status := current.Status
		if params.Status != nil {
			status = *params.Status
		} else if params.Progress != nil && (*params.Progress != 0 || current.Status != domain.ProjectStatusInProgress) {
			status = domain.ProgressStatus(*params.Progress)
		}
		blocked := current.AutoStartBlocked
		if !start.Equal(current.StartDate) || !derefTime(end).Equal(derefTime(current.EndDate)) {
			blocked = false
		}
		if params.Status != nil && !archived && status != domain.ProjectStatusArchived {
			blocked = status == domain.ProjectStatusNotStarted && !start.After(params.BusinessDay)
		}

		if _, err := tx.Exec(ctx, query, params.ID, params.Name, status, params.Visibility, start, end,
			params.DescriptionSet, params.Description, params.ColorSet, params.Color, params.Progress, blocked); err != nil {
			return apperr.Translate(err, constraintMap)
		}
		if current.HasTasks && archived {
			if _, err := tx.Exec(ctx, `SELECT refresh_project_rollup($1)`, params.ID); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `SET CONSTRAINTS project_completion IMMEDIATE`); err != nil {
			return err
		}
		record, err = r.FindProjectForUser(apperr.WithTransactionReader(ctx, tx), params.ID, params.ActorID, params.Today)
		if err != nil {
			return err
		}
		if err := params.Audit.Flush(ctx, tx); err != nil {
			return err
		}
		return params.ShareAudit.Flush(ctx, tx)
	})
	return record, err
}

// archiveLockedProject shares the same write and resulting reminder triggers
// between the manual endpoint and automatic maintenance.
func archiveLockedProject(ctx context.Context, tx apperr.Querier, id string, at time.Time, source string) error {
	_, err := tx.Exec(ctx, `UPDATE projects SET status = 'archived', archived_at = $2, archive_source = $3,
		updated_at = GREATEST(clock_timestamp(), updated_at + interval '1 microsecond') WHERE id = $1`, id, at, source)
	return apperr.Translate(err, constraintMap)
}

func (r *Repository) ArchiveProject(
	ctx context.Context, projectID, actorID string, today, expectedUpdated, archivedAt time.Time, audit *apperr.AuditWrite,
) (ProjectRecord, error) {
	var record ProjectRecord
	err := apperr.InTx(ctx, r.pool, func(ctx context.Context, tx apperr.Querier) error {
		current, err := r.lockForManagement(ctx, tx, projectID, actorID, today, expectedUpdated)
		if err != nil {
			return err
		}
		if current.ToDomain().IsArchived() {
			return domain.ErrConflict.WithField("project_id", "项目已归档")
		}
		if err := archiveLockedProject(ctx, tx, projectID, archivedAt, "manual"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SET CONSTRAINTS project_completion IMMEDIATE`); err != nil {
			return err
		}
		record, err = r.FindProjectForUser(apperr.WithTransactionReader(ctx, tx), projectID, actorID, today)
		if err != nil {
			return err
		}
		return audit.Flush(ctx, tx)
	})
	return record, err
}

// FindMember 查询指定项目成员。
func (r *Repository) FindMember(ctx context.Context, projectID, userID string) (MemberRecord, error) {
	const query = `
		SELECT pm.id, pm.project_id, pm.user_id, pm.role, pm.created_at,
		       u.username, u.display_name, u.email, u.avatar_updated_at
		  FROM project_members pm
		  JOIN users u ON u.id = pm.user_id
		 WHERE pm.project_id = $1 AND pm.user_id = $2`

	var member MemberRecord
	err := r.pool.QueryRow(ctx, query, projectID, userID).Scan(
		&member.ID, &member.ProjectID, &member.UserID, &member.Role, &member.CreatedAt,
		&member.Username, &member.DisplayName, &member.Email, &member.AvatarUpdatedAt,
	)
	if err != nil {
		if apperr.IsNoRows(err) {
			return MemberRecord{}, domain.ErrResourceNotFound.
				WithField("user_id", "该用户不是项目成员")
		}
		return MemberRecord{}, fmt.Errorf("查询项目成员失败: %w", err)
	}
	return member, nil
}

// CountMembers 统计项目成员数量。
func (r *Repository) CountMembers(ctx context.Context, filter MemberFilter) (int, error) {
	query := `SELECT count(*) FROM project_members pm WHERE pm.project_id = $1`
	args := []any{filter.ProjectID}

	if filter.Role != nil {
		args = append(args, *filter.Role)
		query += fmt.Sprintf(" AND pm.role = $%d", len(args))
	}

	var total int
	if err := r.pool.QueryRow(ctx, query, args...).Scan(&total); err != nil {
		return 0, fmt.Errorf("统计项目成员失败: %w", err)
	}
	return total, nil
}

// CountOwners 统计项目的持有者数量。
//
// 用途：判断"移除/降级"是否会破坏"至少一个持有者"。
func (r *Repository) CountOwners(ctx context.Context, projectID string) (int, error) {
	const query = `SELECT count(*) FROM project_members WHERE project_id = $1 AND role = 'owner'`

	var total int
	if err := r.pool.QueryRow(ctx, query, projectID).Scan(&total); err != nil {
		return 0, fmt.Errorf("统计项目持有者失败: %w", err)
	}
	return total, nil
}

// ListMembers 分页查询项目成员。
func (r *Repository) ListMembers(ctx context.Context, filter MemberFilter, orderBy string, limit, offset int) ([]MemberRecord, error) {
	query := `
		SELECT pm.id, pm.project_id, pm.user_id, pm.role, pm.created_at,
		       u.username, u.display_name, u.email, u.avatar_updated_at
		  FROM project_members pm
		  JOIN users u ON u.id = pm.user_id
		 WHERE pm.project_id = $1`
	args := []any{filter.ProjectID}

	if filter.Role != nil {
		args = append(args, *filter.Role)
		query += fmt.Sprintf(" AND pm.role = $%d", len(args))
	}

	args = append(args, limit, offset)
	query += fmt.Sprintf(" ORDER BY %s LIMIT $%d OFFSET $%d", orderBy, len(args)-1, len(args))

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, fmt.Errorf("查询项目成员列表失败: %w", err)
	}
	defer rows.Close()

	var records []MemberRecord
	for rows.Next() {
		var member MemberRecord
		if err := rows.Scan(
			&member.ID, &member.ProjectID, &member.UserID, &member.Role, &member.CreatedAt,
			&member.Username, &member.DisplayName, &member.Email, &member.AvatarUpdatedAt,
		); err != nil {
			return nil, fmt.Errorf("读取项目成员行失败: %w", err)
		}
		records = append(records, member)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("遍历项目成员列表失败: %w", err)
	}
	return records, nil
}

// AddMember 添加项目成员。
//
// 成员可以来自项目归属组以外的其他工作组（需求文档 5.3）；
// 数据库层对此没有组归属复合外键，只有一个指向 users 的外键。
func (r *Repository) AddMember(
	ctx context.Context, id, projectID, userID, role string, audit *apperr.AuditWrite,
) (MemberRecord, error) {
	const query = `
		INSERT INTO project_members (id, project_id, user_id, role)
		VALUES ($1, $2, $3, $4)
		RETURNING id, project_id, user_id, role, created_at`

	var member MemberRecord
	err := apperr.InTx(ctx, r.pool, func(ctx context.Context, tx apperr.Querier) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM projects WHERE id=$1 FOR UPDATE`, projectID); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, query, id, projectID, userID, role).Scan(
			&member.ID, &member.ProjectID, &member.UserID, &member.Role, &member.CreatedAt,
		); err != nil {
			return apperr.Translate(err, constraintMap)
		}
		return audit.Flush(ctx, tx)
	})
	if err != nil {
		return MemberRecord{}, err
	}
	return member, nil
}

// TransferOwnership 把项目持有者身份转移给目标成员。
//
// 必须在**同一个事务**内完成"先降现任、再升目标"：
//
//   - 部分唯一索引 `project_single_owner` 在**语句边界**检查，因此顺序不能反——
//     先升目标会立刻撞上"第二个 owner"，先降现任则中间态是"没有 owner"，
//     这个中间态绝不能提交（否则项目会处于无人可管理的状态）。
//   - 降级条件带 `user_id <> $2`：目标本身就是现任持有者时不该自我降级
//     （服务层在此之前已用 domain 规则拒绝这种情况，这里只是让 SQL 自身也成立）。
//
// 两条语句合起来保证不变式"任何时刻至多一个 owner"，事务保证"至少一个"。
func (r *Repository) TransferOwnership(
	ctx context.Context, projectID, targetUserID string, audit *apperr.AuditWrite,
) (MemberRecord, error) {
	var updated MemberRecord

	err := apperr.InTx(ctx, r.pool, func(ctx context.Context, tx apperr.Querier) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM projects WHERE id=$1 FOR UPDATE`, projectID); err != nil {
			return err
		}
		const demote = `
			UPDATE project_members
			   SET role = 'member', updated_at = now()
			 WHERE project_id = $1 AND role = 'owner' AND user_id <> $2`

		if _, err := tx.Exec(ctx, demote, projectID, targetUserID); err != nil {
			return apperr.Translate(err, constraintMap)
		}

		const promote = `
			UPDATE project_members
			   SET role = 'owner', updated_at = now()
			 WHERE project_id = $1 AND user_id = $2
			RETURNING id, project_id, user_id, role, created_at`

		member, err := scanMember(tx.QueryRow(ctx, promote, projectID, targetUserID))
		if err != nil {
			if apperr.IsNoRows(err) {
				return domain.ErrResourceNotFound.
					WithField("user_id", "该用户不是项目成员")
			}
			return apperr.Translate(err, constraintMap)
		}
		updated = member
		return audit.Flush(ctx, tx)
	})
	if err != nil {
		return MemberRecord{}, err
	}
	return updated, nil
}

// scanMember 读取一行项目成员。
func scanMember(row pgx.Row) (MemberRecord, error) {
	var member MemberRecord
	err := row.Scan(&member.ID, &member.ProjectID, &member.UserID, &member.Role, &member.CreatedAt)
	if err != nil {
		return MemberRecord{}, err
	}
	return member, nil
}

// UpdateMemberRole 修改项目成员角色并回读。
func (r *Repository) UpdateMemberRole(
	ctx context.Context, projectID, userID, role string, audit *apperr.AuditWrite,
) (MemberRecord, error) {
	const query = `
		UPDATE project_members
		   SET role = $3, updated_at = now()
		 WHERE project_id = $1 AND user_id = $2
		RETURNING id, project_id, user_id, role, created_at`

	var member MemberRecord
	err := apperr.InTx(ctx, r.pool, func(ctx context.Context, tx apperr.Querier) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM projects WHERE id=$1 FOR UPDATE`, projectID); err != nil {
			return err
		}
		if err := tx.QueryRow(ctx, query, projectID, userID, role).Scan(
			&member.ID, &member.ProjectID, &member.UserID, &member.Role, &member.CreatedAt,
		); err != nil {
			return apperr.Translate(err, constraintMap)
		}
		return audit.Flush(ctx, tx)
	})
	if err != nil {
		if apperr.IsNoRows(err) {
			return MemberRecord{}, domain.ErrResourceNotFound.
				WithField("user_id", "该用户不是项目成员")
		}
		return MemberRecord{}, err
	}
	return member, nil
}

// RemoveMember 物理删除项目成员关系。
//
// 与工作组不同：项目成员关系没有 status 列，"移除"就是删除该行。
// 删除唯一持有者被 domain.ValidateProjectMemberChange 阻止（应用层），
// 这里不做判断以保持仓储只负责持久化。
func (r *Repository) RemoveMember(
	ctx context.Context, projectID, userID string, audit *apperr.AuditWrite,
) error {
	const query = `DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`

	return apperr.InTx(ctx, r.pool, func(ctx context.Context, tx apperr.Querier) error {
		if _, err := tx.Exec(ctx, `SELECT id FROM projects WHERE id=$1 FOR UPDATE`, projectID); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, query, projectID, userID)
		if err != nil {
			return apperr.Translate(err, constraintMap)
		}
		if tag.RowsAffected() == 0 {
			return domain.ErrResourceNotFound.WithField("user_id", "该用户不是项目成员")
		}
		return audit.Flush(ctx, tx)
	})
}

// FindUser 查询用户的最小信息。
func (r *Repository) FindUser(ctx context.Context, userID string) (UserRecord, error) {
	const query = `SELECT id, status FROM users WHERE id = $1`

	var record UserRecord
	if err := r.pool.QueryRow(ctx, query, userID).Scan(&record.ID, &record.Status); err != nil {
		if apperr.IsNoRows(err) {
			return UserRecord{}, domain.New(domain.CodeUserNotFound, "User not found")
		}
		return UserRecord{}, fmt.Errorf("查询用户失败: %w", err)
	}
	return record, nil
}

// FindGroupForUser 查询工作组与当前用户的组员关系，用于创建项目时的归属校验。
//
// 需求文档 5.3：创建项目时必须选择一个归属组，且创建者应是该组的活跃成员。
func (r *Repository) FindGroupForUser(ctx context.Context, groupID, userID string) (GroupRecord, error) {
	const query = `
		SELECT g.id, g.status, g.owner_id, gm.role, gm.status
		  FROM groups g
		  LEFT JOIN group_members gm ON gm.group_id = g.id AND gm.user_id = $2
		 WHERE g.id = $1`

	var record GroupRecord
	var role, status *string
	err := r.pool.QueryRow(ctx, query, groupID, userID).Scan(
		&record.ID, &record.Status, &record.OwnerID, &role, &status,
	)
	if err != nil {
		if apperr.IsNoRows(err) {
			return GroupRecord{}, domain.New(domain.CodeGroupNotFound, "Group not found")
		}
		return GroupRecord{}, fmt.Errorf("查询工作组失败: %w", err)
	}
	if role != nil && status != nil {
		record.Membership = &GroupMemberRecord{
			GroupID: record.ID, UserID: userID, Role: *role, Status: *status,
		}
	}
	return record, nil
}

// GroupRecord 是 groups 表在权限判定中所需的最小投影。
type GroupRecord struct {
	ID         string
	Status     string
	OwnerID    string
	Membership *GroupMemberRecord
}

// ToDomain 转换为领域实体。
func (r GroupRecord) ToDomain() domain.Group {
	return domain.Group{ID: r.ID, Status: r.Status, OwnerID: r.OwnerID}
}

// UserRecord 是 users 表的最小投影。
type UserRecord struct {
	ID     string
	Status string
}

// IsActive 报告用户是否可用。
func (u UserRecord) IsActive() bool { return u.Status == domain.UserStatusActive }

// appendProjectFilters 追加项目列表的筛选条件。
//
// 每个筛选条件都用独立 EXISTS 子查询，绝不共用同一个 JOIN：
// 共用 JOIN 会让多个条件落在同一行上，产生"单条件有结果、组合条件恒为空"的缺陷
// （早期实现的实测缺陷，见 backend/docs/B01 5.3）。
func appendProjectFilters(query string, args []any, filter ListFilter) (string, []any) {
	if filter.GroupID != nil {
		args = append(args, *filter.GroupID)
		query += fmt.Sprintf(" AND p.group_id = $%d", len(args))
	}
	if len(filter.Kinds) > 0 {
		args = append(args, filter.Kinds)
		query += fmt.Sprintf(` AND p.kind = ANY($%d::text[])`, len(args))
	}
	if len(filter.Statuses) > 0 {
		args = append(args, filter.Statuses)
		query += fmt.Sprintf(` AND p.status = ANY($%d::text[])`, len(args))
	}
	if filter.OwnerID != nil {
		args = append(args, *filter.OwnerID)
		query += " AND " + ownerCondition(len(args))
	}
	if filter.Name != nil {
		args = append(args, "%"+escapeLike(*filter.Name)+"%")
		query += fmt.Sprintf(" AND p.name ILIKE $%d", len(args))
	}
	return query, args
}

// escapeLike 转义 LIKE 模式中的通配符，使名称搜索按字面量匹配。
//
// 未转义时用户输入 "%" 会匹配全部记录，既不符合预期也构成一次轻量的信息放大。
// 反斜杠必须先转义，否则会把后面刚插入的转义符再转义一遍。
func escapeLike(value string) string {
	value = strings.ReplaceAll(value, `\`, `\\`)
	value = strings.ReplaceAll(value, "%", `\%`)
	value = strings.ReplaceAll(value, "_", `\_`)
	return value
}

// constraintMap 把本模块涉及的数据库约束名映射为领域错误。
var constraintMap = map[string]apperr.ConstraintError{
	"project_member_identity": {
		Code: domain.CodeDuplicateMember, Message: "该成员已存在",
		Field: "user_id", Detail: "该用户已是项目成员",
	},
	"project_single_owner": {
		Code: domain.CodeConflict, Message: "项目只能有一个持有者",
		Field: "role", Detail: "项目只能有一个持有者",
	},
	"ck_projects_project_status": {
		Code: domain.CodeValidationError, Message: "status 取值非法",
		Field: "status", Detail: "项目状态取值非法",
	},
	"ck_projects_project_visibility": {
		Code: domain.CodeValidationError, Message: "visibility 取值非法",
		Field: "visibility", Detail: "共享级别取值非法",
	},
	"ck_projects_project_date_range": {
		Code: domain.CodeInvalidDateRange, Message: "结束日期不得早于开始日期",
		Field: "end_date", Detail: "结束日期不得早于开始日期",
	},
	"fk_projects_group_id_groups": {
		Code: domain.CodeGroupNotFound, Message: "Group not found",
		Field: "group_id", Detail: "归属工作组不存在",
	},
	"fk_projects_created_by_users": {
		Code: domain.CodeUserNotFound, Message: "User not found",
		Field: "created_by", Detail: "创建者用户不存在",
	},
	"fk_project_members_user_id_users": {
		Code: domain.CodeUserNotFound, Message: "User not found",
		Field: "user_id", Detail: "目标用户不存在",
	},
}

// notFound 返回统一的"项目不存在或不可见"错误。
func notFound() error { return domain.New(domain.CodeProjectNotFound, "Project not found") }

func derefString(value *string) string {
	if value == nil {
		return ""
	}
	return *value
}

func derefTime(value *time.Time) time.Time {
	if value == nil {
		return time.Time{}
	}
	return *value
}
