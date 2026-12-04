package testsupport

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/myonku/project-builder/internal/app/attachments"
	"github.com/myonku/project-builder/internal/app/planviews"
	"github.com/myonku/project-builder/internal/app/projects"
	"github.com/myonku/project-builder/internal/database"
	"github.com/myonku/project-builder/internal/domain"
	"github.com/myonku/project-builder/internal/platform/storage"
)

func lifecycleProject(t *testing.T, actor Authenticated, group, name, kind, start string, end any) map[string]any {
	t.Helper()
	body := map[string]any{
		"group_id": group, "name": name, "start_date": start, "end_date": end, "visibility": "group_editable",
	}
	if kind != "" {
		body["kind"] = kind
	}
	return actor.Client.Post(URL("/projects"), body).RequireStatus(t, 201).Data(t)
}

func projectDetail(t *testing.T, actor Authenticated, id string) map[string]any {
	t.Helper()
	return actor.Client.Get(URL("/projects/"+id)).RequireStatus(t, 200).Data(t)
}

func patchLifecycleProject(t *testing.T, actor Authenticated, id string, patch map[string]any) map[string]any {
	t.Helper()
	patch["expected_updated_at"] = Str(projectDetail(t, actor, id), "updated_at")
	return actor.Client.Patch(URL("/projects/"+id), patch).RequireStatus(t, 200).Data(t)
}

func patchLifecycleTask(t *testing.T, actor Authenticated, id string, patch map[string]any) {
	t.Helper()
	url := URL("/tasks/" + id)
	patch["expected_updated_at"] = actor.Client.Get(url).RequireStatus(t, 200).Data(t)["updated_at"]
	actor.Client.Patch(url, patch).RequireStatus(t, 200)
}

func lifecycleRunner(h *Harness, start, archive bool) *projects.Lifecycle {
	return projects.NewLifecycle(projects.NewRepository(h.Pool), h.Clock, h.Logger, projects.LifecycleOptions{
		AutoStart: start, AutoArchive: archive, BatchSize: 1, Interval: time.Minute,
	})
}

func tickLifecycle(t *testing.T, runner *projects.Lifecycle) {
	t.Helper()
	if err := runner.RunOnce(context.Background()); err != nil {
		t.Fatal(err)
	}
}

func refreshLifecycleSession(t *testing.T, h *Harness, actor Authenticated) Authenticated {
	t.Helper()
	response := h.Client(t).Post(URL("/auth/login"), map[string]any{
		"identifier": actor.Username, "password": SharedPassword,
	}).RequireStatus(t, 200)
	for _, cookie := range response.Recorder.Result().Cookies() {
		if cookie.Name == h.Config.Security.SessionCookieName {
			actor.CookieValue = cookie.Value
			actor.Client = h.Client(t).WithCookie(cookie.Name, cookie.Value)
			return actor
		}
	}
	t.Fatal("missing session cookie")
	return actor
}

