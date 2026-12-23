import { expect, test, type Page } from "@playwright/test"
import type { evaluationApi } from "../../lib/api"

type SyncRequest = Parameters<typeof evaluationApi.syncScorers>[1]

async function openEvaluations(page: Page, scenario: "read-only" | "editable" | "conflict" | "create" = "editable") {
  const permissions = ["assessment:view", "assessment:approve", "assessment:edit"]
  if (scenario !== "read-only") permissions.push("responsibility:edit")
  if (scenario === "create") permissions.push("assessment:create", "employee:view", "responsibility:view", "kpi:view")
  const user = { id: 1, name: "管理员", email: "admin@example.test", role: "employee", data_scope: "ALL", permissions }
  const evaluation = {
    id: 101, employee_id: 2, employee: { id: 2, name: "测试员工" },
    template: { id: 1, name: "项目考核" }, period: "monthly", year: 2026, month: 10,
    status: "scoring", total_score: 0, calculation_version: "weighted-v2", project_name: "北区项目",
  }
  const rows = [
    evaluation,
    { ...evaluation, id: 102, status: "completed" },
    { ...evaluation, id: 103, status: "awaiting_employee_confirmation" },
    { ...evaluation, id: 104, calculation_version: "v1" },
  ]
  const employee = { id: 3, name: "新项目员工", position: "工程师", department: { id: 1, name: "研发部" }, is_active: true }
  const template = { id: 9, name: "研发月度考核", version: 2, calculation_version: "weighted-v2", status: "published", period: "monthly" }
  const requests: SyncRequest[] = []
  let updated = false
  let refreshed = false
  let conflict = scenario === "conflict"
  await page.addInitScript(currentUser => {
    localStorage.setItem("__dootask_kpi__auth_token", "mock-token-for-ui-only")
    localStorage.setItem("__dootask_kpi__user_info", JSON.stringify(currentUser))
  }, user)

  await page.route("**/api/**", async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type,dootaskauth",
      "access-control-allow-methods": "GET,POST,OPTIONS",
    }
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    let body: unknown = { data: [], total: 0, totalPages: 1 }
    if (pathname === "/api/settings") body = { data: { system_mode: "standalone" } }
    if (pathname === "/api/me") body = { data: user, permissions, data_scope: user.data_scope }
    if (scenario === "create") {
      if (pathname === "/api/employees") body = { data: [employee], total: 1 }
      if (pathname === "/api/employees/3") body = { data: employee }
      if (pathname === "/api/templates") body = { data: [template], total: 1 }
      if (pathname === "/api/templates/match-preview" && searchParams.get("employee_id") === "3") {
        body = { data: {
          template, ready: true, workflow_mode: "enabled", scorers: {}, blocking_errors: [],
          scorer_candidates: [
            { scorer_type: "PRODUCT_MANAGER", id: 20, name: "产品甲", email: "p1@example.test" },
            { scorer_type: "PRODUCT_MANAGER", id: 21, name: "产品乙", email: "p2@example.test" },
            { scorer_type: "PM", id: 30, name: "项目经理甲", email: "m1@example.test" },
            { scorer_type: "PM", id: 31, name: "项目经理乙", email: "m2@example.test" },
          ],
        } }
      }
      if (pathname === "/api/evaluations" && request.method() === "POST") {
        return route.fulfill({ status: 201, headers, json: { data: { ...request.postDataJSON(), id: 105 } } })
      }
    }
    if (pathname === "/api/evaluations") {
      const data = searchParams.has("employee_id") ? [] : rows
      if (updated && data.length) refreshed = true
      body = { data, total: data.length, page: 1, pageSize: 10, totalPages: 1 }
    }
    if (pathname === "/api/evaluations/101/sync-scorers" && request.method() === "POST") {
      const payload: SyncRequest = request.postDataJSON()
      requests.push(payload)
      if (!payload.preview && conflict) {
        conflict = false
        return route.fulfill({ status: 409, headers, json: { error: "预览已过期" } })
      }
      if (!payload.preview) updated = true
      const selected = payload.selections?.PRODUCT_MANAGER || 0
      const candidates = [{ id: 20, name: "产品甲" }, { id: 21, name: "产品乙" }]
      const to = candidates.find(person => person.id === selected)?.name || "产品甲、产品乙"
      body = { data: {
        revision: (conflict ? "old-" : "current-") + selected, changed: 1, drafts: 1,
        changes: [{ item_name: "交付质量", scorer_type: "PRODUCT_MANAGER", from: "原评分人", to, draft: true }],
        warnings: ["部门负责人未配置，原任务保留。"],
        choices: [
          { scorer_type: "PRODUCT_MANAGER", selected_id: selected, candidates },
          { scorer_type: "PM", selected_id: 0, candidates: [{ id: 30, name: "项目经理甲" }] },
        ],
      } }
    }
    return route.fulfill({ headers, json: body })
  })

  await page.goto("/evaluations")
  await page.getByRole("tab", { name: "全部绩效" }).click()
  await expect(page.getByRole("row").filter({ hasText: "测试员工" })).toHaveCount(rows.length)
  const button = page.getByRole("button", { name: "同步评分人" })
  const dialog = page.getByRole("dialog", { name: "同步评分人" })
  return { button, dialog, requests, applied: () => requests.filter(item => !item.preview), refreshed: () => refreshed }
}

