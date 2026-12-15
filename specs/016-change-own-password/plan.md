# 本人密码修改实施计划

2026-12-14 · [需求](spec.md) · [接口](contracts/password.md)

## 设计

1. 在 Gin 的受保护路由新增 PUT /api/me/password，账号取自经过验证的 JWT。只允许独立模式且已有本地密码的在职账号。
2. 用 bcrypt 校验和加密，事务内比较并交换当前凭据版本，连同审计记录提交。版本由用户改密和管理员重置共同推进。限定 DooTask 资料同步写入列。
3. 登录时将版本写入 JWT，普通请求、刷新和 SSE 共用激活及版本校验。改密关闭本进程的旧通知连接，防止并发建连漏检。
4. Next.js 系统设置增加个人修改密码表单。前端比较两次新密码，处理提交状态、错误和成功退出。沿用现有主题、路由与消息组件。

## 技术环境与结构

Go 1.23、GORM、SQLite / PostgreSQL，Next.js 15、React 19 和 TypeScript。服务端入口在 server/routes、server/handlers，员工模型在 server/models；设置页在 app/settings，API 在 lib/api.ts。每次只处理一个账号，耗时的密码校验和加密在事务外完成。

## 宪章检查

设计前后均满足六项要求。服务端认证和本人范围独立于管理权限，错误有操作反馈，权限、凭据和审计都有回归测试。增量字段默认值兼容旧数据。只改正式代码目录。验证见 [quickstart](quickstart.md)。