func TestProjectLifecycleBusinessDayAndManualOverride(t *testing.T) {
	h := NewHarness(t)
	ctx := context.Background()
	owner := h.RegisterAndLogin(t, "lifecycle_owner")
	guest := h.RegisterAndLoginWithTimezone(t, "lifecycle_guest", "Asia/Shanghai")
	group := h.CreateGroup(t, owner, "业务时区")
	h.AddGroupMember(t, owner, group, guest.UserID)
	boundary := time.Date(2026, 10, 10, 16, 0, 0, 0, time.UTC)
	h.Clock.Set(boundary.Add(-time.Second))
	project := lifecycleProject(t, owner, group, "到日开始", "", "2026-10-11", "2026-10-12")
	id := Str(project, "id")
	due := Str(lifecycleProject(t, owner, group, "项目逾期", "", "2026-10-01", "2026-10-10"), "id")
	tasks := Str(lifecycleProject(t, owner, group, "任务逾期", "", "2026-10-01", "2026-10-10"), "id")
	task := h.CreateTask(t, owner, tasks, "已共享任务", "2026-10-01", "2026-10-10")
	shareTask(t, h, owner, task)
	runner := lifecycleRunner(h, true, false)
	tickLifecycle(t, runner)
	if current := projectDetail(t, owner, id); Str(current, "status") != "not_started" || current["updated_at"] != project["updated_at"] {
		t.Fatal("future project was started", current)
	}
	if projectDetail(t, owner, due)["is_overdue"] != false {
		t.Fatal("end date must still be on time")
	}

	h.Clock.Set(boundary)
	tickLifecycle(t, runner)
	started := projectDetail(t, owner, id)
	if Str(started, "status") != "in_progress" || Int(started, "progress") != 0 || started["updated_at"] == project["updated_at"] {
		t.Fatal("incorrect automatic start", started)
	}
	owner.Client.Patch(URL("/projects/"+id), map[string]any{"name": "旧版本", "expected_updated_at": project["updated_at"]}).RequireStatus(t, 409)
	for _, actor := range []Authenticated{owner, guest} {
		if projectDetail(t, actor, due)["is_overdue"] != true || projectDetail(t, actor, tasks)["is_overdue"] != false {
			t.Fatal("project overdue must use structure and business date", actor.Username)
		}
	}
	if Int(projectDetail(t, owner, tasks), "overdue_task_count") != 0 || Int(projectDetail(t, guest, tasks), "overdue_task_count") != 1 {
		t.Fatal("task overdue did not retain the requesting user's day")
	}

	if status := Str(patchLifecycleProject(t, owner, id, map[string]any{"progress": 0}), "status"); status != "in_progress" {
		t.Fatal("saving 0% lost the started state", status)
	}
	patchLifecycleProject(t, owner, id, map[string]any{"status": "not_started"})
	patchLifecycleProject(t, owner, id, map[string]any{"start_date": "2026-10-11", "name": "同日保存"})
	tickLifecycle(t, runner)
	if status := Str(projectDetail(t, owner, id), "status"); status != "not_started" {
		t.Fatal("manual override was lost", status)
	}
	patchLifecycleProject(t, owner, id, map[string]any{"start_date": "2026-10-12"})
	tickLifecycle(t, runner)
	if status := Str(projectDetail(t, owner, id), "status"); status != "not_started" {
		t.Fatal("rescheduling to the future started the project", status)
	}
	h.Clock.Advance(24 * time.Hour)
	owner = refreshLifecycleSession(t, h, owner)
	if _, err := h.Pool.Exec(ctx, `CREATE FUNCTION p07_fail_operation() RETURNS trigger LANGUAGE plpgsql AS $$
	BEGIN RAISE EXCEPTION 'test event write failure'; END $$;
	CREATE TRIGGER p07_fail_operation BEFORE INSERT ON project_system_operations FOR EACH ROW EXECUTE FUNCTION p07_fail_operation()`); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_, _ = h.Pool.Exec(ctx, `DROP TRIGGER IF EXISTS p07_fail_operation ON project_system_operations; DROP FUNCTION IF EXISTS p07_fail_operation()`)
	})
	if err := runner.RunOnce(ctx); err == nil || Str(projectDetail(t, owner, id), "status") != "not_started" {
		t.Fatal("failed event must roll back the transition", err)
	}
	if _, err := h.Pool.Exec(ctx, `DROP TRIGGER p07_fail_operation ON project_system_operations; DROP FUNCTION p07_fail_operation()`); err != nil {
		t.Fatal(err)
	}
	tickLifecycle(t, runner)
	var starts int
	if err := h.Pool.QueryRow(ctx, `SELECT count(*) FROM project_system_operations WHERE project_id=$1 AND operation='auto_start'`, id).Scan(&starts); err != nil || starts != 2 {
		t.Fatal("rescheduled project did not transition exactly once", starts, err)
	}
}

