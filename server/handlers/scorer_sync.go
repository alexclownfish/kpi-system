package handlers

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"dootask-kpi-server/models"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var (
	errInvalidScorer    = errors.New("请选择该考核当前可用的产品经理或项目经理")
	errScorerSyncFrozen = errors.New("考核已有结果、已冻结或缺少可同步的新版评分任务")
	errScorerSyncStale  = errors.New("评分任务或职责已变化，请重新预览")
	errScorerSyncDraft  = errors.New("移交包含评分或评语的草稿前请先确认")
	errScorerSyncScope  = errors.New("该员工不在可管理范围内")
)

var scorerSyncStates = []string{workflowStateDraft, workflowStateSelfEvaluating, workflowStateScoring, workflowStateAwaitingReview}

type scoringRoster struct {
	evaluation models.KPIEvaluation
	snapshot   parsedEvaluationSnapshot
	tasks      []models.EvaluationScoringTask
}

// Serialize with result generation. Read scope separately from the ability
// to see an assigned task: an assignee cannot reassign a colleague's work.
func loadScoringRoster(tx *gorm.DB, ev models.KPIEvaluation) (scoringRoster, error) {
	roster := scoringRoster{evaluation: ev}
	eligible := false
	for _, state := range scorerSyncStates {
		if ev.Status == state {
			eligible = true
		}
	}
	snapshot, err := parseEvaluationSnapshot(ev.TemplateSnapshotJSON)
	if !eligible || err != nil || snapshot.Legacy || snapshot.CalculationVersion != canonicalCalculationVersion || !ev.Employee.IsActive {
		return roster, errScorerSyncFrozen
	}
	var frozen bool
	if err := tx.Raw(`SELECT EXISTS(SELECT 1 FROM evaluation_calculation_results WHERE evaluation_id=?)
        OR EXISTS(SELECT 1 FROM evaluation_result_snapshots WHERE evaluation_id=?)
        OR EXISTS(SELECT 1 FROM evaluation_confirmations WHERE evaluation_id=?)`, ev.ID, ev.ID, ev.ID).Scan(&frozen).Error; err != nil {
		return roster, err
	}
	if frozen {
		return roster, errScorerSyncFrozen
	}
	roster.snapshot = snapshot
	if err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Preload("Scorer", func(db *gorm.DB) *gorm.DB { return db.Select("id", "name") }).
		Where("evaluation_id = ?", ev.ID).Order("item_id, id").Find(&roster.tasks).Error; err != nil {
		return roster, err
	}
	if len(roster.tasks) == 0 {
		return roster, errScorerSyncFrozen
	}
	return roster, nil
}

type syncAuditChange struct {
	ItemID uint   `json:"item_id"`
	Duty   string `json:"duty"`
	From   uint   `json:"from"`
	To     uint   `json:"to"`
	Draft  bool   `json:"draft"`
	Source string `json:"source"`
}

func (r scoringRoster) apply(tx *gorm.DB, c *gin.Context, plan *scorerSyncPlan) ([]uint, error) {
	if len(plan.Changes) == 0 {
		return nil, nil
	}
	var events []syncAuditChange
	users := []uint{actorID(c), r.evaluation.EmployeeID}
	for _, ch := range plan.Changes {
		t := ch.task
		q := tx.Model(&models.EvaluationScoringTask{}).Where("id = ? AND version = ? AND scorer_user_id = ? AND evaluation_id = ?", t.ID, t.Version, t.ScorerUserID, r.evaluation.ID)
		var result *gorm.DB
		switch {
		case t.ID == 0:
			fresh := models.EvaluationScoringTask{EvaluationID: r.evaluation.ID, ItemID: t.ItemID, ScorerType: t.ScorerType, ScorerUserID: ch.ToID,
				Sequence: t.Sequence, SourceRule: ch.source, Required: t.Required, Status: "pending", Version: 1}
			result = tx.Create(&fresh)
			// GORM substitutes true for a zero bool with a default.
			if result.Error == nil && !t.Required {
				result = tx.Model(&fresh).Update("required", false)
			}
		case !canMoveScoringTask(t):
			return nil, errScorerSyncStale
		case ch.ToID == 0:
			if hasScoringDraft(t) {
				return nil, errScorerSyncDraft
			}
			result = q.Delete(&models.EvaluationScoringTask{})
		default:
			result = q.Updates(map[string]any{"scorer_user_id": ch.ToID, "source_rule": ch.source, "version": t.Version + 1})
		}
		if result.Error != nil {
			return nil, result.Error
		}
		if result.RowsAffected != 1 {
			return nil, errScorerSyncStale
		}
		events = append(events, syncAuditChange{t.ItemID, t.ScorerType, t.ScorerUserID, ch.ToID, ch.Draft, ch.source})
		users = append(users, t.ScorerUserID, ch.ToID)
	}
	if err := r.writeRoster(tx, plan.Changes); err != nil {
		return nil, err
	}
	details, err := json.Marshal(events)
	if err != nil {
		return nil, err
	}
	if err := tx.Create(&models.AuditLog{UserID: actorID(c), Action: "sync_evaluation_scorers", Resource: "evaluation", ResourceID: strconv.Itoa(int(r.evaluation.ID)), IPAddress: c.ClientIP(), Result: "SUCCESS", Details: string(details)}).Error; err != nil {
		return nil, err
	}
	return users, nil
}

