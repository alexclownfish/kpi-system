import { expect, test, type Page } from "@playwright/test"

async function mockSession(page: Page, id: number) {
  const user = { id, name: "测试用户", email: "user@example.test", role: "employee", permissions: ["assessment:view"], data_scope: "SELF" }
  await page.addInitScript(saved => {
    localStorage.setItem("__dootask_kpi__auth_token", "mock-session")
    localStorage.setItem("__dootask_kpi__user_info", JSON.stringify(saved))
    class MockStream {
      static readonly CLOSED = 2
      readyState = 1
      onopen?: () => void
      onerror?: (event: Event) => void
      onmessage?: (event: MessageEvent) => void
      emit = (event: Event) => this.onmessage?.(new MessageEvent("message", {
        data: JSON.stringify({ type: (event as CustomEvent).detail, data: { timestamp: "test" } }),
      }))
      fail = () => {
        this.readyState = MockStream.CLOSED
        this.onerror?.(new Event("error"))
      }
      constructor() {
        window.addEventListener("test-notification", this.emit)
        window.addEventListener("test-close-stream", this.fail)
        sessionStorage.setItem("stream-count", String(Number(sessionStorage.getItem("stream-count")) + 1))
        queueMicrotask(() => {
          if (this.readyState === MockStream.CLOSED) return
          this.onopen?.()
          this.emit(new CustomEvent("connected", { detail: "connected" }))
        })
      }
      close() {
        this.readyState = MockStream.CLOSED
        window.removeEventListener("test-notification", this.emit)
        window.removeEventListener("test-close-stream", this.fail)
      }
    }
    Object.defineProperty(window, "EventSource", { value: MockStream })
  }, user)
  return user
}

test("权限变更刷新原会话和待办，临时请求失败保留未提交输入", async ({ page }) => {
  const user = await mockSession(page, 42)
  let mode: "initial" | "failure" | "updated" = "initial"
  let count = 1
  await page.route("**/api/**", async route => {
    const path = new URL(route.request().url()).pathname
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization,content-type,dootaskauth" }
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    if (path === "/api/me") {
      if (mode === "failure") return route.fulfill({ status: 503, headers, json: { error: "暂时不可用" } })
      const changed = mode === "updated"
      return route.fulfill({ headers, json: {
        data: { ...user, role: changed ? "pm" : user.role },
        permissions: changed ? [...user.permissions, "role:view"] : user.permissions,
        data_scope: changed ? "DEPARTMENT" : user.data_scope,
      } })
    }
    if (path === "/api/settings") return route.fulfill({ headers, json: { data: { system_mode: "standalone" } } })
    return route.fulfill({ headers, json: { count: path === "/api/evaluations/pending/count" ? count : 0 } })
  })
  const signal = (type: string) => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent("test-notification", { detail }))
  }, type)
  await page.goto("/settings")
  await page.getByRole("button", { name: "修改密码" }).click()
  const field = page.getByLabel("当前密码", { exact: true })
  const roles = page.getByRole("link", { name: "用户角色" })
  const pending = page.getByRole("link", { name: /考核管理/ })
  await field.fill("unsaved-test-input")
  await expect(pending).toContainText("1")
  await expect(roles).toHaveCount(0)
  const streams = await page.evaluate(() => sessionStorage.getItem("stream-count"))
  mode = "failure"
  const failure = page.waitForResponse(response => response.url().endsWith("/api/me") && response.status() === 503)
  await signal("access_changed")
  await failure
  await expect(field).toHaveValue("unsaved-test-input")
  mode = "updated"
  count = 2
  await signal("access_changed")
  await expect(roles).toBeVisible()
  await expect(pending).toContainText("2")
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("__dootask_kpi__user_info")!))).toMatchObject({
    role: "pm", data_scope: "DEPARTMENT",
  })
  count = 3
  await signal("scorer_assignments_changed")
  await expect(pending).toContainText("3")
  await expect(field).toHaveValue("unsaved-test-input")
  expect(await page.evaluate(() => sessionStorage.getItem("stream-count"))).toBe(streams)

  // A disconnected tab should catch up on changed permissions once, then
  // continue receiving reassignment notifications through the new stream.
  mode = "initial"
  await page.evaluate(() => {
    window.dispatchEvent(new Event("test-close-stream"))
    window.dispatchEvent(new Event("test-close-stream"))
  })
  await expect(roles).toHaveCount(0)
  count = 4
  await signal("scorer_assignments_changed")
  await expect(pending).toContainText("4")
  await expect(field).toHaveValue("unsaved-test-input")
  expect(await page.evaluate(() => Number(sessionStorage.getItem("stream-count")))).toBe(Number(streams) + 1)
})

test("任务改派后新旧评分人的待我评分列表在原会话刷新", async ({ page, browser }) => {
  const newScorer = await browser.newPage()
  let owner = 42
  try {
    for (const [tab, id] of [[page, 42], [newScorer, 43]] as const) {
      const user = await mockSession(tab, id)
      await tab.route("**/api/**", async route => {
        const { pathname, searchParams } = new URL(route.request().url())
        let body: unknown = { data: [], total: 0, totalPages: 1 }
        if (pathname === "/api/me") body = { data: user, permissions: user.permissions, data_scope: user.data_scope }
        if (pathname === "/api/settings") body = { data: { system_mode: "standalone" } }
        if (pathname === "/api/evaluations" && searchParams.get("assigned_to_me") === "true" && owner === id) {
          body = { data: [{ id: 11, employee_id: 7, employee: { id: 7, name: "交接测试员工" }, period: "monthly", year: 2026, month: 10,
            status: "scoring", calculation_version: "weighted-v2" }], total: 1, totalPages: 1 }
        }
        return route.fulfill({ json: body })
      })
      await tab.goto("/evaluations")
      await tab.getByRole("tab", { name: "待我评分" }).click()
    }
    const assigned = (tab: Page) => tab.getByRole("row").filter({ hasText: "交接测试员工" })
    await expect(assigned(page)).toHaveCount(1)
    await expect(assigned(newScorer)).toHaveCount(0)
    owner = 43
    for (const tab of [page, newScorer]) {
      await tab.evaluate(() => window.dispatchEvent(new CustomEvent("test-notification", { detail: "scorer_assignments_changed" })))
    }
    await expect(assigned(page)).toHaveCount(0)
    await expect(assigned(newScorer)).toHaveCount(1)
  } finally {
    await newScorer.close()
  }
})
