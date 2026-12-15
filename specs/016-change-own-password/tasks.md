# 本人修改密码

## Phase 1 规格
- [x] T001 核对 specs/016-change-own-password/spec.md、plan.md、contracts/password.md 的本人权限、数据升级与校验范围。

## Phase 2 测试基础
- [x] T002 在 server/handlers/change_password_test.go 和 server/routes/routes_test.go 建立真实认证、本人改密和拒绝场景回归，包括并发和审计失败。

## Phase 3 US1 修改后登录
- [x] T003 [P] [US1] 在 server/routes/routes.go、server/handlers/change_password.go 实现改密契约、bcrypt 和事务审计，验证新旧密码登录结果。
- [x] T004 [P] [US1] 在 app/settings/page.tsx、app/settings/change-password.tsx、lib/api.ts、app/help/page.tsx 实现表单、清除会话、错误提示和使用说明，检查普通员工可见性。

## Phase 4 US2 本人范围和旧会话
- [x] T005 [US2] 在 server/models/models.go、server/models/database_test.go、server/handlers/auth.go、server/handlers/employee.go 为改密与重置维护凭据版本并限制资料同步字段，验证旧令牌拒绝及其他员工隔离。
- [x] T006 [US2] 在 server/handlers/sse.go 拒绝失效令牌并关闭旧连接，验证改密和重新连接。

## Phase 5 验收
- [x] T007 依照 specs/016-change-own-password/quickstart.md 核对 server/go.mod 中的间接依赖，运行 Go、类型、生产构建和浏览器回归，核对需求覆盖。

T001 → T002 → T003 与 T004 并行 → T005 → T006 → T007。US1 验收从系统设置修改并重新登录，US2 验收错误、并发和旧会话失效。