// Preserve all template fields and historical scorer names. Only the active
// assignment list changes. Sign-off and repair read this same roster.
func (r scoringRoster) writeRoster(tx *gorm.DB, changes []scorerChange) error {
	ev := r.evaluation
	roster := r.snapshot.ResolvedScorers
	for _, ch := range changes {
		t := ch.task
		replacement := evaluationResolvedScorer{ItemID: t.ItemID, ScorerType: t.ScorerType, UserID: ch.ToID, UserName: ch.To, SourceRule: ch.source}
		if t.ID == 0 {
			roster = append(roster, replacement)
			continue
		}
		found := false
		for i, a := range roster {
			if a.ItemID != t.ItemID || a.ScorerType != t.ScorerType || a.UserID != t.ScorerUserID {
				continue
			}
			if ch.ToID == 0 {
				roster = append(roster[:i], roster[i+1:]...)
			} else {
				roster[i] = replacement
			}
			found = true
			break
		}
		if !found {
			return errScorerSyncStale
		}
	}
	var raw map[string]json.RawMessage
	if err := json.Unmarshal([]byte(ev.TemplateSnapshotJSON), &raw); err != nil {
		return err
	}
	b, err := json.Marshal(roster)
	if err != nil {
		return err
	}
	raw["resolved_scorers"] = b
	updated, err := json.Marshal(raw)
	if err != nil {
		return err
	}
	if _, err := parseEvaluationSnapshot(string(updated)); err != nil {
		return errScorerSyncStale
	}
	res := tx.Model(&models.KPIEvaluation{}).Where("id=? AND status=? AND template_snapshot_json=?", ev.ID, ev.Status, ev.TemplateSnapshotJSON).Update("template_snapshot_json", string(updated))
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return errScorerSyncStale
	}
	return nil
}

func canManageScoringRoster(c *gin.Context) bool {
	switch DataScopeForUser(actorID(c)) {
	case "ALL", "DEPARTMENT", "DEPARTMENT_TREE":
		return HasPermission(c, "assessment:view") && HasPermission(c, "assessment:edit") && HasPermission(c, "responsibility:edit")
	default:
		return false
	}
}

func SyncEvaluationScorers(c *gin.Context) {
	id, err := strconv.ParseUint(c.Param("id"), 10, 32)
	var req syncScorersRequest
	if err != nil || id == 0 || c.ShouldBindJSON(&req) != nil {
		respondError(c, 400, "INVALID_SCORER_SYNC", "考核编号或同步参数无效", nil)
		return
	}
	if !canManageScoringRoster(c) {
		respondError(c, 403, "SCORER_SYNC_FORBIDDEN", errScorerSyncScope.Error(), nil)
		return
	}
	actor := actorID(c)
	scope := ApplyEmployeeScope(models.DB.Model(&models.Employee{}), actor).Select("id")
	var plan *scorerSyncPlan
	var notify []uint
	err = models.DB.Transaction(func(tx *gorm.DB) error {
		var ev models.KPIEvaluation
		err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).Where("employee_id IN (?)", scope).
			Preload("Employee").First(&ev, uint(id)).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			var count int64
			if check := tx.Model(&models.KPIEvaluation{}).Where("id=?", id).Count(&count).Error; check != nil {
				return check
			}
			if count != 0 {
				return errScorerSyncScope
			}
		}
		if err != nil {
			return err
		}
		roster, err := loadScoringRoster(tx, ev)
		if err != nil {
			return err
		}
		plan, err = planScorerSync(tx, ev, ev.Employee, roster.snapshot, roster.tasks, req.Selections, nil)
		if err != nil || req.Preview {
			return err
		}
		if req.Revision != plan.Revision {
			return errScorerSyncStale
		}
		if plan.Drafts > 0 && !req.ConfirmDrafts {
			return errScorerSyncDraft
		}
		notify, err = roster.apply(tx, c, plan)
		return err
	})
	if err != nil {
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			respondError(c, 404, "EVALUATION_NOT_FOUND", "考核不存在", nil)
		case errors.Is(err, errScorerSyncScope):
			respondError(c, 403, "SCORER_SYNC_FORBIDDEN", err.Error(), nil)
		case errors.Is(err, errInvalidScorer):
			respondError(c, 400, "INVALID_SCORER", err.Error(), nil)
		case errors.Is(err, errScorerSyncDraft), errors.Is(err, errScorerSyncFrozen), errors.Is(err, errScorerSyncStale):
			respondError(c, 409, "SCORER_SYNC_CONFLICT", err.Error(), nil)
		default:
			_ = c.Error(fmt.Errorf("sync scorers for %d: %w", id, err))
			respondError(c, 500, "SCORER_SYNC_FAILED", "评分人同步失败，未更改原任务", nil)
		}
		return
	}
	if len(notify) > 0 {
		notifyScorersChanged(notify)
	}
	msg := "评分人已同步"
	if req.Preview {
		msg = "评分人同步预览"
	}
	respondData(c, http.StatusOK, plan, msg)
}
