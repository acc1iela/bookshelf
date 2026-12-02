#!/usr/bin/env bash
# PreToolUse hook: 理解度テスト（/pr-quiz）に合格していない HEAD では `gh pr create` を止める。
# 合格記録は .quiz/passed-<HEAD の SHA>。コミットを追加すると SHA が変わるので、記録は無効になる。
# .quiz/ は .gitignore に入れてある。記録をコミットすると HEAD の SHA が変わり、その記録自体が無効になるため。
#
# 終了コードの意味（Claude Code の PreToolUse hook の仕様）:
#   0       … 許可。ツールはそのまま実行される
#   2       … ブロック。ツールは実行されず、stderr の内容が Claude に渡される
#   それ以外 … 「hook 自体のエラー」扱い。ツールは実行されてしまう（ブロックしない）
# 止めたいときは、必ず `exit 2` を使うこと。`exit 1` では止まらない。
#
# 注意: `set -e` で途中のコマンド（jq など）が失敗すると、終了コードは 2 以外になる。
# その場合、PR 作成はブロックされずに通ってしまう。
set -euo pipefail

input=$(cat)
cmd=$(jq -r '.tool_input.command // ""' <<<"$input")

# `gh pr create` を含まないコマンドは素通しする。
# hook は Bash ツールの実行前に、コマンド文字列「全体」に対して1回だけ動く。
# - `git push && gh pr create` のような連結コマンドは、全体が止まる（push も実行されない）。
# - コマンドの意味ではなく文字列でマッチするので、この文字列を含む echo や heredoc も止まる（誤検知）。
if ! grep -Eq '(^|[^[:alnum:]_-])gh[[:space:]]+pr[[:space:]]+create' <<<"$cmd"; then
  exit 0
fi

root="${CLAUDE_PROJECT_DIR:-$(jq -r '.cwd // "."' <<<"$input")}"

if ! sha=$(git -C "$root" rev-parse HEAD 2>/dev/null); then
  echo "pr-quiz: HEAD の SHA を取得できなかったので、PR 作成を止めました。" >&2
  exit 2
fi

# apps/ と packages/（プロダクトのコード）に変更がない PR は、テストを免除する。
# このテストの目的は API / DB の理解を確かめることで、ツール・docs・CI だけの変更は対象外。
# main が見つからないなど diff 自体が失敗したときは「変更あり」と同じ扱いになり、テストを要求する（安全側）。
if git -C "$root" diff --quiet main...HEAD -- apps/ packages/ 2>/dev/null; then
  exit 0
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
