#!/bin/bash
# Early, non-interactive refresh of the Claude CLI subscription token (G40).
#
# The CLI refreshes its own token only in the last ~5 minutes, so a refresh that
# failed there meant immediate downtime. This uses the CLI's documented headless
# login (CLAUDE_CODE_OAUTH_REFRESH_TOKEN + CLAUDE_CODE_OAUTH_SCOPES) in a private
# temporary config dir and installs the result only when it is valid, so a
# failure never touches the live file.
#
# A refresh token works once: the live file is re-read under a lock, and the new
# token is never written over a file that someone else (a founder login, the CLI)
# changed meanwhile. The refresh does NOT extend refreshTokenExpiresAt (about 28
# days after the browser login): the guardian warns ahead of that date.
#
# Exit: 0 refreshed (or already renewed by someone else) · 1 failed. Never prints a token.
set -uo pipefail
umask 077

CRED_FILE="${CRED_FILE:-$HOME/.claude/.credentials.json}"
STATE_DIR="${GUARDIAN_STATE_DIR:-$HOME/.local/state/blockid-runtime}"
LOG_PREFIX="[claude-refresh]"
mkdir -p "$STATE_DIR"

exec 9>"$STATE_DIR/claude-token-refresh.lock"
flock -w 60 9 || { echo "$LOG_PREFIX another refresh is running"; exit 1; }

TMP=$(mktemp -d "$STATE_DIR/claude-refresh.XXXXXX") || exit 1
trap 'rm -rf "$TMP"' EXIT
cp "$CRED_FILE" "$TMP/before.json" || exit 1

field() { # file, key — lists are joined with spaces
  python3 - "$1" "$2" <<'PY' 2>/dev/null
import json, sys
v = json.load(open(sys.argv[1])).get("claudeAiOauth", {}).get(sys.argv[2]) or ""
print(" ".join(v) if isinstance(v, list) else v)
PY
}
REFRESH=$(field "$TMP/before.json" refreshToken)
SCOPES=$(field "$TMP/before.json" scopes)
[ -n "$REFRESH" ] && [ -n "$SCOPES" ] || { echo "$LOG_PREFIX no refresh token in the credentials file"; exit 1; }

mkdir "$TMP/config"
OUT=$(env -u CLAUDECODE -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY \
  CLAUDE_CONFIG_DIR="$TMP/config" CLAUDE_CODE_OAUTH_REFRESH_TOKEN="$REFRESH" CLAUDE_CODE_OAUTH_SCOPES="$SCOPES" \
  timeout 60 claude auth login 2>&1 </dev/null)
RC=$?

python3 - "$CRED_FILE" "$TMP/before.json" "$TMP/config/.credentials.json" <<'PY'
import json, os, sys, tempfile, time
live, before, new = sys.argv[1:]
P = "[claude-refresh]"
def load(f):
    try:
        with open(f) as h:
            return json.load(h)
    except Exception:
        return {}
old = load(before)
fresh = load(new).get("claudeAiOauth") or {}
cur = load(live)
if (cur.get("claudeAiOauth") or {}).get("refreshToken") != old["claudeAiOauth"]["refreshToken"]:
    print(P, "credentials were renewed by someone else meanwhile - kept theirs")
    sys.exit(0)
if not (fresh.get("accessToken") and fresh.get("refreshToken")) or int(fresh.get("expiresAt") or 0) <= max(int(old["claudeAiOauth"].get("expiresAt") or 0), int(time.time() * 1000)):
    print(P, "the CLI returned no newer token")
    sys.exit(1)
# Older CLIs omit refreshTokenExpiresAt and account ids: keep the known values.
cur["claudeAiOauth"] = {**cur["claudeAiOauth"], **fresh}
fd, tmp = tempfile.mkstemp(dir=os.path.dirname(live), prefix=".credentials.")
with os.fdopen(fd, "w") as h:
    json.dump(cur, h)
    h.flush()
    os.fsync(h.fileno())
os.chmod(tmp, 0o600)
os.replace(tmp, live)
print(P, "refreshed")
PY
INSTALLED=$?
if [ "$INSTALLED" -ne 0 ]; then
  echo "$LOG_PREFIX claude auth login exit $RC: $(printf '%s' "$OUT" | sed -E 's/sk-ant-[A-Za-z0-9_-]+/<redacted>/g' | tail -1 | cut -c1-200)"
fi
exit "$INSTALLED"
