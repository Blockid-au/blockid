#!/usr/bin/env bash
# BlockID.au — shared ops alert helper (sourced by scripts/db-*.sh).
#
# E-mails ALERT_EMAIL / ADMIN_EMAIL through web/scripts/ops-alert-email.mjs,
# which reads the SMTP settings from the gitignored web/.env at call time.
# Never echoes a secret and never fails the caller: an alert problem must not
# turn a backup failure into a script crash.
#
# Usage:
#   source /home/dovanlong/blockid.au/scripts/lib/ops-alert.sh
#   ops_alert "⚠️ *DB backup failed*" "detail line" [P0|P1|P2]
#
# O1 / L1-12: the helper dedups per (kind, level, UTC day) — P0/P1
# always sent, a P2 once per kind per day, repeats in the 00:07 UTC digest
# (web/scripts/lib/ops-alert-dedup.mjs). The optional 3rd arg pins the level;
# without it the level is inferred from the title + detail.

OPS_REPO_ROOT="${OPS_REPO_ROOT:-/home/dovanlong/blockid.au}"

ops_alert() {
  local title="$1" detail="${2:-}" level="${3:-}"
  local mailer="$OPS_REPO_ROOT/web/scripts/ops-alert-email.mjs"
  local msg
  msg="$title
⏰ $(date -u '+%Y-%m-%dT%H:%M:%SZ')
🖥️ $(hostname -s 2>/dev/null || echo blockid)
$(printf '%s' "$detail" | head -c 400)"
  [ -f "$mailer" ] || return 0
  # Bounded, so a hung SMTP server can never hold a watchdog or a rollback.
  printf '%s' "$msg" | timeout 60 node "$mailer" ${level:+--level "$level"} "$title" >/dev/null 2>&1 || true
}

# Append one row to cron-health.jsonl so cron-alarm.sh / /api/status crons
# catalogue see file-based jobs exactly like HTTP crons.
ops_cron_health() {
  local endpoint="$1" status="$2" duration_ms="${3:-0}" detail="${4:-}"
  local f="$OPS_REPO_ROOT/web/content/reports/cron-health.jsonl"
  mkdir -p "$(dirname "$f")"
  local esc
  esc=$(printf '%s' "$detail" | head -c 300 | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\n')
  printf '{"ts":"%s","endpoint":"%s","status":"%s","duration_ms":%s,"detail":"%s"}\n' \
    "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$endpoint" "$status" "$duration_ms" "$esc" >> "$f" 2>/dev/null || true
}
