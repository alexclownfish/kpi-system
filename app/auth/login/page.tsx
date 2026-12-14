"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { ArrowRight, Eye, EyeOff, LockKeyhole, Mail } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useAuth } from "@/lib/auth-context"
import { useAppContext } from "@/lib/app-context"
import { toast } from "sonner"
import Loading from "@/components/loading"
import { useDootaskContext } from "@/lib/dootask-context"
import { useRouter } from "next/navigation"
import styles from "./login.module.css"

export default function LoginPage() {
  const router = useRouter()
  const { login } = useAuth()
  const { Alert } = useAppContext()
  const { loading: dooTaskLoading, dooTaskUser } = useDootaskContext()
  const [loading, setLoading] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [formData, setFormData] = useState({
    email: "",
    password: "",
  })

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)

    try {
      await login({
        email: formData.email,
        password: formData.password,
      })
      toast.success("登录成功")
    } catch (error: unknown) {
      let errorMessage = "登录失败，请重试"

      if (error && typeof error === "object" && "response" in error) {
        const response = (error as { response?: { data?: { error?: string } } }).response
        if (response?.data?.error) {
          errorMessage = response.data.error
        }
      }

      await Alert("登录失败", errorMessage)
    } finally {
      setLoading(false)
    }
  }

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target
    setFormData(prev => ({ ...prev, [name]: value }))
  }

  useEffect(() => {
    if (dooTaskUser) {
      router.push("/evaluations")
    }
  }, [dooTaskUser, router])

  if (dooTaskLoading) {
    return <Loading />
  }

  return (
    <main className={styles.page}>
      <header className={styles.brand}>
        <span className={styles.mark} aria-hidden="true" />
        绩效管理系统
      </header>

      <div className={styles.landscape} aria-hidden="true" />

      <section className={styles.login} aria-labelledby="login-title">
        <h1 id="login-title" className="text-3xl leading-tight font-semibold sm:text-[34px]">登录账户</h1>
        <p className="mt-2.5 text-[15px] text-slate-500 dark:text-slate-400">欢迎回来，请使用邮箱和密码登录</p>

        <form onSubmit={handleSubmit} className="mt-8 flex flex-col gap-6">
          <div className="grid gap-2.5">
            <Label htmlFor="email">邮箱</Label>
            <div className={styles.field}>
              <Mail aria-hidden="true" />
              <Input
                id="email"
                name="email"
                type="email"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                placeholder="请输入邮箱"
                value={formData.email}
                onChange={handleChange}
                className={styles.input}
                required
              />
            </div>
          </div>
          <div className="grid gap-2.5">
            <Label htmlFor="password">密码</Label>
            <div className={styles.field}>
              <LockKeyhole aria-hidden="true" />
              <Input
                id="password"
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete="current-password"
                placeholder="请输入密码"
                value={formData.password}
                onChange={handleChange}
                className={`${styles.input} pr-12`}
                required
              />
              <button
                type="button"
                aria-label={showPassword ? "隐藏密码" : "显示密码"}
                onClick={() => setShowPassword(visible => !visible)}
                className="absolute inset-y-0 right-0 grid w-12 cursor-pointer place-items-center rounded-lg hover:text-blue-700 focus-visible:outline-2 focus-visible:-outline-offset-4 focus-visible:outline-blue-500 dark:hover:text-blue-300"
              >
                {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
              </button>
            </div>
          </div>

          <Button
            type="submit"
            className="mt-1 h-12.5 w-full cursor-pointer gap-2.5 rounded-[10px] bg-[#215ce5] text-[15px] font-semibold text-white shadow-sm hover:bg-blue-700 focus-visible:ring-blue-500/50"
            disabled={loading}
          >
            {loading ? "登录中..." : "登录"}
            {!loading && <ArrowRight className="size-4.5" aria-hidden="true" />}
          </Button>
        </form>

        <p className="mt-7 text-center text-sm text-slate-500 dark:text-slate-400">
          还没有账户？{" "}
          <Link href="/auth/register" className="rounded-sm font-medium text-blue-700 underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-500 dark:text-blue-300">
            立即注册
          </Link>
        </p>
      </section>
    </main>
  )
}
