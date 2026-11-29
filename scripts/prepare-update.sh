#!/usr/bin/env bash
# Run from the production checkout with bash; never deploys or runs migrations.
set -euo pipefail
umask 077

mode="${1:---check}"
case "$mode" in --check|--prepare) ;; *) echo "Usage: bash scripts/prepare-update.sh [--check|--prepare]" >&2; exit 2;; esac
live="$(git rev-parse --show-toplevel)"
cd "$live"
if [[ "$(git branch --show-current)" != tucker-production ]]; then
    echo "Run from the tucker-production checkout." >&2
    exit 2
fi

git fetch origin
git fetch upstream
base="$(git rev-parse refs/remotes/origin/tucker-production)"
upstream="$(git rev-parse refs/remotes/upstream/main)"
echo "Production: $base"
echo "Upstream:   $upstream"

if git merge-base --is-ancestor "$upstream" "$base"; then
    echo "No upstream commits to integrate."
    exit 0
fi

git --no-pager log --oneline "$base..$upstream"
echo "=== Incoming file changes ==="
git --no-pager diff --stat "$(git merge-base "$base" "$upstream")" "$upstream"
if [[ "$mode" == --check ]]; then
    echo "To prepare an isolated update: bash scripts/prepare-update.sh --prepare"
    exit 0
fi

stamp="$(date +%Y%m%d-%H%M%S)"
branch="update/scriptkata-$stamp"
worktree="$HOME/scriptkata-update-$stamp"
git worktree add -b "$branch" "$worktree" "$base"
echo "Worktree: $worktree"
echo "Branch: $branch"
cd "$worktree"

if ! git merge --no-commit --no-ff "$upstream"; then
    echo "Merge stopped. Resolve conflicts in $worktree before continuing."
    git diff --name-only --diff-filter=U
    exit 1
fi

echo "=== Review differences from upstream ==="
git --no-pager diff --cached --stat "$upstream"
git diff --cached --check "$upstream"

# Use a fresh home and explicit non-production environment for package commands.
# This is configuration separation, not an OS security sandbox.
scratch="$(mktemp -d)"
trap 'rm -rf -- "$scratch"' EXIT
mkdir "$scratch/home"
run_clean() {
    env -i PATH="$PATH" HOME="$scratch/home" LANG=C.UTF-8 \
        DATABASE_URL='postgresql://test:test@127.0.0.1:1/test' \
        "$@"
}
for part in backend frontend; do
    echo "=== Install and audit $part ==="
    (
        cd "$worktree/$part"
        run_clean npm ci --no-audit --no-fund
        run_clean npm audit --omit=dev
    )
done
(
    cd "$worktree/backend"
    run_clean ./node_modules/.bin/prisma validate
    run_clean ./node_modules/.bin/prisma generate
)
(
    cd "$worktree/frontend"
    run_clean npm run build
    test -f dist/index.html
    test -f dist/notes-publish.html
    test -f dist/notes-publish.js
)
git diff --quiet
echo "Preparation passed. Review customizations and test migrations/runtime separately."
echo "Uncommitted merge preserved in $worktree."
echo "No push, production deployment, service restart or database migration performed."