func TestOpenEndedProjectCompletionArchiveAndRestore(t *testing.T) {
	h := NewHarness(t)
	ctx := context.Background()
	owner := h.RegisterAndLogin(t, "open_ended_owner")
	guest := h.RegisterAndLogin(t, "open_ended_guest")
	group := h.CreateGroup(t, owner, "持续运行")
	h.AddGroupMember(t, owner, group, guest.UserID)
	id := Str(lifecycleProject(t, owner, group, "持续项目", "open_ended", "2026-10-11", nil), "id")
	scheduled := Str(lifecycleProject(t, owner, group, "有截止日期", "", "2026-10-11", "2026-10-21"), "id")
	empty := Str(lifecycleProject(t, owner, group, "空的持续项目", "open_ended", "2026-10-11", nil), "id")
	owner.Client.Post(URL("/projects"), map[string]any{
		"group_id": group, "name": "非法结束日", "start_date": "2026-10-11", "end_date": "2026-10-12", "kind": "open_ended",
	}).RequireStatus(t, 422)
	if _, err := h.Pool.Exec(ctx, `UPDATE projects SET end_date='2026-10-12' WHERE id=$1`, id); err == nil {
		t.Fatal("database accepted a deadline for an open-ended project")
	}
	closedCreation := projects.NewService(projects.Options{
		Store: projects.NewRepository(h.Pool), DisableOpenEndedCreation: true,
	})
	if _, err := closedCreation.Create(ctx, projects.CreateInput{
		Kind: "open_ended", StartDate: h.Clock.Now(),
	}); err == nil {
		t.Fatal("disabled open-ended creation succeeded")
	}

	task := h.CreateTask(t, owner, id, "第一批任务", "2026-10-01", "2026-10-15")
	shareTask(t, h, owner, task)
	tickLifecycle(t, lifecycleRunner(h, true, true))
	for projectID, expected := range map[string]string{id: "not_started", empty: "in_progress"} {
		project := projectDetail(t, guest, projectID)
		if Str(project, "status") != expected || project["progress"] != nil || project["end_date"] != nil || project["is_overdue"] != false {
			t.Fatal("incorrect open-ended projection", project)
		}
	}
	patchLifecycleProject(t, owner, empty, map[string]any{"status": "paused"})
	list := owner.Client.Post(URL("/projects/query"), map[string]any{"sort": "-end_date"}).RequireStatus(t, 200).ListData(t)
	if Str(list[0], "id") != scheduled || list[0]["owner"].(map[string]any)["user_id"] != owner.UserID {
		t.Fatal("missing owner or null dates were not sorted last", list)
	}
	h.AddProjectMember(t, owner, scheduled, guest.UserID)
	owner.Client.Patch(URL("/projects/"+scheduled+"/members/"+guest.UserID), map[string]any{"role": "owner"}).RequireStatus(t, 200)
	transferred := projectDetail(t, owner, scheduled)
	if transferred["membership_role"] != "member" || transferred["owner"].(map[string]any)["user_id"] != guest.UserID {
		t.Fatal("viewer role and transferred owner must remain independent", transferred)
	}
	transferredPlan := owner.Client.Get(URL("/plan-views/personal?project_id="+scheduled)).RequireStatus(t, 200).Data(t)
	planProject := transferredPlan["projects"].([]any)[0].(map[string]any)
	if planProject["my_role"] != "member" || planProject["owner_id"] != guest.UserID ||
		planProject["owner"].(map[string]any)["user_id"] != guest.UserID {
		t.Fatal("plan owner disagrees with the project owner", planProject)
	}
	patchLifecycleTask(t, owner, task, map[string]any{"progress": 40})
	if status := Str(projectDetail(t, owner, id), "status"); status != "in_progress" {
		t.Fatal("task progress did not start the project", status)
	}
	patchLifecycleTask(t, owner, task, map[string]any{"status": "cancelled"})
	if status := Str(projectDetail(t, owner, id), "status"); status != "cancelled" {
		t.Fatal("all-cancelled task tree did not cancel the project", status)
	}
	patchLifecycleTask(t, owner, task, map[string]any{"progress": 100})
	finished := projectDetail(t, owner, id)
	if finished["status"] != "completed" || finished["completed_at"] != domain.FormatTimestamp(h.Clock.Now()) ||
		finished["can_create_task"] != true || finished["progress"] != nil {
		t.Fatal("task completion did not update the project", finished)
	}
	if finished["auto_archive_due_at"] != domain.FormatTimestamp(h.Clock.Now().Add(domain.ProjectArchiveGrace)) {
		t.Fatal("incorrect grace interval", finished)
	}
	copied := owner.Client.Post(URL("/tasks/"+task+"/copy"), map[string]any{}).RequireStatus(t, 201).Data(t)
	if current := projectDetail(t, owner, id); current["completed_at"] != finished["completed_at"] {
		t.Fatal("copying a completed task changed the completion time", current)
	}
	second := h.CreateTask(t, owner, id, "第二批任务", "2026-10-12", "2026-10-20")
	if current := projectDetail(t, owner, id); current["status"] != "in_progress" || current["completed_at"] != nil {
		t.Fatal("new work during the grace period did not clear completion", current)
	}
	plan := owner.Client.Get(URL("/plan-views/personal")).RequireStatus(t, 200).Data(t)
	if Int(plan["summary"].(map[string]any), "progress_project_count") != 1 {
		t.Fatal("overall progress included open-ended projects", plan["summary"])
	}
	gantt := guest.Client.Get(URL("/plan-views/projects/"+id+"/gantt")).RequireStatus(t, 200).Data(t)
	if Int(gantt["project"].(map[string]any), "open_task_count") != 0 {
		t.Fatal("hidden task leaked via open count", gantt["project"])
	}

	version := projectDetail(t, guest, id)["updated_at"]
	guest.Client.Patch(URL("/projects/"+id), map[string]any{"status": "completed", "expected_updated_at": version}).RequireStatus(t, 403)
	owner.Client.Patch(URL("/projects/"+id), map[string]any{"status": "paused", "expected_updated_at": version}).RequireStatus(t, 422)
	owner.Client.Patch(URL("/projects/"+id), map[string]any{"progress": 100, "expected_updated_at": version}).RequireStatus(t, 422)
	patchLifecycleTask(t, owner, second, map[string]any{"progress": 100})
	finished = projectDetail(t, owner, id)

	h.Clock.Advance(4 * 24 * time.Hour)
	owner = refreshLifecycleSession(t, h, owner)
	patchLifecycleTask(t, owner, task, map[string]any{"name": "宽限期仍可维护"})
	if current := patchLifecycleProject(t, owner, id, map[string]any{"name": "资料编辑不重启计时"}); current["completed_at"] != finished["completed_at"] {
		t.Fatal("ordinary project or task update changed completion time", current)
	}
	patchLifecycleTask(t, owner, Str(copied, "id"), map[string]any{"progress": 50})
	if current := projectDetail(t, owner, id); current["status"] != "in_progress" || current["completed_at"] != nil {
		t.Fatal("reopen must clear the completion", current)
	}
	patchLifecycleTask(t, owner, Str(copied, "id"), map[string]any{"progress": 100})
	finished = projectDetail(t, owner, id)
	if finished["completed_at"] != domain.FormatTimestamp(h.Clock.Now()) {
		t.Fatal("new completion cycle did not restart the timer", finished)
	}
	h.Clock.Advance(domain.ProjectArchiveGrace - time.Microsecond)
	owner = refreshLifecycleSession(t, h, owner)
	guest = refreshLifecycleSession(t, h, guest)
	tickLifecycle(t, lifecycleRunner(h, true, true))
	if Str(projectDetail(t, owner, id), "status") != "completed" {
		t.Fatal("archived before 168 hours")
	}
	h.Clock.Advance(time.Microsecond)
	tickLifecycle(t, lifecycleRunner(h, true, false))
	if Str(projectDetail(t, owner, id), "status") != "completed" {
		t.Fatal("disabled job changed project")
	}
	var workers sync.WaitGroup
	results := make(chan error, 2)
	for i := 0; i < 2; i++ {
		workers.Go(func() { results <- lifecycleRunner(h, true, true).RunOnce(ctx) })
	}
	workers.Wait()
	close(results)
	for err := range results {
		if err != nil {
			t.Fatal(err)
		}
	}
	archived := projectDetail(t, owner, id)
	if archived["status"] != "archived" || archived["archive_source"] != "automatic" ||
		archived["pre_archive_status"] != "completed" || archived["can_upload_attachment"] != false {
		t.Fatal("automatic archive metadata or permissions are inconsistent", archived)
	}
	var count int
	var completedAt time.Time
	if err := h.Pool.QueryRow(ctx, `SELECT count(*), max(completed_at) FROM project_system_operations
		WHERE project_id=$1 AND operation='auto_archive'`, id).Scan(&count, &completedAt); err != nil ||
		count != 1 || domain.FormatTimestamp(completedAt) != finished["completed_at"] {
		t.Fatal("archive event must record exactly one completed cycle", count, completedAt, err)
	}
	uploadAttachment(t, owner.Client, "/projects/"+id+"/attachments", "archived.txt", "text/plain", []byte("test")).RequireStatus(t, 403)
	uploadAttachment(t, owner.Client, "/tasks/"+task+"/attachments", "archived.txt", "text/plain", []byte("test")).RequireStatus(t, 403)
	guest.Client.Patch(URL("/projects/"+id), map[string]any{"status": "completed", "expected_updated_at": archived["updated_at"]}).RequireStatus(t, 403)
	restored := patchLifecycleProject(t, owner, id, map[string]any{"status": "not_started"})
	if restored["auto_archive_exempt_at"] == nil || restored["archive_source"] != nil || restored["status"] != "completed" {
		t.Fatal("restore did not preserve the project lifecycle", restored)
	}
	h.Clock.Advance(2 * domain.ProjectArchiveGrace)
	owner = refreshLifecycleSession(t, h, owner)
	tickLifecycle(t, lifecycleRunner(h, true, true))
	if current := projectDetail(t, owner, id); current["status"] != "completed" || current["auto_archive_due_at"] != nil ||
		current["can_upload_attachment"] != true {
		t.Fatal("restored project was archived again or remained read-only", current)
	}
}

