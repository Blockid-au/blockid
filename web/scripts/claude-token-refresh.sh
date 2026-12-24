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
# Install a CLI-written credentials file ($1), or with no argument the token a
# previous run could not install. The old refresh token is spent by then, so the
# new one is first parked in RECOVERY and removed only once the live file has it.
RECOVERY="$STATE_DIR/claude-refresh-recovery.json"
install_token() {
  python3 - "$CRED_FILE" "$RECOVERY" "$TMP/before.json" "${1:-}" <<'PY'
import hashlib, json, os, sys, tempfile, time
live, recovery, before, new = sys.argv[1:]
P = "[claude-refresh]"
def load(f):
    try:
        with open(f) as h:
            v = json.load(h)
        return v if isinstance(v, dict) else {}
    except Exception:
        return {}
def token(d):
    return (d.get("claudeAiOauth") or {}).get("refreshToken") or ""
def digest(t):
    return hashlib.sha256(t.encode()).hexdigest()
def write(path, data):
    fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path), prefix=".credentials.")
    try:
        with os.fdopen(fd, "w") as h:
            json.dump(data, h)
            h.flush()
            os.fsync(h.fileno())
        os.chmod(tmp, 0o600)
        os.replace(tmp, path)
    except BaseException:
        os.unlink(tmp)
        raise
def valid(o, floor):
    return bool(o.get("accessToken") and o.get("refreshToken")) and int(o.get("expiresAt") or 0) > floor
now = int(time.time() * 1000)
old = load(before)
if new:
    fresh = load(new).get("claudeAiOauth") or {}
    if not valid(fresh, max(now, int(old["claudeAiOauth"].get("expiresAt") or 0))):
        print(P, "the CLI returned no newer token")
        sys.exit(1)
    try:
        write(recovery, {"replaces": digest(token(old)), "claudeAiOauth": fresh})
    except OSError as e:
        print(P, "could not park the new token:", type(e).__name__)
else:
    parked = load(recovery)
    fresh = parked.get("claudeAiOauth") or {}
    if parked.get("replaces") != digest(token(old)) or not fresh.get("refreshToken"):
        if os.path.exists(recovery):
            os.unlink(recovery)
        sys.exit(1)
# Someone may be rewriting the live file: an unreadable file is not "renewed".
cur = load(live)
for _ in range(5):
    if token(cur):
        break
    time.sleep(0.5)
    cur = load(live)
if not token(cur):
    cur = old
if token(cur) != token(old):
    print(P, "credentials were renewed by someone else meanwhile - kept theirs")
else:
    # Older CLIs omit refreshTokenExpiresAt and account ids: keep the known values.
    cur["claudeAiOauth"] = {**cur["claudeAiOauth"], **fresh}
    try:
        write(live, cur)
    except OSError as e:
        print(P, "could not write the credentials file, will retry:", type(e).__name__)
        sys.exit(1)
    print(P, "refreshed" if new else "installed the token parked by an earlier run")
if os.path.exists(recovery):
    os.unlink(recovery)
# A parked access token may have expired since: fall through to a normal refresh.
sys.exit(0 if int(cur["claudeAiOauth"].get("expiresAt") or 0) > now else 1)
PY
}

if [ -f "$RECOVERY" ]; then
  install_token && exit 0
  cp "$CRED_FILE" "$TMP/before.json" || exit 1
fi
REFRESH=$(field "$TMP/before.json" refreshToken)
SCOPES=$(field "$TMP/before.json" scopes)
[ -n "$REFRESH" ] && [ -n "$SCOPES" ] || { echo "$LOG_PREFIX no refresh token in the credentials file"; exit 1; }

mkdir "$TMP/config"
OUT=$(env -u CLAUDECODE -u CLAUDE_CODE_OAUTH_TOKEN -u ANTHROPIC_API_KEY \
  CLAUDE_CONFIG_DIR="$TMP/config" CLAUDE_CODE_OAUTH_REFRESH_TOKEN="$REFRESH" CLAUDE_CODE_OAUTH_SCOPES="$SCOPES" \
  timeout 60 claude auth login 2>&1 </dev/null)
RC=$?

install_token "$TMP/config/.credentials.json"
INSTALLED=$?
if [ "$INSTALLED" -ne 0 ]; then
  echo "$LOG_PREFIX claude auth login exit $RC: $(printf '%s' "$OUT" | sed -E 's/sk-ant-[A-Za-z0-9_-]+/<redacted>/g' | tail -1 | cut -c1-200)"
fi
exit "$INSTALLED"
