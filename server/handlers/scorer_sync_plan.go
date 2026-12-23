package handlers

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"dootask-kpi-server/models"
	"gorm.io/gorm"
)

// An explicit choice is local to one assessment. It must survive the next
// automatic refresh while the selected employee still matches this duty.
const selectedScorerRule = "assessment_selected"

type syncScorersRequest struct {
	Preview       bool            `json:"preview"`
	Revision      string          `json:"revision"`
	ConfirmDrafts bool            `json:"confirm_drafts"`
	Selections    map[string]uint `json:"selections"`
}

type scorerCandidate struct {
	ID   uint   `json:"id"`
	Name string `json:"name"`
}
type scorerChoice struct {
	ScorerType string            `json:"scorer_type"`
	SelectedID uint              `json:"selected_id"`
	Candidates []scorerCandidate `json:"candidates"`
}

type scorerChange struct {
	ItemName   string `json:"item_name"`
	ScorerType string `json:"scorer_type"`
	FromID     uint   `json:"from_id"`
	ToID       uint   `json:"to_id"`
	From       string `json:"from"`
	To         string `json:"to"`
	Draft      bool   `json:"draft"`
	task       models.EvaluationScoringTask
	source     string
}

type scorerSyncPlan struct {
	Revision string         `json:"revision"`
	Changed  int            `json:"changed"`
	Drafts   int            `json:"drafts"`
	Choices  []scorerChoice `json:"choices"`
	Changes  []scorerChange `json:"changes"`
	Warnings []string       `json:"warnings"`
}

func canMoveScoringTask(t models.EvaluationScoringTask) bool {
	return t.LockedAt == nil && t.SubmittedAt == nil && (t.Status == "pending" || t.Status == "in_progress" || t.Status == "rejected")
}

func hasScoringDraft(t models.EvaluationScoringTask) bool {
	return t.Status != "pending" || t.Score != nil || t.Comment != "" || t.NotApplicable
}

func newSyncPlan() *scorerSyncPlan {
	return &scorerSyncPlan{Choices: []scorerChoice{}, Changes: []scorerChange{}, Warnings: []string{}}
}

func (p *scorerSyncPlan) warn(text string) {
	p.Warnings = appendUniqueString(p.Warnings, text)
}

// Plan separately per item AND duty. Sharing an employee across two duties
// never merges their scores. A submitted item does not get a second score
// simply because its original author was replaced.
func (p *scorerSyncPlan) planGroup(item workflowSnapshotItem, tasks []models.EvaluationScoringTask, users []models.Employee, source string) {
	duty := tasks[0].ScorerType
	label := item.Name + "（" + scorerTypeLabel(duty) + "）"
	desired := make(map[uint]string, len(users))
	for _, u := range users {
		desired[u.ID] = u.Name
	}
	var obsolete, kept []models.EvaluationScoringTask
	frozen := 0
	for _, t := range tasks {
		_, matches := desired[t.ScorerUserID]
		delete(desired, t.ScorerUserID)
		if !canMoveScoringTask(t) {
			if !matches {
				frozen++
			}
			continue
		}
		if matches {
			kept = append(kept, t)
		} else {
			obsolete = append(obsolete, t)
		}
	}
	if len(kept)+len(obsolete) == 0 {
		return
	}
	var missing []uint
	for _, u := range users {
		if _, ok := desired[u.ID]; ok {
			missing = append(missing, u.ID)
		}
	}
	if frozen > 0 && len(missing) > len(obsolete) {
		p.warn(label + "已有提交或锁定的评分，保留现有分配，避免重复计分。")
		return
	}
	// Prefer transferring a draft over throwing it away when reducing
	// headcount. A draft is never deleted or merged into another task.
	sort.SliceStable(obsolete, func(i, j int) bool { return hasScoringDraft(obsolete[i]) && !hasScoringDraft(obsolete[j]) })
	drafts := 0
	for _, t := range obsolete {
		if hasScoringDraft(t) {
			drafts++
		}
	}
	add := func(t models.EvaluationScoringTask, id uint, name string) {
		draft := t.ID != 0 && t.ScorerUserID != id && hasScoringDraft(t)
		if draft {
			p.Drafts++
		}
		p.Changes = append(p.Changes, scorerChange{ItemName: item.Name, ScorerType: duty, FromID: t.ScorerUserID, ToID: id, From: t.Scorer.Name, To: name, Draft: draft, task: t, source: source})
	}
	// The only remaining candidate can already own an empty slot.
	// Free it first, then transfer the original draft with its ID and content.
	if drafts == 1 && len(missing) == 0 && len(users) == 1 && len(kept) == 1 && !hasScoringDraft(kept[0]) {
		add(kept[0], 0, "")
		desired[users[0].ID] = users[0].Name
		missing = append(missing, users[0].ID)
		kept = nil
	}
	if drafts > len(missing) || drafts > 0 && len(missing) > 1 {
		p.warn(label + "的草稿无法唯一移交，已保留原任务，请核对评分人。")
		return
	}
	for _, t := range kept {
		if (t.SourceRule == selectedScorerRule) != (source == selectedScorerRule) {
			add(t, t.ScorerUserID, t.Scorer.Name)
		}
	}
	for i, t := range obsolete {
		if i < len(missing) {
			add(t, missing[i], desired[missing[i]])
		} else {
			add(t, 0, "")
		}
	}
	for i := len(obsolete); i < len(missing); i++ {
		add(models.EvaluationScoringTask{EvaluationID: tasks[0].EvaluationID, ItemID: item.ID, ScorerType: duty, Required: tasks[0].Required, Sequence: tasks[0].Sequence}, missing[i], desired[missing[i]])
	}
}

