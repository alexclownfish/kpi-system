"use client"

import { useState, useEffect, useMemo, useRef, useCallback } from "react"
import { isAxiosError } from "axios"
import { usePathname, useRouter, useSearchParams } from "next/navigation"
import Link from "next/link"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogBody, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import {
  Plus,
  Eye,
  Award,
  CheckCircle,
  Clock,
  Star,
  Edit2,
  Save,
  MessageCircle,
  Lock,
  Globe,
  Trash2,
  RefreshCcw,
  Loader2,
  XCircle,
  Zap,
  Download,
  Upload,
  FileSignature,
  Settings2,
} from "lucide-react"
import {
  getApiErrorMessage as getErrorMessage,
  getApiErrorCode,
  getApiErrorDetails,
  getApiErrorRequestId,
  evaluationApi,
  scoreApi,
  templateApi,
  commentApi,
  invitationApi,
  performanceRuleApi,
  employeeApi,
  exportApi,
  finalScoreImportApi,
  type KPIEvaluation,
  type KPIScore,
  type KPITemplate,
  type EvaluationComment,
  type EvaluationInvitation,
  type InvitedScore,
  type PaginatedResponse,
  type EvaluationPaginationParams,
  type EvaluationPaginatedResponse,
  type EvaluationStats,
  type PerformanceRule,
  type EvaluationConfirmation,
  type EvaluationSignoffSupplement,
  type FinalScoreImportPreview,
  type EvaluationTemplateMatchPreview,
} from "@/lib/api"
import { useAuth } from "@/lib/auth-context"
import { useAppContext } from "@/lib/app-context"
import { useUnreadContext } from "@/lib/unread-context"
import { useNotification } from "@/lib/notification-context"
import { generateInputPlaceholder, getPeriodValue, isUnknown, scoreInputValidation, formatScore } from "@/lib/utils"
import { EmployeeCombobox, EmployeeSelector } from "@/components/employee-selector"
import { EvaluationScoringTaskList } from "@/components/evaluation-scoring-task-list"
import { EvaluationScorerSync, ScorerChoices } from "@/components/evaluation-scorer-sync"
import { EvaluationSelfScoreList } from "@/components/evaluation-self-score-list"
import { Pagination, usePagination } from "@/components/pagination"
import { LoadingInline } from "@/components/loading"
import { toast } from "sonner"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { downloadUrl } from "@dootask/tools"
import { downloadExportFile, getExportDownloadRequestId } from "@/lib/export-download"
import { canRegisterPaperSignoff } from "@/lib/evaluation-signoff"

// 计算上个月和对应年份的函数
const getLastMonth = () => {
  const now = new Date()
  const currentMonth = now.getMonth() + 1 // 1-12
  const currentYear = now.getFullYear()
  
  if (currentMonth === 1) {
    // 如果当前是1月，上个月是12月，年份减1
    return { month: 12, year: currentYear - 1 }
  } else {
    // 否则月份减1，年份不变
    return { month: currentMonth - 1, year: currentYear }
  }
}

function describeExportFailure(error: unknown, fallback: string): string {
  const message = getErrorMessage(error, fallback)
  const code = getApiErrorCode(error)
  const details = getApiErrorDetails(error)
  const requestId = getApiErrorRequestId(error) || getExportDownloadRequestId(error)
  const diagnostics = [
    code ? `错误码：${code}` : "",
    typeof details?.result_version === "number" ? `结果版本：V${details.result_version}` : "",
    requestId ? `请求 ID：${requestId}` : "",
  ].filter(Boolean)
  const guidance = details?.retry_guidance || (details?.retryable ? "请稍后重试。" : "")
  return [message, guidance, diagnostics.length ? diagnostics.join("；") : ""].filter(Boolean).join("\n")
}

