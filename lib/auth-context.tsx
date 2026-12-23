"use client"

import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react"
import { isAxiosError } from "axios"
import { authApi, LoginRequest, RegisterRequest, type AuthUser } from "@/lib/api"
import { useDootaskContext } from "./dootask-context"

interface AuthContextType {
  user: AuthUser | null
  userId: number | null
  loading: boolean
  isAuthenticated: boolean
  login: (data: LoginRequest) => Promise<void>
  register: (data: RegisterRequest) => Promise<void>
  logout: () => void
  refreshUser: () => Promise<void>

  // 角色判断
  isHR: boolean
  isManager: boolean
  isEmployee: boolean
  hasPermission: (permission: string) => boolean
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { loading: dooTaskLoading } = useDootaskContext()
  const [user, setUser] = useState<AuthUser | null>(null)
  const [userId, setUserId] = useState<number>(0)
  const [loading, setLoading] = useState(true)
  const refreshSequence = useRef(0)

  const logout = useCallback(() => {
    refreshSequence.current++
    authApi.logout()
    setUser(null)
  }, [])

  const refreshUser = useCallback(async () => {
    const token = authApi.getToken()
    if (!token) return
    const sequence = ++refreshSequence.current
    const isCurrent = () => sequence === refreshSequence.current && token === authApi.getToken()
    try {
      const response = await authApi.getCurrentUser()
      if (!isCurrent()) return
      const currentUser = { ...response.data, permissions: response.permissions, data_scope: response.data_scope }
      setUser(currentUser)
      authApi.setAuth(token, currentUser)
    } catch (error) {
      // A transient refresh failure must not discard the session or open forms.
      if (isCurrent() && isAxiosError(error) && error.response?.status === 401) logout()
    }
  }, [logout])

  // 初始化时检查用户状态
  useEffect(() => {
    if (dooTaskLoading) {
      return
    }

    const initializeAuth = async () => {
      try {
        const token = authApi.getToken()
        const savedUser = authApi.getUser()

        if (token && savedUser) {
          setUser(savedUser)
          await refreshUser()
        }
      } catch (error) {
        console.error("初始化认证失败:", error)
        authApi.logout()
        setUser(null)
      } finally {
        setLoading(false)
      }
    }

    initializeAuth()
  }, [dooTaskLoading, refreshUser])

  useEffect(() => {
    setUserId(user?.id || 0)
  }, [user])

  const login = async (data: LoginRequest) => {
    try {
      const response = await authApi.login(data)
      const loggedInUser = { ...response.user, permissions: response.permissions, data_scope: response.data_scope }
      authApi.setAuth(response.token, loggedInUser)
      setUser(loggedInUser)
    } catch (error) {
      throw error
    }
  }

  const register = async (data: {
    name: string
    email: string
    password: string
    position: string
    department_id: number
  }) => {
    try {
      const response = await authApi.register(data)
      const registeredUser = { ...response.user, permissions: response.permissions, data_scope: response.data_scope }
      authApi.setAuth(response.token, registeredUser)
      setUser(registeredUser)
    } catch (error) {
      throw error
    }
  }

  const value: AuthContextType = {
    user,
    userId,
    loading,
    isAuthenticated: !!user,
    login,
    register,
    logout,
    refreshUser,

    // 角色判断
	isHR: !!user?.permissions?.includes("assessment:approve"),
	isManager:
	  !user?.permissions?.includes("assessment:approve") &&
	  !!user?.permissions?.includes("assessment:review") &&
	  ["DIRECT_SUBORDINATES", "DEPARTMENT", "DEPARTMENT_TREE"].includes(user?.data_scope || ""),
	isEmployee:
	  !user?.permissions?.includes("assessment:approve") &&
	  !(
		user?.permissions?.includes("assessment:review") &&
		["DIRECT_SUBORDINATES", "DEPARTMENT", "DEPARTMENT_TREE"].includes(user?.data_scope || "")
	  ),
    hasPermission: (permission: string) => !!user?.permissions?.includes(permission),
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider")
  }
  return context
}