func planScorerSync(tx *gorm.DB, ev models.KPIEvaluation, employee models.Employee, snapshot parsedEvaluationSnapshot,
	tasks []models.EvaluationScoringTask, selections map[string]uint, include func(string) bool) (*scorerSyncPlan, error) {
	p := newSyncPlan()
	items := map[uint]workflowSnapshotItem{}
	for _, item := range snapshot.Items {
		items[item.ID] = item
	}
	duties := map[string][]models.EvaluationScoringTask{}
	var codes []string
	ignored := map[string]bool{}
	for _, t := range tasks {
		if include != nil {
			if _, ok := ignored[t.ScorerType]; !ok {
				ignored[t.ScorerType] = !include(t.ScorerType)
			}
			if ignored[t.ScorerType] {
				continue
			}
		}
		if _, ok := items[t.ItemID]; !ok {
			return nil, errScorerSyncFrozen
		}
		if _, ok := duties[t.ScorerType]; !ok {
			codes = append(codes, t.ScorerType)
		}
		duties[t.ScorerType] = append(duties[t.ScorerType], t)
	}
	for code := range selections {
		if (code != "PM" && code != "PRODUCT_MANAGER") || len(duties[code]) == 0 {
			return nil, errInvalidScorer
		}
	}
	for _, code := range codes {
		rows := duties[code]
		active := false
		var pinned uint
		for _, t := range rows {
			if canMoveScoringTask(t) {
				active = true
				if t.SourceRule == selectedScorerRule {
					pinned = t.ScorerUserID
				}
			}
		}
		choiceID, explicit := selections[code]
		if !active {
			if explicit && choiceID != 0 {
				return nil, errInvalidScorer
			}
			continue
		}
		users, source, err := resolveScorerUsersByResponsibility(tx, employee, code)
		if err != nil || len(users) == 0 {
			if explicit && choiceID != 0 {
				return nil, errInvalidScorer
			}
			p.warn(scorerTypeLabel(code) + "没有可用的接任人，原任务保留，请检查职责和组织设置。")
			continue
		}
		if code == "PRODUCT_MANAGER" || code == "PM" {
			if !explicit {
				choiceID = pinned
			}
			choice := scorerChoice{ScorerType: code}
			var selected models.Employee
			for _, u := range users {
				choice.Candidates = append(choice.Candidates, scorerCandidate{u.ID, u.Name})
				if u.ID == choiceID {
					selected = u
				}
			}
			if choiceID != 0 && selected.ID == 0 {
				if explicit {
					return nil, errInvalidScorer
				}
				if len(users) == 1 {
					selected = users[0]
				} else {
					p.Choices = append(p.Choices, choice)
					p.warn(scorerTypeLabel(code) + "原指定人员已失效，请重新指定一人。")
					continue
				}
			}
			choice.SelectedID = selected.ID
			p.Choices = append(p.Choices, choice)
			if selected.ID != 0 {
				users = []models.Employee{selected}
				source = selectedScorerRule
			}
		}
		// Ordered by item_id, id at load time.
		for len(rows) > 0 {
			end := 1
			for end < len(rows) && rows[end].ItemID == rows[0].ItemID {
				end++
			}
			p.planGroup(items[rows[0].ItemID], rows[:end], users, source)
			rows = rows[end:]
		}
	}
	p.Changed = len(p.Changes)
	// Include identities and versions even when two candidates share a name.
	signature := strings.Builder{}
	fmt.Fprintf(&signature, "%d:%s:%s;", ev.ID, ev.Status, snapshot.Checksum)
	for _, t := range tasks {
		fmt.Fprintf(&signature, "%d:%d:%d:%s;", t.ID, t.ScorerUserID, t.Version, t.Status)
	}
	for _, ch := range p.Changes {
		fmt.Fprintf(&signature, "%d:%d:%s;", ch.task.ID, ch.ToID, ch.source)
	}
	b, err := json.Marshal(struct {
		Plan       *scorerSyncPlan
		Selections map[string]uint `json:",omitempty"`
	}{p, selections})
	if err != nil {
		return nil, err
	}
	p.Revision = fmt.Sprintf("%x", sha256.Sum256(append([]byte(signature.String()), b...)))
	return p, nil
}

// Restrict only the two project-facing duties. Resolve from current rules,
// never trust candidate lists or names supplied by the browser.
func selectInitialScorers(assignments []workflowScoringAssignment, choices map[string]uint) ([]workflowScoringAssignment, error) {
	kept := make([]workflowScoringAssignment, 0, len(assignments))
	matched := map[string]bool{}
	for _, a := range assignments {
		if id, ok := choices[a.ScorerType]; ok {
			if id != a.UserID {
				continue
			}
			a.SourceRule = selectedScorerRule
			matched[a.ScorerType] = true
		}
		kept = append(kept, a)
	}
	for code := range choices {
		if (code != "PRODUCT_MANAGER" && code != "PM") || !matched[code] {
			return nil, errInvalidScorer
		}
	}
	return kept, nil
}
