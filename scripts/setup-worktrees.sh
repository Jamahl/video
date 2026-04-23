#!/usr/bin/env bash
# scripts/setup-worktrees.sh
# Bootstraps one named worktree + branch per Phase-1 track per AGENT_WORKFLOW.md.
# Idempotent: re-running only fills in missing worktrees.
#
# Each worktree:
#   - branches off main
#   - symlinks .env.local from repo root (so secrets stay in one place)
#   - installs deps with pnpm (uses the content-addressed store, fast on second run)
#   - runs pnpm typecheck + pnpm test as a sanity check

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WT_DIR="$REPO_ROOT/.worktrees"
ENV_FILE="$REPO_ROOT/.env.local"

if [[ ! -f "$ENV_FILE" ]]; then
  echo "✗ $ENV_FILE missing. Copy .env.example → .env.local and fill keys first."
  exit 1
fi

mkdir -p "$WT_DIR"

TRACKS=(fe db orc det intel mask sg gen lora)

# Optional allowlist via argv. Example: setup-worktrees.sh fe orc
if (( $# > 0 )); then
  TRACKS=("$@")
fi

cd "$REPO_ROOT"

for t in "${TRACKS[@]}"; do
  BR="track/$t"
  WT="$WT_DIR/$t"

  if git worktree list --porcelain | grep -qx "worktree $WT"; then
    echo "[=] $t worktree already exists at $WT"
    continue
  fi

  if ! git show-ref --verify --quiet "refs/heads/$BR"; then
    git branch "$BR" main
    echo "[+] created branch $BR"
  fi

  git worktree add "$WT" "$BR"
  ln -sf "$ENV_FILE" "$WT/.env.local"
  ( cd "$WT" && pnpm install --frozen-lockfile >/dev/null ) \
    || ( cd "$WT" && pnpm install >/dev/null )

  # Sanity check — freeze holds in the new worktree.
  ( cd "$WT" && pnpm typecheck && pnpm test --reporter=dot ) >/dev/null \
    && echo "[+] $t ready: $WT" \
    || { echo "[!] $t worktree created but typecheck/test failed. Investigate."; exit 1; }
done

echo
echo "Phase-1 worktrees ready. List:"
git worktree list
