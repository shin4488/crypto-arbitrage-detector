# バックエンド（Go）の開発用タスク
#
# Go はローカルに入れない前提なので、既定では Docker コンテナの中で go コマンドを動かす。
# ローカルに Go がある環境や CI では `make test GO=go` のように上書きできる。

# golangci-lint の版は .golangci-lint-version に書く。CI（golangci-lint-action の version-file）も同じファイルを読む
LINT_IMAGE    ?= golangci/golangci-lint:$(shell cat .golangci-lint-version)
MOD_CACHE     ?= crypto-arb-gomod
BUILD_CACHE   ?= crypto-arb-gobuild
LINT_CACHE    ?= crypto-arb-golangci

# コンテナ内で動かす go コマンド。Go のイメージをここで別に指定しないよう、docker-compose.yml の backend-dev
# （ダイジェストで固定したイメージ）で動かす。モジュールとビルドのキャッシュも backend-dev のボリュームを使う。
DOCKER_GO = docker compose -f ../docker-compose.yml run --rm --no-deps -T backend-dev
GO ?= $(DOCKER_GO) go

# コンテナ内で動かす golangci-lint。整形（fmt）と静的検査（run）の両方に使い、どちらの設定も .golangci.yml にまとめる。
# 検査結果のキャッシュも名前付きボリュームに残すと、2回目以降は数秒で終わる。
DOCKER_LINT = docker run --rm \
	-v "$(CURDIR)":/src -w /src \
	-v $(MOD_CACHE):/go/pkg/mod \
	-v $(BUILD_CACHE):/root/.cache/go-build \
	-v $(LINT_CACHE):/root/.cache/golangci-lint \
	$(LINT_IMAGE)
GOLANGCI_LINT ?= $(DOCKER_LINT) golangci-lint

.PHONY: help tidy fmt vet test test-race cover lint build run clean

help: ## タスク一覧を表示
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-12s %s\n", $$1, $$2}'

tidy: ## go.mod / go.sum を整理
	$(GO) mod tidy

fmt: ## コード整形（gofmt + goimports。.golangci.yml の formatters に従う）
	$(GOLANGCI_LINT) fmt ./...

vet: ## 静的検査（go vet）
	$(GO) vet ./...

test: ## テスト実行
	$(GO) test ./...

test-race: ## データ競合の検出付きテスト（cgo が必要で、CGO_ENABLED=0 の既定の Docker 実行では動かない。ローカルの Go で GO=go を付けて実行する）
	$(GO) test -race ./...

cover: ## カバレッジ計測
	$(GO) test -coverprofile=coverage.out ./... && $(GO) tool cover -func=coverage.out | tail -1

lint: ## 静的検査（golangci-lint。整形の乱れも指摘する）
	$(GOLANGCI_LINT) run ./...

build: ## バイナリをビルド（bin/server）
	$(GO) build -o bin/server ./cmd/server

run: ## 開発用にサーバーを起動（docker compose の backend-dev、ポート8080）
	cd .. && docker compose --profile dev up backend-dev

clean: ## 生成物を削除
	rm -rf bin coverage.out