func TestOpenEndedProjectRollupMigration(t *testing.T) {
	h := NewHarness(t)
	owner := h.RegisterAndLogin(t, "open_ended_upgrade")
	group := h.CreateGroup(t, owner, "旧无期限项目")
	migrator, err := database.OpenMigrator(DatabaseDSN(), h.Logger)
	if err != nil {
		t.Fatal(err)
	}
	defer migrator.Close()
	t.Cleanup(func() {
		fallback, err := database.OpenMigrator(DatabaseDSN(), h.Logger)
		if err == nil {
			defer fallback.Close()
			_ = migrateToVersion(fallback, 15)
		}
	})
	if err := migrateToVersion(migrator, 14); err != nil {
		t.Fatal(err)
	}
	id := Str(lifecycleProject(t, owner, group, "等待重算", "open_ended", "2026-10-01", nil), "id")
	task := h.CreateTask(t, owner, id, "旧版已完成任务", "2026-10-01", "2026-10-20")
	patchLifecycleTask(t, owner, task, map[string]any{"progress": 100})
	if legacy := projectDetail(t, owner, id); legacy["status"] != "not_started" || legacy["completed_at"] != nil {
		t.Fatal("version 14 did not retain manual status", legacy)
	}
	archivedID := Str(lifecycleProject(t, owner, group, "旧版已归档", "open_ended", "2026-10-01", nil), "id")
	h.CreateTask(t, owner, archivedID, "旧版归档任务", "2026-10-01", "2026-10-21")
	archived := owner.Client.Post(URL("/projects/"+archivedID+"/archive"), map[string]any{
		"expected_updated_at": projectDetail(t, owner, archivedID)["updated_at"],
	}).RequireStatus(t, 200).Data(t)
	if err := migrateToVersion(migrator, 15); err != nil {
		t.Fatal(err)
	}
	upgraded := projectDetail(t, owner, id)
	if upgraded["status"] != "completed" || upgraded["completed_at"] == nil || upgraded["progress"] != nil {
		t.Fatal("migration did not reconcile the existing task tree", upgraded)
	}
	if frozen := projectDetail(t, owner, archivedID); frozen["archived_at"] != archived["archived_at"] || frozen["updated_at"] != archived["updated_at"] {
		t.Fatal("migration changed an archived project", frozen)
	}
	if err := migrateToVersion(migrator, 14); err != nil {
		t.Fatal(err)
	}
	patchLifecycleTask(t, owner, task, map[string]any{"progress": 30})
	if rolledBack := projectDetail(t, owner, id); rolledBack["status"] != "completed" || rolledBack["completed_at"] != upgraded["completed_at"] {
		t.Fatal("rollback did not restore the prior task-write rule", rolledBack)
	}
	if err := migrateToVersion(migrator, 15); err != nil {
		t.Fatal(err)
	}
	if reapplied := projectDetail(t, owner, id); reapplied["status"] != "in_progress" || reapplied["completed_at"] != nil {
		t.Fatal("reapplying the migration did not clear the obsolete completion", reapplied)
	}
}