export default function EvaluationsPage() {
  const { Alert, Confirm, getStatusBadge, isTouch } = useAppContext()
  const { refreshUnreadEvaluations } = useUnreadContext()
  const { user: currentUser, isManager, isHR, hasPermission } = useAuth()
  const { onMessage } = useNotification()
  const detailsRef = useRef<HTMLDivElement>(null)

  const isNewWorkflowEvaluation = (evaluation: KPIEvaluation) =>
    evaluation.calculation_version === "weighted-v2" ||
    ["draft", "self_evaluating", "scoring", "awaiting_review", "awaiting_employee_confirmation", "rejected", "cancelled"].includes(evaluation.status)

  const [evaluations, setEvaluations] = useState<KPIEvaluation[]>([])
  const [deletingId, setDeletingId] = useState<number | null>(null)
  const [templates, setTemplates] = useState<KPITemplate[]>([])
  const [dialogOpen, setDialogOpen] = useState(false)
  const [isCreatingEvaluation, setIsCreatingEvaluation] = useState(false)
  const creatingEvaluationRef = useRef(false)
  const [scoreDialogOpen, setScoreDialogOpen] = useState(false)
  const [submitObjectionDialogOpen, setSubmitObjectionDialogOpen] = useState(false) // 员工提交异议对话框
  const [handleObjectionDialogOpen, setHandleObjectionDialogOpen] = useState(false) // HR处理异议对话框
  const [selectedEvaluation, setSelectedEvaluation] = useState<KPIEvaluation | null>(null)
  const [syncEvaluation, setSyncEvaluation] = useState<KPIEvaluation | null>(null)
  const canSyncScorers = hasPermission("assessment:view") && hasPermission("assessment:edit") &&
    hasPermission("responsibility:edit") && ["ALL", "DEPARTMENT", "DEPARTMENT_TREE"].includes(currentUser?.data_scope || "")
  const [scores, setScores] = useState<KPIScore[]>([])
  const [activeTab, setActiveTab] = useState("details")
  const showsCanonicalSummary = selectedEvaluation ? isNewWorkflowEvaluation(selectedEvaluation) : false

  const [isSubmittingSelfEvaluation, setIsSubmittingSelfEvaluation] = useState(false)
  const [isSubmittingObjection, setIsSubmittingObjection] = useState(false)
  const [confirmation, setConfirmation] = useState<EvaluationConfirmation | null>(null)
  const [signoffSupplements, setSignoffSupplements] = useState<EvaluationSignoffSupplement[]>([])
  const [assignmentRevision, setAssignmentRevision] = useState(0)
  const [workflowTaskSummary, setWorkflowTaskSummary] = useState<{
    workflow_state: string
    completion: { required: number; submitted: number; blocking: number }
  } | null>(null)
  const [workSummaryForm, setWorkSummaryForm] = useState({
    work_summary: "",
    work_risks: "",
    support_needed: "",
    next_plan: "",
  })
  const [savingWorkSummary, setSavingWorkSummary] = useState(false)
  const [paperDialogOpen, setPaperDialogOpen] = useState(false)
  const [paperSignedAt, setPaperSignedAt] = useState("")
  const [paperRemark, setPaperRemark] = useState("")
  const [paperFile, setPaperFile] = useState<File | null>(null)
  const [isExportingResult, setIsExportingResult] = useState(false)
  const [isConfirmingResult, setIsConfirmingResult] = useState(false)
  const [isSubmittingPaper, setIsSubmittingPaper] = useState(false)
  const [supplementDialogOpen, setSupplementDialogOpen] = useState(false)
  const [supplementSignedAt, setSupplementSignedAt] = useState("")
  const [supplementRemark, setSupplementRemark] = useState("")
  const [supplementFile, setSupplementFile] = useState<File | null>(null)
  const [isSubmittingSupplement, setIsSubmittingSupplement] = useState(false)
  const [batchDialogOpen, setBatchDialogOpen] = useState(false)
  const [batchFile, setBatchFile] = useState<File | null>(null)
  const [batchPreview, setBatchPreview] = useState<FinalScoreImportPreview | null>(null)
  const [batchBusy, setBatchBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  
  // 员工提交异议表单状态
  const [submitObjectionForm, setSubmitObjectionForm] = useState({
    reason: "",
  })
  
  // HR处理异议表单状态
  const [handleObjectionForm, setHandleObjectionForm] = useState({
    adjustedScore: "",
    reason: "",
  })

  // 分页相关状态
  const [paginationData, setPaginationData] = useState<EvaluationPaginatedResponse | null>(null)
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [employeeFilter, setEmployeeFilter] = useState<string>("all")
  
  // 统计数据状态（从后端获取的汇总数据）
  const [statsData, setStatsData] = useState<EvaluationStats | null>(null)

  // 添加绩效视图Tab相关状态
  const [viewTab, setViewTab] = useState<"my" | "team" | "all" | "assigned">("my") // 默认显示我的绩效

  // 使用分页Hook
  const { currentPage, pageSize, setCurrentPage, handlePageSizeChange, resetPagination } = usePagination(10)

  // 绩效评论相关状态
  const [comments, setComments] = useState<EvaluationComment[]>([]) // 评论列表
  const [commentsPaginationData, setCommentsPaginationData] = useState<PaginatedResponse<EvaluationComment> | null>(
    null
  )
  const [isLoadingComments, setIsLoadingComments] = useState<boolean>(false) // 是否正在加载评论

  // 评论分页Hook
  const {
    currentPage: commentsCurrentPage,
    pageSize: commentsPageSize,
    setCurrentPage: setCommentsCurrentPage,
    handlePageSizeChange: handleCommentsPageSizeChange,
  } = usePagination(5) // 评论每页5条
  const [newComment, setNewComment] = useState<string>("") // 新评论内容
  const [newCommentPrivate, setNewCommentPrivate] = useState<boolean>(false) // 新评论是否私有
  const [isAddingComment, setIsAddingComment] = useState<boolean>(false) // 是否正在添加评论
  const [isSavingComment, setIsSavingComment] = useState<boolean>(false) // 是否正在保存评论
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null) // 正在编辑的评论ID
  const [editingCommentContent, setEditingCommentContent] = useState<string>("") // 编辑中的评论内容
  const [editingCommentPrivate, setEditingCommentPrivate] = useState<boolean>(false) // 编辑中的评论是否私有

  // 绩效规则状态
  const [performanceRule, setPerformanceRule] = useState<PerformanceRule | null>(null)
  const performanceRuleEnabled = performanceRule?.enabled ?? false

  // Popover 状态控制
  const [openPopovers, setOpenPopovers] = useState<{ [key: string]: boolean }>({}) // 控制每个Popover的开关状态

  // 邀请评分相关状态
  const [invitations, setInvitations] = useState<EvaluationInvitation[]>([]) // 邀请列表
  const [invitationDialogOpen, setInvitationDialogOpen] = useState(false) // 邀请对话框开关
  const [invitationScores, setInvitationScores] = useState<{ [key: number]: InvitedScore[] }>({}) // 邀请评分结果
  const [isCreatingInvitation, setIsCreatingInvitation] = useState(false) // 是否正在创建邀请
  const [invitationForm, setInvitationForm] = useState({
    invitee_ids: [] as number[],
    message: "",
  }) // 邀请表单
  
  const lastMonthData = getLastMonth()
  const [batchFilter, setBatchFilter] = useState({
    period: "monthly",
    year: lastMonthData.year,
    month: lastMonthData.month,
    quarter: Math.floor((lastMonthData.month - 1) / 3) + 1,
  })
  const [formData, setFormData] = useState({
    employee_ids: [] as string[],
    template_id: "",
    period: "monthly",
    year: lastMonthData.year,
    month: lastMonthData.month,
    quarter: Math.floor((lastMonthData.month - 1) / 3) + 1,
    project_name: "",
    allocation_ratio: "",
  })
  const [templatePreview, setTemplatePreview] = useState<EvaluationTemplateMatchPreview | null>(null)
  const [newScorers, setNewScorers] = useState<Record<string, number>>({})
  const initialChoices = canSyncScorers && formData.employee_ids.length === 1 &&
    templatePreview?.workflow_mode === "enabled" && templatePreview.ready &&
    String(templatePreview.template.id) === formData.template_id
    ? ["PRODUCT_MANAGER", "PM"].map(code => ({
        scorer_type: code,
        selected_id: 0,
        candidates: (templatePreview.scorer_candidates || []).filter(person => person.scorer_type === code),
      })).filter(choice => choice.candidates.length > 1)
    : []
  const [templatePreviewLoading, setTemplatePreviewLoading] = useState(false)
  const [templatePreviewError, setTemplatePreviewError] = useState("")

  // 一键创建考核对话框状态
  const [quickCreateDialogOpen, setQuickCreateDialogOpen] = useState(false)
  const [quickCreateSourceMonth, setQuickCreateSourceMonth] = useState<string>("") // 源月份（基于哪个月的模板）
  const [quickCreateTargetMonth, setQuickCreateTargetMonth] = useState<string>("") // 目标月份（创建哪个月的考核）
  const [quickCreateAvailableMonths, setQuickCreateAvailableMonths] = useState<
    Array<{ year: number; month: number; label: string }>
  >([])
  const [quickCreateLoading, setQuickCreateLoading] = useState(false)

  // 获取评估列表
  const fetchEvaluations = useCallback(async () => {
    try {
      setLoading(true)
      setError(null)

      const params: EvaluationPaginationParams = {
        page: currentPage,
        pageSize: pageSize,
      }

      if (statusFilter && statusFilter !== "all") {
        params.status = statusFilter
      }

      // 根据Tab和角色设置员工筛选
      if (viewTab === "assigned") {
        params.assigned_to_me = true
      } else if (viewTab === "my") {
        // 我的绩效：只显示自己的
        params.employee_id = currentUser?.id.toString()
      } else if (viewTab === "team") {
        // 团队绩效：根据角色显示自己的团队
        if (currentUser?.data_scope === "DEPARTMENT_TREE") {
          // The backend enforces the full subtree, not just the actor's department.
          if (/^department:/.test(employeeFilter)) {
            params.department_id = employeeFilter.replace("department:", "")
          } else if (employeeFilter && employeeFilter !== "all") {
            params.employee_id = employeeFilter
          }
        } else if (isHR) {
          // HR：团队 = 自己所在部门 + 直属下级（可跨部门）
          if (!currentUser?.department_id) {
            // 没有设置部门：只查询直属下级
            params.manager_id = currentUser?.id.toString()
          } else {
            // 同时查询本部门和直属下级
            params.department_id = currentUser.department_id.toString()
            params.manager_id = currentUser?.id.toString()
          }

          // 允许按具体员工进一步筛选
          if (employeeFilter && employeeFilter !== "all" && !/^department:/.test(employeeFilter)) {
            params.employee_id = employeeFilter
          }
        } else if (isManager) {
          // 主管：团队 = 自己所在部门 + 直属下级（可跨部门）
          if (!currentUser?.department_id) {
            // 没有设置部门：只查询直属下级
            params.manager_id = currentUser?.id.toString()
          } else {
            // 同时查询本部门和直属下级
            params.department_id = currentUser.department_id.toString()
            params.manager_id = currentUser?.id.toString()
          }

          // 允许按具体员工进一步筛选
          if (employeeFilter && employeeFilter !== "all") {
            if (/^department:/.test(employeeFilter)) {
              params.department_id = employeeFilter.replace("department:", "")
            } else {
              params.employee_id = employeeFilter
            }
          }
        } else {
          // 其他角色访问团队视图时，退化为只看自己
          params.employee_id = currentUser?.id.toString()
        }
      } else if (viewTab === "all") {
        // 全部绩效：仅HR可用
        if (isHR) {
          if (/^department:/.test(employeeFilter)) {
            params.department_id = employeeFilter.replace("department:", "")
          } else if (employeeFilter && employeeFilter !== "all") {
            params.employee_id = employeeFilter
          }
        } else if (isManager) {
          // 非预期访问时，主管退化为团队绩效
          params.manager_id = currentUser?.id.toString()
        } else {
          params.employee_id = currentUser?.id.toString()
        }
      }

      const response = await evaluationApi.getAll(params)
      setEvaluations(response.data || [])
      setPaginationData(response)
      setStatsData(response.stats || null)
      refreshUnreadEvaluations()
    } catch (error) {
      console.error("获取评估列表失败:", error)
      setError("获取评估列表失败，请刷新重试")
      setEvaluations([])
      setPaginationData(null)
      setStatsData(null)
    } finally {
      setLoading(false)
    }
  }, [currentUser, currentPage, pageSize, statusFilter, employeeFilter, viewTab, isHR, isManager, refreshUnreadEvaluations])

  // 获取模板列表
  const fetchTemplates = async () => {
    try {
      const response = await templateApi.getAll()
      setTemplates(response.data || [])
    } catch (error) {
      console.error("获取模板列表失败:", error)
      setTemplates([])
    }
  }

  // 获取评估详情和分数
  const fetchEvaluationScores = async (evaluationId: number) => {
    try {
      const response = await scoreApi.getByEvaluation(evaluationId)
      setScores(response.data || [])
    } catch (error) {
      console.error("获取评估详情失败:", error)
    }
  }

  const fetchWorkflowTaskSummary = async (evaluationId: number) => {
    try {
      const response = await evaluationApi.getScoringTasks(evaluationId)
      setWorkflowTaskSummary({ workflow_state: response.data.workflow_state, completion: response.data.completion })
    } catch {
      setWorkflowTaskSummary(null)
    }
  }

  // 获取邀请列表
  const fetchInvitations = async (evaluationId: number) => {
    try {
      const response = await invitationApi.getByEvaluation(evaluationId)
      setInvitations(response.data || [])

      // 获取每个邀请的评分结果
      const scoresData: { [key: number]: InvitedScore[] } = {}
      for (const invitation of response.data || []) {
        if (invitation.status === "completed") {
          try {
            const scoresResponse = await invitationApi.getScores(invitation.id)
            scoresData[invitation.id] = scoresResponse.data || []
          } catch (error) {
            console.error(`获取邀请${invitation.id}的评分失败:`, error)
          }
        }
      }
      setInvitationScores(scoresData)
    } catch (error) {
      console.error("获取邀请列表失败:", error)
      setInvitations([])
    }
  }

  const fetchPerformanceRule = useCallback(async () => {
    if (!isHR) {
      setPerformanceRule(null)
      return
    }

    try {
      const response = await performanceRuleApi.get()
      setPerformanceRule(response.data || null)
    } catch (error) {
      console.error("获取绩效规则失败:", error)
      setPerformanceRule(null)
    }
  }, [isHR])

  // 创建邀请
  const handleCreateInvitation = async () => {
    if (!selectedEvaluation || invitationForm.invitee_ids.length === 0) {
      Alert("创建失败", "请选择要邀请的人员")
      return
    }

    // 检查是否邀请自己
    if (invitationForm.invitee_ids.includes(currentUser?.id || 0)) {
      Alert("创建失败", "不能邀请自己进行评分")
      return
    }

    // 检查是否邀请被评估员工本人
    if (selectedEvaluation?.employee?.id && invitationForm.invitee_ids.includes(selectedEvaluation.employee.id)) {
      Alert("创建失败", "不能邀请考核员工本人进行评分")
      return
    }

    // 检查是否有重复邀请
    const existingInviteeIds = invitations.map(inv => inv.invitee_id)
    const duplicateIds = invitationForm.invitee_ids.filter(id => existingInviteeIds.includes(id))

    if (duplicateIds.length > 0) {
      Alert("创建失败", "选择的人员中包含已邀请过的人员，请重新选择")
      return
    }

    try {
      setIsCreatingInvitation(true)
      await invitationApi.create(selectedEvaluation.id, invitationForm)

      // 刷新邀请列表
      await fetchInvitations(selectedEvaluation.id)

      // 重置表单
      setInvitationForm({
        invitee_ids: [],
        message: "",
      })
      setInvitationDialogOpen(false)

      toast.success("邀请创建成功")
    } catch (error) {
      console.error("创建邀请失败:", error)
      const errorMessage = getErrorMessage(error, "创建邀请失败，请重试")
      Alert("创建失败", errorMessage)
    } finally {
      setIsCreatingInvitation(false)
    }
  }

  // 撤销邀请
  const handleCancelInvitation = async (invitationId: number) => {
    if (!selectedEvaluation) return

    const confirmed = await Confirm("确认撤销", "确定要撤销这个邀请吗？")
    if (!confirmed) return

    try {
      await invitationApi.cancel(invitationId)
      await fetchInvitations(selectedEvaluation.id)
      toast.success("邀请已撤销")
    } catch (error) {
      console.error("撤销邀请失败:", error)
      const errorMessage = getErrorMessage(error, "撤销邀请失败，请重试")
      Alert("撤销失败", errorMessage)
    }
  }

  // 重新邀请
  const handleReinvite = async (invitationId: number) => {
    if (!selectedEvaluation) return

    const confirmed = await Confirm("确认重新邀请", "确定要重新邀请这个人吗？")
    if (!confirmed) return

    try {
      await invitationApi.reinvite(invitationId)
      await fetchInvitations(selectedEvaluation.id)
      toast.success("重新邀请成功")
    } catch (error) {
      console.error("重新邀请失败:", error)
      const errorMessage = getErrorMessage(error, "重新邀请失败，请重试")
      Alert("重新邀请失败", errorMessage)
    }
  }

  // 删除邀请
  const handleDeleteInvitation = async (invitationId: number) => {
    if (!selectedEvaluation) return

    // 当考核完成时，不允许删除邀请评分
    if (selectedEvaluation.status === "completed") {
      Alert("提示", "考核已完成，不能删除邀请评分")
      return
    }

    const confirmed = await Confirm("确认删除", "确定要删除这个邀请吗？此操作无法撤销。")
    if (!confirmed) return

    try {
      // 检查删除的邀请是否是已完成的邀请
      const deletedInvitation = invitations.find(inv => inv.id === invitationId)
      const wasCompleted = deletedInvitation?.status === "completed"
      
      await invitationApi.delete(invitationId)
      await fetchInvitations(selectedEvaluation.id)
      
      // 如果删除的是已完成的邀请，且评估处于pending_confirm状态，且启用了绩效规则
      // 后端会自动重新计算HR评分，需要刷新评估和评分数据
      if (wasCompleted && selectedEvaluation.status === "pending_confirm" && performanceRuleEnabled) {
        // 刷新评估数据以获取重新计算后的HR评分和总分
        const updatedEvaluation = await evaluationApi.getById(selectedEvaluation.id)
        setSelectedEvaluation(updatedEvaluation.data)
        // 刷新评分数据
        await fetchEvaluationScores(selectedEvaluation.id)
        toast.success("邀请删除成功，HR评分已重新计算")
      } else {
        toast.success("邀请删除成功")
      }
    } catch (error) {
      console.error("删除邀请失败:", error)
      const errorMessage = getErrorMessage(error, "删除邀请失败，请重试")
      Alert("删除失败", errorMessage)
    }
  }

  // 优化后的项目邀请评分函数
  const itemInvitationScores = (itemId: number) => {
    // 返回所有包含该itemId评分的邀请及其对应评分
    return Object.entries(invitationScores)
      .map(([invitationId, scores]) => {
        const invitation = invitations.find(inv => inv.id === Number(invitationId))
        const invitationScore = scores.find(s => s.item_id === itemId)
        if (invitation && invitationScore) {
          return { invitation, invitationScore }
        }
        return null
      })
      .filter(Boolean) as { invitation: EvaluationInvitation, invitationScore: InvitedScore }[]
  }

  // 获取项目平均分
  const itemAverageScore = (score: KPIScore) => {
    const scores = itemInvitationScores(score.item_id)
    const totalScore = (score.manager_score ?? 0) + (score.self_score ?? 0) + scores.reduce((acc, score) => acc + (score.invitationScore.score ?? 0), 0)
    return formatScore(totalScore / (scores.length + 2))
  }

  // 监听实时通知消息
  useEffect(() => {
    const unsubscribe = onMessage((message) => {
      if (message.type === "connected" || message.type === "heartbeat") {
        return
      }

      const messageType = message.type
      const eventData = message.data
      if (messageType === "scorer_assignments_changed") {
        void fetchEvaluations()
        if (selectedEvaluation && scoreDialogOpen) {
          setAssignmentRevision(value => value + 1)
          void fetchWorkflowTaskSummary(selectedEvaluation.id)
        }
        return
      }

      // 只有业务通知消息才有这些属性
      if (messageType.includes("evaluation")) {
        // 刷新评估列表
        fetchEvaluations()
        
        // 如果当前正在查看的评估被更新，刷新详情
        if (selectedEvaluation && 'id' in eventData && eventData.id === selectedEvaluation.id) {
          fetchEvaluationScores(selectedEvaluation.id)
          // 更新选中的评估状态
          if ('payload' in eventData) {
            setSelectedEvaluation(prev => prev ? { ...prev, ...eventData.payload } : null)
          }
        }
      }

      // 处理邀请相关通知
      if (messageType.includes("invitation")) {
        // 如果正在查看评估详情且涉及邀请，刷新邀请数据
        if (selectedEvaluation && 'employee_id' in eventData && eventData.employee_id === selectedEvaluation.employee_id) {
          fetchInvitations(selectedEvaluation.id)
        }
      }

      // 处理评分相关通知
      if (messageType.includes("score")) {
        // 如果正在查看评估详情，刷新评分数据
        if (selectedEvaluation && 'employee_id' in eventData && eventData.employee_id === selectedEvaluation.employee_id) {
          fetchEvaluationScores(selectedEvaluation.id)
        }
      }
    })

    return unsubscribe
  }, [fetchEvaluations, onMessage, selectedEvaluation, scoreDialogOpen])

  useEffect(() => {
    fetchEvaluations()
  }, [fetchEvaluations])

  useEffect(() => {
    fetchTemplates()
  }, [])

  useEffect(() => {
    setNewScorers({})
    const employeeId = formData.employee_ids.length === 1 ? Number(formData.employee_ids[0]) : 0
    if (!employeeId) {
      setTemplatePreview(null)
      setTemplatePreviewLoading(false)
      setFormData(current => ({ ...current, template_id: "" }))
      setTemplatePreviewError(formData.employee_ids.length > 1 ? "批量选择多个员工时，请确认他们的岗位适用同一模板。" : "")
      return
    }
    let cancelled = false
    setTemplatePreview(null)
    setFormData(current => ({ ...current, template_id: "" }))
    setTemplatePreviewLoading(true)
    setTemplatePreviewError("")
    templateApi.previewMatch(employeeId, formData.period)
      .then(response => {
        if (cancelled) return
        setTemplatePreview(response.data)
        setTemplatePreviewError(response.data.blocking_errors?.join("；") || "")
        setFormData(current => ({ ...current, template_id: String(response.data.template.id) }))
      })
      .catch(error => {
        if (!cancelled) {
          setTemplatePreview(null)
          setTemplatePreviewError(getErrorMessage(error, "暂未匹配到已发布模板"))
        }
      })
      .finally(() => { if (!cancelled) setTemplatePreviewLoading(false) })
    return () => { cancelled = true }
  }, [formData.employee_ids, formData.period])

  useEffect(() => {
    fetchPerformanceRule()
  }, [fetchPerformanceRule])

  // 当对话框打开时，重置表单为上个月
  useEffect(() => {
    if (dialogOpen) {
      const lastMonthReset = getLastMonth()
      setFormData(prev => ({
        ...prev,
        year: lastMonthReset.year,
        month: lastMonthReset.month,
        quarter: Math.floor((lastMonthReset.month - 1) / 3) + 1,
      }))
    }
  }, [dialogOpen])

  useEffect(() => {
    if (isHR && selectedEvaluation) {
      fetchPerformanceRule()
    }
  }, [isHR, selectedEvaluation, fetchPerformanceRule])

  // 切换Tab时重置筛选和分页
  const handleTabChange = (tab: "my" | "team" | "all" | "assigned") => {
    setViewTab(tab)
    setStatusFilter("all")
    setEmployeeFilter("all")
    resetPagination()
  }

  // 打开一键创建考核对话框
  const handleQuickCreateOpen = async () => {
    try {
      // 获取过去12个月有考核记录的月份
      const now = new Date()
      const monthsWithEvaluations: Array<{ year: number; month: number; label: string }> = []

      // 并行查询过去12个月的考核记录
      const promises = []
      for (let i = 1; i <= 12; i++) {
        const targetDate = new Date(now.getFullYear(), now.getMonth() - i, 1)
        const year = targetDate.getFullYear()
        const month = targetDate.getMonth() + 1
        promises.push(
          evaluationApi
            .getAll({
              period: "monthly",
              year: year.toString(),
              month: month.toString(),
              pageSize: 1, // 只需要判断是否有记录
            })
            .then(response => ({ year, month, hasData: (response.data?.length ?? 0) > 0 }))
        )
      }

      const results = await Promise.all(promises)

      results.forEach(({ year, month, hasData }) => {
        if (hasData) {
          monthsWithEvaluations.push({
            year,
            month,
            label: `${year}年${month}月`,
          })
        }
      })

      if (monthsWithEvaluations.length === 0) {
        Alert("提示", "没有找到任何月份有考核记录，无法一键创建")
        return
      }

      // 设置默认选择：源月份默认选最近有记录的月份，目标月份默认选上个月
      const defaultSource = monthsWithEvaluations[0] // 最近有记录的月份
      const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1)
      const defaultTarget = { year: lastMonth.getFullYear(), month: lastMonth.getMonth() + 1 }

      setQuickCreateAvailableMonths(monthsWithEvaluations)
      setQuickCreateSourceMonth(`${defaultSource.year}-${defaultSource.month}`)
      setQuickCreateTargetMonth(`${defaultTarget.year}-${defaultTarget.month}`)
      setQuickCreateDialogOpen(true)
    } catch (error) {
      console.error("获取月份列表失败:", error)
      Alert("错误", "获取月份列表失败，请重试")
    }
  }

  // 确认一键创建考核
  const handleQuickCreateConfirm = async () => {
    try {
      const [sourceYear, sourceMonth] = quickCreateSourceMonth.split("-").map(Number)
      const [targetYear, targetMonth] = quickCreateTargetMonth.split("-").map(Number)

      // 获取源月份的考核记录
      setQuickCreateLoading(true)
      const response = await evaluationApi.getAll({
        period: "monthly",
        year: sourceYear.toString(),
        month: sourceMonth.toString(),
        pageSize: 1000,
      })

      const sourceEvaluations = response.data || []

      if (sourceEvaluations.length === 0) {
        Alert("提示", `${sourceYear}年${sourceMonth}月没有考核记录，无法创建`)
        return
      }

      // 按模板和员工分组，获取唯一的模板和员工组合（排除已离职员工）
      const templateEmployeeMap = new Map<string, Set<string>>()
      sourceEvaluations.forEach(evaluation => {
        if (evaluation.template_id && evaluation.employee_id && evaluation.employee?.is_active !== false) {
          const templateKey = evaluation.template_id.toString()
          if (!templateEmployeeMap.has(templateKey)) {
            templateEmployeeMap.set(templateKey, new Set())
          }
          templateEmployeeMap.get(templateKey)!.add(evaluation.employee_id.toString())
        }
      })

      if (templateEmployeeMap.size === 0) {
        Alert("提示", `${sourceYear}年${sourceMonth}月没有有效的考核记录（已离职员工已排除），无法创建`)
        return
      }

      // 获取目标月份的考核记录，用于检查是否已存在
      const targetMonthResponse = await evaluationApi.getAll({
        period: "monthly",
        year: targetYear.toString(),
        month: targetMonth.toString(),
        pageSize: 1000,
      })

      const targetEvaluations = targetMonthResponse.data || []

      // 构建目标月已存在的考核记录集合（格式：templateId-employeeId）
      const existingEvaluations = new Set<string>()
      targetEvaluations.forEach(evaluation => {
        if (evaluation.template_id && evaluation.employee_id) {
          const key = `${evaluation.template_id}-${evaluation.employee_id}`
          existingEvaluations.add(key)
        }
      })

      // 过滤掉已存在的考核记录
      const toCreate: Array<{ templateId: string; employeeId: string }> = []
      templateEmployeeMap.forEach((employeeIds, templateId) => {
        employeeIds.forEach(employeeId => {
          const key = `${templateId}-${employeeId}`
          if (!existingEvaluations.has(key)) {
            toCreate.push({ templateId, employeeId })
          }
        })
      })

      if (toCreate.length === 0) {
        Alert("提示", `${targetYear}年${targetMonth}月所有员工的考核记录已存在，无需创建`)
        return
      }

      // 为每个模板和员工组合创建新的考核
      const promises: Promise<{ data: KPIEvaluation }>[] = []

      toCreate.forEach(({ templateId, employeeId }) => {
        promises.push(
          evaluationApi.create({
            employee_id: parseInt(employeeId),
            template_id: parseInt(templateId),
            period: "monthly",
            year: targetYear,
            month: targetMonth,
            status: "pending",
            total_score: 0,
            final_comment: "",
            has_objection: false,
            objection_reason: "",
          })
        )
      })

      await Promise.all(promises)

      setQuickCreateDialogOpen(false)
      fetchEvaluations()
      Alert(
        "创建成功",
        `已为 ${toCreate.length} 个员工创建 ${targetYear}年${targetMonth}月考核（基于 ${sourceYear}年${sourceMonth}月模板）`
      )
    } catch (error) {
      console.error("一键创建失败:", error)
      const errorMessage = getErrorMessage(error, "一键创建考核失败，请重试")
      Alert("创建失败", errorMessage)
    } finally {
      setQuickCreateLoading(false)
    }
  }

  // 创建新评估
  const handleCreateEvaluation = async (e: React.FormEvent) => {
    e.preventDefault()
    if (creatingEvaluationRef.current) return

    // 验证是否至少选择了一个员工
    if (formData.employee_ids.length === 0) {
      Alert("验证失败", "请至少选择一个员工进行考核")
      return
    }

    // 验证是否选择了模板
    if (!formData.template_id) {
      Alert("验证失败", "请选择考核模板")
      return
    }
    const projectName = formData.project_name.trim()
    const allocationRatio = formData.allocation_ratio.trim() === "" ? undefined : Number(formData.allocation_ratio) / 100
    if (allocationRatio !== undefined && (!Number.isFinite(allocationRatio) || allocationRatio < 0 || allocationRatio > 1)) {
      Alert("验证失败", "项目投入占比必须在 0–100% 之间")
      return
    }

    creatingEvaluationRef.current = true
    setIsCreatingEvaluation(true)
    try {
      // 获取当前选中的模板信息
      const selectedTemplate = templates.find(t => t.id.toString() === formData.template_id)
      const templateName = selectedTemplate?.name || "考核"

      // 查询已存在的考核记录
      const existingEvaluations: KPIEvaluation[] = []
      const queryPromises = formData.employee_ids.map(employeeId =>
        evaluationApi.getAll({
          employee_id: employeeId,
          year: formData.year.toString(),
          month: formData.period === "monthly" ? formData.month?.toString() : undefined,
          quarter: formData.period === "quarterly" ? formData.quarter?.toString() : undefined,
          pageSize: 100, // 获取所有相关考核记录
        })
      )

      const queryResults = await Promise.all(queryPromises)
      queryResults.forEach(result => {
        if (result.data) {
          existingEvaluations.push(...result.data)
        }
      })

      // 获取员工信息（用于显示员工姓名）
      const employeeInfoPromises = formData.employee_ids.map(employeeId =>
        employeeApi.getById(parseInt(employeeId))
      )
      const employeeInfoResults = await Promise.all(employeeInfoPromises)
      const employeeMap = new Map<number, string>()
      employeeInfoResults.forEach((result: { data?: { id: number; name: string } }) => {
        if (result.data) {
          employeeMap.set(result.data.id, result.data.name)
        }
      })

      // 检查是否有完全相同的考核（同一员工、同一年、同一月、同一模板）
      const duplicateSameTemplate: Array<{ employeeId: string; employeeName: string }> = []
      // 检查是否有不同模板的考核（同一员工、同一年、同一月，但模板不同）
      const duplicateDifferentTemplate: Array<{ employeeId: string; employeeName: string; templateName: string }> = []

      formData.employee_ids.forEach(employeeId => {
        const employeeNumId = parseInt(employeeId)
        const employeeName = employeeMap.get(employeeNumId) || "未知员工"

        // 查找该员工在同一年同一月的所有考核
        const employeeEvaluations = existingEvaluations.filter(
          evaluation =>
            evaluation.employee_id === employeeNumId &&
            evaluation.year === formData.year &&
            (formData.period === "monthly"
              ? evaluation.month === formData.month
              : formData.period === "quarterly"
                ? evaluation.quarter === formData.quarter
                : true) // 年度考核不需要检查月份或季度
        )

        if (employeeEvaluations.length > 0) {
          // 检查是否有完全相同的模板
          const sameTemplateEval = employeeEvaluations.find(
            evaluation => evaluation.template_id.toString() === formData.template_id && (evaluation.project_name || "").trim() === projectName
          )

          if (sameTemplateEval) {
            // 存在完全相同的考核
            duplicateSameTemplate.push({ employeeId, employeeName })
          } else {
            // 存在不同模板的考核
            const otherTemplateEval = employeeEvaluations[0]
            const otherTemplate = templates.find(t => t.id === otherTemplateEval.template_id)
            duplicateDifferentTemplate.push({
              employeeId,
              employeeName,
              templateName: otherTemplate?.name || "未知考核",
            })
          }
        }
      })

      // 根据考核周期生成周期描述
      const periodText =
        formData.period === "monthly"
          ? "本月"
          : formData.period === "quarterly"
            ? `本季度（${formData.year}年Q${formData.quarter}）`
            : `本年（${formData.year}年）`

      // 如果有完全相同的考核，提示错误并阻止创建
      if (duplicateSameTemplate.length > 0) {
        const employeeNames = duplicateSameTemplate.map(d => d.employeeName).join("、")
        const message =
          formData.period === "monthly"
            ? `本月${employeeNames}已存在${templateName}绩效考核`
            : `${periodText}${employeeNames}已存在${templateName}绩效考核`
        Alert("创建失败", message)
        return
      }

      // 如果有不同模板的考核，提示确认是否继续创建
      if (duplicateDifferentTemplate.length > 0) {
        const duplicateMessages = duplicateDifferentTemplate.map(d => {
          if (formData.period === "monthly") {
            return `本月${d.employeeName}已存在${d.templateName}绩效考核`
          } else {
            return `${periodText}${d.employeeName}已存在${d.templateName}绩效考核`
          }
        })
        const message = `${duplicateMessages.join("\n")}\n\n是否继续创建？`

        const confirmed = await Confirm("确认创建", message)
        if (!confirmed) {
          return
        }
      }

      // 为每个选中的员工创建评估（排除已存在相同模板的）
      const employeesToCreate = formData.employee_ids.filter(employeeId => {
        const employeeNumId = parseInt(employeeId)
        const employeeEvaluations = existingEvaluations.filter(
          evaluation =>
            evaluation.employee_id === employeeNumId &&
            evaluation.year === formData.year &&
            (formData.period === "monthly"
              ? evaluation.month === formData.month
              : formData.period === "quarterly"
                ? evaluation.quarter === formData.quarter
                : true)
        )
        return !employeeEvaluations.some(evaluation => evaluation.template_id.toString() === formData.template_id && (evaluation.project_name || "").trim() === projectName)
      })

      if (employeesToCreate.length === 0) {
        const periodText =
          formData.period === "monthly"
            ? `本月（${formData.year}年${formData.month}月）`
            : formData.period === "quarterly"
              ? `本季度（${formData.year}年Q${formData.quarter}）`
              : `本年（${formData.year}年）`
        Alert("提示", `所选员工${periodText}已存在相同的绩效考核，无需创建`)
        return
      }

      const promises = employeesToCreate.map(employeeId =>
        evaluationApi.create({
          employee_id: parseInt(employeeId),
          template_id: parseInt(formData.template_id),
          period: formData.period,
          year: formData.year,
          month: formData.period === "monthly" ? formData.month : undefined,
          quarter: formData.period === "quarterly" ? formData.quarter : undefined,
          project_name: projectName || undefined,
          scorer_selections: initialChoices.length && Object.keys(newScorers).length ? newScorers : undefined,
          allocation_ratio: allocationRatio,
          status: "pending",
          total_score: 0,
          final_comment: "",
          has_objection: false,
          objection_reason: "",
        })
      )

      await Promise.all(promises)

      fetchEvaluations()
      setDialogOpen(false)
      // 重置表单时，月份和年份设置为上个月
      const lastMonthReset = getLastMonth()
      setFormData({
        employee_ids: [],
        template_id: "",
        period: "monthly",
        year: lastMonthReset.year,
        month: lastMonthReset.month,
        quarter: Math.floor((lastMonthReset.month - 1) / 3) + 1,
        project_name: "",
        allocation_ratio: "",
      })

      // 成功提示
      const skippedCount = formData.employee_ids.length - employeesToCreate.length
      let successMessage = `已为 ${employeesToCreate.length} 个员工创建考核`
      if (skippedCount > 0) {
        successMessage += `（已跳过 ${skippedCount} 个已存在的考核）`
      }
      Alert("创建成功", successMessage)
    } catch (error) {
      console.error("创建评估失败:", error)
      const errorMessage = getErrorMessage(error, "创建考核失败，请重试")
      Alert("创建失败", errorMessage)
    } finally {
      creatingEvaluationRef.current = false
      setIsCreatingEvaluation(false)
    }
  }

  // 验证评分范围
  const validateScore = (score: string, maxScore: number): { isValid: boolean; message?: string } => {
    if (score === "") {
      return { isValid: false, message: "请输入评分" }
    }

    const numScore = parseFloat(score)
    if (isNaN(numScore)) {
      return { isValid: false, message: "请输入有效的数字" }
    }

    if (maxScore < 0) {
      if (numScore > 0) {
        return { isValid: false, message: "评分不能大于0" }
      }
      if (numScore < maxScore) {
        return { isValid: false, message: `评分不能小于${maxScore}` }
      }
    } else if (maxScore > 0) {
      if (numScore < 0) {
        return { isValid: false, message: "评分不能小于0" }
      }
      if (numScore > maxScore) {
        return { isValid: false, message: `评分不能超过${maxScore}分` }
      }
    }

    return { isValid: true }
  }

  // 找到下一个未评分的项目
  const findNextUnscored = (currentScoreId: number, type: "self" | "manager" | "hr"): number | null => {
    const currentIndex = scores.findIndex(s => s.id === currentScoreId)
    if (currentIndex === -1) return null

    // 从当前项目的下一个开始查找
    for (let i = currentIndex + 1; i < scores.length; i++) {
      const score = scores[i]
      if (type === "self" && isUnknown(score.self_score)) {
        return score.id
      }
      if (type === "manager" && isUnknown(score.manager_score)) {
        return score.id
      }
      if (type === "hr" && isUnknown(score.hr_score)) {
        return score.id
      }
    }

    // 如果没找到，从头开始查找
    for (let i = 0; i < currentIndex; i++) {
      const score = scores[i]
      if (type === "self" && isUnknown(score.self_score)) {
        return score.id
      }
      if (type === "manager" && isUnknown(score.manager_score)) {
        return score.id
      }
      if (type === "hr" && isUnknown(score.hr_score)) {
        return score.id
      }
    }

    return null
  }

  // 滚动到指定的评分项目
  const scrollToNextUnscored = (currentScoreId: number, type?: "self" | "manager" | "hr") => {
    const nextUnscored = !type ? currentScoreId : findNextUnscored(currentScoreId, type)
    if (!nextUnscored) {
      return
    }

    // 使用 setTimeout 确保DOM已更新
    setTimeout(() => {
      const element = detailsRef.current?.querySelector(`[data-score-id="${nextUnscored}"]`) as HTMLElement
      if (!element) {
        return
      }
      element.scrollIntoView({
        behavior: "smooth",
        block: "center",
        inline: "nearest",
      })
    }, 100)
  }

  // 从 Popover 保存评分
  const handleSaveScoreFromPopover = async (
    scoreId: number,
    type: "self" | "manager" | "hr",
    scoreValue: string,
    commentValue: string
  ) => {
    try {
      // 获取当前编辑的评分项目
      const currentScore = scores.find(s => s.id === scoreId)
      if (!currentScore) {
        Alert("保存失败", "评分项目不存在")
        return
      }

      const maxScore = currentScore.item?.max_score ?? 0
      const validation = validateScore(scoreValue, maxScore)

      if (!validation.isValid) {
        Alert("输入错误", validation.message || "评分输入无效")
        return
      }

      const numericScore = parseFloat(scoreValue)
      if (type === "self") {
        await scoreApi.updateSelf(scoreId, { self_score: numericScore, self_comment: commentValue })
      } else if (type === "manager") {
        await scoreApi.updateManager(scoreId, { manager_score: numericScore, manager_comment: commentValue })
      } else if (type === "hr") {
        await scoreApi.updateHR(scoreId, { hr_score: numericScore, hr_comment: commentValue })
      }

      if (selectedEvaluation) {
        await fetchEvaluationScores(selectedEvaluation.id)
        fetchEvaluations()
      }

      // 关闭 Popover
      const popoverKey = `${scoreId}-${type}`
      setOpenPopovers(prev => ({
        ...prev,
        [popoverKey]: false,
      }))

      // 延迟执行 scrollToNextUnscored，确保 Popover 关闭动画完成
      setTimeout(() => {
        scrollToNextUnscored(scoreId, type)
      }, 100)

      toast.success("评分保存成功")
    } catch (error) {
      console.error("更新评分失败:", error)
      const errorMessage = getErrorMessage(error, "更新评分失败，请重试")
      Alert("保存失败", errorMessage)
    }
  }

  // 完成阶段
  const handleCompleteStage = async (evaluationId: number, stage: string) => {
    // 验证状态流转
    if (selectedEvaluation) {
      const validationError = validateStageTransition(selectedEvaluation, stage)
      if (validationError) {
        Alert("验证失败", validationError)
        return
      }
    }

    if (stage === "self" && selectedEvaluation && isNewWorkflowEvaluation(selectedEvaluation)) {
      const missing = scores.filter(score => score.item?.required && isUnknown(score.self_score))
      if (missing.length) { await Alert("自评未完成", `还有 ${missing.length} 个必填指标未评分`); return }
      if (!(await Confirm("完成自评", "确定提交自评并进入模板评分阶段吗？"))) return
      try {
        setIsSubmittingSelfEvaluation(true)
        await evaluationApi.advanceWorkflow(evaluationId, selectedEvaluation.status)
        const response = await evaluationApi.getById(evaluationId)
        setSelectedEvaluation(response.data)
        await fetchWorkflowTaskSummary(evaluationId)
        await fetchEvaluationScores(evaluationId)
        await fetchEvaluations()
        toast.success("自评已提交")
      } catch (error) { await Alert("提交失败", getErrorMessage(error, "自评提交失败")) }
      finally { setIsSubmittingSelfEvaluation(false) }
      return
    }

    // 自评阶段的特殊处理
    if (stage === "self") {
      // 检查是否所有项目都已自评
      const uncompletedItems = scores.filter(score => isUnknown(score.self_score))
      if (uncompletedItems.length > 0) {
        await Alert("自评", `请先完成所有项目的自评。还有 ${uncompletedItems.length} 个项目未评分。`)
        scrollToNextUnscored(uncompletedItems[0].id)
        return
      }

      // 确认提交自评
      const result = await Confirm("自评", "确定要提交自评吗？提交后将无法修改。")
      if (!result) {
        return
      }

      setIsSubmittingSelfEvaluation(true)
    }

    // 上级评分阶段的特殊处理
    if (stage === "manager") {
      // 检查是否所有项目都已进行主管评分
      const uncompletedItems = scores.filter(score => isUnknown(score.manager_score))
      if (uncompletedItems.length > 0) {
        await Alert("主管评分", `请先完成所有项目的主管评分。还有 ${uncompletedItems.length} 个项目未评分。`)
        scrollToNextUnscored(uncompletedItems[0].id)
        return
      }

      // 确认提交主管评分
      const confirmMessage = performanceRuleEnabled
        ? "确定要提交主管评分吗？提交后系统将根据绩效规则自动计算HR评分并进入员工确认阶段。"
        : "确定要提交主管评分吗？提交后将无法修改，评估将进入HR审核阶段。"
      const result = await Confirm("主管评分", confirmMessage)
      if (!result) {
        return
      }
    }

    // HR审核阶段的特殊处理
    if (stage === "hr") {
      // 如果启用了绩效规则，检查是否有未完成的邀请评分
      if (performanceRuleEnabled) {
        const hasPendingInvitations = invitations.some(
          inv => inv.status === "pending" || inv.status === "accepted"
        )
        if (hasPendingInvitations) {
          await Alert(
            "HR审核",
            "当前有邀请评分未完成，请等待所有邀请评分完成后再进行HR审核。系统将在所有邀请完成后自动计算HR评分。"
          )
          return
        }
        // 所有邀请都已完成，HR评分已自动计算完成，直接确认即可
        const result = await Confirm(
          "HR审核",
          "已启用绩效规则，HR评分已自动计算完成。确定要进入员工确认阶段吗？"
        )
        if (!result) {
          return
        }
      } else {
        // 未启用绩效规则，需要HR手动填写所有项目的评分
        const unconfirmedItems = scores.filter(score => isUnknown(score.hr_score))
        if (unconfirmedItems.length > 0) {
          await Alert("HR审核", `请先确认所有项目的最终得分。还有 ${unconfirmedItems.length} 个项目待确认。`)
          scrollToNextUnscored(unconfirmedItems[0].id)
          return
        }

        const result = await Confirm("HR审核", "确定要完成HR审核吗？提交后将无法再修改，评估将进入员工确认阶段。")
        if (!result) {
          return
        }
      }
    }

    // 员工最后确认最终得分
    if (stage === "confirm") {
      const result = await Confirm("确认最终得分", "确定要确认最终得分吗？确认后将无法再修改。")
      if (!result) {
        return
      }

      try {
        setIsConfirmingResult(true)
        const response = await evaluationApi.confirmOnline(evaluationId)
        setConfirmation(response.data)
        setSelectedEvaluation(response.evaluation)
        await fetchEvaluationScores(evaluationId)
        fetchEvaluations()
        refreshUnreadEvaluations()
        await Alert("确认最终得分", "最终得分确认成功！绩效评估已正式结束。")
      } catch (error) {
        await Alert("提交失败", getErrorMessage(error, "确认最终得分失败，请重试。"))
      } finally {
        setIsConfirmingResult(false)
      }
      return
    }

    try {
      let newStatus = ""
      switch (stage) {
        case "self":
          newStatus = "self_evaluated"
          break
        case "manager":
          newStatus = "manager_evaluated"
          break
        case "hr":
          newStatus = "pending_confirm"
          break
        case "confirm":
          newStatus = "completed"
          break
      }

      // 计算并更新总分
      let totalScore = 0
      switch (stage) {
        case "self":
          // 自评完成后，总分为自评分数总和
          totalScore = scores.reduce((acc, score) => acc + (score.self_score || 0), 0)
          break
        case "manager":
          // 主管评分完成后，总分为主管评分总和
          totalScore = scores.reduce((acc, score) => acc + (score.manager_score || 0), 0)
          break
        case "hr":
          // HR审核后，总分为最终得分总和
          totalScore = scores.reduce(
            (acc, score) => acc + (score.final_score || score.hr_score || score.manager_score || 0),
            0
          )
          break
        case "confirm":
          // 员工确认最终得分时
          // 如果存在异议处理（有final_comment），保持HR调整后的total_score
          if (selectedEvaluation?.final_comment && selectedEvaluation.final_comment.trim()) {
            totalScore = selectedEvaluation.total_score
          } else {
            // 否则，总分为最终得分总和
            totalScore = scores.reduce(
              (acc, score) => acc + (score.final_score || score.hr_score || score.manager_score || 0),
              0
            )
          }
          break
      }

      const response = await evaluationApi.update(evaluationId, {
        status: newStatus,
        total_score: totalScore,
      })

      // 处理后端返回的状态信息（后端可能根据员工是否有主管调整状态）
      const finalStatus = response.data?.status || newStatus
      const finalTotalScore = response.data?.total_score || totalScore

      if (stage === "confirm") {
        // 员工确认最终得分后，更新最终得分
        setScores(scores =>
          scores.map(s => ({
            ...s,
            final_score: s.hr_score ?? s.manager_score ?? s.self_score,
          }))
        )
      }

      fetchEvaluations()
      if (selectedEvaluation) {
        // 如果有异议处理，确保使用调整后的total_score
        const updatedTotalScore = 
          stage === "confirm" && 
          selectedEvaluation.final_comment && 
          selectedEvaluation.final_comment.trim()
            ? selectedEvaluation.total_score // 使用异议处理调整后的分数
            : finalTotalScore // 使用后端返回的分数
        
        setSelectedEvaluation({
          ...selectedEvaluation,
          status: finalStatus,
          total_score: updatedTotalScore,
        })
        await fetchEvaluationScores(selectedEvaluation.id)
      }

      // 成功提示
      if (stage === "self") {
        // 根据最终状态给出相应提示
        if (finalStatus === "manager_evaluated") {
          await Alert("自评", "自评提交成功！由于您没有直接主管，评估已自动转入HR审核阶段。")
        } else {
          await Alert("自评", "自评提交成功！请等待上级主管评分。")
        }
      } else if (stage === "manager") {
        // 如果启用了绩效规则，状态会自动变为pending_confirm
        if (finalStatus === "pending_confirm" && performanceRuleEnabled) {
          await Alert("主管评分", "主管评分提交成功！系统已根据绩效规则自动计算HR评分，评估已进入员工确认阶段。")
        } else {
          await Alert("主管评分", "主管评分提交成功！评估已转入HR审核阶段。")
        }
      } else if (stage === "hr") {
        await Alert("HR审核", "HR审核完成！请等待员工确认最终得分。")
      } else if (stage === "confirm") {
        await Alert("确认最终得分", "最终得分确认成功！绩效评估已正式结束。")
      }
    } catch (error) {
      console.error("更新状态失败:", error)
      const errorMessage = getErrorMessage(error, "提交失败，请重试。")
      Alert("提交失败", errorMessage)
    } finally {
      if (stage === "self") {
        setIsSubmittingSelfEvaluation(false)
      }
    }
  }

  // 员工提交异议
  const handleSubmitObjection = async () => {
    if (!selectedEvaluation) return

    // 验证表单
    if (!submitObjectionForm.reason.trim()) {
      await Alert("表单验证", "请填写异议原因。")
      return
    }

    const result = await Confirm(
      "提交异议",
      "确定要提交异议吗？提交后将无法撤回或修改。"
    )
    if (!result) {
      return
    }

    try {
      setIsSubmittingObjection(true)

      // 提交异议
      const response = await evaluationApi.submitObjection(selectedEvaluation.id, {
        reason: submitObjectionForm.reason.trim(),
      })

      // 刷新数据
      fetchEvaluations()
      
      // 更新选中的评估信息
      if (response.data) {
        setSelectedEvaluation(response.data)
      }

      // 关闭对话框并重置表单
      setSubmitObjectionDialogOpen(false)
      setSubmitObjectionForm({
        reason: "",
      })

      await Alert("提交异议", "异议已成功提交！上级和HR将收到通知。")
    } catch (error) {
      console.error("提交异议失败:", error)
      const errorMessage = getErrorMessage(error, "提交异议失败，请重试。")
      Alert("提交失败", errorMessage)
    } finally {
      setIsSubmittingObjection(false)
    }
  }

  // HR处理异议
  const handleObjectionHandle = async () => {
    if (!selectedEvaluation) return

    // 验证表单
    if (!handleObjectionForm.adjustedScore || !handleObjectionForm.reason.trim()) {
      await Alert("表单验证", "请填写调整后的最终得分和处理原因。")
      return
    }

    const adjustedScore = parseFloat(handleObjectionForm.adjustedScore)
    if (isNaN(adjustedScore) || adjustedScore < 0) {
      await Alert("表单验证", "请输入有效的最终得分（大于等于0的数字）。")
      return
    }

    const result = await Confirm(
      "处理异议",
      `确定要将最终得分从 ${selectedEvaluation.total_score} 调整为 ${adjustedScore} 吗？`
    )
    if (!result) {
      return
    }

    try {
      setIsSubmittingObjection(true)

      // HR处理异议
      const response = await evaluationApi.handleObjection(selectedEvaluation.id, {
        total_score: adjustedScore,
        final_comment: handleObjectionForm.reason.trim(),
      })

      // 刷新数据
      fetchEvaluations()
      
      // 更新选中的评估信息
      if (response.data) {
        setSelectedEvaluation(response.data)
      }

      // 关闭对话框并重置表单
      setHandleObjectionDialogOpen(false)
      setHandleObjectionForm({
        adjustedScore: "",
        reason: "",
      })

      await Alert("处理异议", "异议已成功处理！员工将收到通知。")
    } catch (error) {
      console.error("处理异议失败:", error)
      const errorMessage = getErrorMessage(error, "处理异议失败，请重试。")
      Alert("提交失败", errorMessage)
    } finally {
      setIsSubmittingObjection(false)
    }
  }

  // 获取评论列表
  const fetchComments = useCallback(
    async (evaluationId: number) => {
      try {
        setIsLoadingComments(true)
        const response = await commentApi.getByEvaluation(evaluationId, {
          page: commentsCurrentPage,
          pageSize: commentsPageSize,
        })
        setComments(response.data || [])
        setCommentsPaginationData(response)
      } catch (error) {
        console.error("获取评论失败:", error)
        setComments([])
        setCommentsPaginationData(null)
      } finally {
        setIsLoadingComments(false)
      }
    },
    [commentsCurrentPage, commentsPageSize]
  )

  // 添加评论
  const handleAddComment = async () => {
    if (!selectedEvaluation || !newComment.trim()) return

    try {
      setIsSavingComment(true)
      const response = await commentApi.create(selectedEvaluation.id, {
        content: newComment,
        is_private: newCommentPrivate,
      })

      setComments([response.data, ...comments])
      setNewComment("")
      setNewCommentPrivate(false)
      setIsAddingComment(false)
      toast.success("添加评论成功")
    } catch (error) {
      console.error("添加评论失败:", error)
      const errorMessage = getErrorMessage(error, "添加评论失败，请重试")
      Alert("添加失败", errorMessage)
    } finally {
      setIsSavingComment(false)
    }
  }

  // 判断是否是自动创建的评分评论
  const isAutoScoreComment = (comment: EvaluationComment): boolean => {
    // 系统用户（user_id = 0）创建的评论是自动评论
    if (comment.user_id === 0) {
      return true
    }
    // 检查评论内容是否符合自动评论的格式
    const content = comment.content || ""
    const autoCommentPatterns = [
      /^员工自评，总分/,
      /^主管评分，总分/,
      /^HR评分，总分/,
      /^邀请评分（.+），总分/,
    ]
    return autoCommentPatterns.some(pattern => pattern.test(content))
  }

  // 开始编辑评论
  const handleStartEditComment = (comment: EvaluationComment) => {
    // 不允许编辑自动创建的评分评论
    if (isAutoScoreComment(comment)) {
      Alert("提示", "系统自动创建的评分评论不能编辑")
      return
    }
    setEditingCommentId(comment.id)
    setEditingCommentContent(comment.content)
    setEditingCommentPrivate(comment.is_private)
  }

  // 保存编辑的评论
  const handleSaveEditComment = async (commentId: number) => {
    if (!selectedEvaluation || !editingCommentContent.trim()) return

    try {
      setIsSavingComment(true)
      const response = await commentApi.update(selectedEvaluation.id, commentId, {
        content: editingCommentContent,
        is_private: editingCommentPrivate,
      })

      setComments(comments.map(c => (c.id === commentId ? response.data : c)))
      setEditingCommentId(null)
      setEditingCommentContent("")
      setEditingCommentPrivate(false)
      toast.success("更新评论成功")
    } catch (error) {
      console.error("更新评论失败:", error)
      const errorMessage = getErrorMessage(error, "更新评论失败，请重试")
      Alert("保存失败", errorMessage)
    } finally {
      setIsSavingComment(false)
    }
  }

  // 取消编辑评论
  const handleCancelEditComment = () => {
    setEditingCommentId(null)
    setEditingCommentContent("")
    setEditingCommentPrivate(false)
  }

  // 删除评论
  const handleDeleteComment = async (commentId: number) => {
    // 查找要删除的评论
    const comment = comments.find(c => c.id === commentId)
    if (!comment) return

    // 不允许删除自动创建的评分评论
    if (isAutoScoreComment(comment)) {
      Alert("提示", "系统自动创建的评分评论不能删除")
      return
    }
    if (!selectedEvaluation) return

    const confirmed = await Confirm("确认删除", "确定要删除这条评论吗？此操作无法撤销。")
    if (!confirmed) return

    try {
      await commentApi.delete(selectedEvaluation.id, commentId)
      setComments(comments.filter(c => c.id !== commentId))
      toast.success("删除评论成功")
    } catch (error) {
      console.error("删除评论失败:", error)
      const errorMessage = getErrorMessage(error, "删除评论失败，请重试")
      Alert("删除失败", errorMessage)
    }
  }

  const fetchConfirmation = async (evaluationId: number) => {
    try {
      const response = await evaluationApi.getConfirmation(evaluationId)
      setConfirmation(response.data)
    } catch (error) {
      console.error("获取确认记录失败:", error)
      setConfirmation(null)
    }
  }

  const fetchSignoffSupplements = async (evaluationId: number) => {
    try {
      const response = await evaluationApi.listConfirmationSupplements(evaluationId)
      setSignoffSupplements(response.data || [])
    } catch (error) {
      console.error("获取补充签字材料失败:", error)
      setSignoffSupplements([])
    }
  }

  const handleExportResult = async (format: "xlsx" | "pdf" = "xlsx") => {
    if (!selectedEvaluation) return
    try {
      setIsExportingResult(true)
      const response = await exportApi.evaluation(selectedEvaluation.id, format)
      await downloadExportFile(response, {
        downloadUrl,
        openWindow: (url, target) => window.open(url, target),
      })
      toast.success(`${format === "pdf" ? "PDF" : "Excel"}最终评分表导出成功${response.result_version ? `（V${response.result_version}）` : ""}`)
    } catch (error) {
      await Alert("导出失败", describeExportFailure(error, "最终评分表导出失败，请重试"))
    } finally {
      setIsExportingResult(false)
    }
  }

  const handlePaperConfirmation = async () => {
    if (!selectedEvaluation || !paperFile || !paperSignedAt) {
      await Alert("表单验证", "请选择签字日期并上传签字材料。")
      return
    }
    if (paperFile.size > 10 * 1024 * 1024) {
      await Alert("文件过大", "签字材料不能超过10MB。")
      return
    }
    try {
      setIsSubmittingPaper(true)
      const response = await evaluationApi.confirmPaper(selectedEvaluation.id, {
        signedAt: paperSignedAt,
        remark: paperRemark,
        file: paperFile,
      })
      setConfirmation(response.data)
      setSelectedEvaluation(response.evaluation)
      setPaperDialogOpen(false)
      setPaperFile(null)
      setPaperRemark("")
      fetchEvaluations()
      await fetchEvaluationScores(selectedEvaluation.id)
      await Alert("登记成功", "纸质签字材料已归档，绩效考核已完成。")
    } catch (error) {
      await Alert("登记失败", getErrorMessage(error, "纸质签字登记失败，请重试"))
    } finally {
      setIsSubmittingPaper(false)
    }
  }

  const handleSupplementUpload = async () => {
    if (!selectedEvaluation || selectedEvaluation.status !== "completed" || !supplementFile) {
      await Alert("表单验证", "请选择要补充的签字材料。")
      return
    }
    if (supplementFile.size > 10 * 1024 * 1024) {
      await Alert("文件过大", "签字材料不能超过10MB。")
      return
    }
    try {
      setIsSubmittingSupplement(true)
      await evaluationApi.uploadConfirmationSupplement(selectedEvaluation.id, {
        signedAt: supplementSignedAt || undefined,
        remark: supplementRemark,
        file: supplementFile,
      })
      setSupplementDialogOpen(false)
      setSupplementFile(null)
      setSupplementRemark("")
      setSupplementSignedAt("")
      await fetchSignoffSupplements(selectedEvaluation.id)
      await Alert("补充成功", "纸质签字材料已补充归档，考核完成状态不变。")
    } catch (error) {
      await Alert("补充失败", getErrorMessage(error, "纸质签字材料补充失败，请重试"))
    } finally {
      setIsSubmittingSupplement(false)
    }
  }

  const handleDownloadSignoff = async () => {
    if (!selectedEvaluation || !confirmation?.attachment_name) return
    try {
      const blob = await evaluationApi.downloadConfirmationAttachment(selectedEvaluation.id)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = confirmation.attachment_name
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      await Alert("下载失败", getErrorMessage(error, "签字材料下载失败"))
    }
  }

  const handleDownloadSupplement = async (supplement: EvaluationSignoffSupplement) => {
    if (!selectedEvaluation || !supplement.attachment_name) return
    try {
      const blob = await evaluationApi.downloadConfirmationSupplement(selectedEvaluation.id, supplement.id)
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement("a")
      anchor.href = url
      anchor.download = supplement.attachment_name
      anchor.click()
      URL.revokeObjectURL(url)
    } catch (error) {
      await Alert("下载失败", getErrorMessage(error, "补充签字材料下载失败"))
    }
  }

  const getBatchParams = () => ({
    year: batchFilter.year.toString(),
    period: batchFilter.period,
    month: batchFilter.period === "monthly" ? batchFilter.month.toString() : undefined,
    quarter: batchFilter.period === "quarterly" ? batchFilter.quarter.toString() : undefined,
  })

  const downloadExport = async (response: { file_url: string; request_id?: string }) => {
    await downloadExportFile(response, {
      downloadUrl,
      openWindow: (url, target) => window.open(url, target),
    })
  }

  const handleDownloadImportTemplate = async () => {
    try {
      setBatchBusy(true)
      await downloadExport(await finalScoreImportApi.template(getBatchParams()))
      toast.success("最终评分导入模板已生成")
    } catch (error) {
      await Alert("模板下载失败", describeExportFailure(error, "没有可导入的待确认考核，或模板生成失败"))
    } finally {
      setBatchBusy(false)
    }
  }

  const handlePreviewImport = async () => {
    if (!batchFile) {
      await Alert("请选择文件", "请选择填写后的 .xlsx 导入文件。")
      return
    }
    try {
      setBatchBusy(true)
      setBatchPreview(await finalScoreImportApi.preview(batchFile))
      toast.success("预检完成，请核对错误明细后提交")
    } catch (error) {
      await Alert("预检失败", getErrorMessage(error, "导入文件预检失败"))
    } finally {
      setBatchBusy(false)
    }
  }

  const handleCommitImport = async () => {
    if (!batchPreview) return
    try {
      setBatchBusy(true)
      const response = await finalScoreImportApi.commit(batchPreview.batch_id)
      toast.success(`导入完成：成功 ${response.summary.succeeded} 条考核，失败 ${response.summary.failed} 条`)
      setBatchPreview(null)
      setBatchFile(null)
      await fetchEvaluations()
    } catch (error) {
      await Alert("提交失败", getErrorMessage(error, "最终评分提交失败，请重新预检"))
    } finally {
      setBatchBusy(false)
    }
  }

  const handleBatchSignoffExport = async () => {
    try {
      setBatchBusy(true)
      const response = await exportApi.signoffBatch(getBatchParams())
      await downloadExport(response)
      toast.success(response.message)
    } catch (error) {
      await Alert("批量导出失败", describeExportFailure(error, "签字表 ZIP 生成失败"))
    } finally {
      setBatchBusy(false)
    }
  }

  const handleSubmitWorkSummary = async () => {
    if (!selectedEvaluation || savingWorkSummary) return
    if (!workSummaryForm.work_summary.trim() || !workSummaryForm.work_risks.trim() || !workSummaryForm.support_needed.trim() || !workSummaryForm.next_plan.trim()) {
      await Alert("总结未完成", "请填写工作总结、问题与风险、所需支持和后续计划。没有内容时填写“无”。")
      return
    }
    setSavingWorkSummary(true)
    try {
      const response = await evaluationApi.submitWorkSummary(selectedEvaluation.id, workSummaryForm)
      setSelectedEvaluation(response.data)
      await fetchEvaluations()
      toast.success("工作总结与后续计划已提交")
    } catch (error) {
      await Alert("总结提交失败", getErrorMessage(error, "工作总结提交失败，请重试"))
    } finally {
      setSavingWorkSummary(false)
    }
  }

  // 查看详情
  const handleViewDetails = useCallback(
    (evaluation: KPIEvaluation) => {
      setSelectedEvaluation(evaluation)
      setConfirmation(null)
      setSignoffSupplements([])
      setWorkflowTaskSummary(null)
      setWorkSummaryForm({
        work_summary: evaluation.work_summary || "",
        work_risks: evaluation.work_risks || "",
        support_needed: evaluation.support_needed || "",
        next_plan: evaluation.next_plan || "",
      })
      fetchEvaluationScores(evaluation.id)
      if (isNewWorkflowEvaluation(evaluation)) fetchWorkflowTaskSummary(evaluation.id)
      fetchConfirmation(evaluation.id)
      if (evaluation.status === "completed") fetchSignoffSupplements(evaluation.id)
      setScoreDialogOpen(true)
      setActiveTab("details")

      // 重置评论状态
      setComments([])
      setCommentsPaginationData(null)
      setNewComment("")
      setNewCommentPrivate(false)
      setIsAddingComment(false)
      setEditingCommentId(null)
      setEditingCommentContent("")
      setEditingCommentPrivate(false)

      // 如果评估状态为self_evaluated, manager_evaluated, pending_confirm, completed，获取邀请列表
      // HR可以查看所有邀请，被评估员工和被邀请人可以查看相关邀请
      if (["self_evaluated", "manager_evaluated", "pending_confirm", "completed"].includes(evaluation.status)) {
        fetchInvitations(evaluation.id)
      }

      // 重置邀请状态
      setInvitations([])
      setInvitationScores({})
      setInvitationDialogOpen(false)
      setInvitationForm({
        invitee_ids: [],
        message: "",
      })
    },
    []
  )

  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const evaluationQueryHandledRef = useRef(false)

  // 支持通过查询参数 evaluation_id 直接打开评估详情
  useEffect(() => {
    if (evaluationQueryHandledRef.current) return

    const evaluationIdParam = searchParams.get("evaluation_id")
    if (!evaluationIdParam) return

    const evaluationId = parseInt(evaluationIdParam, 10)
    if (Number.isNaN(evaluationId) || evaluationId <= 0) return

    // 如果已选中且相同，无需重复打开
    if (selectedEvaluation?.id === evaluationId && scoreDialogOpen) return

    const existing = evaluations.find(e => e.id === evaluationId)
    if (existing) {
      handleViewDetails(existing)
      evaluationQueryHandledRef.current = true
      if (pathname) {
        router.replace(pathname)
      }
      return
    }

    const fetchAndOpen = async () => {
      try {
        const res = await evaluationApi.getById(evaluationId)
        if (res.data) {
          handleViewDetails(res.data)
          evaluationQueryHandledRef.current = true
          if (pathname) {
            router.replace(pathname)
          }
        }
      } catch (error) {
        console.error("通过 evaluation_id 获取评估详情失败:", error)
      }
    }

    fetchAndOpen()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, evaluations, handleViewDetails, selectedEvaluation, scoreDialogOpen, pathname])

  // 删除评估
  const handleDelete = async (evaluation: KPIEvaluation) => {
    if (deletingId !== null || !hasPermission("assessment:delete")) return
    const confirmed = await Confirm(
      "确认删除",
      `确定删除${evaluation.employee?.name || "该员工"}的考核（${getPeriodValue(evaluation)}）吗？关联评分、确认记录和签字附件也会删除，无法撤销。员工档案会保留。`,
    )
    if (!confirmed) return
    setDeletingId(evaluation.id)
    try {
      await evaluationApi.delete(evaluation.id)
      toast.success("考核已删除")
      if (currentPage > 1 && evaluations.length === 1) {
        setCurrentPage(currentPage - 1)
      } else {
        await fetchEvaluations()
      }
    } catch (error) {
      const status = isAxiosError(error) ? error.response?.status : undefined
      let message = "删除考核失败，请稍后重试。"
      if (status === 403) message = "你没有权限删除这条考核，请联系管理员核对权限和数据范围。"
      if (status === 404) message = "这条考核已不存在，请刷新列表。"
      if (!status) message = "未收到服务器响应，请先刷新列表确认考核是否仍在。"
      await Alert("删除失败", message)
    } finally {
      setDeletingId(null)
    }
  }

  // 当选中的评估或评论分页参数变化时，重新获取评论
  useEffect(() => {
    if (selectedEvaluation) {
      fetchComments(selectedEvaluation.id)
    }
  }, [selectedEvaluation, fetchComments])

  // 根据用户角色过滤评估（现在分页在后端处理，这里只做基本的权限过滤显示）
  const getFilteredEvaluations = useMemo(() => {
    if (!currentUser) return []
    return evaluations // 后端已经处理了分页和筛选，前端直接使用
  }, [currentUser, evaluations])

  // 根据评估状态获取得分标签
  const getScoreLabel = (evaluationStatus: string) => {
    switch (evaluationStatus) {
      case "completed":
        return "最终得分"
      default:
        return "当前得分"
    }
  }

  // 检查是否可以进行某个操作
  const canPerformAction = (evaluation: KPIEvaluation, action: "self" | "manager" | "hr" | "invite" | "confirm" | "submitObjection" | "handleObjection") => {
    if (!currentUser) return false
	const newWorkflow = isNewWorkflowEvaluation(evaluation)
	if (newWorkflow && ["manager", "hr", "invite"].includes(action)) return false

    switch (action) {
      case "self":
        // 任何人都可以对自己的考核进行自评（包括主管）
        return ["pending", "self_evaluating"].includes(evaluation.status) &&
          evaluation.employee_id === currentUser.id &&
          (!evaluation.work_summary_required || Boolean(evaluation.work_summary_submitted_at))
      case "manager":
        // 主管只能评估自己直接下属的员工，但不能评估自己
        // 特殊情况：如果员工没有上级且是HR角色，HR可以手动推进状态（用于完成邀请评分后的状态推进）
        if (
          evaluation.status === "self_evaluated" &&
          evaluation.employee_id === currentUser.id &&
		  hasPermission("assessment:approve") &&
          !evaluation.employee?.manager_id
        ) {
          return true
        }
        return (
          evaluation.status === "self_evaluated" &&
          (isManager || isHR) &&
          evaluation.employee?.manager_id === currentUser.id &&
          evaluation.employee_id !== currentUser.id
        )
      case "hr":
        // HR只能审核主管评估的考核
        if (evaluation.status !== "manager_evaluated" || !isHR) {
          return false
        }
        // 如果启用了绩效规则，检查是否有未完成的邀请评分
        // 如果有未完成的邀请（pending或accepted状态），不显示"完成HR审核"按钮
        // 等待所有邀请完成后再自动计算HR评分
        if (performanceRuleEnabled) {
          const hasPendingInvitations = invitations.some(
            inv => inv.status === "pending" || inv.status === "accepted"
          )
          // 如果有未完成的邀请，不显示按钮（等待自动计算）
          if (hasPendingInvitations) {
            return false
          }
        }
        return true
      case "invite":
        // HR可以邀请员工进行考核（自评完成后即可邀请，无需等待主管评估）
        // 被评估员工和被邀请人可以查看邀请评分结果
        if (["self_evaluated", "manager_evaluated", "pending_confirm", "completed"].includes(evaluation.status)) {
          // HR可以邀请（completed状态时不能创建新邀请，但可以查看）
          if (isHR) return true
          // 被评估员工可以查看自己评估的邀请
          if (evaluation.employee_id === currentUser.id) return true
          // 被邀请人可以查看自己相关的邀请（检查是否有自己的邀请）
          // 注意：这里需要检查是否有邀请，但为了简化，我们允许所有用户在评估详情页面查看邀请评分结果
          return true
        }
        return false
      case "confirm":
        // 员工可以确认最终得分
        return ["pending_confirm", "awaiting_employee_confirmation"].includes(evaluation.status) && evaluation.employee_id === currentUser.id
      case "submitObjection":
        // 员工可以在待确认状态时提交异议（且未提交过或已处理的异议）
        return (
          ["pending_confirm", "awaiting_employee_confirmation"].includes(evaluation.status) &&
          evaluation.employee_id === currentUser.id &&
          !evaluation.has_objection &&
          !evaluation.objection_reason
        )
      case "handleObjection":
        // HR可以在有异议时处理异议
        return ["pending_confirm", "rejected"].includes(evaluation.status) && evaluation.has_objection && isHR
      default:
        return false
    }
  }

  // 获取状态流转进度
  const getStatusProgress = (status: string) => {
    const statusMap = {
      pending: { step: 1, total: 5, label: "等待自评" },
      draft: { step: 1, total: 5, label: "准备自评" },
      self_evaluating: { step: 2, total: 5, label: "员工自评" },
      scoring: { step: 3, total: 5, label: "按模板评分" },
      awaiting_review: { step: 4, total: 5, label: "等待复核" },
      awaiting_employee_confirmation: { step: 5, total: 5, label: "等待员工确认" },
      rejected: { step: 3, total: 5, label: "异议/退回待处理" },
      cancelled: { step: 0, total: 5, label: "已取消" },
      self_evaluated: { step: 2, total: 5, label: "等待主管评估" },
      manager_evaluated: { step: 3, total: 5, label: "等待HR审核" },
      pending_confirm: { step: 4, total: 5, label: "等待确认" },
      completed: { step: 5, total: 5, label: "已完成" },
    }
    return statusMap[status as keyof typeof statusMap] || { step: 0, total: 5, label: "未知状态" }
  }

  // 验证评估是否可以进入下一阶段
  const validateStageTransition = (evaluation: KPIEvaluation, stage: string): string | null => {
    const currentDate = new Date()
    const evaluationDate = new Date(evaluation.created_at)
    const daysDiff = Math.floor((currentDate.getTime() - evaluationDate.getTime()) / (1000 * 3600 * 24))

    // 检查评估是否已过期（示例：30天后过期）
    if (daysDiff > 30) {
      return "评估已过期，无法继续流转。请联系HR处理。"
    }

    // 检查用户权限和状态匹配
    if (!canPerformAction(evaluation, stage as "self" | "manager" | "hr")) {
      return "您没有权限进行此操作，或评估状态不匹配。"
    }

    return null // 验证通过
  }

  return (
    <div className="space-y-6">
      {/* 响应式头部 */}
      <div className="flex flex-col space-y-4 sm:flex-row sm:items-center sm:justify-between sm:space-y-0">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-foreground">考核管理</h1>
          <p className="text-muted-foreground mt-1 sm:mt-2">管理员工绩效考核流程</p>
        </div>
        {isHR && (
          <div className="flex flex-wrap gap-2 w-full sm:w-auto lg:mt-8">
            <Button variant="outline" className="w-full sm:w-auto" onClick={() => setBatchDialogOpen(true)}>
              <FileSignature className="w-4 h-4 mr-2" />
              批量结果处理
            </Button>
            <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
            <DialogTrigger asChild>
              <Button className="w-full sm:w-auto">
                <Plus className="w-4 h-4 mr-2" />
                创建考核
              </Button>
            </DialogTrigger>
            <DialogContent className="w-[95vw] sm:max-w-md mx-auto">
              <DialogHeader>
                <DialogTitle>创建新考核</DialogTitle>
              </DialogHeader>
              <DialogBody>
                <form id="evaluation-create-form" onSubmit={handleCreateEvaluation} className="space-y-4">
                  <EmployeeSelector
                    selectedEmployeeIds={formData.employee_ids}
                    onSelectionChange={employeeIds => setFormData(prev => ({ ...prev, employee_ids: employeeIds }))}
                    label="员工"
                    placeholder="选择员工..."
                    maxDisplayTags={5}
                  />
                  {templatePreviewLoading && <p className="text-sm text-muted-foreground">正在匹配适用模板和评分人...</p>}
                  {templatePreviewError && <p className="text-sm text-amber-600">{templatePreviewError}</p>}
                  {templatePreview && (
                    <div className="rounded-md border bg-muted/30 p-3 text-sm space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">自动匹配模板：{templatePreview.template.name}</span>
                        <Badge variant="outline">V{templatePreview.template.version}</Badge>
                        <Badge variant="outline">计算版本 {templatePreview.template.calculation_version}</Badge>
                      </div>
                      <div className="text-muted-foreground">
                        匹配到的评分人：{(templatePreview.scorer_candidates?.length
                          ? templatePreview.scorer_candidates.map((scorer) => `${scorer.scorer_type}=${scorer.name}`).join("、")
                          : Object.entries(templatePreview.scorers).map(([type, scorer]) => `${type}=${scorer.name}`).join("、")) || "未配置"}
                      </div>
                      {templatePreview.workflow_mode && <div className="text-muted-foreground">考核流程：{templatePreview.workflow_mode === "enabled" ? "已启用" : templatePreview.workflow_mode === "audit" ? "仅审计，未启用新版创建" : "新版流程未启用"}</div>}
                      {templatePreview.ready === false && hasPermission("responsibility:view") && (
                        <Button type="button" variant="outline" size="sm" asChild>
                          <Link href="/evaluation-responsibilities"><Settings2 className="mr-2 h-4 w-4" />维护评分职责</Link>
                        </Button>
                      )}
                    </div>
                  )}
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="template">考核模板</Label>
                    <Select
                      value={formData.template_id}
                      onValueChange={value => {
                        setNewScorers({})
                        setFormData({ ...formData, template_id: value })
                      }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="选择模板" />
                      </SelectTrigger>
                      <SelectContent>
                        {templates.filter(template => !template.status || template.status === "published").map(template => (
                          <SelectItem key={template.id} value={template.id.toString()}>
                            {template.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="period">考核周期</Label>
                    <Select value={formData.period} onValueChange={value => setFormData({ ...formData, period: value })}>
                      <SelectTrigger>
                        <SelectValue placeholder="选择周期" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="monthly">月度</SelectItem>
                        <SelectItem value="quarterly">季度</SelectItem>
                        <SelectItem value="yearly">年度</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="year">年份</Label>
                    <Select
                      value={formData.year.toString()}
                      onValueChange={value => setFormData({ ...formData, year: parseInt(value) })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="选择年份" />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: 10 }, (_, i) => {
                          const year = new Date().getFullYear() - i
                          return (
                            <SelectItem key={year} value={year.toString()}>
                              {year}年
                            </SelectItem>
                          )
                        })}
                      </SelectContent>
                    </Select>
                  </div>
                  {formData.period === "monthly" && (
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="month">月份</Label>
                      <Select
                        value={formData.month.toString()}
                        onValueChange={value => setFormData({ ...formData, month: parseInt(value) })}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="选择月份" />
                        </SelectTrigger>
                        <SelectContent>
                          {[...Array(12)].map((_, i) => (
                            <SelectItem key={i + 1} value={(i + 1).toString()}>
                              {i + 1}月
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  {formData.period === "quarterly" && (
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="quarter">季度</Label>
                      <Select
                        value={formData.quarter.toString()}
                        onValueChange={value => setFormData({ ...formData, quarter: parseInt(value) })}
                      >
                        <SelectTrigger>
                          <SelectValue placeholder="选择季度" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="1">第一季度</SelectItem>
                          <SelectItem value="2">第二季度</SelectItem>
                          <SelectItem value="3">第三季度</SelectItem>
                          <SelectItem value="4">第四季度</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="project-name">项目名称（可选）</Label>
                      <Input
                        id="project-name"
                        placeholder="例如：机器人控制器"
                        value={formData.project_name}
                        onChange={event => setFormData({ ...formData, project_name: event.target.value })}
                      />
                    </div>
                    <div className="flex flex-col gap-2">
                      <Label htmlFor="allocation-ratio">项目投入占比（0–100%）</Label>
                      <Input
                        id="allocation-ratio"
                        type="number"
                        min="0"
                        max="100"
                        step="0.1"
                        placeholder="例如：50"
                        value={formData.allocation_ratio}
                        onChange={event => setFormData({ ...formData, allocation_ratio: event.target.value })}
                      />
                    </div>
                  </div>
                  {initialChoices.length > 0 && (
                    <div className="space-y-2 rounded-lg border p-3 text-sm">
                      <ScorerChoices creating choices={initialChoices} selections={newScorers} onChange={setNewScorers} disabled={isCreatingEvaluation} />
                      <p className="text-xs text-muted-foreground">可按本次项目指定一位评分人。保留默认选项时，同一指标由所有匹配人员评分后取平均。</p>
                    </div>
                  )}
                </form>
              </DialogBody>
              <DialogFooter className="flex-col-reverse sm:flex-row sm:justify-end gap-2 sm:space-x-2 sm:gap-0">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setDialogOpen(false)}
                  className="w-full sm:w-auto"
                >
                  取消
                </Button>
                <Button type="submit" form="evaluation-create-form" className="w-full sm:w-auto" disabled={isCreatingEvaluation || templatePreviewLoading || templatePreview?.ready === false || !!templatePreviewError && formData.employee_ids.length === 1}>
                  {isCreatingEvaluation ? "创建中..." : "创建"}
                </Button>
              </DialogFooter>
            </DialogContent>
            </Dialog>
            <Dialog open={batchDialogOpen} onOpenChange={setBatchDialogOpen}>
              <DialogContent className="w-[95vw] sm:max-w-4xl mx-auto">
                <DialogHeader>
                  <DialogTitle>批量最终评分与签字表</DialogTitle>
                </DialogHeader>
                <DialogBody className="space-y-5">
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div className="space-y-2">
                      <Label>周期</Label>
                      <Select value={batchFilter.period} onValueChange={period => setBatchFilter(prev => ({ ...prev, period }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="monthly">月度</SelectItem>
                          <SelectItem value="quarterly">季度</SelectItem>
                          <SelectItem value="yearly">年度</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-2">
                      <Label>年份</Label>
                      <Select value={batchFilter.year.toString()} onValueChange={year => setBatchFilter(prev => ({ ...prev, year: Number(year) }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{Array.from({ length: 10 }, (_, index) => new Date().getFullYear() - index).map(year => <SelectItem key={year} value={year.toString()}>{year}年</SelectItem>)}</SelectContent>
                      </Select>
                    </div>
                    {batchFilter.period === "monthly" && <div className="space-y-2">
                      <Label>月份</Label>
                      <Select value={batchFilter.month.toString()} onValueChange={month => setBatchFilter(prev => ({ ...prev, month: Number(month) }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{Array.from({ length: 12 }, (_, index) => index + 1).map(month => <SelectItem key={month} value={month.toString()}>{month}月</SelectItem>)}</SelectContent>
                      </Select>
                    </div>}
                    {batchFilter.period === "quarterly" && <div className="space-y-2">
                      <Label>季度</Label>
                      <Select value={batchFilter.quarter.toString()} onValueChange={quarter => setBatchFilter(prev => ({ ...prev, quarter: Number(quarter) }))}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>{[1, 2, 3, 4].map(quarter => <SelectItem key={quarter} value={quarter.toString()}>第{quarter}季度</SelectItem>)}</SelectContent>
                      </Select>
                    </div>}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" variant="outline" disabled={batchBusy} onClick={handleDownloadImportTemplate}>
                      <Download className="w-4 h-4 mr-2" />下载导入模板
                    </Button>
                    <Button type="button" variant="outline" disabled={batchBusy} onClick={handleBatchSignoffExport}>
                      <FileSignature className="w-4 h-4 mr-2" />批量导出签字 PDF
                    </Button>
                  </div>
                  <div className="rounded-md border p-4 space-y-3">
                    <Label htmlFor="final-score-import">上传填写后的模板（.xlsx，最大 10MB）</Label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <Input id="final-score-import" type="file" accept=".xlsx" onChange={event => { setBatchFile(event.target.files?.[0] || null); setBatchPreview(null) }} />
                      <Button type="button" disabled={batchBusy || !batchFile} onClick={handlePreviewImport}>
                        {batchBusy ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Upload className="w-4 h-4 mr-2" />}预检
                      </Button>
                    </div>
                  </div>
                  {batchPreview && <div className="space-y-3">
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                      <Card><CardContent className="pt-4">总行数：<strong>{batchPreview.summary.total_rows}</strong></CardContent></Card>
                      <Card><CardContent className="pt-4 text-green-700">有效考核：<strong>{batchPreview.summary.valid_evaluations}</strong></CardContent></Card>
                      <Card><CardContent className="pt-4 text-red-700">错误考核：<strong>{batchPreview.summary.invalid_evaluations}</strong></CardContent></Card>
                      <Card><CardContent className="pt-4">有效至：{new Date(batchPreview.expires_at).toLocaleTimeString()}</CardContent></Card>
                    </div>
                    <div className="max-h-72 overflow-auto rounded-md border">
                      <Table>
                        <TableHeader><TableRow><TableHead>行</TableHead><TableHead>员工</TableHead><TableHead>指标</TableHead><TableHead>分数</TableHead><TableHead>结果</TableHead></TableRow></TableHeader>
                        <TableBody>{batchPreview.rows.map(row => <TableRow key={row.row}>
                          <TableCell>{row.row}</TableCell><TableCell>{row.employee || "-"}</TableCell><TableCell>{row.item || "-"}</TableCell><TableCell>{row.score ?? "-"}</TableCell>
                          <TableCell className={row.status === "valid" ? "text-green-700" : "text-red-700"}>{row.message}</TableCell>
                        </TableRow>)}</TableBody>
                      </Table>
                    </div>
                  </div>}
                </DialogBody>
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={() => setBatchDialogOpen(false)}>关闭</Button>
                  <Button type="button" disabled={batchBusy || !batchPreview || batchPreview.summary.valid_evaluations === 0} onClick={handleCommitImport}>
                    {batchBusy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}仅提交有效考核
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <Button
              variant="outline"
              onClick={handleQuickCreateOpen}
              className="w-full sm:w-auto"
            >
              <Zap className="w-4 h-4 mr-2" />
              一键创建
            </Button>
            {/* 一键创建考核对话框 */}
            <Dialog open={quickCreateDialogOpen} onOpenChange={setQuickCreateDialogOpen}>
              <DialogContent className="sm:max-w-[500px]">
                <DialogHeader>
                  <DialogTitle>一键创建考核</DialogTitle>
                </DialogHeader>
                <div className="grid gap-4 py-4">
                  <div className="grid gap-2">
                    <Label>基于哪个月的考核模板？</Label>
                    <Select
                      value={quickCreateSourceMonth}
                      onValueChange={setQuickCreateSourceMonth}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="选择源月份" />
                      </SelectTrigger>
                      <SelectContent>
                        {quickCreateAvailableMonths.map(m => (
                          <SelectItem key={`${m.year}-${m.month}`} value={`${m.year}-${m.month}`}>
                            {m.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">将使用该月份的考核模板和员工名单</p>
                  </div>
                  <div className="grid gap-2">
                    <Label>创建哪个月的考核？</Label>
                    <Select
                      value={quickCreateTargetMonth}
                      onValueChange={setQuickCreateTargetMonth}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="选择目标月份" />
                      </SelectTrigger>
                      <SelectContent>
                        {quickCreateAvailableMonths.length > 0 && (
                          <>
                            {/* 生成未来2个月和过去12个月的选项 */}
                            {Array.from({ length: 14 }, (_, i) => {
                              const now = new Date()
                              const targetDate = new Date(now.getFullYear(), now.getMonth() - 12 + i + 1, 1)
                              const year = targetDate.getFullYear()
                              const month = targetDate.getMonth() + 1
                              const label = `${year}年${month}月`
                              return (
                                <SelectItem key={`${year}-${month}`} value={`${year}-${month}`}>
                                  {label}
                                </SelectItem>
                              )
                            })}
                          </>
                        )}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">将创建该月份的考核记录</p>
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setQuickCreateDialogOpen(false)}>
                    取消
                  </Button>
                  <Button onClick={handleQuickCreateConfirm} disabled={quickCreateLoading}>
                    {quickCreateLoading ? "创建中..." : "创建"}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          </div>
        )}
      </div>

      {/* 统计卡片 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium">总评估数</CardTitle>
            <Award className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-xl sm:text-2xl font-bold">{statsData?.total ?? 0}</div>
            <p className="text-xs text-muted-foreground">全部考核项目</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium">待处理</CardTitle>
            <Clock className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-xl sm:text-2xl font-bold">{statsData?.pending ?? 0}</div>
            <p className="text-xs text-muted-foreground">需要处理的考核</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium">已完成</CardTitle>
            <CheckCircle className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-xl sm:text-2xl font-bold">{statsData?.completed ?? 0}</div>
            <p className="text-xs text-muted-foreground">已完成的考核</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-xs sm:text-sm font-medium">平均分</CardTitle>
            <Star className="h-4 w-4 text-muted-foreground" />
          </CardHeader>
          <CardContent>
            <div className="text-xl sm:text-2xl font-bold">
              {statsData?.avgScore ? formatScore(statsData.avgScore) : 0}
            </div>
            <p className="text-xs text-muted-foreground">总体考核平均分</p>
          </CardContent>
        </Card>
      </div>

      {/* 错误提示 */}
      {error && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-4">
          <div className="text-red-800 text-sm">⚠️ {error}</div>
        </div>
      )}

      {/* 评估列表 */}
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-2">
              考核列表
              {loading && <LoadingInline />}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-auto">
                  <SelectValue placeholder="状态筛选" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="pending">等待自评</SelectItem>
                  <SelectItem value="self_evaluating">员工自评</SelectItem>
                  <SelectItem value="scoring">按模板评分</SelectItem>
                  <SelectItem value="awaiting_review">等待复核</SelectItem>
                  <SelectItem value="awaiting_employee_confirmation">等待员工确认</SelectItem>
                  <SelectItem value="rejected">已退回</SelectItem>
                  <SelectItem value="cancelled">已取消</SelectItem>
                  <SelectItem value="self_evaluated">等待主管评估</SelectItem>
                  <SelectItem value="manager_evaluated">等待HR审核</SelectItem>
                  <SelectItem value="pending_confirm">等待确认</SelectItem>
                  <SelectItem value="completed">已完成</SelectItem>
                </SelectContent>
              </Select>
              {(viewTab === "team" || viewTab === "all") && (
                <EmployeeCombobox
                  value={employeeFilter}
                  onValueChange={setEmployeeFilter}
                  placeholder="员工筛选"
                  className="min-w-24 justify-between"
                  includeInactive={isHR}
                  limitToDepartmentId={viewTab === "team" && isHR && currentUser?.data_scope !== "DEPARTMENT_TREE" ? currentUser?.department_id : undefined}
                  limitToManagerId={viewTab === "team" && isManager && currentUser?.data_scope !== "DEPARTMENT_TREE" ? currentUser?.id : undefined}
                  disabled={viewTab === "team" && isHR && currentUser?.data_scope !== "DEPARTMENT_TREE" && !currentUser?.department_id}
                />
              )}
              <Button
                variant="outline"
                onClick={() => {
                  setStatusFilter("all")
                  setEmployeeFilter("all")
                  resetPagination()
                }}
              >
                重置筛选
              </Button>
            </div>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {/* 绩效视图Tab */}
          {hasPermission("assessment:view") && (
            <div className="mb-6">
              <Tabs value={viewTab} onValueChange={value => handleTabChange(value as "my" | "team" | "all" | "assigned")}>
                <TabsList className="flex h-auto w-full flex-wrap justify-start gap-1">
                  <TabsTrigger value="my" className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-blue-500"></span>
                    我的绩效
                  </TabsTrigger>
                  {(isManager || isHR) && <TabsTrigger value="team" className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-green-500"></span>
                    团队绩效
                  </TabsTrigger>}
                  <TabsTrigger value="assigned">待我评分</TabsTrigger>
                  {isHR && (
                    <TabsTrigger value="all" className="flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-purple-500"></span>
                      全部绩效
                    </TabsTrigger>
                  )}
                </TabsList>
                <TabsContent value="my" className="mt-4">
                  <div className="text-sm text-muted-foreground mb-4">📊 显示您个人的考核记录和绩效状况</div>
                </TabsContent>
                <TabsContent value="team" className="mt-4">
                  <div className="text-sm text-muted-foreground mb-4">
                    {isHR ? "👥 显示您所在部门的考核记录" : "👥 显示您管理团队的考核记录"}
                  </div>
                </TabsContent>
                {isHR && (
                  <TabsContent value="all" className="mt-4">
                    <div className="text-sm text-muted-foreground mb-4">🌐 显示全公司所有员工的考核记录</div>
                  </TabsContent>
                )}
              </Tabs>
            </div>
          )}

          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>员工</TableHead>
                <TableHead>部门</TableHead>
                <TableHead>考核模板</TableHead>
                <TableHead>周期</TableHead>
                <TableHead>总分</TableHead>
                <TableHead>状态</TableHead>
                <TableHead className="text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {getFilteredEvaluations.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="text-center py-8 text-muted-foreground">
                    {viewTab === "my"
                      ? "您暂无考核记录"
                      : viewTab === "team"
                        ? isHR
                          ? currentUser?.department_id
                            ? "暂无团队考核数据"
                            : "您尚未设置所属部门，暂无法查看团队绩效"
                          : "暂无团队考核数据（当前暂无下属或团队考核记录）"
                        : "暂无考核数据"}
                  </TableCell>
                </TableRow>
              ) : (
                getFilteredEvaluations.map(evaluation => (
                  <TableRow
                    key={evaluation.id}
                    className={evaluation.employee_id === currentUser?.id ? "bg-blue-50/30 dark:bg-blue-950/20" : ""}
                  >
                    <TableCell className="font-medium">
                      <div className="flex items-center gap-2">
                        {evaluation.status !== "completed" && (
                          <span 
                            className={`w-2 h-2 rounded-full flex-shrink-0 ${
                              evaluation.employee_id === currentUser?.id 
                                ? "bg-blue-500" 
                                : "bg-gray-300 dark:bg-gray-600"
                            }`}
                            title={evaluation.employee_id === currentUser?.id ? "我的未完成评估" : "未完成评估"}
                          ></span>
                        )}
                        <div>
                          {evaluation.employee?.name}
                          <div className="text-sm text-muted-foreground">{evaluation.employee?.position}</div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      {evaluation.employee?.is_active === false ? (
                        <span className="text-muted-foreground">已离职</span>
                      ) : (
                        evaluation.employee?.department?.name
                      )}
                    </TableCell>
                    <TableCell>
                      {evaluation.template?.name}
                      {evaluation.project_name && <div className="text-xs text-muted-foreground">{evaluation.project_name}</div>}
                    </TableCell>
                    <TableCell>{getPeriodValue(evaluation)}</TableCell>
                    <TableCell>
                      <div className="text-lg font-semibold">{formatScore(evaluation.total_score)}</div>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        {evaluation.employee?.is_active === false ? (
                          (() => {
                            const getStatusLabel = (status: string) => {
                              switch (status) {
                                case "pending": return "待自评"
                                case "self_evaluated": return "待主管评估"
                                case "manager_evaluated": return "待HR审核"
                                case "pending_confirm": return "待确认"
                                case "completed": return "已完成"
                                default: return "未知状态"
                              }
                            }
                            return (
                              <Badge variant="secondary" className="text-gray-600 border-gray-600 bg-gray-100">
                                {getStatusLabel(evaluation.status)}
                              </Badge>
                            )
                          })()
                        ) : (
                          getStatusBadge(evaluation.status)
                        )}
                        {(evaluation.has_objection ||
                          (evaluation.objection_reason && evaluation.status === "pending_confirm")) && (
                          <span className="text-xs text-orange-600 flex items-center gap-1">
                            <span aria-hidden="true">⚠️</span> 异议
                          </span>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end space-x-2">
                        <Button variant="outline" size="sm" onClick={() => handleViewDetails(evaluation)}>
                          <Eye className="w-4 h-4" />
                        </Button>
                        {canSyncScorers && evaluation.calculation_version === "weighted-v2" &&
                          ["draft", "self_evaluating", "scoring", "awaiting_review"].includes(evaluation.status) && (
                            <Button variant="outline" size="sm" onClick={() => setSyncEvaluation(evaluation)}>
                              <RefreshCcw className="size-4" />
                              同步评分人
                            </Button>
                          )}
                        {hasPermission("assessment:delete") && (
                          <Button
                            variant="outline"
                            size="sm"
                            aria-label={`删除${evaluation.employee?.name || "员工"}的考核`}
                            disabled={deletingId !== null}
                            onClick={() => handleDelete(evaluation)}
                          >
                            {deletingId === evaluation.id ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>

          {/* 分页组件 */}
          {paginationData && (
            <div className="mt-6">
              <Pagination
                currentPage={currentPage}
                totalPages={paginationData.totalPages}
                pageSize={pageSize}
                totalItems={paginationData.total}
                onPageChange={setCurrentPage}
                onPageSizeChange={handlePageSizeChange}
                className="justify-center"
              />
            </div>
          )}
        </CardContent>
      </Card>

      {canSyncScorers && syncEvaluation && (
        <EvaluationScorerSync
          key={syncEvaluation.id}
          evaluation={syncEvaluation}
          onClose={() => setSyncEvaluation(null)}
          onUpdated={fetchEvaluations}
        />
      )}

      {/* 评分详情对话框 */}
      <Dialog open={scoreDialogOpen} onOpenChange={setScoreDialogOpen}>
        <DialogContent className="w-[95vw] sm:max-w-6xl flex flex-col">
          <DialogHeader>
            <DialogTitle>考核详情 - {selectedEvaluation?.employee?.name}</DialogTitle>
          </DialogHeader>
          {selectedEvaluation && (
            <>
              {/* 可滚动的内容区域 */}
              <DialogBody className="flex-1 space-y-4 -mx-6 px-6 pb-2">
                {/* 基本信息卡片 */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-muted/50 p-3 rounded">
                    <Label className="text-sm text-muted-foreground">员工姓名</Label>
                    <p className="text-sm font-medium">{selectedEvaluation.employee?.name}</p>
                  </div>
                  <div className="bg-muted/50 p-3 rounded">
                    <Label className="text-sm text-muted-foreground">考核模板</Label>
                    <p className="text-sm font-medium">{selectedEvaluation.template?.name}</p>
                  </div>
                  <div className="bg-muted/50 p-3 rounded">
                    <Label className="text-sm text-muted-foreground">考核周期</Label>
                    <p className="text-sm font-medium">{getPeriodValue(selectedEvaluation)}</p>
                  </div>
                <div className="bg-muted/50 p-3 rounded flex flex-col gap-2">
                    {/* 当前状态 */}
                    <div className="flex justify-between items-center">
                      <Label className="text-sm text-muted-foreground">当前状态</Label>
                      <div className="mt-1.5 space-y-2">{getStatusBadge(selectedEvaluation.status)}</div>
                    </div>
                    {/* 新版流程进度由后端状态和任务完成度驱动；旧版保留兼容进度。 */}
                    <div className="flex justify-between items-end">
                      <Label className="text-sm text-muted-foreground">流程进度</Label>
                      <span className="text-xs text-muted-foreground">
                        {isNewWorkflowEvaluation(selectedEvaluation) && workflowTaskSummary
                          ? `${workflowTaskSummary.completion.submitted}/${workflowTaskSummary.completion.required} 必填任务`
                          : `${getStatusProgress(selectedEvaluation.status).step} / ${getStatusProgress(selectedEvaluation.status).total}`}
                      </span>
                    </div>
                    {(() => {
                      const percent = isNewWorkflowEvaluation(selectedEvaluation) && workflowTaskSummary
                        ? workflowTaskSummary.completion.required === 0
                          ? 100
                          : (workflowTaskSummary.completion.submitted / workflowTaskSummary.completion.required) * 100
                        : (getStatusProgress(selectedEvaluation.status).step / getStatusProgress(selectedEvaluation.status).total) * 100
                      let colorClass = "bg-gray-300"
                      if (percent >= 100) {
                        colorClass = "bg-green-600"
                      } else if (percent >= 75) {
                        colorClass = "bg-blue-500"
                      } else if (percent >= 50) {
                        colorClass = "bg-yellow-400"
                      } else if (percent >= 25) {
                        colorClass = "bg-orange-400"
                      } else {
                        colorClass = "bg-red-400"
                      }
                      return (
                        <div className="w-full h-2 rounded-full bg-muted relative overflow-hidden">
                          <div
                            className={`${colorClass} h-2 rounded-full transition-all duration-300`}
                            style={{ width: `${percent}%` }}
                          />
                        </div>
                      )
                    })()}
                  </div>
                </div>

                {/* 新版模板驱动评分任务；旧版考核无任务时保持原有评分详情展示。 */}
                {isNewWorkflowEvaluation(selectedEvaluation) && (
                  <Card className={selectedEvaluation.work_summary_submitted_at ? "border-green-200 dark:border-green-800" : "border-amber-200 dark:border-amber-800"}>
                    <CardHeader className="pb-2">
                      <CardTitle className="flex items-center gap-2 text-base">
                        <FileSignature className="h-4 w-4" />
                        工作总结与后续计划
                        {selectedEvaluation.work_summary_submitted_at && <Badge variant="secondary">已提交</Badge>}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      <p className="text-xs text-muted-foreground">员工须先提交本期交付成果、问题风险、所需支持和下期计划，之后才能填写自评分。没有内容时填写“无”。</p>
                      <div className="grid gap-3 md:grid-cols-2">
                        <div className="space-y-2"><Label htmlFor="work-summary">本期工作总结</Label><Textarea id="work-summary" value={workSummaryForm.work_summary} disabled={!!selectedEvaluation.work_summary_submitted_at || selectedEvaluation.employee_id !== currentUser?.id} onChange={event => setWorkSummaryForm({ ...workSummaryForm, work_summary: event.target.value })} /></div>
                        <div className="space-y-2"><Label htmlFor="work-risks">问题与风险</Label><Textarea id="work-risks" value={workSummaryForm.work_risks} disabled={!!selectedEvaluation.work_summary_submitted_at || selectedEvaluation.employee_id !== currentUser?.id} onChange={event => setWorkSummaryForm({ ...workSummaryForm, work_risks: event.target.value })} /></div>
                        <div className="space-y-2"><Label htmlFor="support-needed">所需支持</Label><Textarea id="support-needed" value={workSummaryForm.support_needed} disabled={!!selectedEvaluation.work_summary_submitted_at || selectedEvaluation.employee_id !== currentUser?.id} onChange={event => setWorkSummaryForm({ ...workSummaryForm, support_needed: event.target.value })} /></div>
                        <div className="space-y-2"><Label htmlFor="next-plan">下期计划、交付物与时间</Label><Textarea id="next-plan" value={workSummaryForm.next_plan} disabled={!!selectedEvaluation.work_summary_submitted_at || selectedEvaluation.employee_id !== currentUser?.id} onChange={event => setWorkSummaryForm({ ...workSummaryForm, next_plan: event.target.value })} /></div>
                      </div>
                      {!selectedEvaluation.work_summary_submitted_at && selectedEvaluation.employee_id === currentUser?.id && (
                        <Button onClick={handleSubmitWorkSummary} disabled={savingWorkSummary}>
                          {savingWorkSummary ? "提交中..." : "提交总结并继续"}
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                )}
                <EvaluationScoringTaskList
                  key={`${selectedEvaluation.id}-${selectedEvaluation.status}`}
                  evaluationId={selectedEvaluation.id}
                  assignmentRevision={assignmentRevision}
                  onUpdated={async () => {
                    const response = await evaluationApi.getById(selectedEvaluation.id)
                    setSelectedEvaluation(response.data)
                    await fetchWorkflowTaskSummary(selectedEvaluation.id)
                    await fetchEvaluations()
                    await fetchEvaluationScores(selectedEvaluation.id)
                  }}
                />
                {isNewWorkflowEvaluation(selectedEvaluation) && (
                  <EvaluationSelfScoreList scores={scores} editable={canPerformAction(selectedEvaluation, "self")} onUpdated={async () => {
                    await fetchEvaluationScores(selectedEvaluation.id)
                    await fetchEvaluations()
                  }} />
                )}

                {confirmation && (
                  <Card className="border-green-200 dark:border-green-800">
                    <CardContent className="p-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2 font-medium text-green-700 dark:text-green-300">
                            <FileSignature className="w-4 h-4" />
                            最终结果已{confirmation.method === "paper" ? "纸质签字确认" : "在线确认"}
                          </div>
                          <p className="text-sm text-muted-foreground">
                            签收快照 V{confirmation.snapshot.version} · 确认时间{" "}
                            {new Date(confirmation.confirmed_at).toLocaleString("zh-CN")}
                          </p>
                          {confirmation.signed_at && (
                            <p className="text-sm text-muted-foreground">
                              签字日期 {new Date(confirmation.signed_at).toLocaleDateString("zh-CN")}
                              {confirmation.handler?.name ? ` · 经办人 ${confirmation.handler.name}` : ""}
                            </p>
                          )}
                          {confirmation.remark && <p className="text-sm whitespace-pre-wrap">{confirmation.remark}</p>}
                        </div>
                        {confirmation.attachment_name && (
                          <Button variant="outline" size="sm" onClick={handleDownloadSignoff}>
                            <Download className="w-4 h-4 mr-1" /> 下载签字材料
                          </Button>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                )}

                {selectedEvaluation.status === "completed" && signoffSupplements.length > 0 && (
                  <Card className="border-blue-200 dark:border-blue-800">
                    <CardHeader className="pb-2">
                      <CardTitle className="text-sm">补充纸质签字材料</CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-2">
                      <p className="text-sm text-muted-foreground">
                        以下材料是在员工在线确认后补充归档的纸质签字凭证，不会改变考核完成状态。
                      </p>
                      {signoffSupplements.map(supplement => (
                        <div key={supplement.id} className="flex flex-wrap items-center justify-between gap-2 rounded border p-2 text-sm">
                          <div className="space-y-0.5">
                            <p className="font-medium">{supplement.attachment_name || "签字材料"}</p>
                            <p className="text-muted-foreground">
                              上传于 {new Date(supplement.uploaded_at).toLocaleString("zh-CN")}
                              {supplement.signed_at ? ` · 签字日期 ${new Date(supplement.signed_at).toLocaleDateString("zh-CN")}` : ""}
                            </p>
                            {supplement.remark && <p className="text-muted-foreground whitespace-pre-wrap">{supplement.remark}</p>}
                          </div>
                          {supplement.attachment_name && (
                            <Button variant="outline" size="sm" onClick={() => handleDownloadSupplement(supplement)}>
                              <Download className="w-4 h-4 mr-1" /> 下载材料
                            </Button>
                          )}
                        </div>
                      ))}
                    </CardContent>
                  </Card>
                )}

                {/* 标签页 */}
                <Tabs
                  value={activeTab}
                  onValueChange={value => {
                    setActiveTab(value)
                    if (value === "summary" && comments.length === 0) {
                      fetchComments(selectedEvaluation.id)
                    }
                  }}
                >
                  <TabsList className="grid w-full grid-cols-2 mb-2">
                    <TabsTrigger value="details">评分详情</TabsTrigger>
                    <TabsTrigger value="summary">总结汇总</TabsTrigger>
                  </TabsList>

                  <TabsContent value="details" className="space-y-4" ref={detailsRef}>
                    {/* 自评指导和进度信息 */}
                    {canPerformAction(selectedEvaluation, "self") && (
                      <div className="space-y-4">
                        <div className="bg-blue-50/80 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-lg p-4">
                          <h4 className="font-medium text-blue-900 dark:text-blue-100 mb-2">📝 自评指导</h4>
                          <ul className="text-sm text-blue-800 dark:text-blue-200 space-y-1">
                            <li>• 请根据本期间的实际工作表现进行客观评分</li>
                            <li>• 请在评价说明中详细描述您的工作亮点和改进计划</li>
                            <li>• 完成所有项目评分后，点击&quot;完成自评&quot;提交</li>
                          </ul>
                        </div>

                        {/* 评分进度 */}
                        <div className="bg-green-50/80 dark:bg-green-950/50 border border-green-200 dark:border-green-800 rounded-lg p-4">
                          <h4 className="font-medium text-green-900 dark:text-green-100 mb-2">📊 评分进度</h4>
                          <div className="flex items-center justify-between">
                            <span className="text-sm text-green-800 dark:text-green-200">
                              已完成 {scores.filter(s => !isUnknown(s.self_score)).length} / {scores.length} 项
                            </span>
                            <div className="flex-1 mx-4 bg-green-200 dark:bg-green-800 rounded-full h-2">
                              <div
                                className="bg-green-600 dark:bg-green-400 h-2 rounded-full transition-all duration-300"
                                style={{
                                  width: `${
                                    scores.length > 0
                                      ? (scores.filter(s => !isUnknown(s.self_score)).length / scores.length) *
                                        100
                                      : 0
                                  }%`,
                                }}
                              />
                            </div>
                            <span className="text-sm font-medium text-green-900 dark:text-green-100">
                              {scores.length > 0
                                ? Math.round(
                                    (scores.filter(s => !isUnknown(s.self_score)).length / scores.length) * 100
                                  )
                                : 0}
                              %
                            </span>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 上级评分指导信息 */}
                    {canPerformAction(selectedEvaluation, "manager") && (
                      <div className="space-y-4">
                        <div className="bg-purple-50/80 dark:bg-purple-950/50 border border-purple-200 dark:border-purple-800 rounded-lg p-4">
                          <h4 className="font-medium text-purple-900 dark:text-purple-100 mb-2">👔 上级评分指导</h4>
                          <ul className="text-sm text-purple-800 dark:text-purple-200 space-y-1">
                            <li>• 请结合员工的自评内容和实际工作表现进行评分</li>
                            <li>• 评分应客观公正，既要认可成绩，也要指出不足</li>
                            <li>• 在评价说明中提供具体的改进建议和发展方向</li>
                            <li>• 完成所有项目评分后，点击&quot;完成主管评估&quot;提交</li>
                          </ul>
                        </div>

                        {/* 评分对比和进度 */}
                        <div className="bg-orange-50/80 dark:bg-orange-950/50 border border-orange-200 dark:border-orange-800 rounded-lg p-4">
                          <h4 className="font-medium text-orange-900 dark:text-orange-100 mb-2">📈 评分对比</h4>
                          <div className="grid grid-cols-2 gap-4 text-sm">
                            <div>
                              <span className="text-orange-800 dark:text-orange-200">员工自评总分：</span>
                              <span className="font-semibold text-orange-900 dark:text-orange-100">
                                {formatScore(scores.reduce((acc, score) => acc + (score.self_score ?? 0), 0))} 分
                              </span>
                            </div>
                            <div>
                              <span className="text-orange-800 dark:text-orange-200">主管评分进度：</span>
                              <span className="font-semibold text-orange-900 dark:text-orange-100">
                                {scores.filter(s => !isUnknown(s.manager_score)).length} / {scores.length} 项
                              </span>
                            </div>
                          </div>
                          <div className="mt-3">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-xs text-orange-700 dark:text-orange-300">主管评分完成度</span>
                              <span className="text-xs font-medium text-orange-900 dark:text-orange-100">
                                {scores.length > 0
                                  ? Math.round(
                                      (scores.filter(s => !isUnknown(s.manager_score)).length /
                                        scores.length) *
                                        100
                                    )
                                  : 0}
                                %
                              </span>
                            </div>
                            <div className="w-full bg-orange-200 dark:bg-orange-800 rounded-full h-2">
                              <div
                                className="bg-orange-600 dark:bg-orange-400 h-2 rounded-full transition-all duration-300"
                                style={{
                                  width: `${
                                    scores.length > 0
                                      ? (scores.filter(s => !isUnknown(s.manager_score)).length /
                                          scores.length) *
                                        100
                                      : 0
                                  }%`,
                                }}
                              />
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* HR审核指导信息 */}
                    {canPerformAction(selectedEvaluation, "hr") && (
                      <div className="space-y-4">
                        <div className="bg-indigo-50/80 dark:bg-indigo-950/50 border border-indigo-200 dark:border-indigo-800 rounded-lg p-4">
                          <h4 className="font-medium text-indigo-900 dark:text-indigo-100 mb-2">🔍 HR审核指导</h4>
                          <ul className="text-sm text-indigo-800 dark:text-indigo-200 space-y-1">
                        {performanceRuleEnabled && (
                          <li>• 已启用绩效规则，提交审核时系统会自动按配置计算HR评分</li>
                        )}
                            <li>• 审核员工自评与上级评分的合理性和一致性</li>
                            <li>• 检查评分是否符合公司绩效标准和政策</li>
                            <li>• 确认最终评分并可进行必要的调整</li>
                            <li>• 注意：如果员工无直属主管，主管评分会自动填入自评分数</li>
                            <li>• 完成审核后，评估将进入员工确认阶段</li>
                          </ul>
                        </div>

                        {/* HR审核总结 */}
                        <div className="bg-muted/50 border rounded-lg p-4">
                          <h4 className="font-medium text-foreground mb-3">📊 评分汇总分析</h4>
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
                            <div className="bg-card p-3 rounded border">
                              <div className="text-muted-foreground">员工自评总分</div>
                              <div className="text-2xl font-bold text-blue-600 dark:text-blue-400">
                                {scores.reduce((acc, score) => acc + (score.self_score ?? 0), 0)}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                平均分：
                                {scores.length > 0
                                  ? formatScore(scores.reduce((acc, score) => acc + (score.self_score ?? 0), 0) / scores.length)
                                  : 0}
                              </div>
                            </div>
                            <div className="bg-card p-3 rounded border">
                              <div className="text-muted-foreground">主管评分总分</div>
                              <div className="text-2xl font-bold text-purple-600 dark:text-purple-400">
                                {scores.reduce((acc, score) => acc + (score.manager_score ?? 0), 0)}
                              </div>
                              <div className="text-xs text-muted-foreground">
                                平均分：
                                {scores.length > 0
                                  ? formatScore(scores.reduce((acc, score) => acc + (score.manager_score ?? 0), 0) / scores.length)
                                  : 0}
                              </div>
                            </div>
                            <div className="bg-card p-3 rounded border">
                              <div className="text-muted-foreground">评分差异分析</div>
                              <div className="text-2xl font-bold text-orange-600 dark:text-orange-400">
                                {formatScore(
                                  Math.abs(
                                    scores.reduce((acc, score) => acc + (score.self_score ?? 0), 0) -
                                      scores.reduce((acc, score) => acc + (score.manager_score ?? 0), 0)
                                  )
                                )}
                              </div>
                              <div className="text-xs text-muted-foreground">自评与主管评分差值</div>
                            </div>
                          </div>

                          {/* 差异分析提示 */}
                          {Math.abs(
                            scores.reduce((acc, score) => acc + (score.self_score ?? 0), 0) -
                              scores.reduce((acc, score) => acc + (score.manager_score ?? 0), 0)
                                  ) > 10 && (
                            <div className="mt-3 p-3 bg-yellow-50/80 dark:bg-yellow-950/50 border border-yellow-200 dark:border-yellow-800 rounded">
                              <div className="text-sm text-yellow-800 dark:text-yellow-200">
                                ⚠️ <strong>注意：</strong>
                                员工自评与主管评分存在较大差异，建议重点关注并在最终评分中做出合理调整。
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* 邀请评分功能 */}
                    {canPerformAction(selectedEvaluation, "invite") && (
                      <div className="space-y-4">
                        <div className="bg-purple-50/80 dark:bg-purple-950/50 border border-purple-200 dark:border-purple-800 rounded-lg p-4">
                          <div className="flex items-center justify-between mb-3">
                            <h4 className="font-medium text-purple-900 dark:text-purple-100">🤝 邀请评分</h4>
                            {isHR && selectedEvaluation?.status !== "completed" && (
                              <Dialog open={invitationDialogOpen} onOpenChange={setInvitationDialogOpen}>
                                <DialogTrigger asChild>
                                  <Button variant="outline" size="sm">
                                    <Plus className="w-4 h-4 mr-1" />
                                    邀请评分
                                  </Button>
                                </DialogTrigger>
                                <DialogContent className="w-[95vw] sm:max-w-md mx-auto">
                                  <DialogHeader>
                                    <DialogTitle>邀请评分</DialogTitle>
                                  </DialogHeader>
                                  <DialogBody className="space-y-4">
                                    {/* 已邀请人员提示 */}
                                    {invitations.length > 0 && (
                                      <div className="bg-blue-50/50 dark:bg-blue-950/50 p-3 rounded-lg border border-blue-200 dark:border-blue-800">
                                        <div className="text-sm text-blue-800 dark:text-blue-200 mb-2">
                                          已邀请 {invitations.length} 人：
                                        </div>
                                        <div className="flex flex-wrap gap-2">
                                          {invitations.map(invitation => (
                                            <span
                                              key={invitation.id}
                                              className="text-xs px-2 py-1 bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 rounded"
                                            >
                                              {invitation.invitee?.name}
                                            </span>
                                          ))}
                                        </div>
                                      </div>
                                    )}

                                    <div className="flex flex-col gap-2">
                                      <Label>选择邀请人员</Label>
                                      <EmployeeSelector
                                        selectedEmployeeIds={invitationForm.invitee_ids.map(id => id.toString())}
                                        onSelectionChange={employeeIds =>
                                          setInvitationForm(prev => ({
                                            ...prev,
                                            invitee_ids: employeeIds.map(id => parseInt(id)),
                                          }))
                                        }
                                        label=""
                                        placeholder="选择要邀请的人员..."
                                        maxDisplayTags={3}
                                        disabledEmployeeIds={
                                          [
                                            ...invitations.map(inv => inv.invitee_id),
                                            currentUser?.id,
                                            selectedEvaluation?.employee?.id,
                                          ].filter(Boolean) as number[]
                                        }
                                      />
                                    </div>
                                    <div className="flex flex-col gap-2">
                                      <Label>邀请消息</Label>
                                      <Textarea
                                        value={invitationForm.message}
                                        onChange={e =>
                                          setInvitationForm(prev => ({ ...prev, message: e.target.value }))
                                        }
                                        placeholder="请输入邀请消息..."
                                        className="min-h-[80px]"
                                      />
                                    </div>
                                  </DialogBody>
                                  <DialogFooter className="justify-end gap-2">
                                    <Button variant="outline" onClick={() => setInvitationDialogOpen(false)}>
                                      取消
                                    </Button>
                                    <Button onClick={handleCreateInvitation} disabled={isCreatingInvitation}>
                                      {isCreatingInvitation ? "创建中..." : "发送邀请"}
                                    </Button>
                                  </DialogFooter>
                                </DialogContent>
                              </Dialog>
                            )}
                          </div>

                          {/* 邀请列表 */}
                          {invitations.length > 0 ? (
                            <div className="space-y-2">
                              <div className="text-sm text-purple-800 dark:text-purple-200">
                                已邀请 {invitations.length} 人进行评分
                              </div>
                              {invitations.map(invitation => (
                                <div
                                  key={invitation.id}
                                  className="flex items-center justify-between p-3 bg-white dark:bg-gray-800 rounded border"
                                >
                                  <div className="flex items-center space-x-3">
                                    <div>
                                      <div className="font-medium text-sm">{invitation.invitee?.name}</div>
                                      <div className="text-xs text-muted-foreground">
                                        {invitation.invitee?.position}
                                      </div>
                                    </div>
                                  </div>
                                  <div className="flex items-center space-x-2">
                                    <div className="text-xs">
                                      {invitation.status === "pending" && (
                                        <span className="px-2 py-1 bg-yellow-100 dark:bg-yellow-900 text-yellow-800 dark:text-yellow-200 rounded-full">
                                          待接受
                                        </span>
                                      )}
                                      {invitation.status === "accepted" && (
                                        <span className="px-2 py-1 bg-blue-100 dark:bg-blue-900 text-blue-800 dark:text-blue-200 rounded-full">
                                          已接受
                                        </span>
                                      )}
                                      {invitation.status === "declined" && (
                                        <span className="px-2 py-1 bg-red-100 dark:bg-red-900 text-red-800 dark:text-red-200 rounded-full">
                                          已拒绝
                                        </span>
                                      )}
                                      {invitation.status === "cancelled" && (
                                        <span className="px-2 py-1 bg-gray-100 dark:bg-gray-900 text-gray-800 dark:text-gray-200 rounded-full">
                                          已撤销
                                        </span>
                                      )}
                                      {invitation.status === "completed" && (
                                        <span className="px-2 py-1 bg-green-100 dark:bg-green-900 text-green-800 dark:text-green-200 rounded-full">
                                          已完成
                                        </span>
                                      )}
                                    </div>

                                    {/* 操作按钮 */}
                                    <div className="flex items-center space-x-1">
                                      {invitation.status === "pending" && isHR && (
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          onClick={() => handleCancelInvitation(invitation.id)}
                                          className="h-6 w-6 p-0 text-red-500 hover:text-red-700"
                                        >
                                          <XCircle className="w-3 h-3" />
                                        </Button>
                                      )}
                                      {invitation.status === "declined" && isHR && (
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          onClick={() => handleReinvite(invitation.id)}
                                          className="h-6 w-6 p-0 text-blue-500 hover:text-blue-700"
                                        >
                                          <RefreshCcw className="w-3 h-3" />
                                        </Button>
                                      )}
                                      {/* 删除按钮 - 只有HR可以删除，且考核未完成时才能删除 */}
                                      {isHR && selectedEvaluation?.status !== "completed" && (
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          onClick={() => handleDeleteInvitation(invitation.id)}
                                          className="h-6 w-6 p-0 text-gray-500 hover:text-gray-700"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </Button>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : (
                            <div className="text-sm text-purple-800 dark:text-purple-200">
                              暂无邀请评分，点击&quot;邀请评分&quot;按钮来邀请同事为此评估提供意见
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* 邀请评分结果展示 - 所有有权限的用户都可以查看 */}
                    {(["self_evaluated", "manager_evaluated", "pending_confirm", "completed"].includes(selectedEvaluation?.status || "") &&
                      (isHR || 
                       selectedEvaluation?.employee_id === currentUser?.id || 
                       invitations.some(inv => inv.invitee_id === currentUser?.id))) && (
                      <div className="space-y-4">
                        {Object.keys(invitationScores).length > 0 && (
                          <div className="bg-gray-50/80 dark:bg-gray-950/50 border border-gray-200 dark:border-gray-800 rounded-lg p-4">
                            <h4 className="font-medium text-gray-900 dark:text-gray-100 mb-3">📊 邀请评分结果</h4>
                            <div className="space-y-4">
                              {Object.entries(invitationScores).map(([invitationId, scores]) => {
                                const invitation = invitations.find(inv => inv.id === parseInt(invitationId))
                                if (!invitation) return null

                                const totalScore = scores.reduce((sum, score) => sum + (score.score || 0), 0)

                                return (
                                  <div key={invitationId} className="border rounded-lg p-3 bg-card">
                                    <div className="flex items-center justify-between mb-2">
                                      <div className="font-medium text-sm">{invitation.invitee?.name} 的评分</div>
                                      <div className="text-lg font-semibold text-blue-600 dark:text-blue-400">
                                        {formatScore(totalScore)} 分
                                      </div>
                                    </div>
                                    <div className="text-xs text-muted-foreground mb-2">
                                      {invitation.invitee?.position} | 完成时间:{" "}
                                      {new Date(invitation.updated_at).toLocaleString()}
                                    </div>
                                    <div className="grid grid-cols-1 gap-2">
                                      {scores.map(score => (
                                        <div key={score.id} className="flex items-center justify-between text-sm relative pl-3.5">
                                          <div className="absolute left-0 top-0 text-muted-foreground">• </div>
                                          <div className="text-muted-foreground">
                                            <div>{score.item?.name}</div>
                                            {score.comment && (
                                              <div className="text-muted-foreground text-xs">
                                                说明：{score.comment}
                                              </div>
                                            )}
                                          </div>
                                           <div className="font-medium">
                                             {formatScore(score.score || 0)} / {formatScore(score.item?.max_score || 0)}
                                           </div>
                                        </div>
                                      ))}
                                    </div>
                                  </div>
                                )
                              })}
                            </div>
                          </div>
                        )}
                        {Object.keys(invitationScores).length === 0 && invitations.length > 0 && (
                          <div className="text-sm text-muted-foreground text-center py-4 bg-gray-50/80 dark:bg-gray-950/50 border border-gray-200 dark:border-gray-800 rounded-lg p-4">
                            暂无已完成的邀请评分结果
                          </div>
                        )}
                      </div>
                    )}

                    {!isNewWorkflowEvaluation(selectedEvaluation) && scores.map(score => (
                      <Card key={score.id} role="score-item" data-score-id={score.id} className="border">
                        <CardContent className="px-4 py-2">
                          <div className="space-y-4">
                            {/* 项目信息 */}
                            <div className="flex flex-col sm:flex-row sm:justify-between sm:items-start gap-2">
                              <div className="flex-1">
                                <h4 className="font-medium text-lg">{score.item?.name}</h4>
                                <pre className="whitespace-pre-wrap break-words text-sm text-muted-foreground">
                                  {score.item?.description}
                                </pre>
                                <p className="text-sm text-muted-foreground">满分：{isUnknown(score.item?.max_score) ? "-" : formatScore(score.item?.max_score as number)}</p>
                              </div>
                              <div className="text-center">
                                <div className="text-2xl font-bold text-blue-600">
                                  {isUnknown(score.final_score ?? score.hr_score ?? score.manager_score ?? score.self_score)
                                    ? "-"
                                    : formatScore((score.final_score ?? score.hr_score ?? score.manager_score ?? score.self_score) as number)}
                                </div>
                                <div className="text-sm text-muted-foreground">
                                  {getScoreLabel(selectedEvaluation.status)}
                                </div>
                              </div>
                            </div>

                            {/* 评分区域 */}
                            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                              {/* 自评区域 */}
                              <div className="space-y-2">
                                <Label className="text-sm font-medium flex items-center h-6">
                                  自评分数
                                  {canPerformAction(selectedEvaluation, "self") && (
                                    <Popover
                                      open={openPopovers[`${score.id}-self`] || false}
                                      onOpenChange={open => {
                                        const popoverKey = `${score.id}-self`
                                        setOpenPopovers(prev => ({
                                          ...prev,
                                          [popoverKey]: open,
                                        }))
                                      }}
                                    >
                                      <PopoverTrigger asChild>
                                        <Button variant="ghost" size="sm" className="ml-2 h-6 w-6 p-0">
                                          <Edit2 className="w-3 h-3" />
                                        </Button>
                                      </PopoverTrigger>
                                      <PopoverContent className="w-80" align="start" onOpenAutoFocus={(e) => isTouch ? e.preventDefault() : undefined}>
                                        <div className="grid gap-4">
                                          <div className="space-y-2">
                                            <h4 className="leading-none font-medium">自评编辑</h4>
                                            <p className="text-muted-foreground text-sm">编辑您的自评分数和评价说明</p>
                                          </div>
                                          <div className="grid gap-2">
                                            <div className="grid grid-cols-3 items-center gap-4">
                                              <Label htmlFor="self-score">评分</Label>
                                              <Input
                                                id="self-score"
                                                type="number"
                                                step="0.1"
                                                defaultValue={score.self_score?.toString() || ""}
                                                className="col-span-2 h-8"
                                                placeholder={generateInputPlaceholder(score.item?.max_score ?? 0)}
                                                onInput={e => scoreInputValidation(e, score.item?.max_score ?? 0)}
                                              />
                                            </div>
                                            <div className="grid grid-cols-3 items-start gap-4">
                                              <Label htmlFor="self-comment">评价说明</Label>
                                              <Textarea
                                                id="self-comment"
                                                defaultValue={score.self_comment || ""}
                                                className="col-span-2 min-h-[60px] resize-none"
                                                placeholder="请输入评价说明..."
                                              />
                                            </div>
                                            <div className="flex justify-end space-x-2 pt-2">
                                              <Button
                                                size="sm"
                                                onClick={() => {
                                                  const scoreInput = document.getElementById(
                                                    "self-score"
                                                  ) as HTMLInputElement
                                                  const commentInput = document.getElementById(
                                                    "self-comment"
                                                  ) as HTMLTextAreaElement
                                                  handleSaveScoreFromPopover(
                                                    score.id,
                                                    "self",
                                                    scoreInput.value,
                                                    commentInput.value
                                                  )
                                                }}
                                              >
                                                <Save className="w-3 h-3 mr-1" />
                                                保存
                                              </Button>
                                            </div>
                                          </div>
                                        </div>
                                      </PopoverContent>
                                    </Popover>
                                  )}
                                </Label>

                                <div>
                                  <div className="text-sm font-medium">{isUnknown(score.self_score) ? "未评分" : formatScore(score.self_score as number)}</div>
                                  <div className="text-sm text-muted-foreground bg-muted/50 p-2 rounded mt-1">
                                    {score.self_comment || "暂无说明"}
                                  </div>
                                </div>
                              </div>

                              {/* 主管评分区域 */}
                              <div className="space-y-2">
                                <Label className="text-sm font-medium flex items-center h-6">
                                  主管评分
                                  {canPerformAction(selectedEvaluation, "manager") && (
                                    <Popover
                                      open={openPopovers[`${score.id}-manager`] || false}
                                      onOpenChange={open => {
                                        const popoverKey = `${score.id}-manager`
                                        setOpenPopovers(prev => ({
                                          ...prev,
                                          [popoverKey]: open,
                                        }))
                                      }}
                                    >
                                      <PopoverTrigger asChild>
                                        <Button variant="ghost" size="sm" className="ml-2 h-6 w-6 p-0">
                                          <Edit2 className="w-3 h-3" />
                                        </Button>
                                      </PopoverTrigger>
                                      <PopoverContent className="w-80" align="start" onOpenAutoFocus={(e) => isTouch ? e.preventDefault() : undefined}>
                                        <div className="grid gap-4">
                                          <div className="space-y-2">
                                            <h4 className="leading-none font-medium">主管评分编辑</h4>
                                            <p className="text-muted-foreground text-sm">编辑主管评分和评价说明</p>
                                          </div>
                                          <div className="grid gap-2">
                                            <div className="grid grid-cols-3 items-center gap-4">
                                              <Label htmlFor="manager-score">评分</Label>
                                              <Input
                                                id="manager-score"
                                                type="number"
                                                step="0.1"
                                                defaultValue={score.manager_score?.toString() || ""}
                                                className="col-span-2 h-8"
                                                placeholder={generateInputPlaceholder(score.item?.max_score ?? 0)}
                                                onInput={e => scoreInputValidation(e, score.item?.max_score ?? 0)}
                                              />
                                            </div>
                                            <div className="grid grid-cols-3 items-start gap-4">
                                              <Label htmlFor="manager-comment">评价说明</Label>
                                              <Textarea
                                                id="manager-comment"
                                                defaultValue={score.manager_comment || ""}
                                                className="col-span-2 min-h-[60px] resize-none"
                                                placeholder="请输入评价说明..."
                                              />
                                            </div>
                                            <div className="grid grid-cols-3 items-center gap-4 text-xs mt-2">
                                              <div>&nbsp;</div>
                                              <div className="col-span-2 text-blue-600">
                                                <div
                                                  onClick={() => {
                                                    const scoreInput = document.getElementById(
                                                      "manager-score"
                                                    ) as HTMLInputElement
                                                    scoreInput.value = score.self_score?.toString() || ""
                                                  }}
                                                  className="cursor-pointer hover:underline truncate"
                                                  title="点击采用员工自评分数"
                                                >
                                                  员工自评：{formatScore(score.self_score || 0)}分
                                                </div>
                                              </div>
                                            </div>
                                            <div className="flex justify-end space-x-2 pt-2">
                                              <Button
                                                size="sm"
                                                onClick={() => {
                                                  const scoreInput = document.getElementById(
                                                    "manager-score"
                                                  ) as HTMLInputElement
                                                  const commentInput = document.getElementById(
                                                    "manager-comment"
                                                  ) as HTMLTextAreaElement
                                                  handleSaveScoreFromPopover(
                                                    score.id,
                                                    "manager",
                                                    scoreInput.value,
                                                    commentInput.value
                                                  )
                                                }}
                                              >
                                                <Save className="w-3 h-3 mr-1" />
                                                保存
                                              </Button>
                                            </div>
                                          </div>
                                        </div>
                                      </PopoverContent>
                                    </Popover>
                                  )}
                                </Label>

                                <div>
                                  <div className="flex items-center gap-2">
                                    <div className="text-sm font-medium">{isUnknown(score.manager_score) ? "未评分" : formatScore(score.manager_score as number)}</div>
                                    {score.manager_auto && (
                                      <Tooltip>
                                        <TooltipTrigger className="text-xs">⚠️</TooltipTrigger>
                                        <TooltipContent>
                                          <p className="text-amber-600">⚠️ 主管评分为系统自动填入，该员工无直属主管</p>
                                        </TooltipContent>
                                      </Tooltip>
                                    )}
                                  </div>
                                  <div className="text-sm text-muted-foreground bg-muted/50 p-2 rounded mt-1">
                                    {score.manager_comment || "暂无说明"}
                                  </div>
                                </div>
                              </div>

                              {/* HR评分区域 */}
                              <div className="space-y-2">
                                <Label className="text-sm font-medium flex items-center h-6">
                                  HR评分
                                  {canPerformAction(selectedEvaluation, "hr") && (
                                    <Popover
                                      open={openPopovers[`${score.id}-hr`] || false}
                                      onOpenChange={open => {
                                        const popoverKey = `${score.id}-hr`
                                        setOpenPopovers(prev => ({
                                          ...prev,
                                          [popoverKey]: open,
                                        }))
                                      }}
                                    >
                                      <PopoverTrigger asChild>
                                        <Button variant="ghost" size="sm" className="ml-2 h-6 w-6 p-0">
                                          <Edit2 className="w-3 h-3" />
                                        </Button>
                                      </PopoverTrigger>
                                      <PopoverContent className="w-80" align="start" onOpenAutoFocus={(e) => isTouch ? e.preventDefault() : undefined}>
                                        <div className="grid gap-4">
                                          <div className="space-y-2">
                                            <h4 className="leading-none font-medium">HR评分编辑</h4>
                                            <p className="text-muted-foreground text-sm">编辑HR评分和评价说明</p>
                                          </div>
                                          <div className="grid gap-2">
                                            <div className="grid grid-cols-3 items-center gap-4">
                                              <Label htmlFor="hr-score">评分</Label>
                                              <Input
                                                id="hr-score"
                                                type="number"
                                                step="0.1"
                                                defaultValue={score.hr_score?.toString() || ""}
                                                className="col-span-2 h-8"
                                                placeholder={generateInputPlaceholder(score.item?.max_score ?? 0)}
                                                onInput={e => scoreInputValidation(e, score.item?.max_score ?? 0)}
                                              />
                                            </div>
                                            <div className="grid grid-cols-3 items-start gap-4">
                                              <Label htmlFor="hr-comment">评价说明</Label>
                                              <Textarea
                                                id="hr-comment"
                                                defaultValue={score.hr_comment || ""}
                                                className="col-span-2 min-h-[60px] resize-none"
                                                placeholder="请输入评价说明..."
                                              />
                                            </div>
                                            <div className="grid grid-cols-3 items-center gap-4 text-xs mt-2">
                                              <div>&nbsp;</div>
                                              <div className="col-span-2 flex flex-col gap-1.5 text-blue-600">
                                                <div
                                                  onClick={() => {
                                                    const scoreInput = document.getElementById(
                                                      "hr-score"
                                                    ) as HTMLInputElement
                                                    scoreInput.value = score.self_score?.toString() || ""
                                                  }}
                                                  className="cursor-pointer hover:underline truncate"
                                                  title="点击采用员工自评分数"
                                                >
                                                  员工自评：{formatScore(score.self_score || 0)}分
                                                </div>
                                                <div className="flex items-center gap-1">
                                                  <div
                                                    onClick={() => {
                                                      const scoreInput = document.getElementById(
                                                        "hr-score"
                                                      ) as HTMLInputElement
                                                      scoreInput.value = score.manager_score?.toString() || ""
                                                    }}
                                                    className="cursor-pointer hover:underline truncate"
                                                    title="点击采用主管评分"
                                                  >
                                                     主管评分：{formatScore(score.manager_score || 0)}分
                                                  </div>
                                                  {score.manager_auto && (
                                                    <Tooltip>
                                                      <TooltipTrigger>⚠️</TooltipTrigger>
                                                      <TooltipContent>
                                                        <p className="text-amber-600">⚠️ 主管评分为系统自动填入，该员工无直属主管</p>
                                                      </TooltipContent>
                                                    </Tooltip>
                                                  )}
                                                </div>
                                                {itemInvitationScores(score.item_id).map(item => {
                                                  return (
                                                    <div 
                                                    key={item.invitation.id}
                                                    onClick={() => {
                                                      const scoreInput = document.getElementById(
                                                        "hr-score"
                                                      ) as HTMLInputElement
                                                      scoreInput.value = item.invitationScore.score?.toString() || ""
                                                    }}
                                                    className="cursor-pointer hover:underline truncate"
                                                    title={`点击采用${item.invitation.invitee?.name}（邀请）的评分`}
                                                    >
                                                      {item.invitation.invitee?.name}（邀请）：{isUnknown(item.invitationScore.score) ? "-" : formatScore(item.invitationScore.score as number)}分
                                                    </div>
                                                  )
                                                })}
                                                <div
                                                  onClick={() => {
                                                    const scoreInput = document.getElementById(
                                                      "hr-score"
                                                    ) as HTMLInputElement
                                                    scoreInput.value = itemAverageScore(score) || ""
                                                  }}
                                                  className="cursor-pointer hover:underline truncate"
                                                  title="点击采用平均分"
                                                >
                                                  平均分：{itemAverageScore(score)}分
                                                </div>
                                              </div>
                                            </div>
                                            <div className="flex justify-end space-x-2 pt-2">
                                              <Button
                                                size="sm"
                                                onClick={() => {
                                                  const scoreInput = document.getElementById(
                                                    "hr-score"
                                                  ) as HTMLInputElement
                                                  const commentInput = document.getElementById(
                                                    "hr-comment"
                                                  ) as HTMLTextAreaElement
                                                  handleSaveScoreFromPopover(
                                                    score.id,
                                                    "hr",
                                                    scoreInput.value,
                                                    commentInput.value
                                                  )
                                                }}
                                              >
                                                <Save className="w-3 h-3 mr-1" />
                                                保存
                                              </Button>
                                            </div>
                                          </div>
                                        </div>
                                      </PopoverContent>
                                    </Popover>
                                  )}
                                </Label>

                                <div>
                                  <div className="text-sm font-medium">{isUnknown(score.hr_score) ? "未评分" : formatScore(score.hr_score as number)}</div>
                                  <div className="text-sm text-muted-foreground bg-muted/50 p-2 rounded mt-1">
                                    {score.hr_comment || "暂无说明"}
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </TabsContent>

                  <TabsContent value="summary" className="space-y-4">
                    <Card>
                      <CardContent className="p-4">
                        <div className="text-center space-y-4">
                          <div>
                            <h3 className="text-2xl font-bold">总分统计</h3>
                            <div className="text-4xl font-bold text-blue-600 mt-2">
                              {formatScore(
                                selectedEvaluation?.total_score !== undefined
                                  ? selectedEvaluation.total_score
                                  : scores.reduce(
                                      (acc, score) =>
                                        acc +
                                        (score.final_score ?? score.hr_score ?? score.manager_score ?? score.self_score ?? 0),
                                      0
                                    )
                              )}
                            </div>
                            <p className="text-muted-foreground">
                              {showsCanonicalSummary
                                ? "统一加权得分满分 100 分"
                                : `原始指标满分合计 ${formatScore(scores.reduce((acc, score) => acc + (score.item?.max_score || 0), 0))} 分`}
                            </p>
                          </div>

                          {showsCanonicalSummary && (
                            <div className="rounded border bg-muted/30 p-3 text-sm text-muted-foreground">
                              当前考核按统一评分任务和综合权重计算，旧版自评、主管、HR 单列字段不适用。
                            </div>
                          )}

                          {/* 计算邀请评分总分（旧版流程） */}
                          {!showsCanonicalSummary && (() => {
                            const invitationTotalScore = Object.values(invitationScores).reduce((total, scores) => {
                              return total + scores.reduce((sum, score) => sum + (score.score ?? 0), 0)
                            }, 0)
                            const hasInvitations = Object.keys(invitationScores).length > 0
                            const gridCols = hasInvitations ? "grid-cols-5" : "grid-cols-4"
                            
                            return (
                              <div className={`grid ${gridCols} gap-4 text-center`}>
                                <div>
                                  <div className="text-lg font-semibold">
                                    {formatScore(scores.reduce((acc, score) => acc + (score.self_score ?? 0), 0))}
                                  </div>
                                  <div className="text-sm text-muted-foreground">自评总分</div>
                                </div>
                                <div>
                                  <div className="text-lg font-semibold">
                                    {formatScore(scores.reduce((acc, score) => acc + (score.manager_score ?? 0), 0))}
                                  </div>
                                  <div className="text-sm text-muted-foreground">主管评分</div>
                                </div>
                                {hasInvitations && (
                                  <div>
                                    <div className="text-lg font-semibold text-purple-600 dark:text-purple-400">
                                      {formatScore(invitationTotalScore)}
                                    </div>
                                    <div className="text-sm text-muted-foreground">
                                      邀请评分
                                      <span className="ml-1 text-xs">
                                        ({Object.keys(invitationScores).length}人)
                                      </span>
                                    </div>
                                  </div>
                                )}
                                <div>
                                  <div className="text-lg font-semibold">
                                    {formatScore(scores.reduce((acc, score) => acc + (score.hr_score ?? 0), 0))}
                                  </div>
                                  <div className="text-sm text-muted-foreground">HR评分</div>
                                </div>
                                <div>
                                  <div className="text-lg font-semibold">
                                    {formatScore(
                                      selectedEvaluation?.final_comment && selectedEvaluation.final_comment.trim()
                                        ? selectedEvaluation.total_score
                                        : scores.reduce((acc, score) => acc + (score.final_score ?? 0), 0)
                                    )}
                                  </div>
                                  <div className="text-sm text-muted-foreground">最终得分</div>
                                </div>
                              </div>
                            )
                          })()}
                        </div>
                      </CardContent>
                    </Card>

                    {/* 异议状态显示 */}
                    {(selectedEvaluation?.has_objection ||
                      (selectedEvaluation?.objection_reason && selectedEvaluation.status === "pending_confirm")) && (
                      <Card className="border-orange-200 dark:border-orange-800">
                        <CardContent className="p-4">
                          <div className="space-y-3">
                            <div className="flex items-center gap-2">
                              <h3 className="text-lg font-semibold text-orange-600 dark:text-orange-400">
                                {selectedEvaluation?.has_objection ? "异议处理中" : "异议已处理，待确认"}
                              </h3>
                              <Badge variant="outline" className="text-xs border-orange-300 text-orange-600">
                                {selectedEvaluation?.has_objection ? "待HR处理" : "待员工确认"}
                              </Badge>
                            </div>
                            {selectedEvaluation.objection_reason && (
                              <div className="bg-orange-50 dark:bg-orange-950/50 rounded-lg p-3 border border-orange-200 dark:border-orange-800">
                                <Label className="text-sm font-medium text-orange-900 dark:text-orange-100 mb-2 block">
                                  员工异议原因：
                                </Label>
                                <p className="text-sm text-orange-800 dark:text-orange-200 whitespace-pre-wrap">
                                  {selectedEvaluation.objection_reason}
                                </p>
                              </div>
                            )}
                            {selectedEvaluation?.has_objection && isHR && (
                              <p className="text-xs text-muted-foreground">
                                请点击&ldquo;处理异议&rdquo;按钮进行处理
                              </p>
                            )}
                            {(selectedEvaluation?.has_objection ||
                              selectedEvaluation.status === "pending_confirm") &&
                              (isManager || currentUser?.id === selectedEvaluation.employee_id) && (
                                <p className="text-xs text-muted-foreground">
                                  {selectedEvaluation?.has_objection
                                    ? "异议已提交，等待HR处理"
                                    : "HR已处理异议，等待您确认最终得分"}
                                </p>
                              )}
                          </div>
                        </CardContent>
                      </Card>
                    )}

                    {/* 异议处理说明（HR已处理） */}
                    {selectedEvaluation?.final_comment && selectedEvaluation.final_comment.trim() && !selectedEvaluation.has_objection && (
                      <Card>
                        <CardContent className="p-4">
                          <div className="space-y-2">
                            <div className="flex items-center gap-2">
                              <h3 className="text-lg font-semibold">异议处理说明</h3>
                              <Badge variant="outline" className="text-xs">
                                已处理
                              </Badge>
                            </div>
                            {selectedEvaluation.objection_reason && (
                              <div className="bg-orange-50 dark:bg-orange-950/50 rounded-lg p-3 border border-orange-200 dark:border-orange-800">
                                <Label className="text-sm font-medium text-orange-900 dark:text-orange-100 mb-2 block">
                                  员工异议原因：
                                </Label>
                                <p className="text-sm text-orange-800 dark:text-orange-200 whitespace-pre-wrap">
                                  {selectedEvaluation.objection_reason}
                                </p>
                              </div>
                            )}
                            <div className="bg-muted/50 rounded-lg p-3 border">
                              <p className="text-sm text-foreground whitespace-pre-wrap">
                                {selectedEvaluation.final_comment}
                              </p>
                            </div>
                            <p className="text-xs text-muted-foreground">
                              最终得分已从系统计算值调整为 {formatScore(selectedEvaluation.total_score)} 分
                            </p>
                          </div>
                        </CardContent>
                      </Card>
                    )}

                    {/* 绩效评论卡片 */}
                    <Card className="mt-4">
                      <CardHeader>
                        <CardTitle className="flex flex-wrap items-center justify-between gap-4">
                          <div className="flex items-center">
                            <MessageCircle className="w-5 h-5 mr-2" />
                            绩效评论 ({comments.length})
                          </div>
                          <div className="flex flex-wrap items-center justify-end gap-3">
                            {!isAddingComment && (
                              <Button variant="outline" size="sm" onClick={() => setIsAddingComment(true)}>
                                <Plus className="w-4 h-4 mr-1" />
                                添加评论
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={isLoadingComments}
                              onClick={() => {
                                fetchComments(selectedEvaluation.id)
                              }}
                            >
                              {isLoadingComments ? (
                                <Loader2 className="w-4 h-4 mr-1 animate-spin" />
                              ) : (
                                <RefreshCcw className="w-4 h-4 mr-1" />
                              )}
                              刷新
                            </Button>
                          </div>
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        {/* 添加评论表单 */}
                        {isAddingComment && (
                          <div className="space-y-4 mb-4 p-4 bg-muted/50 rounded-lg">
                            <div className="flex flex-col gap-2">
                              <Label htmlFor="newComment">评论内容</Label>
                              <Textarea
                                id="newComment"
                                placeholder="请输入您的评论..."
                                value={newComment}
                                onChange={e => setNewComment(e.target.value)}
                                className="mt-1 min-h-[100px] bg-background"
                              />
                            </div>
                            <div className="flex items-center space-x-2">
                              <input
                                type="checkbox"
                                id="newPrivate"
                                checked={newCommentPrivate}
                                onChange={e => setNewCommentPrivate(e.target.checked)}
                                className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 rounded"
                              />
                              <Label htmlFor="newPrivate" className="text-sm">
                                仅自己可见
                              </Label>
                            </div>
                            <div className="flex justify-end space-x-2">
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                  setIsAddingComment(false)
                                  setNewComment("")
                                  setNewCommentPrivate(false)
                                }}
                              >
                                取消
                              </Button>
                              <Button
                                size="sm"
                                onClick={handleAddComment}
                                disabled={isSavingComment || !newComment.trim()}
                              >
                                {isSavingComment ? "保存中..." : "保存评论"}
                              </Button>
                            </div>
                          </div>
                        )}

                        {/* 评论列表 */}
                        {comments.length === 0 ? (
                          isLoadingComments ? (
                            <div className="h-32 flex flex-col items-center justify-center text-muted-foreground">
                              <p className="text-sm">加载评论中...</p>
                            </div>
                          ) : (
                            <div className="h-32 flex flex-col items-center justify-center text-muted-foreground">
                              <MessageCircle className="w-12 h-12 mx-auto mb-3 text-muted/50" />
                              <p className="text-sm">暂无评论</p>
                              <p className="text-xs mt-1">点击&quot;添加评论&quot;按钮来记录您的想法</p>
                            </div>
                          )
                        ) : (
                          <div className="space-y-4">
                            {comments.map(comment => (
                              <div key={comment.id} className="border rounded-lg p-4">
                                <div className="flex items-start justify-between">
                                  <div className="flex-1">
                                    <div className="flex items-center mb-2">
                                      <span className="font-medium text-sm">
                                        {comment.user_id === 0 ? "系统" : comment.user?.name || "未知用户"}
                                      </span>
                                      {comment.user_id !== 0 && (
                                        <span className="text-xs text-muted-foreground ml-2">
                                          {comment.user?.position}
                                        </span>
                                      )}
                                      <span className="text-xs text-muted-foreground/70 ml-2">
                                        {new Date(comment.created_at).toLocaleString()}
                                      </span>
                                      <div className="flex items-center ml-2 text-xs text-muted-foreground">
                                        {comment.is_private ? (
                                          <>
                                            <Lock className="w-3 h-3 mr-1" />
                                            仅自己可见
                                          </>
                                        ) : (
                                          <>
                                            <Globe className="w-3 h-3 mr-1" />
                                            公开可见
                                          </>
                                        )}
                                      </div>
                                    </div>

                                    {editingCommentId === comment.id ? (
                                      <div className="space-y-3">
                                        <Textarea
                                          value={editingCommentContent}
                                          onChange={e => setEditingCommentContent(e.target.value)}
                                          className="min-h-[80px]"
                                        />
                                        <div className="flex items-center space-x-2">
                                          <input
                                            type="checkbox"
                                            id={`edit-private-${comment.id}`}
                                            checked={editingCommentPrivate}
                                            onChange={e => setEditingCommentPrivate(e.target.checked)}
                                            className="h-4 w-4 text-blue-600 focus:ring-blue-500 border-gray-300 rounded"
                                          />
                                          <Label htmlFor={`edit-private-${comment.id}`} className="text-sm">
                                            仅自己可见
                                          </Label>
                                        </div>
                                        <div className="flex justify-end space-x-2">
                                          <Button variant="outline" size="sm" onClick={handleCancelEditComment}>
                                            取消
                                          </Button>
                                          <Button
                                            size="sm"
                                            onClick={() => handleSaveEditComment(comment.id)}
                                            disabled={isSavingComment}
                                          >
                                            {isSavingComment ? "保存中..." : "保存"}
                                          </Button>
                                        </div>
                                      </div>
                                    ) : (
                                      <p className="text-sm text-foreground whitespace-pre-wrap">{comment.content}</p>
                                    )}
                                  </div>

                                  {editingCommentId !== comment.id && 
                                   comment.user_id === currentUser?.id && 
                                   !isAutoScoreComment(comment) && (
                                    <div className="flex items-center space-x-1 ml-2">
                                      <Button variant="ghost" size="sm" onClick={() => handleStartEditComment(comment)}>
                                        <Edit2 className="w-3 h-3" />
                                      </Button>
                                      <Button variant="ghost" size="sm" onClick={() => handleDeleteComment(comment.id)}>
                                        <Trash2 className="w-3 h-3" />
                                      </Button>
                                    </div>
                                  )}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* 评论分页组件 */}
                        {commentsPaginationData && (
                          <div className="mt-4">
                            <Pagination
                              currentPage={commentsCurrentPage}
                              totalPages={commentsPaginationData.totalPages}
                              pageSize={commentsPageSize}
                              totalItems={commentsPaginationData.total}
                              onPageChange={setCommentsCurrentPage}
                              onPageSizeChange={handleCommentsPageSizeChange}
                              showSizeChanger={false}
                              showQuickJumper={false}
                              pageSizeOptions={[5, 10, 20]}
                              className="justify-center"
                            />
                          </div>
                        )}
                      </CardContent>
                    </Card>
                  </TabsContent>
                </Tabs>
              </DialogBody>

              <DialogFooter className="flex-col sm:flex-row justify-end gap-2 sm:space-x-2 sm:gap-0">
                {["pending_confirm", "awaiting_employee_confirmation", "completed"].includes(selectedEvaluation.status) &&
                  hasPermission("report:export") && (
                    <Button variant="outline" onClick={() => handleExportResult("xlsx")} disabled={isExportingResult}>
                      {isExportingResult ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <Download className="w-4 h-4 mr-1" />}
                      {isExportingResult ? "导出中..." : "导出 Excel"}
                    </Button>
                  )}
                {["pending_confirm", "awaiting_employee_confirmation", "completed"].includes(selectedEvaluation.status) &&
                  hasPermission("report:export") && (
                    <Button variant="outline" onClick={() => handleExportResult("pdf")} disabled={isExportingResult}>
                      {isExportingResult ? <Loader2 className="w-4 h-4 mr-1 animate-spin" /> : <FileSignature className="w-4 h-4 mr-1" />}
                      {isExportingResult ? "导出中..." : "导出 PDF"}
                    </Button>
                  )}
                {canRegisterPaperSignoff(
                  selectedEvaluation.status,
                  hasPermission("assessment:approve"),
                  selectedEvaluation.has_objection,
                ) && (
                    <Button
                      variant="outline"
                      onClick={() => {
                        setPaperSignedAt(new Date().toISOString().slice(0, 10))
                        setPaperRemark("")
                        setPaperFile(null)
                        setPaperDialogOpen(true)
                      }}
                    >
                      <Upload className="w-4 h-4 mr-1" /> 登记纸质签字
                    </Button>
                  )}
                {selectedEvaluation.status === "completed" && hasPermission("assessment:approve") && (
                  <Button
                    variant="outline"
                    onClick={() => {
                      setSupplementSignedAt(new Date().toISOString().slice(0, 10))
                      setSupplementRemark("")
                      setSupplementFile(null)
                      setSupplementDialogOpen(true)
                    }}
                  >
                    <Upload className="w-4 h-4 mr-1" /> 补充纸质签字
                  </Button>
                )}
                {canPerformAction(selectedEvaluation, "self") && (
                  <Button
                    onClick={() => handleCompleteStage(selectedEvaluation.id, "self")}
                    className="w-full sm:w-auto"
                    disabled={isSubmittingSelfEvaluation}
                    >
                      {isSubmittingSelfEvaluation ? "提交中..." : "完成自评"}
                    </Button>
                  )}
                  {canPerformAction(selectedEvaluation, "manager") && (
                    <Button
                      onClick={() => handleCompleteStage(selectedEvaluation.id, "manager")}
                      className="w-full sm:w-auto"
                    >
                      完成主管评估
                    </Button>
                  )}
                  {canPerformAction(selectedEvaluation, "hr") && (
                    <Button
                      onClick={() => handleCompleteStage(selectedEvaluation.id, "hr")}
                      className="w-full sm:w-auto"
                    >
                      完成HR审核
                    </Button>
                  )}
                  {canPerformAction(selectedEvaluation, "confirm") && (
                    <Button
                      onClick={() => handleCompleteStage(selectedEvaluation.id, "confirm")}
                      className="w-full sm:w-auto"
                      disabled={isConfirmingResult}
                    >
                      {isConfirmingResult ? "确认中..." : "确认最终得分"}
                    </Button>
                  )}
                  {canPerformAction(selectedEvaluation, "submitObjection") && (
                    <Button
                      onClick={() => {
                        setSubmitObjectionForm({ reason: "" })
                        setSubmitObjectionDialogOpen(true)
                      }}
                      variant="outline"
                      className="w-full sm:w-auto"
                    >
                  提出异议
                </Button>
              )}
              {canPerformAction(selectedEvaluation, "handleObjection") && (
                <Button
                      onClick={() => {
                        if (selectedEvaluation) {
                          setHandleObjectionForm({
                            adjustedScore: selectedEvaluation.total_score.toString(),
                            reason: "",
                          })
                          setHandleObjectionDialogOpen(true)
                        }
                      }}
                      variant="outline"
                      className="w-full sm:w-auto"
                    >
                      处理异议
                    </Button>
              )}
              <Button variant="outline" onClick={() => setScoreDialogOpen(false)} className="w-full sm:w-auto">
                关闭
              </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={paperDialogOpen} onOpenChange={setPaperDialogOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>登记纸质签字</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4 py-4">
            <div className="rounded-lg border bg-muted/50 p-3 text-sm text-muted-foreground">
              请先导出当前最终评分表并完成员工签字。上传材料必须与最新导出版本一致。
            </div>
            <div className="space-y-2">
              <Label htmlFor="paper-signed-at">签字日期</Label>
              <Input id="paper-signed-at" type="date" value={paperSignedAt} onChange={e => setPaperSignedAt(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="paper-file">签字材料（PDF/JPG/PNG，最大10MB）</Label>
              <Input
                id="paper-file"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                onChange={e => setPaperFile(e.target.files?.[0] || null)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="paper-remark">备注</Label>
              <Textarea
                id="paper-remark"
                value={paperRemark}
                maxLength={500}
                onChange={e => setPaperRemark(e.target.value)}
                placeholder="可填写纸质材料编号或保留意见"
              />
            </div>
          </DialogBody>
          <DialogFooter className="justify-end gap-2">
            <Button variant="outline" onClick={() => setPaperDialogOpen(false)} disabled={isSubmittingPaper}>取消</Button>
            <Button onClick={handlePaperConfirmation} disabled={isSubmittingPaper || !paperFile || !paperSignedAt}>
              {isSubmittingPaper ? "提交中..." : "确认归档并完成考核"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={supplementDialogOpen} onOpenChange={setSupplementDialogOpen}>
        <DialogContent className="sm:max-w-[520px]">
          <DialogHeader>
            <DialogTitle>补充纸质签字材料</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4 py-4">
            <div className="rounded-lg border bg-muted/50 p-3 text-sm text-muted-foreground">
              当前考核已经完成。补充上传只会增加纸质签字凭证和审计记录，不会改变考核结果或完成状态。
            </div>
            <div className="space-y-2">
              <Label htmlFor="supplement-signed-at">签字日期（可选）</Label>
              <Input id="supplement-signed-at" type="date" value={supplementSignedAt} onChange={e => setSupplementSignedAt(e.target.value)} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="supplement-file">签字材料（PDF/JPG/PNG，最大10MB）</Label>
              <Input
                id="supplement-file"
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                onChange={e => setSupplementFile(e.target.files?.[0] || null)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="supplement-remark">备注</Label>
              <Textarea
                id="supplement-remark"
                value={supplementRemark}
                maxLength={500}
                onChange={e => setSupplementRemark(e.target.value)}
                placeholder="可填写纸质材料编号或补充说明"
              />
            </div>
          </DialogBody>
          <DialogFooter className="justify-end gap-2">
            <Button variant="outline" onClick={() => setSupplementDialogOpen(false)} disabled={isSubmittingSupplement}>取消</Button>
            <Button onClick={handleSupplementUpload} disabled={isSubmittingSupplement || !supplementFile}>
              {isSubmittingSupplement ? "提交中..." : "确认补充归档"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 员工提交异议对话框 */}
      <Dialog open={submitObjectionDialogOpen} onOpenChange={setSubmitObjectionDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>提出异议</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4 py-4">
            <div className="bg-yellow-50 dark:bg-yellow-950/50 border border-yellow-200 dark:border-yellow-800 rounded-lg p-3">
              <p className="text-sm text-yellow-800 dark:text-yellow-200">
                ⚠️ 提交异议后将无法撤回或修改，请谨慎填写。
              </p>
            </div>
            <div className="space-y-2">
              <Label htmlFor="submit-objection-reason">
                异议原因 <span className="text-red-500">*</span>
              </Label>
              <Textarea
                id="submit-objection-reason"
                value={submitObjectionForm.reason}
                onChange={(e) =>
                  setSubmitObjectionForm({
                    ...submitObjectionForm,
                    reason: e.target.value,
                  })
                }
                placeholder="请详细说明您的异议原因"
                rows={6}
              />
            </div>
          </DialogBody>
          <DialogFooter className="justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setSubmitObjectionDialogOpen(false)
                setSubmitObjectionForm({ reason: "" })
              }}
              disabled={isSubmittingObjection}
            >
              取消
            </Button>
            <Button onClick={handleSubmitObjection} disabled={isSubmittingObjection}>
              {isSubmittingObjection ? "提交中..." : "提交异议"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* HR处理异议对话框 */}
      <Dialog open={handleObjectionDialogOpen} onOpenChange={setHandleObjectionDialogOpen}>
        <DialogContent className="sm:max-w-[500px]">
          <DialogHeader>
            <DialogTitle>处理异议</DialogTitle>
          </DialogHeader>
          <DialogBody className="space-y-4 py-4">
            {selectedEvaluation && (
              <>
                {selectedEvaluation.has_objection && selectedEvaluation.objection_reason && (
                  <div className="bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 rounded-lg p-3">
                    <Label className="text-sm font-medium text-blue-900 dark:text-blue-100 mb-2 block">
                      员工异议原因：
                    </Label>
                    <p className="text-sm text-blue-800 dark:text-blue-200 whitespace-pre-wrap">
                      {selectedEvaluation.objection_reason}
                    </p>
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="handle-current-score">当前最终得分</Label>
                  <Input
                    id="handle-current-score"
                    value={selectedEvaluation.total_score}
                    readOnly
                    className="bg-muted"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="handle-adjusted-score">
                    调整后的最终得分 <span className="text-red-500">*</span>
                  </Label>
                  <Input
                    id="handle-adjusted-score"
                    type="number"
                    step="0.01"
                    min="0"
                    value={handleObjectionForm.adjustedScore}
                    onChange={(e) =>
                      setHandleObjectionForm({
                        ...handleObjectionForm,
                        adjustedScore: e.target.value,
                      })
                    }
                    placeholder="请输入调整后的最终得分"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="handle-objection-reason">
                    处理原因 <span className="text-red-500">*</span>
                  </Label>
                  <Textarea
                    id="handle-objection-reason"
                    value={handleObjectionForm.reason}
                    onChange={(e) =>
                      setHandleObjectionForm({
                        ...handleObjectionForm,
                        reason: e.target.value,
                      })
                    }
                    placeholder="请详细说明处理原因"
                    rows={4}
                  />
                </div>
              </>
            )}
          </DialogBody>
          <DialogFooter className="justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setHandleObjectionDialogOpen(false)
                setHandleObjectionForm({
                  adjustedScore: "",
                  reason: "",
                })
              }}
              disabled={isSubmittingObjection}
            >
              取消
            </Button>
            <Button onClick={handleObjectionHandle} disabled={isSubmittingObjection}>
              {isSubmittingObjection ? "处理中..." : "处理异议"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