test("单人创建按项目指定一位产品经理，项目经理沿用职责匹配", async ({ page }) => {
  await openEvaluations(page, "create")
  await page.getByRole("button", { name: "创建考核", exact: true }).click()
  const form = page.getByRole("dialog", { name: "创建新考核" })
  await form.getByRole("button", { name: /选择员工/ }).click()
  const picker = page.getByRole("dialog", { name: /选择员工/ })
  await picker.getByText("新项目员工", { exact: true }).click()
  await picker.getByRole("button", { name: /确定.*1/ }).click()
  await expect(form).toContainText("自动匹配模板：研发月度考核")
  const product = form.getByRole("combobox", { name: "本次产品经理" })
  const project = form.getByRole("combobox", { name: "本次项目经理" })
  await expect(product).toContainText("按职责分配（全部匹配者）")
  await expect(project).toContainText("按职责分配（全部匹配者）")
  await product.click()
  await page.getByRole("option", { name: /产品乙/ }).click()
  await form.getByLabel(/项目名称/).fill("南区巡检项目")
  await expect(project).toContainText("按职责分配（全部匹配者）")
  const created = page.waitForRequest(request =>
    request.method() === "POST" && new URL(request.url()).pathname === "/api/evaluations")
  await form.getByRole("button", { name: "创建", exact: true }).click()
  const payload = (await created).postDataJSON()
  expect(payload).toMatchObject({ employee_id: 3, template_id: 9, project_name: "南区巡检项目" })
  expect(payload.scorer_selections).toEqual({ PRODUCT_MANAGER: 21 })
  await expect(page.getByRole("alertdialog", { name: "创建成功" })).toBeVisible()
})

test("缺少评分职责编辑权限时不显示同步入口", async ({ page }) => {
  const { button, requests } = await openEvaluations(page, "read-only")
  await expect(button).toHaveCount(0)
  expect(requests).toEqual([])
})

test("仅进行中的新版考核可预览，取消不写入", async ({ page }) => {
  const { button, dialog, requests, applied } = await openEvaluations(page)
  await expect(button).toHaveCount(1)
  await button.click()
  await expect(dialog).toContainText("测试员工 · 月度 2026年10月 · 北区项目")
  await expect(dialog).toContainText("原评分人")
  await expect(dialog).toContainText("部门负责人未配置")
  await dialog.getByRole("combobox", { name: "项目经理" }).click()
  await page.getByRole("option", { name: "项目经理甲" }).click()
  await expect(dialog.getByRole("checkbox")).toBeVisible()
  expect(requests.at(-1)).toEqual({ preview: true, selections: { PM: 30 } })
  await dialog.getByRole("button", { name: "取消" }).click()
  await expect(dialog).toBeHidden()
  expect(applied()).toEqual([])
})

test("切换候选人后重新预览并再次确认草稿，保存后刷新列表", async ({ page }) => {
  const { button, dialog, applied, refreshed } = await openEvaluations(page)
  await button.click()
  const apply = dialog.getByRole("button", { name: "确认同步" })
  const confirm = dialog.getByRole("checkbox", { name: /保留原分数和评语/ })
  await expect(apply).toBeDisabled()
  await confirm.check()
  await expect(apply).toBeEnabled()
  await dialog.getByRole("combobox", { name: "产品经理" }).click()
  await page.getByRole("option", { name: "产品乙" }).click()
  await expect(dialog.getByRole("listitem").filter({ hasText: "交付质量" })).toContainText("产品乙")
  await expect(confirm).not.toBeChecked()
  await expect(apply).toBeDisabled()
  await confirm.check()
  await apply.click()
  await expect(dialog).toBeHidden()
  await expect.poll(refreshed).toBe(true)
  expect(applied()).toEqual([{ preview: false, revision: "current-21", selections: { PRODUCT_MANAGER: 21 }, confirm_drafts: true }])
})

test("旧版本冲突后重新预览，保留选项并清除草稿确认", async ({ page }) => {
  const { button, dialog, requests, applied } = await openEvaluations(page, "conflict")
  await button.click()
  await dialog.getByRole("combobox", { name: "产品经理" }).click()
  await page.getByRole("option", { name: "产品甲" }).click()
  const confirm = dialog.getByRole("checkbox")
  const apply = dialog.getByRole("button", { name: "确认同步" })
  await confirm.check()
  await apply.click()
  await expect(dialog).toContainText("评分任务已变化")
  await expect(confirm).toBeVisible()
  await expect(confirm).not.toBeChecked()
  await expect(apply).toBeDisabled()
  expect(requests.at(-1)).toEqual({ preview: true, selections: { PRODUCT_MANAGER: 20 } })
  await confirm.check()
  await apply.click()
  await expect(dialog).toBeHidden()
  expect(applied()).toEqual([
    { preview: false, revision: "old-20", selections: { PRODUCT_MANAGER: 20 }, confirm_drafts: true },
    { preview: false, revision: "current-20", selections: { PRODUCT_MANAGER: 20 }, confirm_drafts: true },
  ])
})
