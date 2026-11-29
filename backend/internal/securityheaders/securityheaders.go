// Package securityheaders は、すべての HTTP 応答にブラウザ向けの保護ヘッダーを付ける。
package securityheaders

import (
	"net/http"
	"strings"
)

// Middleware は next の応答に保護ヘッダーを付けて返すハンドラを返す。
// inlineScriptHashes は、画面の HTML に直接書いたスクリプトを CSP で許可するためのハッシュ（'sha256-…' の形）。
//
// 応答を包まず、ヘッダーを先に設定して next を呼ぶだけにする。
// http.ResponseWriter を包むと、WebSocket のアップグレードに必要な http.Hijacker が next から見えなくなるため。
func Middleware(next http.Handler, inlineScriptHashes []string) http.Handler {
	csp := contentSecurityPolicy(inlineScriptHashes)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		// TLS は手前のプロキシが終端するため、この要求が HTTPS で届いたかをサーバーは確実には判断できない。
		// ブラウザは HTTP の応答に付いたこのヘッダーを無視するので、HTTP で動かすローカルの開発には影響しない。
		// includeSubDomains と preload は付けない。
		// 公開先が、管理していない親ドメインのサブドメインのため。
		h.Set("Strict-Transport-Security", "max-age=31536000")
		next.ServeHTTP(w, r)
	})
}

// googleTagManager は Google Analytics のタグの配信元。画面は本番でだけこのタグを読み込む。
const googleTagManager = "https://www.googletagmanager.com"

// contentSecurityPolicy は、画面が読み込むものだけを許可する CSP を組み立てる。
// 読み込み先を増やすとき（外部のスクリプト・画像・フォント・接続先など）は、ここにも足す。
// 'unsafe-inline' は使わない。
// ビルドした画面に style 要素・style 属性は無く、HTML に直接書いたスクリプトはハッシュで許可する。
func contentSecurityPolicy(inlineScriptHashes []string) string {
	scriptSrc := append([]string{"script-src", "'self'"}, inlineScriptHashes...)
	scriptSrc = append(scriptSrc, googleTagManager)
	directives := [][]string{
		{"default-src", "'none'"},
		scriptSrc,
		{"style-src", "'self'"},
		// Google 以下は、Google Analytics のタグが計測結果を送る先（Google が広告機能なしの構成に案内している範囲）
		{"img-src", "'self'", googleTagManager, "https://*.google-analytics.com"},
		// 'self' は同じオリジンの WebSocket（/ws）も含む
		{"connect-src", "'self'", googleTagManager, "https://*.google-analytics.com", "https://*.google.com"},
		{"frame-ancestors", "'none'"},
		{"base-uri", "'self'"},
		{"object-src", "'none'"},
		{"form-action", "'self'"},
	}
	parts := make([]string, 0, len(directives))
	for _, d := range directives {
		parts = append(parts, strings.Join(d, " "))
	}
	return strings.Join(parts, "; ")
}
