// ai-token-guardian.sh — W1 (pricing v5 §7.2 #6).
//
// The script runs for real against a throwaway HOME: a fake `claude` on PATH
// (noop, or one that rewrites expiresAt), a fake alert command that records
// its calls, no web/.env (so no health ping / network). Nothing here touches
// the real credentials, crontab or ops alert channels.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const SCRIPT = new URL('./ai-token-guardian.sh', import.meta.url).pathname;
const NOW = 1_800_000_000_000;

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'ai-token-guardian-test-'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'web'));
  writeFileSync(join(dir, 'alert.sh'), `#!/bin/sh\nprintf '%s\\n' "$1" >> "${dir}/alerts.log"\n`);
  chmodSync(join(dir, 'alert.sh'), 0o755);
  claude('noop');
});
afterEach(() => { chmodSync(dir, 0o755); rmSync(dir, { recursive: true, force: true }); });

function claude(kind) {
  const body = kind !== 'noop'
    // Headless login: writes the new token into CLAUDE_CONFIG_DIR, never the live file.
    ? `#!/bin/sh\n[ "$1 $2" = "auth login" ] && [ "$CLAUDE_CODE_OAUTH_REFRESH_TOKEN" = "r1" ] || exit 9\n${kind === 'race' ? `printf '{"claudeAiOauth":{"accessToken":"founder","refreshToken":"r-founder","expiresAt":${NOW + 9 * 3_600_000}}}' > "${dir}/creds.json"\n` : kind === 'truncate' ? `: > "${dir}/creds.json"\n` : kind === 'readonly' ? `chmod 555 "${dir}"\n` : ''}printf '{"claudeAiOauth":{"accessToken":"t2","refreshToken":"r2","expiresAt":${NOW + 8 * 3_600_000}}}' > "$CLAUDE_CONFIG_DIR/.credentials.json"\n`
    : '#!/bin/sh\nexit 0\n';
  writeFileSync(join(dir, 'bin', 'claude'), body);
  chmodSync(join(dir, 'bin', 'claude'), 0o755);
}

function creds(expiresAt, extra = {}) {
  writeFileSync(join(dir, 'creds.json'), JSON.stringify({ claudeAiOauth: { accessToken: 't', refreshToken: 'r1', scopes: ['user:inference', 'user:profile'], ...extra, ...(expiresAt === undefined ? {} : { expiresAt }) } }));
}

function run() {
  const r = spawnSync('bash', [SCRIPT], {
    encoding: 'utf8',
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: dir,
      CRED_FILE: join(dir, 'creds.json'),
      WEB_DIR: join(dir, 'web'),
      GUARDIAN_STATE_DIR: join(dir, 'state'),
      GUARDIAN_NOW_MS: String(NOW),
      GUARDIAN_ALERT_CMD: join(dir, 'alert.sh'),
      GUARDIAN_REREAD_SLEEP: '0',
    },
  });
  return r.stdout + r.stderr;
}

const alerts = () => (existsSync(join(dir, 'alerts.log')) ? readFileSync(join(dir, 'alerts.log'), 'utf8').trim().split('\n').filter(Boolean) : []);

describe('ai-token-guardian.sh', () => {
  it('never restarts a docker container (the container no longer exists)', () => {
    expect(readFileSync(SCRIPT, 'utf8')).not.toMatch(/^[^#]*docker restart/m);
  });

  it('a missing / zero expiresAt is "unknown" — never "-29874690 min"', () => {
    creds(0);
    const out = run();
    expect(out).toContain('expiry unknown');
    expect(out).not.toMatch(/-\d{5,}min/);
    expect(alerts()).toEqual([]);
    creds(undefined);
    expect(run()).toContain('expiry unknown');
  });

  it('a healthy token logs the minutes left', () => {
    creds(NOW + 120 * 60_000);
    expect(run()).toContain('Claude OK — 120min remaining');
  });

  it('a failed CLI refresh alerts once per UTC day and stays quiet on the next runs', () => {
    creds(NOW - 5 * 60_000);
    const first = run();
    expect(first).toContain('expired 5min ago');
    expect(first).toContain('ops alerted (once today)');
    const second = run();
    expect(second).not.toContain('CLI refresh failed');
    expect(alerts()).toEqual(['Claude CLI token refresh failed']);
  });

  it('a successful CLI refresh is logged and does not alert', () => {
    creds(NOW + 5 * 60_000);
    claude('refresh');
    expect(run()).toContain('Claude token refreshed (expires in 5min) — 480min remaining');
    expect(alerts()).toEqual([]);
  });

  const live = () => JSON.parse(readFileSync(join(dir, 'creds.json'), 'utf8')).claudeAiOauth;

  it('renews ~90 min before expiry, keeps fields the CLI omits and leaves no token behind', () => {
    const login = NOW + 20 * 86_400_000;
    creds(NOW + 90 * 60_000, { refreshTokenExpiresAt: login });
    claude('refresh');
    expect(run()).toContain('Claude token refreshed (expires in 90min) — 480min remaining');
    expect(live()).toMatchObject({ accessToken: 't2', refreshToken: 'r2', refreshTokenExpiresAt: login });
    expect(statSync(join(dir, 'creds.json')).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, 'state')).filter((f) => f.startsWith('claude-refresh.'))).toEqual([]);
  });

  it('a failed early attempt leaves the live token alone and does not alert until < 65 min', () => {
    creds(NOW + 90 * 60_000);
    expect(run()).toContain('retrying in 30 min');
    expect(live()).toMatchObject({ accessToken: 't', refreshToken: 'r1' });
    expect(alerts()).toEqual([]);
    creds(NOW + 60 * 60_000);
    run();
    expect(alerts()).toEqual(['Claude CLI token refresh failed']);
  });

  it('never overwrites a login that happened during the refresh', () => {
    creds(NOW + 90 * 60_000);
    claude('race');
    run();
    expect(live()).toMatchObject({ accessToken: 'founder', refreshToken: 'r-founder' });
    expect(alerts()).toEqual([]);
  });

  it('a live file that is half-written during the refresh does not lose the new token', () => {
    creds(NOW + 90 * 60_000);
    claude('truncate');
    expect(run()).toContain('Claude token refreshed');
    expect(live()).toMatchObject({ accessToken: 't2', refreshToken: 'r2' });
  });

  it('a token that could not be installed is parked and installed by the next run', () => {
    creds(NOW + 60 * 60_000);
    claude('readonly');
    run();
    chmodSync(dir, 0o755);
    expect(live()).toMatchObject({ refreshToken: 'r1' });
    claude('noop');
    expect(run()).toContain('Claude token refreshed');
    expect(live()).toMatchObject({ accessToken: 't2', refreshToken: 'r2' });
    expect(existsSync(join(dir, 'state', 'claude-refresh-recovery.json'))).toBe(false);
  });

  it('warns once a day when the browser login itself is about to end', () => {
    creds(NOW + 300 * 60_000, { refreshTokenExpiresAt: NOW + 3 * 86_400_000 });
    run();
    run();
    expect(alerts()).toEqual(['Claude CLI login ends in 3 day(s)']);
  });
});
