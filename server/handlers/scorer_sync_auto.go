package handlers

import (
	"errors"
	"slices"
	"strings"

	"dootask-kpi-server/models"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type scorerSyncSummary struct {
	Changed int `json:"changed"`
	Drafts  int `json:"drafts"`
	Skipped int `json:"skipped"`
	users   []uint
	scope   *gorm.DB
}

// Resolve permissions before opening a write transaction. Scope is a
// subquery evaluated by that transaction against the updated organisation.
func newScorerSync(c *gin.Context) *scorerSyncSummary {
	s := &scorerSyncSummary{}
	if canManageScoringRoster(c) {
		s.scope = ApplyEmployeeScope(models.DB.Model(&models.Employee{}), actorID(c)).Select("id")
	}
	return s
}

// The caller owns the transaction. Configuration, roster, tasks and audit
// either all commit or all roll back. Never emit SSE before that commit.
func (s *scorerSyncSummary) run(tx *gorm.DB, c *gin.Context, subjects *gorm.DB, duties []string, applies func(models.Employee, string) bool) error {
	if s.scope == nil {
		s.Skipped++
		return nil
	}
	subjects = subjects.Where("id IN (?) AND is_active = ?", s.scope, true).Select("id")
	affected := tx.Model(&models.EvaluationScoringTask{}).Select("evaluation_id").
		Where("status IN ? AND locked_at IS NULL AND submitted_at IS NULL", []string{"pending", "in_progress", "rejected"})
	if len(duties) > 0 {
		affected = affected.Where("scorer_type IN ?", duties)
	}
	var evaluations []models.KPIEvaluation
	err := tx.Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("status IN ? AND employee_id IN (?) AND id IN (?)", scorerSyncStates, subjects, affected).
		Preload("Employee").Order("id").Find(&evaluations).Error
	if err != nil {
		return err
	}
	for _, ev := range evaluations {
		allowed := duties
		if applies != nil {
			allowed = nil
			for _, code := range duties {
				if applies(ev.Employee, code) {
					allowed = append(allowed, code)
				}
			}
			if len(allowed) == 0 {
				continue
			}
		}
		include := func(code string) bool { return len(allowed) == 0 || slices.Contains(allowed, code) }
		r, err := loadScoringRoster(tx, ev)
		if errors.Is(err, errScorerSyncFrozen) {
			continue
		}
		if err != nil {
			return err
		}
		plan, err := planScorerSync(tx, ev, ev.Employee, r.snapshot, r.tasks, nil, include)
		if err != nil {
			return err
		}
		s.Skipped += len(plan.Warnings)
		s.Drafts += plan.Drafts
		// Leave the whole item/duty group intact when a draft needs an
		// explicit handover. Other items in this assessment can still move.
		if plan.Drafts > 0 {
			type group struct {
				item uint
				duty string
			}
			held := map[group]bool{}
			for _, ch := range plan.Changes {
				if ch.Draft {
					held[group{ch.task.ItemID, ch.ScorerType}] = true
				}
			}
			changes := plan.Changes[:0]
			for _, ch := range plan.Changes {
				if !held[group{ch.task.ItemID, ch.ScorerType}] {
					changes = append(changes, ch)
				}
			}
			plan.Changes = changes
		}
		users, err := r.apply(tx, c, plan)
		if err != nil {
			return err
		}
		s.Changed += len(plan.Changes)
		s.users = append(s.users, users...)
	}
	return nil
}

func changedID(a, b *uint) bool {
	if a == nil || b == nil {
		return a != b
	}
	return *a != *b
}

func (s *scorerSyncSummary) employeeChanged(tx *gorm.DB, c *gin.Context, old models.Employee, current models.Employee) error {
	if !current.IsActive {
		return nil
	}
	if old.DepartmentID != current.DepartmentID || old.Position != current.Position || !old.IsActive {
		return s.run(tx, c, tx.Model(&models.Employee{}).Where("id=?", current.ID), nil, nil)
	}
	if changedID(old.ManagerID, current.ManagerID) {
		return s.run(tx, c, tx.Model(&models.Employee{}).Where("id=?", current.ID), []string{"DIRECT_MANAGER", "DEPARTMENT_MANAGER"}, func(e models.Employee, code string) bool {
			return code == "DIRECT_MANAGER" || isDepartmentHead(tx, e)
		})
	}
	return nil
}

func (s *scorerSyncSummary) departmentChanged(tx *gorm.DB, c *gin.Context, id uint) error {
	subjects := tx.Model(&models.Employee{}).Where("department_id IN ("+models.DepartmentSubtreeSQL+")", id)
	return s.run(tx, c, subjects, []string{"DEPARTMENT_MANAGER"}, func(e models.Employee, _ string) bool {
		return e.DepartmentID == id || (e.ManagerID == nil && isDepartmentHead(tx, e))
	})
}

func (s *scorerSyncSummary) responsibilitiesChanged(tx *gorm.DB, c *gin.Context, rules ...models.EvaluationResponsibility) error {
	var duties, filters []string
	var args []any
	allDepartments := false
	for _, rule := range rules {
		switch {
		case rule.DepartmentID == nil || rule.ScopeType == "company":
			allDepartments = true
		case rule.Code == "DEPARTMENT_MANAGER":
			filters = append(filters, "department_id IN ("+models.DepartmentSubtreeSQL+")")
			args = append(args, *rule.DepartmentID)
		default:
			filters = append(filters, "department_id=?")
			args = append(args, *rule.DepartmentID)
		}
		duties = appendUniqueString(duties, rule.Code)
		if rule.Code == "CTO" && rule.ScopeType == "company" {
			duties = appendUniqueString(duties, "DEPARTMENT_MANAGER")
		}
	}
	subjects := tx.Model(&models.Employee{})
	if !allDepartments {
		subjects = subjects.Where(strings.Join(filters, " OR "), args...)
	}
	return s.run(tx, c, subjects, duties, func(e models.Employee, code string) bool {
		for _, rule := range rules {
			if rule.ProjectID != nil {
				continue
			}
			if code == "DEPARTMENT_MANAGER" && e.ManagerID == nil && isDepartmentHead(tx, e) {
				if rule.Code == "CTO" && rule.ScopeType == "company" {
					return true
				}
				if rule.Code == code && rule.DepartmentID != nil {
					parents, err := models.DepartmentAncestors(tx, e.DepartmentID)
					if err == nil {
						for _, id := range parents {
							if id == *rule.DepartmentID {
								return true
							}
						}
					}
				}
			}
			if rule.Code != code {
				continue
			}
			if rule.ScopeType == "company" {
				return true
			}
			if rule.DepartmentID != nil && *rule.DepartmentID != e.DepartmentID {
				continue
			}
			if rule.ScopeType == "department" {
				return true
			}
			if rule.ScopeType == "position" && (strings.TrimSpace(rule.PositionType) == e.Position || rule.PositionType == canonicalEmployeePosition(tx, e)) {
				return true
			}
		}
		return false
	})
}
