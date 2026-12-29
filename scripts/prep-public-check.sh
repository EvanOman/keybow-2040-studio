#!/usr/bin/env bash
# Public repository hygiene, privacy, license, and git-metadata audit script.
# Run locally before pushing AND automatically in GitHub Actions CI.
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

FAIL=0

echo "=== 1. License & Required OSS Files ==="
for req in LICENSE README.md docs/CONTRIBUTING.md; do
  if [[ ! -f "$req" ]]; then
    echo "[FAIL] Missing required public OSS file: $req"
    FAIL=1
  fi
done
if ! grep -q "MIT License" LICENSE; then
  echo "[FAIL] LICENSE does not contain MIT License header"
  FAIL=1
fi

echo "=== 2. Forbidden Private / Build / Recording Artifacts in Git Index ==="
FORBIDDEN_TRACKED="$(git ls-files | grep -E '^(CHARTER\.md|backups/|\.optical-hil-runs/|\.uf2-cache/|release/|tsconfig\.tsbuildinfo|.*\.uf2$)' || true)"
if [[ -n "$FORBIDDEN_TRACKED" ]]; then
  echo "[FAIL] Forbidden artifacts tracked in git:"
  echo "$FORBIDDEN_TRACKED"
  FAIL=1
else
  echo "[OK] No forbidden private/binary/recording files tracked."
fi

echo "=== 3. Tracked Content Scan (Secrets, Personal Paths, Private Identifiers) ==="
# Exclude lockfiles and this script itself from pattern strings
CONTENT_HITS="$(
  git grep -inI -E '(gho_[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY|sk-[A-Za-z0-9]{20,}|/home/[a-zA-Z0-9._-]+/|/Users/[a-zA-Z0-9._-]+/|werewolf-universe\.ts\.net|127\.0\.0\.1:18766)' \
    -- ':!package-lock.json' ':!emulator/rp2040-cpu/package-lock.json' ':!scripts/prep-public-check.sh' || true
)"
if [[ -n "$CONTENT_HITS" ]]; then
  echo "[FAIL] Sensitive path, hostname, or credential pattern detected:"
  echo "$CONTENT_HITS"
  FAIL=1
else
  echo "[OK] Zero credential, private hostname, or hardcoded user-home path leaks in tracked files."
fi

echo "=== 4. Git Commit Author & Committer Email Privacy Check ==="
# Ensure public commits use GitHub noreply addresses (or standard GitHub bot addresses)
BAD_EMAILS="$(
  git log --format="%H %ae%n%H %ce" HEAD | awk '
    $2 !~ /@users\.noreply\.github\.com$/ &&
    $2 !~ /noreply@github\.com$/ { print $0 }
  ' || true
)"
if [[ -n "$BAD_EMAILS" ]]; then
  echo "[FAIL] Non-noreply email address found in public git commit metadata:"
  echo "$BAD_EMAILS"
  FAIL=1
else
  echo "[OK] All reachable public commits use verified noreply email metadata."
fi

echo "=== 5. Verify README.md Local Image Links Exist ==="
python3 - <<'PY'
import pathlib, re, sys

readme = pathlib.Path("README.md").read_text(encoding="utf-8")
paths = set(re.findall(r'!\[[^\]]*\]\(([^)]+)\)', readme))
paths |= set(re.findall(r'<img[^>]+src="([^"]+)"', readme))
missing = []
for p in sorted(paths):
    if p.startswith(("http://", "https://", "data:")):
        continue
    if not pathlib.Path(p).is_file():
        missing.append(p)
if missing:
    print("[FAIL] Missing local images referenced in README.md:", missing)
    sys.exit(1)
print(f"[OK] Verified {len([p for p in paths if not p.startswith(('http://','https://','data:'))])} local README images exist on disk.")
PY

if [[ "$FAIL" -ne 0 ]]; then
  echo "prep-public check FAILED."
  exit 1
fi
echo "prep-public check PASSED!"
