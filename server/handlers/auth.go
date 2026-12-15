package handlers

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/golang-jwt/jwt/v5"
	"golang.org/x/crypto/bcrypt"

	"dootask-kpi-server/models"
	"dootask-kpi-server/utils"
)

const developmentJWTSecret = "development-only-change-me"

// 默认值仅供单元测试和显式的非生产开发环境使用。生产进程会在启动时调用
// InitAuthConfig，并拒绝空值、默认值或长度不足的密钥。
var jwtSecret = []byte(developmentJWTSecret)

// InitAuthConfig 初始化认证配置。必须在启动 HTTP 服务前调用。
func InitAuthConfig() error {
	secret := strings.TrimSpace(os.Getenv("JWT_SECRET"))
	production := strings.EqualFold(strings.TrimSpace(os.Getenv("APP_ENV")), "production")

	if secret == "" {
		if production {
			return errors.New("生产环境必须设置 JWT_SECRET")
		}
		secret = developmentJWTSecret
	}
	if production && (secret == developmentJWTSecret || secret == "please-change-this-secret-in-production" || secret == "your-secret-key-change-in-production" || secret == "replace-with-a-random-secret-of-at-least-32-characters") {
		return errors.New("生产环境 JWT_SECRET 不能使用默认值")
	}
	if production && len(secret) < 32 {
		return fmt.Errorf("生产环境 JWT_SECRET 长度至少为 32 个字符，当前为 %d", len(secret))
	}

	jwtSecret = []byte(secret)
	return nil
}

func jwtKey(token *jwt.Token) (interface{}, error) {
	if token.Method != jwt.SigningMethodHS256 {
		return nil, fmt.Errorf("不支持的 JWT 签名算法: %s", token.Method.Alg())
	}
	return jwtSecret, nil
}

// JWT Claims结构
type Claims struct {
	UserID      uint   `json:"user_id"`
	Email       string `json:"email"`
	Role        string `json:"role"`
	AuthVersion uint   `json:"auth_version,omitempty"`
	jwt.RegisteredClaims
}

// 登录请求结构
type LoginRequest struct {
	Email    string `json:"email" binding:"required,email"`
	Password string `json:"password" binding:"required"`
}

// 用户登录（DooTaskToken）请求结构
type LoginByDooTaskTokenRequest struct {
	Email string `json:"email" binding:"required,email"`
	Token string `json:"token" binding:"required"`
}

// 注册请求结构
type RegisterRequest struct {
	Name         string `json:"name" binding:"required"`
	Email        string `json:"email" binding:"required,email"`
	Password     string `json:"password" binding:"required,min=6"`
	Position     string `json:"position"`
	DepartmentID uint   `json:"department_id" binding:"required"`
}

// 登录响应结构
type LoginResponse struct {
	Token       string           `json:"token"`
	User        *models.Employee `json:"user"`
	Permissions []string         `json:"permissions,omitempty"`
	DataScope   string           `json:"data_scope,omitempty"`
}

// 生成JWT token
func generateToken(user *models.Employee) (string, error) {
	expirationTime := time.Now().Add(24 * time.Hour) // 24小时过期
	claims := &Claims{
		UserID:      user.ID,
		Email:       user.Email,
		Role:        user.Role,
		AuthVersion: user.AuthVersion,
		RegisteredClaims: jwt.RegisteredClaims{
			ExpiresAt: jwt.NewNumericDate(expirationTime),
			IssuedAt:  jwt.NewNumericDate(time.Now()),
			Issuer:    "dootask-kpi",
		},
	}

	token := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	return token.SignedString(jwtSecret)
}

// 普通请求、令牌刷新及通知流都必须校验同一份账号状态。
func userForToken(tokenString string) (*models.Employee, error) {
	claims := &Claims{}
	token, err := jwt.ParseWithClaims(tokenString, claims, jwtKey)
	if err != nil || token == nil || !token.Valid || claims.UserID == 0 {
		return nil, errors.New("无效的token")
	}

	var user models.Employee
	if err := models.DB.Omit("Password").First(&user, claims.UserID).Error; err != nil {
		return nil, errors.New("用户不存在")
	}
	if !user.IsActive {
		return nil, errors.New("账户已被禁用")
	}
	if user.AuthVersion != claims.AuthVersion {
		return nil, errors.New("登录已过期，请重新登录")
	}
	return &user, nil
}

