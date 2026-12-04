package testsupport

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

func TestProjectPlansBrowser(t *testing.T) {
	if os.Getenv("PROJECT_PLANS_BROWSER") != "1" {
		t.Skip("set PROJECT_PLANS_BROWSER=1 for real browser integration")
	}
	h := NewHarness(t)
	owner := h.RegisterAndLogin(t, "p06_p09_owner")
	guest := h.RegisterAndLogin(t, "p06_p09_guest")
	group := h.CreateGroup(t, owner, "A 验收工作组")
	otherGroup := h.CreateGroup(t, owner, "B 独立工作组")
	h.AddGroupMember(t, owner, group, guest.UserID)
	h.AddGroupMember(t, owner, otherGroup, guest.UserID)
	project := Str(lifecycleProject(t, owner, group, "甲计划项目", "", "2026-10-01", "2026-10-21"), "id")
	readOnly := createProjectWithVisibility(t, h, owner, group, "乙只读项目", "group_readonly")
	openEnded := Str(lifecycleProject(t, owner, group, "持续支持项目", "open_ended", "2000-01-01", nil), "id")
	openTask := h.CreateTask(t, owner, openEnded, "支持项目当前事项", "2026-10-10", "2026-10-15")
	empty := Str(lifecycleProject(t, owner, otherGroup, "未排期支持项目", "open_ended", "2040-01-01", nil), "id")
	archived := createProjectWithVisibility(t, h, owner, otherGroup, "已归档验收项目", "group_editable")
	patchLifecycleProject(t, owner, archived, map[string]any{"status": "archived"})
	createProjectWithVisibility(t, h, owner, otherGroup, "独立组内议题", "group_editable")
	for i := range 19 {
		h.CreateProject(t, owner, otherGroup, fmt.Sprintf("项目翻页 %02d", i))
	}
	root := h.CreateTask(t, owner, project, "层级母任务", "2026-10-01", "2026-10-21")
	createChild := func(parent, name string) string {
		body := map[string]any{"name": name, "parent_id": parent, "start_date": "2026-10-02", "end_date": "2026-10-10", "is_shared": true}
		return Str(owner.Client.Post(URL("/projects/"+project+"/tasks"), body).RequireStatus(t, 201).Data(t), "id")
	}
	middle := createChild(root, "共享中间任务")
	leaf := createChild(middle, "专属叶子任务")
	for i := range 105 {
		h.CreateTask(t, owner, project, fmt.Sprintf("分页任务 %03d", i), "2026-10-11", "2026-10-18")
	}
	uploadAttachment(t, owner.Client, "/projects/"+project+"/attachments", "浏览器验收.txt", "text/plain", []byte("browser fixture")).RequireStatus(t, 201)
	front, err := filepath.Abs("../../../frontend")
	if err != nil {
		t.Fatal(err)
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/") {
			h.Router.ServeHTTP(w, r)
			return
		}
		path := filepath.Join(front, "dist", filepath.Clean("/"+r.URL.Path))
		if info, err := os.Stat(path); err != nil || info.IsDir() {
			path = filepath.Join(front, "dist", "index.html")
		}
		http.ServeFile(w, r, path)
	}))
	defer server.Close()
	cmd := exec.Command("node", "scripts/project-plans-browser.mjs", server.URL)
	cmd.Dir = front
	cmd.Env = append(os.Environ(),
		"PLANS_COOKIE_NAME="+h.Config.Security.SessionCookieName, "PLANS_OWNER="+owner.CookieValue, "PLANS_GUEST="+guest.CookieValue,
		"PLANS_P="+project, "PLANS_R="+readOnly, "PLANS_OPEN_ENDED="+openEnded, "PLANS_OPEN_TASK="+openTask, "PLANS_EMPTY="+empty,
		"PLANS_GROUP_A="+group, "PLANS_GROUP_B="+otherGroup,
		"PLANS_MIDDLE="+middle, "PLANS_LEAF="+leaf)
	output, err := cmd.CombinedOutput()
	t.Log(string(output))
	if err != nil {
		t.Fatal(err)
	}
}
