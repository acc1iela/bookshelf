#!/usr/bin/env bash
# PreToolUse hook: 理解度テスト（/pr-quiz）に合格していない HEAD では `gh pr create` を止める。
# 合格記録は .quiz/passed-<HEAD の SHA>。コミットを追加すると SHA が変わるので、記録は無効になる。
set -euo pipefail

input=$(cat)
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")

# `gh pr create` を含まないコマンドは素通しする
if ! grep -Eq '(^|[^[:alnum:]_-])gh[[:space:]]+pr[[:space:]]+create' <<<"$cmd"; then
  exit 0
fi

root="${CLAUDE_PROJECT_DIR:-$(jq -r '.cwd // "."' <<<"$input")}"

if ! sha=$(git -C "$root" rev-parse HEAD 2>/dev/null); then
  echo "pr-quiz: HEAD の SHA を取得できなかったので、PR 作成を止めました。" >&2
  exit 2
fi

if [[ -f "$root/.quiz/passed-$sha" ]]; then
  exit 0
fi

cat >&2 <<EOF
pr-quiz: HEAD ($sha) はまだ理解度テストに合格していません。PR 作成を止めました。
先に /pr-quiz を実行してください。合格すると .quiz/passed-$sha が作られ、PR を作成できるようになります。
（合格した後にコミットを追加した場合も、もう一度テストが必要です）
EOF
exit 2
