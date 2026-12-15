package routes

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestChangePasswordRequiresAuthentication(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	SetupRoutes(r.Group("/api"))
	response := httptest.NewRecorder()
	r.ServeHTTP(response, httptest.NewRequest(http.MethodPut, "/api/me/password", nil))
	if response.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous password change returned %d, want 401", response.Code)
	}
}

func TestSetupRoutesRegistersRBACEndpoints(t *testing.T) {
	gin.SetMode(gin.TestMode)
	r := gin.New()
	group := r.Group("/api")
	SetupRoutes(group)
	for _, path := range []string{"/api/roles", "/api/permissions", "/api/employees/:id/roles"} {
		found := false
		for _, route := range r.Routes() {
			if route.Path == path {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("route %s was not registered", path)
		}
	}
}