func TestProjectLifecycleUpgradeAndFinalCompletion(t *testing.T) {
	h := NewHarness(t)
	ctx := context.Background()
	owner := h.RegisterAndLogin(t, "lifecycle_legacy")
	group := h.CreateGroup(t, owner, "历史项目")
	migrator, err := database.OpenMigrator(DatabaseDSN(), h.Logger)
	if err != nil {
		t.Fatal(err)
	}
	defer migrator.Close()
	if err := migrateToVersion(migrator, 13); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		fallback, err := database.OpenMigrator(DatabaseDSN(), h.Logger)
		if err == nil {
			defer fallback.Close()
			_ = migrateToVersion(fallback, 15)
		}
	})
	var legacy string
	if err := h.Pool.QueryRow(ctx, `INSERT INTO projects(id, name, created_by, group_id, status, progress, precise_progress, start_date, end_date)
		VALUES(gen_random_uuid(), '旧完成', $1, $2, 'completed', 75, 75, '2026-10-01', '2026-10-10') RETURNING id`,
		owner.UserID, group).Scan(&legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := h.Pool.Exec(ctx, `INSERT INTO project_members(id,project_id,user_id,role) VALUES(gen_random_uuid(),$1,$2,'owner')`, legacy, owner.UserID); err != nil {
		t.Fatal(err)
	}
	if err := migrateToVersion(migrator, 15); err != nil {
		t.Fatal(err)
	}
	preserved := projectDetail(t, owner, legacy)
	if preserved["kind"] != "scheduled" || preserved["status"] != "completed" || Int(preserved, "progress") != 75 || preserved["completed_at"] != nil {
		t.Fatal("migration replaced legacy facts", preserved)
	}
	patchLifecycleProject(t, owner, legacy, map[string]any{"name": "旧记录仍未知完成时间"})
	if projectDetail(t, owner, legacy)["completed_at"] != nil {
		t.Fatal("ordinary editing invented a completion time")
	}
	patchLifecycleProject(t, owner, legacy, map[string]any{"status": "in_progress"})
	finished := patchLifecycleProject(t, owner, legacy, map[string]any{"progress": 100})
	if finished["completed_at"] == nil {
		t.Fatal("progress completion did not start the timer", finished)
	}
	h.Clock.Advance(time.Hour)
	tx, err := h.Pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx, `UPDATE projects SET status='in_progress' WHERE id=$1`, legacy); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `UPDATE projects SET status='completed' WHERE id=$1`, legacy); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	if current := projectDetail(t, owner, legacy); current["completed_at"] != finished["completed_at"] {
		t.Fatal("intermediate status restarted the timer", current)
	}

	project := h.CreateProject(t, owner, group, "任务汇总完成")
	task := h.CreateTask(t, owner, project, "唯一任务", "2026-10-11", "2026-10-20")
	before := owner.Client.Get(URL("/tasks/"+task)).RequireStatus(t, 200).Data(t)
	after := owner.Client.Patch(URL("/tasks/"+task), map[string]any{
		"progress": 100, "expected_updated_at": before["updated_at"],
	}).RequireStatus(t, 200).Data(t)
	completed := projectDetail(t, owner, project)
	if completed["status"] != "completed" || completed["completed_at"] != domain.FormatTimestamp(h.Clock.Now()) {
		t.Fatal("task rollup did not start project completion timing", completed)
	}
	h.Clock.Advance(time.Minute)
	owner = refreshLifecycleSession(t, h, owner)
	owner.Client.Patch(URL("/tasks/"+task), map[string]any{
		"name": "重复任务汇总", "expected_updated_at": after["updated_at"],
	}).RequireStatus(t, 200)
	if current := projectDetail(t, owner, project); current["completed_at"] != completed["completed_at"] {
		t.Fatal("repeated rollup replaced completion timing", current)
	}
}

