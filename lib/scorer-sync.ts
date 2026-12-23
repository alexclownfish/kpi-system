import type { ScorerSyncSummary } from "@/lib/api"

export function scorerSyncMessage(summary?: ScorerSyncSummary): string {
  if (!summary) return ""
  const parts: string[] = []
  if (summary.changed) parts.push(`已同步 ${summary.changed} 项评分任务。`)
  if (summary.drafts) parts.push(`${summary.drafts} 项草稿等待确认移交。`)
  if (summary.skipped) parts.push("有任务未能自动同步，已保留原分配。")
  if (summary.drafts || summary.skipped) parts.push("请由管理员到「考核管理」中打开「同步评分人」核对。")
  return parts.join("")
}
