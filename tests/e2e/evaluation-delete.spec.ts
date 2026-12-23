import { expect, test, type Page } from "@playwright/test"

async function openCompletedEvaluation(page: Page, scenario: "read-only" | "forbidden" | "failure" | "success") {
  const permissions = ["assessment:view", "assessment:approve"]
  if (scenario !== "read-only") permissions.push("assessment:delete")
  const user = { id: 1, name: "审核员", email: "reviewer@example.test", role: "employee", permissions, data_scope: "ALL" }
  const evaluation = {
    id: 101, employee_id: 2, employee: { id: 2, name: "测试员工" },
    template: { id: 1, name: "工程师月度考核" }, period: "monthly", year: 2026, month: 10,
    status: "completed", total_score: 86.4,
  }
  const requests = { deletes: [] as string[], refreshed: false }
  await page.addInitScript(currentUser => {
    localStorage.setItem("__dootask_kpi__auth_token", "mock-token-for-ui-only")
    localStorage.setItem("__dootask_kpi__user_info", JSON.stringify(currentUser))
  }, user)

  // All API calls, including deletes, stay in this browser test.
  await page.route("**/api/**", async route => {
    const request = route.request()
    const { pathname, searchParams } = new URL(request.url())
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,content-type,dootaskauth",
      "access-control-allow-methods": "GET,DELETE,OPTIONS",
    }
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers })
    if (request.method() === "DELETE") {
      requests.deletes.push(pathname)
      if (scenario === "forbidden") {
        return route.fulfill({ status: 403, headers, json: { error: "该评估超出数据范围" } })
      }
      if (scenario !== "success") {
        return route.fulfill({ status: 500, headers, json: { error: "删除评估失败", message: "SQLSTATE 23503" } })
      }
      return route.fulfill({ headers, json: { message: "评估删除成功" } })
    }
    let body: unknown = { data: [], total: 0, totalPages: 1 }
    if (pathname === "/api/settings") body = { data: { system_mode: "standalone" } }
    if (pathname === "/api/me") body = { data: user, permissions, data_scope: user.data_scope }
    if (pathname === "/api/evaluations") {
      const deleted = scenario === "success" && requests.deletes.length > 0
      if (deleted && !searchParams.has("employee_id")) requests.refreshed = true
      const data = deleted || searchParams.has("employee_id") ? [] : [evaluation]
      body = {
        data, total: data.length, page: 1, pageSize: 10, totalPages: 1,
        stats: { total: data.length, pending: 0, completed: data.length, avgScore: data.length ? 86.4 : 0 },
      }
    }
    return route.fulfill({ headers, json: body })
  })
  await page.goto("/evaluations")
  await page.getByRole("tab", { name: "全部绩效" }).click()
  const row = page.getByRole("row").filter({ hasText: "测试员工" })
  await expect(row).toContainText("已完成")
  return { row, requests }
}

async function confirmDeletion(page: Page) {
  await page.getByRole("button", { name: "删除测试员工的考核" }).click()
  await page.getByRole("alertdialog", { name: "确认删除" }).getByRole("button", { name: "确定" }).click()
}

test("仅有审核权限时已完成考核只显示查看按钮", async ({ page }) => {
  const { row } = await openCompletedEvaluation(page, "read-only")
  await expect(row.getByRole("button")).toHaveCount(1)
  await expect(row.getByRole("button", { name: "删除测试员工的考核" })).toHaveCount(0)
})

test("取消删除后不发送请求，确认框说明删除范围", async ({ page }) => {
  const { row, requests } = await openCompletedEvaluation(page, "success")
  await row.getByRole("button", { name: "删除测试员工的考核" }).click()
  const dialog = page.getByRole("alertdialog", { name: "确认删除" })
  await expect(dialog).toContainText("测试员工")
  await expect(dialog).toContainText("2026年10月")
  await expect(dialog).toContainText("签字附件")
  await dialog.getByRole("button", { name: "取消" }).click()
  await expect(dialog).toBeHidden()
  await expect(row).toContainText("86.4")
  expect(requests.deletes).toEqual([])
})

test("后端拒绝越权删除时提示核对权限和数据范围", async ({ page }) => {
  const { requests } = await openCompletedEvaluation(page, "forbidden")
  await confirmDeletion(page)
  await expect(page.getByRole("alertdialog", { name: "删除失败" })).toContainText("权限和数据范围")
  expect(requests.deletes).toEqual(["/api/evaluations/101"])
})

test("删除失败时提示用户并保留已完成的考核", async ({ page }) => {
  const { row, requests } = await openCompletedEvaluation(page, "failure")
  await confirmDeletion(page)
  const alert = page.getByRole("alertdialog", { name: "删除失败" })
  await expect(alert).toContainText("删除考核失败，请稍后重试。")
  await expect(alert).not.toContainText("SQLSTATE")
  await alert.getByRole("button", { name: "确定" }).click()
  await expect(row).toContainText("86.4")
  expect(requests.deletes).toEqual(["/api/evaluations/101"])
})

test("删除成功后刷新全部绩效列表", async ({ page }) => {
  const { row, requests } = await openCompletedEvaluation(page, "success")
  await confirmDeletion(page)
  await expect(page.getByText("考核已删除", { exact: true })).toBeVisible()
  await expect(page.getByText("暂无考核数据", { exact: true })).toBeVisible()
  await expect(row).toHaveCount(0)
  expect(requests.deletes).toEqual(["/api/evaluations/101"])
  expect(requests.refreshed).toBe(true)
})
