# 交付任务

## 基础
- [X] T001 在 server/handlers/scorer_sync.go 定义范围、状态、冲突和审计边界

## 自动交接
- [X] T002 [US1] 在 server/handlers/{employee,department,evaluation_responsibility}.go 调用同步，更新配置页结果提示
- [X] T003 [US1] 在 server/handlers/scorer_sync_test.go 验证任务、原分、并发、历史和数据范围

## 手动指定
- [X] T004 [US2] 在 server/routes/routes.go 和 server/handlers/scorer_sync.go 完成预览、指定、草稿确认和应用
- [X] T005 [P] [US2] 在 app/evaluations/page.tsx、lib/api.ts 和 components/evaluation-scorer-sync.tsx 提供入口及预览
- [X] T006 [US2] 在 tests/e2e/evaluation-scorer-sync.spec.ts 验证选择、移交和拒绝
- [X] T009 [US2] 在单人创建表单和 server/handlers/{kpi,evaluation_template,scorer_sync_plan}.go 支持预先选人，验证只向所选人员分配该职责

## 会话更新
- [X] T007 [P] [US3] 复用 server/handlers/sse.go、lib/auth-context.tsx、lib/notification-context.tsx 刷新权限和待办，测试刷新行为

## 验收
- [X] T008 执行 specs/017-live-scorer-sync/quickstart.md 自动化验证并复核规则
