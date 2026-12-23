# 评分人分配接口

指定和同步要求同时具有 `assessment:view`、`assessment:edit`、`responsibility:edit` 权限。员工必须在操作者管理的全公司、部门或部门树范围内。创建或编辑配置仍须具备原操作权限。

## POST /api/evaluations

单人创建时可传 `"scorer_selections": {"PRODUCT_MANAGER": 12, "PM": 34}`。产品经理和项目经理分别选用模板匹配结果中 `scorer_candidates[].scorer_type` 对应的候选员工正整数 ID。省略某个职责时按该职责的全部匹配者分配。服务端重新验证候选人后生成任务。选择无效返回 400，权限不足返回 403，未启用新版流程写入时指定人员返回 409。

## POST /api/evaluations/:id/sync-scorers

请求为 preview、revision、confirm_drafts 和 selections。首次预览传 preview=true。selections 可指定职责 PM 或 PRODUCT_MANAGER 对应的候选员工 ID，0 恢复按职责分配。应用必须提交相同选项及预览返回的 revision，草稿另需 confirm_drafts=true。

响应 data 含 revision、changed、drafts、changes、warnings 和 choices。人员候选只返回编号与姓名。无效请求 400，越权 403，不存在 404，状态、版本或草稿冲突 409，服务异常 500。原配置接口额外返回 scorer_sync 汇总 changed、drafts、skipped。

## 在线会话

事务提交后，前端收到 `access_changed` 时通过 `GET /api/me` 更新当前权限和数据范围。收到 `scorer_assignments_changed` 时重新加载相关待办。单独增加权限不会分配任务，改派任务也不会授予额外权限。