type planTaskQueryBarrier struct {
	reached chan struct{}
	release chan struct{}
	once    sync.Once
}

func (b *planTaskQueryBarrier) TraceQueryStart(ctx context.Context, _ *pgx.Conn, data pgx.TraceQueryStartData) context.Context {
	if strings.Contains(data.SQL, "FROM tasks t") {
		b.once.Do(func() {
			close(b.reached)
			select {
			case <-b.release:
			case <-ctx.Done():
			}
		})
	}
	return ctx
}

func (*planTaskQueryBarrier) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}

func TestProjectPlanSnapshotDuringArchive(t *testing.T) {
	h := NewHarness(t)
	owner := h.RegisterAndLogin(t, "project_snapshot_owner")
	group := h.CreateGroup(t, owner, "归档读快照")
	id := createProjectWithVisibility(t, h, owner, group, "跨查询边界", "group_editable")
	task := h.CreateTask(t, owner, id, "已共享", "2026-10-01", "2026-10-10")
	shareTask(t, h, owner, task)
	version := projectDetail(t, owner, id)["updated_at"]

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cfg, err := pgxpool.ParseConfig(DatabaseDSN())
	if err != nil {
		t.Fatal(err)
	}
	barrier := &planTaskQueryBarrier{reached: make(chan struct{}), release: make(chan struct{})}
	cfg.ConnConfig.Tracer = barrier
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	// Release a query waiting at the tracer before closing the pool on failure.
	defer cancel()
	service := planviews.NewService(planviews.Options{Store: planviews.NewRepository(pool), Clock: h.Clock})
	type result struct {
		view planviews.View
		err  error
	}
	out := make(chan result, 1)
	go func() {
		view, err := service.Group(ctx, owner.UserID, group, planviews.Filter{})
		out <- result{view, err}
	}()
	select {
	case <-barrier.reached:
	case <-ctx.Done():
		t.Fatal("plan task query did not reach the barrier")
	}
	owner.Client.Post(URL("/projects/"+id+"/archive"), map[string]any{"expected_updated_at": version}).RequireStatus(t, 200)
	close(barrier.release)
	read := <-out
	if read.err != nil || len(read.view.Projects) != 1 || len(read.view.Tasks) != 1 ||
		read.view.Projects[0].Record.ToDomain().IsArchived() || !read.view.Tasks[0].CanEdit {
		t.Fatal("plan mixed snapshots across archive", read)
	}
	after, err := service.Group(ctx, owner.UserID, group, planviews.Filter{Project: planviews.ProjectFilter{IncludeArchived: true}})
	if err != nil || len(after.Projects) != 1 || len(after.Tasks) != 1 ||
		!after.Projects[0].Record.ToDomain().IsArchived() || after.Tasks[0].CanEdit {
		t.Fatal("new snapshot did not read the archived version", after, err)
	}
}

