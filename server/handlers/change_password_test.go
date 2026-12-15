package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"dootask-kpi-server/models"
	"github.com/gin-gonic/gin"
	"golang.org/x/crypto/bcrypt"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

const originalPassword = "test-original"

func passwordFixture(t *testing.T) (*gin.Engine, models.Employee, string) {
	t.Helper()
	t.Setenv("SYSTEM_MODE", "standalone")
	previous := models.DB
	setupPermissionDB(t)
	models.DB.Logger = logger.Discard
	sqlDB, err := models.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		models.DB = previous
		sqlDB.Close()
	})
	hash, err := bcrypt.GenerateFromPassword([]byte(originalPassword), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	user := models.Employee{Name: "员工", Email: "employee@example.test", Password: string(hash), Role: "employee", IsActive: true}
	if err := models.DB.Create(&models.Role{Code: "employee", Name: "员工"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := models.DB.Create(&user).Error; err != nil {
		t.Fatal(err)
	}
	token, err := generateToken(&user)
	if err != nil {
		t.Fatal(err)
	}
	gin.SetMode(gin.TestMode)
	r := gin.New()
	r.POST("/auth/login", Login)
	r.POST("/auth/refresh", RefreshToken)
	r.GET("/me", AuthMiddleware(), GetCurrentUser)
	r.PUT("/me/password", AuthMiddleware(), ChangePassword)
	return r, user, token
}

func passwordRequest(t *testing.T, r *gin.Engine, method, path, token string, data gin.H, want int) []byte {
	t.Helper()
	body, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	r.ServeHTTP(response, req)
	if response.Code != want {
		t.Fatalf("%s %s returned %d, want %d", method, path, response.Code, want)
	}
	if path == "/me/password" {
		var result struct{ Message, Error string }
		if json.Unmarshal(response.Body.Bytes(), &result) != nil || (want == http.StatusOK && result.Message == "") || (want != http.StatusOK && result.Error == "") {
			t.Fatal("missing password change feedback")
		}
		for _, field := range []string{"current_password", "new_password"} {
			if value, ok := data[field].(string); ok && value != "" && bytes.Contains(response.Body.Bytes(), []byte(value)) {
				t.Fatal("password echoed in response")
			}
		}
	}
	return response.Body.Bytes()
}

func trackPasswordStream(t *testing.T, userID uint) context.Context {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	id := t.Name() + "-" + strconv.Itoa(int(userID))
	sseManager.AddConnection(userID, id, &SSEConnection{
		UserID: userID, ConnectionID: id, Channel: make(chan SSEMessage), Context: ctx, CancelFunc: cancel,
	})
	t.Cleanup(func() { sseManager.RemoveConnection(id) })
	return ctx
}

func TestChangePasswordRevokesOnlyOwnSessions(t *testing.T) {
	r, user, old := passwordFixture(t)
	other := models.Employee{Name: "同事", Email: "other@example.test", Password: user.Password, IsActive: true}
	if err := models.DB.Create(&other).Error; err != nil {
		t.Fatal(err)
	}
	otherToken, err := generateToken(&other)
	if err != nil {
		t.Fatal(err)
	}
	next := strings.Repeat("密", 24) // bcrypt's 72-byte boundary
	passwordRequest(t, r, "PUT", "/me/password", old, gin.H{
		"current_password": originalPassword, "new_password": next, "user_id": other.ID,
	}, http.StatusBadRequest)
	data := gin.H{"current_password": originalPassword, "new_password": next}
	ownStream, otherStream := trackPasswordStream(t, user.ID), trackPasswordStream(t, other.ID)
	result := passwordRequest(t, r, "PUT", "/me/password", old, data, http.StatusOK)
	if ownStream.Err() == nil || otherStream.Err() != nil {
		t.Fatal("only the changed account's notification stream must be closed")
	}
	passwordRequest(t, r, "GET", "/me", old, nil, http.StatusUnauthorized)
	passwordRequest(t, r, "POST", "/auth/refresh", old, nil, http.StatusUnauthorized)
	passwordRequest(t, r, "PUT", "/me/password", old, data, http.StatusUnauthorized)
	if _, err := ValidateTokenAndGetUserID(old); err == nil {
		t.Fatal("pre-change token still accepted for notifications")
	}
	passwordRequest(t, r, "POST", "/auth/login", "", gin.H{"email": user.Email, "password": originalPassword}, http.StatusUnauthorized)
	passwordRequest(t, r, "POST", "/auth/login", "", gin.H{"email": user.Email, "password": next + "x"}, http.StatusUnauthorized)
	login := passwordRequest(t, r, "POST", "/auth/login", "", gin.H{"email": user.Email, "password": next}, http.StatusOK)
	var session LoginResponse
	if err := json.Unmarshal(login, &session); err != nil || session.Token == "" {
		t.Fatal("new password did not create a session")
	}
	passwordRequest(t, r, "GET", "/me", session.Token, nil, http.StatusOK)
	passwordRequest(t, r, "POST", "/auth/refresh", session.Token, nil, http.StatusOK)
	if id, err := ValidateTokenAndGetUserID(session.Token); err != nil || id != user.ID {
		t.Fatal("new session rejected for notifications")
	}
	passwordRequest(t, r, "GET", "/me", otherToken, nil, http.StatusOK)
	passwordRequest(t, r, "POST", "/auth/login", "", gin.H{"email": other.Email, "password": originalPassword}, http.StatusOK)

	var updated models.Employee
	if err := models.DB.First(&updated, user.ID).Error; err != nil {
		t.Fatal(err)
	}
	if updated.Role != user.Role || updated.Email != user.Email || updated.AuthVersion != user.AuthVersion+1 ||
		bcrypt.CompareHashAndPassword([]byte(updated.Password), []byte(next)) != nil {
		t.Fatal("unexpected account or credential change")
	}
	var entries []models.AuditLog
	if err := models.DB.Where("action = ? AND result = ?", "change_password", "SUCCESS").Find(&entries).Error; err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].UserID != user.ID || entries[0].Resource != "employee" || entries[0].ResourceID != strconv.Itoa(int(user.ID)) {
		t.Fatal("expected exactly one self-service audit event for the signed-in employee")
	}
	audit, err := json.Marshal(entries)
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{originalPassword, next, user.Password, updated.Password} {
		if bytes.Contains(audit, []byte(secret)) || bytes.Contains(result, []byte(secret)) || bytes.Contains(login, []byte(secret)) {
			t.Fatal("credential exposed in audit or response")
		}
	}
}

func TestChangePasswordRejectsInvalidOrForbiddenRequests(t *testing.T) {
	r, user, token := passwordFixture(t)
	for _, tc := range []struct {
		name string
		data gin.H
	}{
		{"missing current", gin.H{"new_password": "new-password"}},
		{"wrong current", gin.H{"current_password": "wrong", "new_password": "new-password"}},
		{"missing new", gin.H{"current_password": originalPassword}},
		{"too short", gin.H{"current_password": originalPassword, "new_password": "一二三四五"}},
		{"too long", gin.H{"current_password": originalPassword, "new_password": strings.Repeat("密", 24) + "x"}},
		{"blank", gin.H{"current_password": originalPassword, "new_password": "      "}},
		{"unchanged", gin.H{"current_password": originalPassword, "new_password": originalPassword}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			passwordRequest(t, r, "PUT", "/me/password", token, tc.data, http.StatusBadRequest)
		})
	}
	data := gin.H{"current_password": originalPassword, "new_password": "new-password"}
	t.Setenv("SYSTEM_MODE", "integrated")
	passwordRequest(t, r, "PUT", "/me/password", token, data, http.StatusForbidden)
	t.Setenv("SYSTEM_MODE", "standalone")
	passwordRequest(t, r, "GET", "/me", token, nil, http.StatusOK)
	passwordRequest(t, r, "POST", "/auth/login", "", gin.H{"email": user.Email, "password": originalPassword}, http.StatusOK)
	if err := models.DB.Model(&user).Update("password", "").Error; err != nil {
		t.Fatal(err)
	}
	passwordRequest(t, r, "PUT", "/me/password", token, data, http.StatusForbidden)
	if err := models.DB.Model(&user).Update("is_active", false).Error; err != nil {
		t.Fatal(err)
	}
	passwordRequest(t, r, "PUT", "/me/password", token, data, http.StatusUnauthorized)
	passwordRequest(t, r, "POST", "/auth/refresh", token, nil, http.StatusUnauthorized)
}

