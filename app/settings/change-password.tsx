"use client"

import { useState, type FormEvent } from "react"
import axios from "axios"
import { KeyRound, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { authApi, getApiErrorMessage } from "@/lib/api"
import { useAuth } from "@/lib/auth-context"

const fields = [
  { name: "current_password", label: "当前密码", autoComplete: "current-password", hint: "忘记当前密码？请联系 HR 或管理员重置。" },
  { name: "new_password", label: "新密码", autoComplete: "new-password", hint: "至少 6 个字符，不能与当前密码相同。" },
  { name: "confirm_password", label: "确认新密码", autoComplete: "new-password" },
]

function validatePassword(current: string, next: string, confirmation: string) {
  if (!current) return "请输入当前密码"
  if (!next || /^\p{White_Space}+$/u.test(next)) return "新密码不能为空或全为空白字符"
  if (Array.from(next).length < 6) return "新密码至少需要 6 个字符"
  if (new TextEncoder().encode(next).length > 72) return "新密码不能超过 72 个字节，请缩短后重试"
  if (next === current) return "新密码不能与当前密码相同"
  if (next !== confirmation) return "两次输入的新密码不一致"
}

export function ChangePassword() {
  const { logout, user } = useAuth()
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState("")

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving) return

    const data = new FormData(event.currentTarget)
    const current = String(data.get("current_password") ?? "")
    const next = String(data.get("new_password") ?? "")
    const confirmation = String(data.get("confirm_password") ?? "")
    const validationError = validatePassword(current, next, confirmation)
    if (validationError) {
      setError(validationError)
      return
    }

    setError("")
    setSaving(true)
    try {
      await authApi.changePassword(current, next)
      toast.success("密码修改成功，请使用新密码重新登录")
      logout()
    } catch (err) {
      const status = axios.isAxiosError(err) ? err.response?.status : undefined
      if (status === 409) {
        toast.error("密码已在其他地方修改，请重新登录")
        logout()
      } else if (status === 401) {
        toast.error("登录已过期，请重新登录")
      } else if (status === 400 || status === 403) {
        setError(getApiErrorMessage(err, "请检查当前密码和新密码"))
      } else {
        setError("密码修改失败，请稍后重试")
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center">
          <KeyRound className="w-5 h-5 mr-2" />
          修改密码
        </CardTitle>
        <CardDescription>修改后，所有设备都需用新密码重新登录。</CardDescription>
      </CardHeader>
      <CardContent>
        <form method="post" className="max-w-md space-y-5" onSubmit={handleSubmit} onChange={() => setError("")}>
          <input type="hidden" name="username" autoComplete="username" value={user?.email ?? ""} readOnly />
          {fields.map(({ name, label, autoComplete, hint }) => (
            <div key={name} className="space-y-2">
              <Label htmlFor={name}>{label}</Label>
              <Input
                id={name}
                name={name}
                type="password"
                autoComplete={autoComplete}
                aria-describedby={hint ? `${name}-hint` : undefined}
                required
                disabled={saving}
              />
              {hint && <p id={`${name}-hint`} className="text-sm text-muted-foreground">{hint}</p>}
            </div>
          ))}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <Button type="submit" className="w-full sm:w-auto" disabled={saving}>
            {saving && <RefreshCw className="w-4 h-4 animate-spin" />}
            {saving ? "保存中…" : "保存新密码"}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
