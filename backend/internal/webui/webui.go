// Package webui はビルド済みフロントエンド（frontend/dist）をバイナリに埋め込んで配信する。
//
// バイナリ1つ・コンテナ1つで完結させ、実行環境に nginx や Node.js を置かずに済ませるため。
// 埋め込むのは、Docker イメージのビルド時に frontend のビルド結果を dist/ へコピーしたもの。
package webui

import (
	"crypto/sha256"
	"embed"
	"encoding/base64"
	"errors"
	"io/fs"
	"net/http"
	"regexp"
	"strings"
)

// dist はビルド済みフロントエンド。all: 接頭辞でドットファイル（.gitkeep）も含めることで、
// フロントエンド未ビルドでもコンパイルが通る（空ディレクトリは embed できないため）。
//
//go:embed all:dist
var dist embed.FS

// Handler は埋め込んだフロントエンドを配信するハンドラを返す。
func Handler() http.Handler {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err) // 埋め込みディレクトリ名は固定なので起こり得ない
	}
	return NewHandler(sub)
}

// NewHandler は任意の fs.FS から静的ファイルを配信するハンドラを返す（テスト用に公開）。
// index.html が無い（dist/ にビルド結果をコピーしていない）場合は、画面を開く手順を 503 で案内する。
func NewHandler(fsys fs.FS) http.Handler {
	if _, err := fs.Stat(fsys, "index.html"); errors.Is(err, fs.ErrNotExist) {
		return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte("フロントエンドのビルド結果が埋め込まれていません。開発時は `make dev` で起動し、http://localhost:3000 を開いてください。本番相当の画面は `docker compose up --build` で起動します。\n"))
		})
	}
	files := http.FileServerFS(fsys)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Vite はアセットにハッシュ付きファイル名を付けるため、長期キャッシュしても古い内容が残らない。
		// index.html はハッシュを持たないので毎回検証させる。
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		files.ServeHTTP(w, r)
	})
}

// InlineScriptHashes は、埋め込んだ index.html に直接書かれたスクリプトを CSP で許可するためのハッシュを返す。
func InlineScriptHashes() []string {
	sub, err := fs.Sub(dist, "dist")
	if err != nil {
		panic(err) // 埋め込みディレクトリ名は固定なので起こり得ない
	}
	return InlineScriptHashesIn(sub)
}

var (
	// commentOrScript は HTML のコメントか script 要素に一致する。
	// script 要素のときだけ、開始タグの属性と本文を取り出す。
	// コメントも一致させるのは、コメントの中に書かれた <script> を要素として数えないため。
	commentOrScript = regexp.MustCompile(`(?is)<!--.*?-->|<script\b([^>]*)>(.*?)</script\s*>`)
	srcAttribute    = regexp.MustCompile(`(?i)(?:^|\s)src\s*=`)
)

// InlineScriptHashesIn は、fsys の index.html に直接書かれたスクリプト（src を持たない script 要素）ごとに CSP の script-src に書ける 'sha256-…' を返す（テスト用に公開）。
// index.html が無ければ空を返す。
//
// ハッシュを起動時に求めるのは、スクリプトの文面を変えたときに CSP の側を直し忘れて実行が止まることを防ぐため。
// 対象は自分でビルドした HTML なので、HTML の構文解析はせず、コメントと script 要素だけを見分ける。
func InlineScriptHashesIn(fsys fs.FS) []string {
	html, err := fs.ReadFile(fsys, "index.html")
	if err != nil {
		return nil
	}
	var hashes []string
	for _, m := range commentOrScript.FindAllSubmatch(html, -1) {
		attrs, body := m[1], m[2]
		if len(body) == 0 || srcAttribute.Match(attrs) {
			continue
		}
		sum := sha256.Sum256(body)
		hashes = append(hashes, "'sha256-"+base64.StdEncoding.EncodeToString(sum[:])+"'")
	}
	return hashes
}
