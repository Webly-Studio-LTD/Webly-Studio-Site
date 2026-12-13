#!/usr/bin/env bash
# Usage: scripts/redesign-qa.sh file1.html file2.html ...
# Checks each file against its last-committed HEAD block, brand anchors,
# and leftover-old-CSS regressions. Exit 0 if all files pass.
set -euo pipefail

# Static (non-parameterised) vercel.json rewrites — e.g. /portal -> /client-dashboard —
# serve real content at a path with no matching file on disk. Load them so the
# link-checker below doesn't flag them as broken.
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
VERCEL_JSON="$REPO_ROOT/vercel.json"
# parallel arrays instead of an associative array — the macOS-default /bin/bash
# resolved by `env bash` here is 3.2 and has no `declare -A` support.
REWRITE_SRC=()
REWRITE_DST=()
if [ -f "$VERCEL_JSON" ] && command -v jq >/dev/null 2>&1; then
  while IFS=$'\t' read -r src dst; do
    [ -n "$src" ] && REWRITE_SRC+=("$src") && REWRITE_DST+=("$dst")
  done < <(jq -r '.rewrites[]? | select(.source | test(":") | not) | [.source, .destination] | @tsv' "$VERCEL_JSON" 2>/dev/null || true)
fi
rewrite_lookup() {
  local q="$1" i
  for i in "${!REWRITE_SRC[@]}"; do
    if [ "${REWRITE_SRC[$i]}" = "$q" ]; then
      echo "${REWRITE_DST[$i]}"
      return 0
    fi
  done
  return 1
}

overall_fail=0
for f in "$@"; do
  echo "== $f =="
  fail=0

  # 1. SEO head block must be byte-identical to git HEAD
  old_head=$(git show "HEAD:$f" 2>/dev/null | grep -E '<title>|name="description"|rel="canonical"|property="og:|name="twitter:' || true)
  new_head=$(grep -E '<title>|name="description"|rel="canonical"|property="og:|name="twitter:' "$f" || true)
  if [ "$old_head" != "$new_head" ]; then
    echo "FAIL: SEO head block changed"
    diff <(echo "$old_head") <(echo "$new_head") || true
    fail=1
  fi

  # 2. Brand anchors present
  if ! grep -q '#0071e3' "$f"; then
    echo "FAIL: accent colour #0071e3 not found"
    fail=1
  fi
  if ! grep -qE 'Web<em>-ly</em>|Web-ly' "$f"; then
    echo "FAIL: Web-ly wordmark not found"
    fail=1
  fi

  # 3. No leftover old design-system classes (Tailwind token classes from
  #    the previous site skin)
  if grep -qE 'bg-surface|text-on-surface|class="[^"]*text-primary[^"]*"' "$f"; then
    echo "FAIL: leftover old CSS classes (bg-surface/text-on-surface/text-primary)"
    fail=1
  fi

  # 4. No obviously broken internal links. Handles both explicit .html
  #    hrefs and the site's extensionless cleanUrls convention (a target
  #    with no extension resolves if <target>.html exists, <target>/index.html
  #    exists, or <target> is itself an existing directory).
  while IFS= read -r href; do
    target="${href#/}"
    target="${target%%#*}"
    target="${target%%\?*}"
    [ -z "$target" ] && continue
    case "$target" in
      http*|mailto:*|tel:*) continue ;;
    esac
    if [[ "$target" == *.html ]]; then
      if [ ! -f "$target" ]; then
        echo "FAIL: broken internal link -> $href"
        fail=1
      fi
    else
      # extensionless (cleanUrls) internal link
      target="${target%/}"
      check_target="$target"
      if rw_dst="$(rewrite_lookup "/$target")"; then
        check_target="${rw_dst#/}"
      fi
      if [ ! -f "$check_target.html" ] && [ ! -f "$check_target/index.html" ] && [ ! -d "$check_target" ]; then
        echo "FAIL: broken internal link -> $href"
        fail=1
      fi
    fi
  done < <(grep -oE 'href="[^"]+"' "$f" | sed -E 's/href="([^"]+)"/\1/')

  echo "-- $f: $([ $fail -eq 0 ] && echo PASS || echo 'see failures above')"
  overall_fail=$(( overall_fail || fail ))
done
exit $overall_fail
