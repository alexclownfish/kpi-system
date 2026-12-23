package handlers

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"reflect"
	"slices"
	"testing"

	"dootask-kpi-server/models"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

type syncTestFixture struct {
	t                         *testing.T
	db                        *gorm.DB
	router                    *gin.Engine
	actor                     uint
	admin, subject, old, next models.Employee
	duty                      models.EvaluationResponsibility
	evaluation                models.KPIEvaluation
	task                      models.EvaluationScoringTask
}

type syncTestReply struct {
	Summary struct{ Changed, Drafts, Skipped int } `json:"scorer_sync"`
	Data    struct {
		Revision          string
		Changed, Drafts   int
		Changes, Warnings []json.RawMessage
		Choices           []struct {
			Type       string `json:"scorer_type"`
			SelectedID uint   `json:"selected_id"`
			Candidates []json.RawMessage
		}
	}
}

func (f *syncTestFixture) must(err error) {
	f.t.Helper()
	if err != nil {
		f.t.Fatal(err)
	}
}

func newSyncTestFixture(t *testing.T, duty string) *syncTestFixture {
	t.Helper()
	t.Setenv("EVALUATION_WORKFLOW_MODE", "enabled")
	f := &syncTestFixture{t: t, db: newEvaluationWorkflowTestDB(t), router: gin.New()}
	db := f.db
	previous := models.DB
	models.DB = db
	conn, err := db.DB()
	f.must(err)
	t.Cleanup(func() { models.DB = previous; conn.Close() })
	f.must(db.AutoMigrate(&models.EvaluationSignoffSupplement{}))
	dept := models.Department{Name: "测试部门"}
	f.must(db.Create(&dept).Error)
	f.admin = createWorkflowFixtureEmployee(t, db, "管理员", "admin@sync.test", "管理", dept.ID)
	f.old = createWorkflowFixtureEmployee(t, db, "原评分人", "old@sync.test", "经理", dept.ID)
	f.next = createWorkflowFixtureEmployee(t, db, "新评分人", "next@sync.test", "经理", dept.ID)
	f.subject = createWorkflowFixtureEmployee(t, db, "被考核员工", "subject@sync.test", "工程师", dept.ID)
	admin := models.Role{Code: "sync-admin", Name: "考核管理员"}
	for _, code := range []string{"assessment:view", "assessment:edit", "responsibility:edit", "responsibility:create", "responsibility:deactivate", "employee:edit", "department:edit"} {
		admin.Permissions = append(admin.Permissions, models.Permission{Code: code, Name: code})
	}
	f.must(db.Create(&admin).Error)
	f.must(db.Create(&models.UserRole{UserID: f.admin.ID, RoleID: admin.ID}).Error)
	assignScope(t, f.admin.ID, "ALL")
	employee := models.Role{Code: "employee", Name: "员工", Permissions: []models.Permission{{Code: "review:submit", Name: "提交评分"}}}
	f.must(db.Create(&employee).Error)
	for _, id := range []uint{f.old.ID, f.next.ID, f.subject.ID} {
		f.must(db.Create(&models.UserRole{UserID: id, RoleID: employee.ID}).Error)
	}

	switch duty {
	case "DIRECT_MANAGER":
		f.must(db.Model(&f.subject).Update("manager_id", f.old.ID).Error)
	case "DEPARTMENT_MANAGER":
		f.must(db.Model(&dept).Update("leader_id", f.old.ID).Error)
	default:
		f.duty = createWorkflowFixtureResponsibility(t, db, duty, "评分职责", "department", f.old.ID, f.admin.ID, &dept.ID, "")
	}
	template := models.KPITemplate{Name: "交接测试", Period: "monthly", Version: 1, CalculationVersion: canonicalCalculationVersion}
	f.must(db.Create(&template).Error)
	item := models.KPIItem{TemplateID: template.ID, Name: "交付质量", MaxScore: 100, CompositeWeight: 100, Required: true, ScorerTypes: []string{duty}}
	f.must(db.Create(&item).Error)
	template.Items = []models.KPIItem{item}
	assignments, err := resolveTemplateScoringAssignments(db, f.subject, template)
	f.must(err)
	raw, err := buildWorkflowTemplateSnapshot(template, assignments)
	f.must(err)
	f.evaluation = createWorkflowFixtureEvaluation(t, db, f.subject.ID, template.ID, workflowStateScoring, raw)
	snapshot, err := parseEvaluationSnapshot(raw)
	f.must(err)
	tasks, err := generateEvaluationScoringTasks(db, f.evaluation, snapshot)
	f.must(err)
	if len(tasks) != 1 || tasks[0].ScorerUserID != f.old.ID {
		t.Fatalf("unexpected initial tasks: %+v", tasks)
	}
	f.task = tasks[0]
	self := 88.0
	f.must(db.Create(&models.KPIScore{EvaluationID: f.evaluation.ID, ItemID: item.ID, SelfScore: &self, SelfComment: "员工自评"}).Error)

	f.actor = f.admin.ID
	r := f.router
	r.Use(func(c *gin.Context) { c.Set("user_id", f.actor) })
	r.POST("/evaluations/:id/sync-scorers", PermissionMiddleware("assessment:view"), PermissionMiddleware("assessment:edit"), PermissionMiddleware("responsibility:edit"), SyncEvaluationScorers)
	r.POST("/evaluation-responsibilities", PermissionMiddleware("responsibility:create"), CreateEvaluationResponsibility)
	r.PUT("/evaluation-responsibilities/:id", PermissionMiddleware("responsibility:edit"), UpdateEvaluationResponsibility)
	r.DELETE("/evaluation-responsibilities/:id", PermissionMiddleware("responsibility:deactivate"), DeactivateEvaluationResponsibility)
	r.PUT("/departments/:id", PermissionMiddleware("department:edit"), UpdateDepartment)
	r.PUT("/employees/:id", PermissionMiddleware("employee:edit"), UpdateEmployee)
	r.POST("/scoring-tasks/:id/submit", PermissionMiddleware("review:submit"), SubmitScoringTask)
	return f
}