func authenticateRequest(c *gin.Context) *models.Employee {
	header := c.GetHeader("Authorization")
	if header == "" {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": "缺少认证token"})
		return nil
	}
	user, err := userForToken(strings.TrimPrefix(header, "Bearer "))
	if err != nil {
		c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"error": err.Error()})
		return nil
	}
	return user
}

// Register 用户注册
func Register(c *gin.Context) {
	var req RegisterRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// 检查是否允许注册
	var allowRegistrationSetting models.SystemSetting
	if err := models.DB.Where("key = ?", "allow_registration").First(&allowRegistrationSetting).Error; err == nil {
		if allowRegistrationSetting.Value != "true" {
			c.JSON(http.StatusForbidden, gin.H{"error": "系统当前未开放注册"})
			return
		}
	}

	// 检查邮箱是否已存在
	var existingUser models.Employee
	if err := models.DB.Where("email = ?", req.Email).First(&existingUser).Error; err == nil {
		c.JSON(http.StatusConflict, gin.H{"error": "邮箱已被注册"})
		return
	}

	// 检查部门是否存在
	var department models.Department
	if err := models.DB.First(&department, req.DepartmentID).Error; err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "部门不存在"})
		return
	}

	// 查找上级
	var manager models.Employee
	if err := models.DB.Where("department_id = ? AND role in ?", req.DepartmentID, []string{"manager", "hr"}).First(&manager).Error; err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "部门不存在上级"})
		return
	}

	// 密码哈希
	hashedPassword, err := bcrypt.GenerateFromPassword([]byte(req.Password), bcrypt.DefaultCost)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "密码加密失败"})
		return
	}

	// 创建用户
	user := models.Employee{
		Name:         req.Name,
		Email:        req.Email,
		Password:     string(hashedPassword),
		Position:     req.Position,
		DepartmentID: req.DepartmentID,
		ManagerID:    &manager.ID,
		Role:         "employee", // 默认角色为员工
		IsActive:     true,
	}

	if err := models.DB.Create(&user).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "用户创建失败"})
		return
	}
	if err := AssignDefaultRole(user.ID, user.Role); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "用户角色初始化失败"})
		return
	}

	// 预加载关联数据
	if err := models.DB.Preload("Department").First(&user, user.ID).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "用户数据加载失败"})
		return
	}

	// 生成token
	token, err := generateToken(&user)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Token生成失败"})
		return
	}

	c.JSON(http.StatusCreated, LoginResponse{Token: token, User: &user, Permissions: UserPermissions(user.ID), DataScope: DataScopeForUser(user.ID)})
}

// Login 用户登录
func Login(c *gin.Context) {
	var req LoginRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// 查找用户
	var user models.Employee
	if err := models.DB.Preload("Department").Where("email = ?", req.Email).First(&user).Error; err != nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "邮箱或密码错误"})
		return
	}

	// 检查用户是否激活
	if !user.IsActive {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "账户已被禁用"})
		return
	}

	// 验证密码
	if !matchesPassword(user.Password, req.Password) {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "邮箱或密码错误"})
		return
	}

	// 生成token
	token, err := generateToken(&user)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Token生成失败"})
		return
	}

	c.JSON(http.StatusOK, LoginResponse{Token: token, User: &user, Permissions: UserPermissions(user.ID), DataScope: DataScopeForUser(user.ID)})
}

