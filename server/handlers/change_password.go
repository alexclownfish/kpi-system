package handlers

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"dootask-kpi-server/models"

	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

var errPasswordChanged = errors.New("密码已在其他地方修改，请重新登录")

const maxPasswordBytes = 72

func matchesPassword(hash, password string) bool {
	return len(password) <= maxPasswordBytes && bcrypt.CompareHashAndPassword([]byte(hash), []byte(password)) == nil
}

// 密码写入只记录业务审计，避免 SQL 日志输出 bcrypt 摘要。
func passwordDB() *gorm.DB {
	return models.DB.Session(&gorm.Session{Logger: logger.Discard})
}

func recordPasswordAudit(tx *gorm.DB, c *gin.Context, action string, targetID uint) error {
	return tx.Create(&models.AuditLog{
		UserID: actorID(c), Action: action, Resource: "employee",
		ResourceID: strconv.FormatUint(uint64(targetID), 10), IPAddress: c.ClientIP(), Result: "SUCCESS",
	}).Error
}

// ChangePassword 仅允许已登录的本地账号修改自己的密码。
func ChangePassword(c *gin.Context) {
	userID := actorID(c)
	if userID == 0 {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "请先登录"})
		return
	}
	if getSystemMode() == "integrated" {
		c.JSON(http.StatusForbidden, gin.H{"error": "请在 DooTask 中修改密码"})
		return
	}

	var req struct {
		Current string `json:"current_password"`
		New     string `json:"new_password"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(c.Writer, c.Request.Body, 4096))
	decoder.DisallowUnknownFields()
	if c.Request.URL.RawQuery != "" || decoder.Decode(&req) != nil || decoder.Decode(&struct{}{}) != io.EOF ||
		req.Current == "" || req.New == "" {
		c.JSON(http.StatusBadRequest, gin.H{"error": "请仅填写当前密码和新密码"})
		return
	}
	if strings.TrimSpace(req.New) == "" || utf8.RuneCountInString(req.New) < 6 || len(req.New) > maxPasswordBytes {
		c.JSON(http.StatusBadRequest, gin.H{"error": "新密码至少 6 个字符，最多 72 个 UTF-8 字节，且不能全为空白"})
		return
	}

	var user models.Employee
	err := models.DB.Select("password", "auth_version").Where("id = ? AND is_active = ?", userID, true).Take(&user).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "账号不可用，请重新登录"})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "无法读取账号信息"})
		return
	}
	if user.AuthVersion != c.GetUint("auth_version") {
		c.JSON(http.StatusConflict, gin.H{"error": errPasswordChanged.Error()})
		return
	}
	if user.Password == "" {
		c.JSON(http.StatusForbidden, gin.H{"error": "账号未设置本地密码，请联系管理员"})
		return
	}
	if !matchesPassword(user.Password, req.Current) {
		c.JSON(http.StatusBadRequest, gin.H{"error": "当前密码不正确"})
		return
	}
	if req.Current == req.New {
		c.JSON(http.StatusBadRequest, gin.H{"error": "新密码不能与当前密码相同"})
		return
	}
	hash, err := bcrypt.GenerateFromPassword([]byte(req.New), bcrypt.DefaultCost)
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "密码加密失败"})
		return
	}

	// 在事务外完成 bcrypt 计算，写入时再次检查状态，避免覆盖并发改密或管理员重置。
	err = passwordDB().Transaction(func(tx *gorm.DB) error {
		result := tx.Model(&models.Employee{}).
			Where("id = ? AND is_active = ? AND auth_version = ?", userID, true, user.AuthVersion).
			Updates(map[string]any{"password": string(hash), "auth_version": user.AuthVersion + 1})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return errPasswordChanged
		}
		return recordPasswordAudit(tx, c, "change_password", userID)
	})
	if errors.Is(err, errPasswordChanged) {
		c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
		return
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "密码修改失败，请稍后重试"})
		return
	}
	sseManager.DisconnectUser(userID)
	c.JSON(http.StatusOK, gin.H{"message": "密码修改成功，请使用新密码重新登录"})
}