func TestChangePasswordRollsBackOnAuditFailure(t *testing.T) {
	r, user, token := passwordFixture(t)
	stream := trackPasswordStream(t, user.ID)
	if err := models.DB.Exec("CREATE TRIGGER fail_audit BEFORE INSERT ON audit_logs BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END").Error; err != nil {
		t.Fatal(err)
	}
	passwordRequest(t, r, "PUT", "/me/password", token, gin.H{"current_password": originalPassword, "new_password": "new-password"}, http.StatusInternalServerError)
	if stream.Err() != nil {
		t.Fatal("failed password change closed the stream")
	}
	passwordRequest(t, r, "GET", "/me", token, nil, http.StatusOK)
	passwordRequest(t, r, "POST", "/auth/login", "", gin.H{"email": user.Email, "password": originalPassword}, http.StatusOK)
}

func TestEmployeeResetRevokesSessionsButProfileEditDoesNot(t *testing.T) {
	r, user, token := passwordFixture(t)
	role := models.Role{Code: "hr_admin", Name: "人事", Permissions: []models.Permission{{Code: "employee:edit", Name: "编辑员工"}}}
	dept := models.Department{Name: "人事部"}
	if err := models.DB.Create(&role).Error; err != nil {
		t.Fatal(err)
	}
	if err := models.DB.Create(&dept).Error; err != nil {
		t.Fatal(err)
	}
	admin := models.Employee{Name: "人事", Email: "hr@example.test", Role: "hr", DepartmentID: dept.ID, IsActive: true}
	if err := models.DB.Create(&admin).Error; err != nil {
		t.Fatal(err)
	}
	if err := models.DB.Model(&user).Updates(map[string]any{"department_id": dept.ID, "manager_id": admin.ID}).Error; err != nil {
		t.Fatal(err)
	}
	adminToken, err := generateToken(&admin)
	if err != nil {
		t.Fatal(err)
	}
	r.PUT("/employees/:id", AuthMiddleware(), PermissionMiddleware("employee:edit"), UpdateEmployee)
	path := "/employees/" + strconv.Itoa(int(user.ID))
	stream := trackPasswordStream(t, user.ID)
	passwordRequest(t, r, "PUT", path, adminToken, gin.H{"position": "专员"}, http.StatusOK)
	passwordRequest(t, r, "GET", "/me", token, nil, http.StatusOK)
	if stream.Err() != nil {
		t.Fatal("profile edit closed the stream")
	}
	reset := gin.H{"password": "reset-password"}
	passwordRequest(t, r, "PUT", path, token, reset, http.StatusForbidden)
	if err := models.DB.Exec("CREATE TRIGGER fail_reset BEFORE INSERT ON audit_logs WHEN NEW.action = 'reset_password' BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END").Error; err != nil {
		t.Fatal(err)
	}
	passwordRequest(t, r, "PUT", path, adminToken, reset, http.StatusInternalServerError)
	passwordRequest(t, r, "GET", "/me", token, nil, http.StatusOK)
	if err := models.DB.Exec("DROP TRIGGER fail_reset").Error; err != nil {
		t.Fatal(err)
	}
	passwordRequest(t, r, "PUT", path, adminToken, reset, http.StatusOK)
	passwordRequest(t, r, "GET", "/me", token, nil, http.StatusUnauthorized)
	passwordRequest(t, r, "POST", "/auth/refresh", token, nil, http.StatusUnauthorized)
	passwordRequest(t, r, "POST", "/auth/login", "", gin.H{"email": user.Email, "password": reset["password"]}, http.StatusOK)
	if stream.Err() == nil {
		t.Fatal("admin reset must close the previous stream")
	}
}

func TestChangePasswordRejectsConcurrentVersionChange(t *testing.T) {
	r, user, token := passwordFixture(t)
	// Advance the stored version between verification and UPDATE, without relying on goroutine timing.
	err := models.DB.Callback().Update().Before("gorm:update").Register("test:race", func(tx *gorm.DB) {
		if tx.Statement.Table == "employees" {
			tx.AddError(tx.Session(&gorm.Session{NewDB: true}).Exec("UPDATE employees SET auth_version = auth_version + 1 WHERE id = ?", user.ID).Error)
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	passwordRequest(t, r, "PUT", "/me/password", token, gin.H{"current_password": originalPassword, "new_password": "new-password"}, http.StatusConflict)
	var count int64
	if err := models.DB.Model(&models.AuditLog{}).Where("action = ? AND result = ?", "change_password", "SUCCESS").Count(&count).Error; err != nil || count != 0 {
		t.Fatal("stale write must not record success")
	}
}