func (f *syncTestFixture) request(method, path string, body gin.H, want int) syncTestReply {
	f.t.Helper()
	payload, err := json.Marshal(body)
	f.must(err)
	req := httptest.NewRequest(method, path, bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	f.router.ServeHTTP(rec, req)
	if rec.Code != want {
		f.t.Fatalf("%s %s got %d, want %d: %s", method, path, rec.Code, want, rec.Body.String())
	}
	var reply syncTestReply
	f.must(json.Unmarshal(rec.Body.Bytes(), &reply))
	return reply
}

func (f *syncTestFixture) sync(body gin.H, want int) syncTestReply {
	f.t.Helper()
	return f.request("POST", fmt.Sprintf("/evaluations/%d/sync-scorers", f.evaluation.ID), body, want)
}

func (f *syncTestFixture) dutyBody(id uint) gin.H {
	return gin.H{"code": f.duty.Code, "name": f.duty.Name, "scope_type": "department", "department_id": f.subject.DepartmentID, "user_id": id}
}

func (f *syncTestFixture) changeDuty() syncTestReply {
	f.t.Helper()
	return f.request("PUT", fmt.Sprintf("/evaluation-responsibilities/%d", f.duty.ID), f.dutyBody(f.next.ID), 200)
}

// Both task ownership and the roster used for exports and repairs must agree.
func (f *syncTestFixture) checkRoster(want ...uint) []models.EvaluationScoringTask {
	f.t.Helper()
	var tasks []models.EvaluationScoringTask
	f.must(f.db.Where("evaluation_id = ?", f.evaluation.ID).Order("scorer_user_id").Find(&tasks).Error)
	var evaluation models.KPIEvaluation
	f.must(f.db.First(&evaluation, f.evaluation.ID).Error)
	snap, err := parseEvaluationSnapshot(evaluation.TemplateSnapshotJSON)
	f.must(err)
	var owners, roster []uint
	for _, task := range tasks {
		owners = append(owners, task.ScorerUserID)
	}
	for _, entry := range snap.ResolvedScorers {
		roster = append(roster, entry.UserID)
	}
	slices.Sort(roster)
	slices.Sort(want)
	if !slices.Equal(owners, want) || !slices.Equal(roster, want) {
		f.t.Fatalf("tasks=%v snapshot=%v want=%v", owners, roster, want)
	}
	var score models.KPIScore
	f.must(f.db.Where("evaluation_id = ? AND item_id = ?", f.evaluation.ID, f.task.ItemID).First(&score).Error)
	if evaluation.EmployeeID != f.subject.ID || score.SelfScore == nil || *score.SelfScore != 88 || score.SelfComment != "员工自评" || len(snap.Items) != 1 || snap.Items[0].CompositeWeight != 100 {
		f.t.Fatal("handover altered the employee, self assessment or template weights")
	}
	return tasks
}

func TestScorerSyncAutoHandover(t *testing.T) {
	for _, duty := range []string{"PM", "DIRECT_MANAGER", "DEPARTMENT_MANAGER"} {
		t.Run(duty, func(t *testing.T) {
			f := newSyncTestFixture(t, duty)
			var reply syncTestReply
			switch duty {
			case "DIRECT_MANAGER":
				reply = f.request("PUT", fmt.Sprintf("/employees/%d", f.subject.ID), gin.H{"manager_id": f.next.ID}, 200)
			case "DEPARTMENT_MANAGER":
				reply = f.request("PUT", fmt.Sprintf("/departments/%d", f.subject.DepartmentID), gin.H{"leader_id": f.next.ID}, 200)
			default:
				reply = f.changeDuty()
			}
			if reply.Summary.Changed != 1 {
				t.Fatalf("handover summary: %+v", reply.Summary)
			}
			task := f.checkRoster(f.next.ID)[0]
			if task.ID != f.task.ID || task.Version <= f.task.Version || task.Status != "pending" {
				t.Fatalf("incorrect handover: %+v", task)
			}
			if CanAccessEvaluation(f.old.ID, f.evaluation.ID) || !CanAccessEvaluation(f.next.ID, f.evaluation.ID) {
				t.Fatal("assigned scope did not follow the handover")
			}
			path := fmt.Sprintf("/scoring-tasks/%d/submit", task.ID)
			f.actor = f.old.ID
			f.request("POST", path, gin.H{"version": f.task.Version, "score": 90}, 403)
			f.actor = f.next.ID
			f.request("POST", path, gin.H{"version": task.Version, "score": 82}, 200)
			if saved := f.checkRoster(f.next.ID)[0]; saved.Status != "submitted" || saved.Score == nil || *saved.Score != 82 {
				t.Fatalf("new scorer could not submit: %+v", saved)
			}
		})
	}
}

func TestScorerSyncChoicesAndIdempotence(t *testing.T) {
	f := newSyncTestFixture(t, "PRODUCT_MANAGER")
	f.request("POST", "/evaluation-responsibilities", f.dutyBody(f.next.ID), 201)
	f.checkRoster(f.old.ID, f.next.ID)
	// An explicit choice must not overwrite another assessment's roster.
	var other models.KPIEvaluation
	f.must(f.db.First(&other, f.evaluation.ID).Error)
	other.ID, other.Year, other.ProjectName = 0, 2027, "下一年度"
	f.must(f.db.Create(&other).Error)
	snapshot, err := parseEvaluationSnapshot(other.TemplateSnapshotJSON)
	f.must(err)
	_, err = generateEvaluationScoringTasks(f.db, other, snapshot)
	f.must(err)
	choice := gin.H{"PRODUCT_MANAGER": f.next.ID}
	preview := f.sync(gin.H{"preview": true, "selections": choice}, 200).Data
	if preview.Revision == "" || len(preview.Changes) == 0 || len(preview.Choices) != 1 || preview.Choices[0].Type != "PRODUCT_MANAGER" || len(preview.Choices[0].Candidates) != 2 {
		t.Fatalf("invalid product-manager choices: %+v", preview)
	}
	f.checkRoster(f.old.ID, f.next.ID)
	f.sync(gin.H{"revision": preview.Revision, "selections": gin.H{"PRODUCT_MANAGER": f.old.ID}}, 409)
	f.sync(gin.H{"preview": true, "selections": gin.H{"PRODUCT_MANAGER": f.subject.ID}}, 400)
	f.checkRoster(f.old.ID, f.next.ID)
	f.sync(gin.H{"revision": preview.Revision, "selections": choice}, 200)
	f.checkRoster(f.next.ID)
	var count int64
	f.must(f.db.Model(&models.EvaluationScoringTask{}).Where("evaluation_id = ?", other.ID).Count(&count).Error)
	if count != 2 {
		t.Fatalf("assessment-specific selection changed other assessment: %d tasks", count)
	}
	repeat := f.sync(gin.H{"preview": true}, 200).Data
	if repeat.Changed != 0 || len(repeat.Choices) != 1 || repeat.Choices[0].SelectedID != f.next.ID {
		t.Fatalf("manual selection did not persist: %+v", repeat)
	}
	f.sync(gin.H{"revision": repeat.Revision}, 200)
	f.checkRoster(f.next.ID)
	reset := gin.H{"PRODUCT_MANAGER": 0}
	preview = f.sync(gin.H{"preview": true, "selections": reset}, 200).Data
	f.sync(gin.H{"revision": preview.Revision, "selections": reset}, 200)
	f.checkRoster(f.old.ID, f.next.ID)
	f.request("DELETE", fmt.Sprintf("/evaluation-responsibilities/%d", f.duty.ID), nil, 200)
	f.checkRoster(f.next.ID)
}

func TestScorerSyncRollsBackIfAuditFails(t *testing.T) {
	f := newSyncTestFixture(t, "PM")
	f.must(f.db.Model(&f.duty).Update("user_id", f.next.ID).Error)
	preview := f.sync(gin.H{"preview": true}, 200).Data
	if preview.Changed != 1 {
		t.Fatalf("expected a single planned reassignment, got %+v", preview)
	}
	f.must(f.db.Exec("CREATE TRIGGER sync_failure BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END").Error)
	f.sync(gin.H{"revision": preview.Revision}, 500)
	if task := f.checkRoster(f.old.ID)[0]; task.Version != f.task.Version {
		t.Fatal("failed transaction advanced the original task version")
	}
}

func TestScorerSyncDraftRequiresConsentAndFreshPreview(t *testing.T) {
	f := newSyncTestFixture(t, "PM")
	f.must(f.db.Model(&f.task).Updates(map[string]any{"score": 0, "status": "in_progress"}).Error)
	if summary := f.changeDuty().Summary; summary.Drafts != 1 || summary.Changed != 0 {
		t.Fatalf("draft transferred without consent: %+v", summary)
	}
	preview := f.sync(gin.H{"preview": true}, 200).Data
	if preview.Drafts != 1 || preview.Revision == "" {
		t.Fatalf("zero score was not treated as a draft: %+v", preview)
	}
	f.sync(gin.H{"revision": preview.Revision}, 409)
	task := f.checkRoster(f.old.ID)[0]
	if task.Score == nil || *task.Score != 0 || task.Version != f.task.Version {
		t.Fatal("preview or failed handover mutated a draft")
	}
	f.must(f.db.Model(&task).Updates(map[string]any{"comment": "并发修改", "version": task.Version + 1}).Error)
	f.sync(gin.H{"revision": preview.Revision, "confirm_drafts": true}, 409)
	f.checkRoster(f.old.ID)
	preview = f.sync(gin.H{"preview": true}, 200).Data
	f.sync(gin.H{"revision": preview.Revision, "confirm_drafts": true}, 200)
	moved := f.checkRoster(f.next.ID)[0]
	if moved.Score == nil || *moved.Score != 0 || moved.Comment != "并发修改" || moved.Status != "in_progress" || moved.Version <= task.Version {
		t.Fatalf("draft lost or reattributed incorrectly: %+v", moved)
	}
	var logs []models.AuditLog
	f.must(f.db.Where("action = ? AND resource_id = ?", "sync_evaluation_scorers", fmt.Sprint(f.evaluation.ID)).Find(&logs).Error)
	if len(logs) != 1 || logs[0].UserID != f.admin.ID {
		t.Fatalf("only the successful handover should be audited: %+v", logs)
	}
	var changes []struct {
		From, To uint
		Draft    bool
	}
	f.must(json.Unmarshal([]byte(logs[0].Details), &changes))
	if len(changes) != 1 || !changes[0].Draft || changes[0].From != f.old.ID || changes[0].To != f.next.ID {
		t.Fatalf("incorrect audit entry: %+v", changes)
	}
}

func TestScorerSyncRejectsUnauthorizedOrOutOfScope(t *testing.T) {
	f := newSyncTestFixture(t, "PM")
	f.must(f.db.Model(&f.duty).Update("user_id", f.next.ID).Error)
	preview := f.sync(gin.H{"preview": true}, 200).Data
	f.actor = f.old.ID
	f.sync(gin.H{"preview": true}, 403)
	f.actor = f.admin.ID
	f.must(f.db.Model(&models.DataScope{}).Where("code = ?", "ALL").Update("code", "SELF").Error)
	f.sync(gin.H{"preview": true}, 403)
	f.sync(gin.H{"revision": preview.Revision}, 403)
	f.checkRoster(f.old.ID)
}

func TestScorerSyncMissingCandidateKeepsExistingTask(t *testing.T) {
	f := newSyncTestFixture(t, "PM")
	f.request("DELETE", fmt.Sprintf("/evaluation-responsibilities/%d", f.duty.ID), nil, 200)
	if preview := f.sync(gin.H{"preview": true}, 200).Data; len(preview.Warnings) == 0 {
		t.Fatal("missing scorer was not reported")
	}
	f.checkRoster(f.old.ID)
}

func TestScorerSyncPreservesFrozenTasksAndHistoricalResults(t *testing.T) {
	for _, mode := range []string{"submitted", "locked", "not_applicable", "calculated", "awaiting_employee_confirmation", "rejected", "cancelled", "completed"} {
		t.Run(mode, func(t *testing.T) {
			f := newSyncTestFixture(t, "PM")
			switch mode {
			case "submitted", "locked", "not_applicable":
				fields := map[string]any{"status": mode, "score": 86.4, "comment": "原始评分"}
				if mode == "not_applicable" {
					fields["score"] = nil
					fields["not_applicable"] = true
					fields["required"] = false
				}
				f.must(f.db.Model(&f.task).Updates(fields).Error)
			case "calculated":
				f.must(f.db.Create(&models.EvaluationCalculationResult{EvaluationID: f.evaluation.ID, Version: 1, TotalScore: 86.4, ResultJSON: "{}"}).Error)
			default:
				f.must(f.db.Model(&f.evaluation).Update("status", mode).Error)
				if mode == "completed" {
					snapshot := models.EvaluationResultSnapshot{EvaluationID: f.evaluation.ID, Version: 1, SnapshotJSON: "{}", Checksum: "historical-result", CreatedBy: f.admin.ID}
					f.must(f.db.Create(&snapshot).Error)
					f.must(f.db.Create(&models.EvaluationConfirmation{EvaluationID: f.evaluation.ID, SnapshotID: snapshot.ID, Method: "online", ConfirmedBy: f.subject.ID}).Error)
				}
			}
			var before models.EvaluationScoringTask
			f.must(f.db.First(&before, f.task.ID).Error)
			f.changeDuty()
			if mode != "submitted" && mode != "locked" && mode != "not_applicable" {
				f.sync(gin.H{"preview": true}, 409)
			}
			if after := f.checkRoster(f.old.ID)[0]; !reflect.DeepEqual(before, after) {
				t.Fatalf("frozen scoring task changed: %+v", after)
			}
			var saved models.KPIEvaluation
			f.must(f.db.First(&saved, f.evaluation.ID).Error)
			if saved.TemplateSnapshotJSON != f.evaluation.TemplateSnapshotJSON || saved.Status != f.evaluation.Status {
				t.Fatal("historical assessment changed")
			}
			if mode == "completed" {
				var saved models.EvaluationConfirmation
				f.must(f.db.Preload("Snapshot").Where("evaluation_id = ?", f.evaluation.ID).First(&saved).Error)
				if saved.Snapshot.Checksum != "historical-result" || saved.ConfirmedBy != f.subject.ID {
					t.Fatal("historical signature changed")
				}
			}
		})
	}
}

func TestScorerSyncDraftToExistingBlankSlot(t *testing.T) {
	f := newSyncTestFixture(t, "PRODUCT_MANAGER")
	f.request("POST", "/evaluation-responsibilities", f.dutyBody(f.next.ID), 201)
	f.must(f.db.Model(&f.task).Updates(map[string]any{"score": 0, "comment": "移交", "status": "in_progress"}).Error)
	choices := gin.H{"PRODUCT_MANAGER": f.next.ID}
	preview := f.sync(gin.H{"preview": true, "selections": choices}, 200).Data
	if preview.Drafts != 1 {
		t.Fatalf("expected draft transfer, got %+v", preview)
	}
	f.sync(gin.H{"revision": preview.Revision, "selections": choices}, 409)
	f.checkRoster(f.old.ID, f.next.ID)
	f.sync(gin.H{"revision": preview.Revision, "selections": choices, "confirm_drafts": true}, 200)
	moved := f.checkRoster(f.next.ID)[0]
	if moved.ID != f.task.ID || moved.Comment != "移交" || moved.Score == nil || *moved.Score != 0 {
		t.Fatal("draft was not preserved")
	}
}

func TestScorerSyncCreationWithProductChoice(t *testing.T) {
	f := newSyncTestFixture(t, "PRODUCT_MANAGER")
	f.router.POST("/evaluations", CreateEvaluation)
	f.must(f.db.Model(&models.KPITemplate{}).Where("id=?", f.evaluation.TemplateID).Updates(map[string]any{
		"department_id": f.subject.DepartmentID, "position_type": f.subject.Position, "status": "published", "is_active": true,
	}).Error)
	f.must(f.db.Model(&models.KPIItem{}).Where("id=?", f.task.ItemID).Update("scorer_types_json", `["PRODUCT_MANAGER","PM"]`).Error)
	createWorkflowFixtureResponsibility(t, f.db, "PRODUCT_MANAGER", "第二位产品经理", "company", f.next.ID, f.admin.ID, nil, "")
	createWorkflowFixtureResponsibility(t, f.db, "PM", "项目经理", "company", f.old.ID, f.admin.ID, nil, "")
	createWorkflowFixtureResponsibility(t, f.db, "PM", "兼任项目经理", "company", f.next.ID, f.admin.ID, nil, "")
	body := gin.H{"employee_id": f.subject.ID, "template_id": f.evaluation.TemplateID, "period": "monthly", "year": 2027, "month": 4, "project_name": "指定产品"}
	for _, invalid := range []gin.H{{"PRODUCT_MANAGER": f.subject.ID}, {"PM": f.admin.ID}, {"CTO": f.old.ID}} {
		body["scorer_selections"] = invalid
		f.request("POST", "/evaluations", body, 400)
	}
	body["scorer_selections"] = gin.H{"PRODUCT_MANAGER": f.next.ID}
	f.request("POST", "/evaluations", body, 201)
	var created []models.KPIEvaluation
	f.must(f.db.Where("project_name=?", "指定产品").Find(&created).Error)
	if len(created) != 1 {
		t.Fatalf("created %d, expected 1", len(created))
	}
	var tasks []models.EvaluationScoringTask
	f.must(f.db.Where("evaluation_id=?", created[0].ID).Find(&tasks).Error)
	var product, pm []uint
	for _, task := range tasks {
		switch task.ScorerType {
		case "PRODUCT_MANAGER":
			product = append(product, task.ScorerUserID)
			if task.SourceRule != selectedScorerRule {
				t.Fatal("choice not pinned")
			}
		case "PM":
			pm = append(pm, task.ScorerUserID)
		}
	}
	slices.Sort(pm)
	if !slices.Equal(product, []uint{f.next.ID}) || !slices.Equal(pm, []uint{f.old.ID, f.next.ID}) {
		t.Fatalf("product=%v pm=%v", product, pm)
	}
	f.evaluation = created[0]
	if preview := f.sync(gin.H{"preview": true}, 200).Data; preview.Changed != 0 {
		t.Fatal("manual selection lost on preview")
	}
}

func TestScorerSyncPartialAssessmentKeepsOtherItems(t *testing.T) {
	f := newSyncTestFixture(t, "PM")
	var original workflowEvaluationSnapshot
	f.must(json.Unmarshal([]byte(f.evaluation.TemplateSnapshotJSON), &original))
	original.Dimensions[0].Items[0].CompositeWeight = 40
	for _, status := range []string{"submitted", "in_progress"} {
		item := models.KPIItem{TemplateID: f.evaluation.TemplateID, Name: status, MaxScore: 100, CompositeWeight: 30, Required: true}
		f.must(f.db.Create(&item).Error)
		original.Dimensions[0].Items = append(original.Dimensions[0].Items, workflowSnapshotItem{ID: item.ID, Name: item.Name, MaxScore: 100, CompositeWeight: 30, Required: true, ScorerTypes: []string{"PM"}})
		original.ResolvedScorers = append(original.ResolvedScorers, evaluationResolvedScorer{ItemID: item.ID, ScorerType: "PM", UserID: f.old.ID, UserName: f.old.Name})
		score := 77.0
		createWorkflowFixtureTask(t, f.db, f.evaluation.ID, item.ID, f.old.ID, true, &score, status)
	}
	raw, err := json.Marshal(original)
	f.must(err)
	f.must(f.db.Model(&f.evaluation).Update("template_snapshot_json", string(raw)).Error)
	summary := f.changeDuty().Summary
	if summary.Changed != 1 || summary.Drafts != 1 {
		t.Fatalf("unexpected partial sync %+v", summary)
	}
	var tasks []models.EvaluationScoringTask
	f.must(f.db.Where("evaluation_id=?", f.evaluation.ID).Order("id").Find(&tasks).Error)
	if len(tasks) != 3 || tasks[0].ScorerUserID != f.next.ID {
		t.Fatal("pending work not transferred")
	}
	for _, task := range tasks[1:] {
		if task.ScorerUserID != f.old.ID || task.Score == nil || *task.Score != 77 || task.Version != 1 {
			t.Fatalf("submitted score or draft changed %+v", task)
		}
	}
	var updated models.KPIEvaluation
	f.must(f.db.First(&updated, f.evaluation.ID).Error)
	roster, err := parseEvaluationSnapshot(updated.TemplateSnapshotJSON)
	f.must(err)
	if !reflect.DeepEqual(original.Dimensions, roster.Dimensions) || !reflect.DeepEqual(original.ResolvedScorers[1:], roster.ResolvedScorers[1:]) || roster.ResolvedScorers[0].UserID != f.next.ID {
		t.Fatal("template or protected assignments changed")
	}
}

func TestScorerSyncRollsBackConfigurationWithTasks(t *testing.T) {
	f := newSyncTestFixture(t, "PM")
	f.must(f.db.Exec("CREATE TRIGGER sync_failure BEFORE INSERT ON audit_logs WHEN NEW.action='sync_evaluation_scorers' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END").Error)
	f.request("PUT", fmt.Sprintf("/evaluation-responsibilities/%d", f.duty.ID), f.dutyBody(f.next.ID), 500)
	var rule models.EvaluationResponsibility
	f.must(f.db.First(&rule, f.duty.ID).Error)
	if rule.UserID != f.old.ID {
		t.Fatal("configuration committed without corresponding audit and tasks")
	}
	f.checkRoster(f.old.ID)
}
