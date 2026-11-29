package securityheaders_test

import (
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/gorilla/websocket"

	"github.com/shin4488/crypto-arbitrage-detector/backend/internal/securityheaders"
	"github.com/shin4488/crypto-arbitrage-detector/backend/internal/webui"
)

// fixedHeaders は、応答の種類によらず同じ値で付くヘッダー（CSP は TestMiddleware_ContentSecurityPolicy で確かめる）。
var fixedHeaders = map[string]string{
	"X-Content-Type-Options":    "nosniff",
	"X-Frame-Options":           "DENY",
	"Referrer-Policy":           "strict-origin-when-cross-origin",
	"Strict-Transport-Security": "max-age=31536000",
}

func assertProtected(t *testing.T, resp *http.Response) {
	t.Helper()
	for name, want := range fixedHeaders {
		if got := resp.Header.Get(name); got != want {
			t.Errorf("%s = %q（期待 %q）", name, got, want)
		}
	}
	if resp.Header.Get("Content-Security-Policy") == "" {
		t.Error("Content-Security-Policy が無い")
	}
}

func TestMiddleware_ProtectsEveryKindOfResponse(t *testing.T) {
	t.Parallel()
	mux := http.NewServeMux()
	mux.Handle("/", webui.NewHandler(fstest.MapFS{
		"index.html":        {Data: []byte("<html>app</html>")},
		"assets/app-abc.js": {Data: []byte("console.log(1)")},
	}))
	mux.HandleFunc("/api", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	})
	mux.HandleFunc("/error", func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "失敗", http.StatusInternalServerError)
	})
	h := securityheaders.Middleware(mux, nil)

	tests := []struct {
		name, path   string
		status       int
		body         string
		cacheControl string
	}{
		{"画面の HTML", "/", http.StatusOK, "<html>app</html>", "no-cache"},
		{"静的ファイル", "/assets/app-abc.js", http.StatusOK, "console.log(1)", "public, max-age=31536000, immutable"},
		{"無いファイル", "/missing.txt", http.StatusNotFound, "404 page not found\n", ""},
		{"API", "/api", http.StatusOK, `{"status":"ok"}`, "no-store"},
		{"ハンドラが返すエラー", "/error", http.StatusInternalServerError, "失敗\n", ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Parallel()
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, tt.path, nil))
			resp := rec.Result()
			assertProtected(t, resp)

			// ヘッダーを足すだけで、もとの応答（状態・本文・キャッシュの指定）は変えない
			body, _ := io.ReadAll(resp.Body)
			if resp.StatusCode != tt.status || string(body) != tt.body {
				t.Errorf("status=%d body=%q", resp.StatusCode, body)
			}
			if got := resp.Header.Get("Cache-Control"); got != tt.cacheControl {
				t.Errorf("Cache-Control = %q（期待 %q）", got, tt.cacheControl)
			}
		})
	}
}

func TestMiddleware_KeepsWebSocketUpgrade(t *testing.T) {
	t.Parallel()
	upgrader := websocket.Upgrader{}
	srv := httptest.NewServer(securityheaders.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := upgrader.Upgrade(w, r, nil)
		if err != nil {
			return
		}
		defer conn.Close()
		_ = conn.WriteMessage(websocket.TextMessage, []byte("hello"))
	}), nil))
	t.Cleanup(srv.Close)

	conn, resp, err := websocket.DefaultDialer.Dial("ws"+strings.TrimPrefix(srv.URL, "http"), nil)
	if err != nil {
		t.Fatalf("WebSocket に接続できない: %v", err)
	}
	defer conn.Close()
	if resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("status=%d", resp.StatusCode)
	}
	if _, data, err := conn.ReadMessage(); err != nil || string(data) != "hello" {
		t.Fatalf("接続後にメッセージが届くはず: data=%q err=%v", data, err)
	}

	// WebSocket ではない要求を同じ URL に送ると、アップグレードを断る応答が返る。
	// この応答にもヘッダーが付く
	plain, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer plain.Body.Close()
	if plain.StatusCode != http.StatusBadRequest {
		t.Fatalf("status=%d", plain.StatusCode)
	}
	assertProtected(t, plain)
}

// directives は CSP の値を、ディレクティブ名から許可する読み込み元の並びへの対応に分ける。
func directives(t *testing.T, policy string) map[string][]string {
	t.Helper()
	got := make(map[string][]string)
	for part := range strings.SplitSeq(policy, ";") {
		fields := strings.Fields(part)
		if len(fields) == 0 {
			t.Fatalf("空のディレクティブがある: %q", policy)
		}
		if _, dup := got[fields[0]]; dup {
			t.Fatalf("%s が重複している: %q", fields[0], policy)
		}
		got[fields[0]] = fields[1:]
	}
	return got
}

func TestMiddleware_ContentSecurityPolicy(t *testing.T) {
	t.Parallel()
	const inlineScript = "'sha256-qznLcsROx4GACP2dm0UCKCzCG+HiZ1guq6ZZDob/Tng='"
	h := securityheaders.Middleware(http.NotFoundHandler(), []string{inlineScript})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))

	// 画面が読み込むのは、同じオリジンのスクリプト・スタイル・画像・WebSocket と、HTML に直接書いたスクリプト、Google Analytics のタグだけ。
	// ここに無い種類の読み込み（フレーム・フォント・プラグインなど）は default-src で断る。
	want := map[string][]string{
		"default-src":     {"'none'"},
		"script-src":      {"'self'", inlineScript, "https://www.googletagmanager.com"},
		"style-src":       {"'self'"},
		"img-src":         {"'self'", "https://www.googletagmanager.com", "https://*.google-analytics.com"},
		"connect-src":     {"'self'", "https://www.googletagmanager.com", "https://*.google-analytics.com", "https://*.google.com"},
		"frame-ancestors": {"'none'"},
		"base-uri":        {"'self'"},
		"object-src":      {"'none'"},
		"form-action":     {"'self'"},
	}
	got := directives(t, rec.Result().Header.Get("Content-Security-Policy"))
	if !maps.EqualFunc(got, want, slices.Equal[[]string]) {
		t.Errorf("Content-Security-Policy のディレクティブ:\n got: %v\nwant: %v", got, want)
	}
}

func TestMiddleware_ContentSecurityPolicyWithoutInlineScript(t *testing.T) {
	t.Parallel()
	h := securityheaders.Middleware(http.NotFoundHandler(), nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/", nil))

	got := directives(t, rec.Result().Header.Get("Content-Security-Policy"))
	if want := []string{"'self'", "https://www.googletagmanager.com"}; !slices.Equal(got["script-src"], want) {
		t.Errorf("script-src = %v（期待 %v）", got["script-src"], want)
	}
}
