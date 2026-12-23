"use client"

import { useEffect, useState } from "react"
import { isAxiosError } from "axios"
import { ArrowRight, Loader2 } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { evaluationApi, type EvaluationScorerSyncPreview, type KPIEvaluation } from "@/lib/api"
import { getPeriodValue } from "@/lib/utils"

type Props = {
  evaluation: KPIEvaluation
  onClose: () => void
  onUpdated: () => void
}

const roleLabels: Record<string, string> = {
  PM: "项目经理",
  PRODUCT_MANAGER: "产品经理",
  DEPARTMENT_MANAGER: "部门负责人",
  DIRECT_MANAGER: "直属负责人",
}

type ScorerChoiceProps = {
  choices: EvaluationScorerSyncPreview["choices"]
  selections: Record<string, number>
  onChange: (next: Record<string, number>) => void
  disabled: boolean
  creating?: boolean
}

export function ScorerChoices({ choices, selections, onChange, disabled, creating }: ScorerChoiceProps) {
  if (!choices.length) return null
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {choices.map(({ scorer_type: type, selected_id, candidates }) => {
        const id = `${creating ? "create" : "sync"}-scorer-${type}`
        return (
          <div key={type} className="min-w-0 space-y-1.5">
            <label htmlFor={id} className="font-medium">{creating && "本次"}{roleLabels[type] || type}</label>
            <Select
              value={String(selections[type] ?? selected_id)}
              onValueChange={value => {
                const next = { ...selections, [type]: Number(value) }
                if (creating && value === "0") delete next[type]
                onChange(next)
              }}
              disabled={disabled}
            >
              <SelectTrigger id={id} className="w-full"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="0">按职责分配（全部匹配者）</SelectItem>
                {candidates.map(candidate => (
                  <SelectItem key={candidate.id} value={String(candidate.id)}>
                    {candidate.name}
                    {candidates.some(other => other.id !== candidate.id && other.name === candidate.name) && ` (#${candidate.id})`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )
      })}
    </div>
  )
}

function syncError(error: unknown) {
  const status = isAxiosError(error) ? error.response?.status : undefined
  if (status === 400) return "候选人已失效，请重新预览并选择评分人。"
  if (status === 403) return "你没有权限同步这条考核的评分人。"
  if (status === 404) return "找不到这条考核，请刷新列表。"
  if (status === 409) return "考核状态已变化，请刷新列表后重试。"
  return "未能获取最新的评分任务，请重新预览。"
}

export function EvaluationScorerSync({ evaluation, onClose, onUpdated }: Props) {
  const [selections, setSelections] = useState<Record<string, number>>({})
  const [choices, setChoices] = useState<EvaluationScorerSyncPreview["choices"]>([])
  const [preview, setPreview] = useState<EvaluationScorerSyncPreview | null>(null)
  const [confirmed, setConfirmed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  const repreview = (next: Record<string, number>, message = "") => {
    setConfirmed(false)
    setPreview(null)
    setError("")
    setNotice(message)
    setSelections(next)
  }

  useEffect(() => {
    let current = true
    evaluationApi.syncScorers(evaluation.id, { preview: true, selections })
      .then(({ data }) => {
        if (!current) return
        setChoices(data.choices || [])
        setPreview(data)
      })
      .catch(error => {
        if (current) setError(syncError(error))
      })
    return () => { current = false }
  }, [evaluation.id, selections])

  const canApply = preview?.revision && preview.changed > 0 && (!preview.drafts || confirmed) && !saving

  const apply = async () => {
    if (!preview || !canApply) return
    setSaving(true)
    try {
      const { data } = await evaluationApi.syncScorers(evaluation.id, {
        preview: false,
        revision: preview.revision,
        selections,
        confirm_drafts: confirmed,
      })
      toast.success(`评分人已同步，更新了 ${data.changed} 项任务`)
      onClose()
      onUpdated()
    } catch (error) {
      if (isAxiosError(error) && error.response?.status === 409) {
        repreview({ ...selections }, "评分任务已变化，请重新核对预览后再同步。")
      } else {
        setPreview(null)
        setConfirmed(false)
        setError(syncError(error))
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !saving) onClose() }}>
      <DialogContent className="sm:max-w-xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>同步评分人</DialogTitle>
          <DialogDescription className="break-words">
            {evaluation.employee?.name || "员工"} · {getPeriodValue(evaluation)} · {evaluation.project_name || "未填写项目名"}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 text-sm">
          <p className="text-muted-foreground">仅调整本次考核中未提交的任务。按职责分配时，同一指标由所有匹配人员评分后取平均。已提交或锁定的评分保持不变。</p>
          <ScorerChoices choices={choices} selections={selections} onChange={repreview} disabled={saving} />
          {notice && <p role="status" className="font-medium">{notice}</p>}
          {error ? (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-destructive">
              {error}
              <Button variant="outline" size="sm" className="text-foreground" onClick={() => repreview({})}>重新预览</Button>
            </div>
          ) : !preview ? (
            <p role="status" className="flex items-center gap-2 py-3 text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />正在预览评分任务…
            </p>
          ) : (
            <>
              {preview.warnings?.length > 0 && (
                <div className="rounded-lg bg-amber-50 p-3 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  <p className="font-medium">以下任务将跳过</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    {preview.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                  </ul>
                </div>
              )}
              {preview.changes?.length > 0 ? (
                <ul className="divide-y rounded-lg border">
                  {preview.changes.map((change, index) => (
                    <li key={index} className="space-y-1.5 px-3 py-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{change.item_name}</span>
                        <span className="text-xs text-muted-foreground">{roleLabels[change.scorer_type] || change.scorer_type}</span>
                        {change.draft && <Badge variant="secondary">含草稿</Badge>}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-muted-foreground">{change.from || "新增任务"}{change.from === change.to && change.from_id !== change.to_id && ` (#${change.from_id})`}</span>
                        {change.from_id === change.to_id && change.from === change.to ? (
                          <span>{choices.find(choice => choice.scorer_type === change.scorer_type)?.selected_id
                            ? "改为指定该评分人"
                            : "恢复按职责分配"}</span>
                        ) : (
                          <>
                            <ArrowRight aria-hidden className="size-4 text-muted-foreground" />
                            <span><span className="sr-only">变更为</span>{change.to || "移除此任务"}{change.from === change.to && change.from_id !== change.to_id && ` (#${change.to_id})`}</span>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="py-2 text-muted-foreground">当前没有需要同步的评分任务。</p>}
              {preview.drafts > 0 && (
                <label className="flex cursor-pointer items-start gap-2 rounded-lg border p-3">
                  <Checkbox className="mt-0.5" checked={confirmed} onCheckedChange={value => setConfirmed(value === true)} disabled={saving} />
                  确认将 {preview.drafts} 项草稿移交给新评分人，保留原分数和评语。
                </label>
              )}
            </>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={saving}>取消</Button>
          <Button onClick={apply} disabled={!canApply}>
            {saving && <Loader2 className="size-4 animate-spin" />}
            {saving ? "正在同步…" : "确认同步"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