// LoginByDooTaskToken 用户登录（DooTaskToken）
// 1、如果用户不存在，则创建用户
//   - 创建用户时，如果部门不存在，则创建部门
//   - 如果是管理员，则设置为HR
//   - 如果是员工，且是部门负责人，则设置为经理
//
// 2、如果用户存在，则更新用户信息
//   - 只更新用户名、职位
func LoginByDooTaskToken(c *gin.Context) {
	var req LoginByDooTaskTokenRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// 连接 DooTask
	dooTaskClient := utils.NewDooTaskClient(req.Token)
	dooTaskUser, err := dooTaskClient.Client.GetUserInfo()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "验证身份失败"})
		return
	}

	// 查找用户
	var user models.Employee
	if err := models.DB.Preload("Department").Where("email = ?", req.Email).First(&user).Error; err != nil {
		// 如果用户不存在
		user = models.Employee{
			Name:          dooTaskUser.Nickname,
			Email:         req.Email,
			DooTaskUserID: &dooTaskUser.UserID,
			Position:      dooTaskUser.Profession,
		}
		if slices.Contains(dooTaskUser.Identity, "admin") {
			user.Role = "hr"
		} else {
			user.Role = "employee"
		}

		// 检测部门
		if departments, err := dooTaskClient.Client.GetUserDepartments(); err == nil {
			if len(departments) > 0 {
				var existingDepartment models.Department
				if err := models.DB.Where("name = ?", departments[0].Name).First(&existingDepartment).Error; err != nil {
					existingDepartment = models.Department{
						Name: departments[0].Name,
					}
					if err := models.DB.Create(&existingDepartment).Error; err != nil {
						c.JSON(http.StatusInternalServerError, gin.H{"error": "部门创建失败"})
						return
					}
				}

				// 设置部门ID
				user.DepartmentID = existingDepartment.ID

				// 如果用户是员工，且是部门负责人，则设置为经理
				if user.Role == "employee" && departments[0].OwnerUserID == dooTaskUser.UserID {
					user.Role = "manager"
				}
			}
		}

		// 创建用户
		if err := models.DB.Create(&user).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "用户创建失败"})
			return
		}
		if err := AssignDefaultRole(user.ID, user.Role); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "用户角色初始化失败"})
			return
		}
	} else {
		// 更新用户信息
		user.Name = dooTaskUser.Nickname
		user.DooTaskUserID = &dooTaskUser.UserID
		user.Position = dooTaskUser.Profession
		// 只同步个人资料，避免覆盖同时更新的登录凭据。
		if err := models.DB.Model(&user).Select("Name", "DooTaskUserID", "Position").Updates(&user).Error; err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "用户资料同步失败"})
			return
		}
	}

	// 检查用户是否激活
	if !user.IsActive {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "账户已被禁用"})
		return
	}

	// 生成token
	token, err := generateToken(&user)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Token生成失败"})
		return
	}

	c.JSON(http.StatusOK, LoginResponse{Token: token, User: &user, Permissions: UserPermissions(user.ID), DataScope: DataScopeForUser(user.ID)})
}

// GetCurrentUser 获取当前用户信息
func GetCurrentUser(c *gin.Context) {
	// 从中间件获取用户ID
	userID, exists := c.Get("user_id")
	if !exists {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "用户未登录"})
		return
	}

	var user models.Employee
	if err := models.DB.Preload("Department").First(&user, userID).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "用户不存在"})
		return
	}

	c.JSON(http.StatusOK, gin.H{"data": user, "permissions": UserPermissions(user.ID), "data_scope": DataScopeForUser(user.ID)})
}

// RefreshToken 刷新token
func RefreshToken(c *gin.Context) {
	user := authenticateRequest(c)
	if user == nil {
		return
	}

	newToken, err := generateToken(user)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Token生成失败"})
		return
	}

	c.JSON(http.StatusOK, gin.H{
		"token": newToken,
	})
}

// AuthMiddleware JWT认证中间件
func AuthMiddleware() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.GetBool("is_authenticated") {
			return
		}
		user := authenticateRequest(c)
		if user == nil {
			return
		}
		// Backfill the RBAC join row for users created before the MVP migration.
		if err := AssignDefaultRole(user.ID, user.Role); err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "用户角色初始化失败"})
			c.Abort()
			return
		}

		// 将用户信息存储在context中
		c.Set("is_authenticated", true)
		c.Set("user_id", user.ID)
		c.Set("auth_version", user.AuthVersion)
		c.Set("user_email", user.Email)
		c.Set("user_role", user.Role)
		c.Set("user_name", user.Name)
		c.Next()
	}
}