type uploadInterlock struct {
	storage.Store
	key      string
	afterPut func()
}

func (s *uploadInterlock) Put(ctx context.Context, key string, data io.Reader, size int64) error {
	if err := s.Store.Put(ctx, key, data, size); err != nil {
		return err
	}
	s.key = key
	s.afterPut()
	return nil
}

func TestAttachmentCommitRechecksRevokedPermission(t *testing.T) {
	h := NewHarness(t)
	owner := h.RegisterAndLogin(t, "upload_project_owner")
	guest := h.RegisterAndLogin(t, "upload_group_guest")
	group := h.CreateGroup(t, owner, "可编辑")
	h.AddGroupMember(t, owner, group, guest.UserID)
	id := createProjectWithVisibility(t, h, owner, group, "文件授权", "group_editable")
	task := h.CreateTask(t, owner, id, "共享文件", "2026-10-01", "2026-10-05")
	shareTask(t, h, owner, task)

	for _, in := range []struct {
		name              string
		projectID, taskID *string
		revoke            func()
		code              domain.ErrorCode
	}{
		{
			name: "task_share", taskID: &task, code: domain.CodeTaskNotFound,
			revoke: func() {
				view := owner.Client.Get(URL("/tasks/"+task)).RequireStatus(t, 200).Data(t)
				owner.Client.Patch(URL("/tasks/"+task), map[string]any{"is_shared": false, "expected_updated_at": view["updated_at"]}).RequireStatus(t, 200)
			},
		},
		{
			name: "project_write", projectID: &id, code: domain.CodePermissionDenied,
			revoke: func() { patchLifecycleProject(t, owner, id, map[string]any{"visibility": "group_readonly"}) },
		},
	} {
		t.Run(in.name, func(t *testing.T) {
			objects, err := storage.NewLocal(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			store := &uploadInterlock{Store: objects, afterPut: in.revoke}
			uploader := attachments.NewService(attachments.Options{
				Store: attachments.NewRepository(h.Pool), Storage: store, IDs: h.IDs, Clock: h.Clock,
				Config: h.Config.Storage, Audit: h.Audit, Projects: AttachmentProjectAccess{h.Projects}, Tasks: AttachmentTaskAccess{h.Tasks},
			})
			ctx := context.Background()
			_, err = uploader.Upload(ctx, attachments.UploadInput{
				ProjectID: in.projectID, TaskID: in.taskID, ActorID: guest.UserID,
				FileName: "revoked.txt", Content: strings.NewReader("test"), Size: 4,
			})
			var problem *domain.Error
			if !errors.As(err, &problem) || problem.Code != in.code {
				t.Fatal("stale privilege allowed upload", err)
			}
			if exists, err := objects.Exists(ctx, store.key); err != nil || exists || store.key == "" {
				t.Fatal("failed upload left bytes behind", exists, err)
			}
			var count int
			if err := h.Pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM attachments)+(SELECT count(*) FROM activity_logs WHERE object_type='attachment')`).
				Scan(&count); err != nil || count != 0 {
				t.Fatal(fmt.Errorf("rejected upload created a row or audit: %d (%v)", count, err))
			}
		})
	}
}
