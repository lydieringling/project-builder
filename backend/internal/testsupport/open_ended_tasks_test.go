package testsupport

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/myonku/project-builder/internal/app/reminders"
	"github.com/myonku/project-builder/internal/domain"
)

func TestOpenEndedTasks(t *testing.T) {
	h := NewHarness(t)
	owner := h.RegisterAndLogin(t, "open_task_owner")
	group := h.CreateGroup(t, owner, "持续任务")
	project := Str(lifecycleProject(t, owner, group, "持续项目", "open_ended", "2026-10-01", nil), "id")
	scheduled := h.CreateProject(t, owner, group, "有期限项目")
	projectTasks := URL("/projects/" + project + "/tasks")
	start := h.Clock.Now().AddDate(0, 0, 7).Format(domain.DateLayout)
	body := map[string]any{"kind": "open_ended", "name": "持续值守", "start_date": start}

	owner.Client.Post(URL("/projects/"+scheduled+"/tasks"), body).RequireStatus(t, 422)
	created := owner.Client.Post(projectTasks, body).RequireStatus(t, 201).Data(t)
	taskID := Str(created, "id")
	taskURL := URL("/tasks/" + taskID)
	if created["kind"] != "open_ended" || created["end_date"] != nil || created["progress"] != nil ||
		created["status"] != "not_started" || created["is_overdue"] != false {
		t.Fatal(created)
	}

	// The nullable deadline must survive read projections and reminder dispatch.
	startReminder, at, _ := p02Plan(t, h, taskID, domain.ReminderKindStartSoon)
	ctx := context.Background()
	repo := reminders.NewRepository(h.Pool)
	service := reminders.NewService(reminders.Options{Store: repo, Clock: h.Clock, Logger: h.Logger})
	delivery, err := repo.Authorize(ctx, startReminder, at, time.Minute, service.RenderMessage)
	if err != nil || delivery == nil || !strings.Contains(delivery.Message.Body, "无期限") {
		t.Fatal(delivery, err)
	}
	var dueReminders int
	if err := h.Pool.QueryRow(ctx, `SELECT count(*) FROM reminders WHERE task_id=$1
		AND kind IN ('task_due_soon', 'task_overdue')`, taskID).Scan(&dueReminders); err != nil || dueReminders != 0 {
		t.Fatal(dueReminders, err)
	}
	plan := owner.Client.Get(URL("/plan-views/projects/"+project+"/gantt")).RequireStatus(t, 200).Data(t)
	row := plan["tasks"].([]any)[0].(map[string]any)
	if row["kind"] != "open_ended" || row["end_date"] != nil || row["progress"] != nil || row["is_overdue"] != false {
		t.Fatal(row)
	}
	overview := owner.Client.Get(URL("/insights/overview?scope=project&timezone=UTC&project_id="+project)).
		RequireStatus(t, 200).Data(t)
	insight := overview["tasks"].([]any)[0].(map[string]any)
	if Int(overview, "open") != 1 || Int(overview, "overdue") != 0 || insight["end_date"] != nil || insight["progress"] != nil {
		t.Fatal(overview)
	}

	for _, invalid := range []map[string]any{
		{"progress": 100}, {"end_date": start}, {"is_milestone": true}, {"kind": "scheduled"},
	} {
		invalid["expected_updated_at"] = created["updated_at"]
		owner.Client.Patch(taskURL, invalid).RequireStatus(t, 422)
	}
	owner.Client.Patch(taskURL+"/dates", map[string]any{
		"expected_updated_at": created["updated_at"], "start_date": start, "end_date": start,
	}).RequireStatus(t, 422)

	scheduledTask := h.CreateTask(t, owner, project, "有期限任务", start, start)
	owner.Client.Post(projectTasks, map[string]any{
		"kind": "open_ended", "name": "非法子任务", "parent_id": scheduledTask, "start_date": start,
	}).RequireStatus(t, 422)
	owner.Client.Post(projectTasks, map[string]any{
		"name": "非法下级", "parent_id": taskID, "start_date": start, "end_date": start,
	}).RequireStatus(t, 422)
	_, err = h.Pool.Exec(ctx, `UPDATE tasks SET parent_id=$1 WHERE id=$2`, taskID, scheduledTask)
	if err == nil {
		t.Fatal("database accepted an open-ended parent")
	}
	patchLifecycleTask(t, owner, scheduledTask, map[string]any{"progress": 100})

	patchLifecycleTask(t, owner, taskID, map[string]any{"start_date": "2000-01-01", "status": "in_progress"})
	if projectDetail(t, owner, project)["status"] != "in_progress" {
		t.Fatal("open-ended task did not contribute to project status")
	}
	patchLifecycleTask(t, owner, taskID, map[string]any{"status": "completed"})
	if current := projectDetail(t, owner, project); current["status"] != "completed" || current["completed_at"] == nil {
		t.Fatal(current)
	}
	patchLifecycleTask(t, owner, taskID, map[string]any{"status": "in_progress"})
	if current := projectDetail(t, owner, project); current["status"] != "in_progress" || current["completed_at"] != nil {
		t.Fatal(current)
	}
	patchLifecycleTask(t, owner, taskID, map[string]any{"status": "cancelled"})
	copied := owner.Client.Post(taskURL+"/copy", map[string]any{}).RequireStatus(t, 201).Data(t)
	if copied["kind"] != "open_ended" || copied["status"] != "not_started" || copied["end_date"] != nil || copied["progress"] != nil {
		t.Fatal(copied)
	}
}
