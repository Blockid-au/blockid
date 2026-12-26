import { NextResponse } from "next/server";
import { execSync } from "child_process";
import { getSupabaseAdmin } from "@/lib/supabase";
import { getAIBudgetStatus } from "@/lib/ai-client";
import { sendEmail } from "@/lib/email";
import { isCronAuthorised } from "@/lib/security/cron-auth";
import { readAgentUpgradeActivity } from "@/lib/agents/upgrade-summary";
import { flagForEmail } from "@/lib/admin/identity";
import { maskEmail } from "@/lib/admin/submissions-report";
import { headline, internalLine, numbersRows } from "@/lib/admin/traffic/email";
import { n, show } from "@/lib/admin/traffic/format";
import { loadTrafficReport } from "@/lib/admin/traffic/load";
import { reportCutoff, resolveTrafficPeriod, trafficHref } from "@/lib/admin/traffic/period";
import { ok, readAll, type AdminDb, type Read } from "@/lib/admin/traffic/query";

const ADMIN_EMAIL = process.env.ADMIN_EMAIL || "admin@blockid.au";

export const dynamic = "force-dynamic";

interface DiskRow {
  mount: string;
  size: string;
  used: string;
  free: string;
  pct: number;
  label: string;
}

function shell(cmd: string, timeout = 5_000): string {
  try {
    return execSync(cmd, { encoding: "utf8", timeout }).trim();
  } catch {
    return "";
  }
}

// Two drives matter: / (root, ~276G) and /data (300G — node_modules, releases,
// caches, knowledge-base). When /data nears 90% deploys fail; this surfaces it
// in the daily email so the team sees it before the orchestrator does.
// 27/09 health sweep: the run timed out at cron-runner's 60 s because the
// inner agent-upgrade call alone was allowed 60 s. The crontab line now gives
// the job `--timeout 180`; the AI recommendations below are time-boxed well
// inside it so the KPI e-mail still goes out when they are slow. G36-C: the
// agent-upgrade call is gone — its latest results are read from a file.
/** @internal exported for tests */
export const AI_RECOMMENDATIONS_TIMEOUT_MS = 40_000;

/** Resolve `fallback` if `work` has not settled within `ms` (the work itself keeps running). */
function withTimeout<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

function collectDiskUsage(): DiskRow[] {
  const rows: DiskRow[] = [];
  for (const [mount, label] of [
    ["/", "Root (system)"],
    ["/data", "Data (300GB drive)"],
  ] as const) {
    const out = shell(`df -h ${mount} | tail -1 | awk '{print $2,$3,$4,$5}'`);
    if (!out) continue;
    const [size, used, free, pctStr] = out.split(/\s+/);
    rows.push({ mount, size, used, free, pct: parseInt(pctStr, 10) || 0, label });
  }
  return rows;
}

/** Credits customers used in the window (team and QA accounts left out). */
async function customerCreditsSpent(db: AdminDb, from: string, until: string): Promise<Read<number>> {
  const rows = await readAll<{ amount: number | string; account: { email: string | null } | null }>((c) =>
    db
      .from("credit_transactions")
      .select("id, amount, account:app_users(email)", c)
      .lt("amount", 0)
      .gte("created_at", from)
      .lt("created_at", until)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true }),
  );
  if (rows.state !== "ok") return rows;
  return ok(rows.value.filter((r) => !flagForEmail(r.account?.email, ADMIN_EMAIL)).reduce((s, r) => s + Math.abs(Number(r.amount) || 0), 0));
}

/**
 * Daily operations e-mail: AI budget, disks, agents, feedback.
 *
 * G42-B: visitor / customer / revenue numbers live in the daily numbers e-mail
 * (/api/cron/traffic-report) and on /admin/traffic. This one opens with their
 * headline — same loader, same window (reportCutoff) — and does not repeat them.
 * ?dry=1 answers with the rendered e-mail and sends nothing.
 *
 * Trigger: GET /api/cron/daily-admin-report  (Authorization: Bearer CRON_SECRET)
 * Schedule: 22:00 UTC daily (= 8:00 AM AEST next day)
 */
export async function GET(request: Request) {
  if (!isCronAuthorised(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { error: "Supabase not configured" },
      { status: 503 },
    );
  }

  try {
    // ── Date helpers (AEST = UTC+10) ──────────────────────────────────
    const now = new Date();
    const aestNow = new Date(now.getTime() + 10 * 60 * 60 * 1000);
    const dateStr = aestNow.toLocaleDateString("en-AU", {
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
      timeZone: "Australia/Sydney",
    });

    // ── Customer numbers: the loader of /admin/traffic, same cut-off as the numbers e-mail ──
    const db = supabase as unknown as AdminDb;
    const until = reportCutoff(now).toISOString();
    const period = resolveTrafficPeriod({ range: "24h", until, now });
    const [day, week, creditsSpent] = await Promise.all([
      loadTrafficReport(db, { period, adminEmail: ADMIN_EMAIL, now }),
      loadTrafficReport(db, { period: resolveTrafficPeriod({ range: "7d", until, now }), adminEmail: ADMIN_EMAIL, now }),
      customerCreditsSpent(db, period.from, period.until),
    ]);
    const yesterday = period.from;

    // Feedback (24h) — separate so it doesn't block the main batch if table missing.
    const feedbackRes = await supabase
      .from("user_feedback")
      .select("id, email, category, ai_score, credits_awarded")
      .gte("created_at", yesterday)
      .lt("created_at", until)
      .order("ai_score", { ascending: false })
      .limit(5);

    // ── Parse results ──────────────────────────────────────────────────

    const feedbackRows = (feedbackRes.data ?? []) as {
      id: string;
      email: string | null;
      category: string | null;
      ai_score: number;
      credits_awarded: number;
    }[];
    const feedbackFailed = Boolean(feedbackRes.error);
    const feedbackCount = feedbackRows.length;
    const feedbackCreditsGranted = feedbackRows.reduce(
      (s, r) => s + Number(r.credits_awarded || 0),
      0,
    );

    // AI budget
    const aiBudget = getAIBudgetStatus();

    // Disk usage — surface /data alongside / so the team catches a filling drive
    // before deploys start failing.
    const diskRows = collectDiskUsage();

    // ── 10. C-Level agent activity — the latest agent-upgrade run (G36-C) ──
    // Read from the summary the 17:00 UTC agent-upgrade cron writes; this
    // report used to POST the agent-upgrade route and so ran every agent task
    // a second time (and timed out at 75 s on two-AI-task days).
    const agentResults = await readAgentUpgradeActivity(now.getTime());

    // ── 11. AI-generated recommendations (if free providers available) ──
    let aiRecommendations = "";
    try {
      const { callAIForUpgrade } = await import("@/lib/ai-client");
      const recResult = await withTimeout(callAIForUpgrade({
        system: "You are the COO of BlockID.au, an AI-powered startup valuation platform. Write a brief daily operational summary (3-5 bullet points) with improvement recommendations based on the metrics given. Be specific and actionable. Format as markdown bullet list.",
        user: `Metrics for the 24 hours / 7 days before the report (${dateStr}). They count real customers only. "Unavailable" and "Not enabled yet" mean there is no measurement: do not read them as zero.
${numbersRows({ day, week }).map(([l, a, b]) => `- ${l}: ${a} / ${b}`).join("\n")}
- Customer credits spent (24 hours): ${show(creditsSpent, n)}
- Customer plans: ${show(day.accounts, (a) => a.plans.map((x) => `${x.plan}=${x.count}`).join(", ") || "none")}
- AI budget: $${aiBudget.spent}/$${aiBudget.limit} (${aiBudget.percent}%)
- Agent results: ${agentResults.map(r => `[${r.agent}] ${r.result}`).join("; ")}

Write 3-5 concise recommendations. Focus on growth, conversion, and operational health.`,
        maxTokens: 500,
      }), AI_RECOMMENDATIONS_TIMEOUT_MS, null);
      if (recResult) {
        aiRecommendations = recResult.text;
      }
    } catch {
      aiRecommendations = "";
    }

    // ── Locale formatting helper ───────────────────────────────────────

    const fmt = (n: number) => n.toLocaleString("en-AU");

    // ── Build HTML email ───────────────────────────────────────────────

    const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "https://blockid.au").replace(/\/+$/, "");

    const budgetColor =
      aiBudget.percent >= 90
        ? "#dc2626"
        : aiBudget.percent >= 70
          ? "#f59e0b"
          : "#16a34a";

    const emailHtml = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin: 0; padding: 0; background: #f4f4f5;">
<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; background: #ffffff;">

  <!-- Header -->
  <div style="background: linear-gradient(135deg, #1e293b 0%, #334155 100%); padding: 32px 24px; text-align: center;">
    <h1 style="margin: 0; color: #ffffff; font-size: 22px; font-weight: 700;">BlockID.au Operations</h1>
    <p style="margin: 8px 0 0; color: #94a3b8; font-size: 14px;">${dateStr} AEST</p>
  </div>

  <!-- Headline from the shared traffic loader -->
  <div style="padding: 24px;">
    <p style="margin: 0; font-size: 15px; color: #1e293b;"><strong>Last 24 hours:</strong> ${escapeHtml(headline(day))}.</p>
    <p style="margin: 6px 0 0; font-size: 13px; color: #475569;">Real customers only. Credits customers used: ${escapeHtml(show(creditsSpent, n))}. The full numbers are in the daily numbers e-mail and on the <a href="${escapeHtml(`${siteUrl}${trafficHref("24h", until)}`)}" style="color: #1d4ed8;">traffic page</a>.</p>
    <p style="margin: 6px 0 0; font-size: 13px; color: #475569;">Not counted: ${escapeHtml(internalLine(day))}.</p>
  </div>

  <!-- AI Budget -->
  <div style="padding: 0 24px 24px;">
    <h2 style="margin: 0 0 12px; font-size: 16px; color: #1e293b; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px;">AI Budget (${aiBudget.month})</h2>
    <div style="background: #f1f5f9; border-radius: 8px; padding: 16px;">
      <div style="display: flex; justify-content: space-between; margin-bottom: 8px;">
        <span style="font-size: 14px; color: #475569;">$${aiBudget.spent.toFixed(2)} / $${aiBudget.limit}</span>
        <span style="font-size: 14px; font-weight: 600; color: ${budgetColor};">${aiBudget.percent}%</span>
      </div>
      <div style="background: #e2e8f0; border-radius: 4px; height: 8px; overflow: hidden;">
        <div style="background: ${budgetColor}; height: 100%; width: ${Math.min(aiBudget.percent, 100)}%; border-radius: 4px;"></div>
      </div>
      <div style="margin-top: 8px; font-size: 13px; color: #64748b;">${fmt(aiBudget.calls)} API calls this month</div>
    </div>
  </div>

  <!-- System Health: Disk Usage -->
  <div style="padding: 0 24px 24px;">
    <h2 style="margin: 0 0 12px; font-size: 16px; color: #1e293b; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px;">System Health — Disk</h2>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width: 100%; border-collapse: collapse;">
      <tr style="background: #f8fafc;">
        <th style="padding: 8px 12px; text-align: left; font-size: 12px; color: #64748b; text-transform: uppercase;">Drive</th>
        <th style="padding: 8px 12px; text-align: right; font-size: 12px; color: #64748b; text-transform: uppercase;">Used / Size</th>
        <th style="padding: 8px 12px; text-align: right; font-size: 12px; color: #64748b; text-transform: uppercase;">Free</th>
        <th style="padding: 8px 12px; text-align: right; font-size: 12px; color: #64748b; text-transform: uppercase;">%</th>
      </tr>
      ${diskRows.map((d) => {
        const tone = d.pct >= 90 ? "#991b1b" : d.pct >= 80 ? "#b45309" : d.pct >= 70 ? "#475569" : "#166534";
        const bg = d.pct >= 90 ? "#fee2e2" : d.pct >= 80 ? "#fef3c7" : "transparent";
        return `<tr style="background:${bg};">
          <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;">
            <strong style="color:#1e293b;">${escapeHtml(d.label)}</strong>
            <div style="color:#94a3b8;font-size:11px;font-family:monospace;">${escapeHtml(d.mount)}</div>
          </td>
          <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;text-align:right;color:#475569;">${escapeHtml(d.used)} / ${escapeHtml(d.size)}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:13px;text-align:right;color:#475569;">${escapeHtml(d.free)}</td>
          <td style="padding:8px 12px;border-bottom:1px solid #f1f5f9;font-size:14px;text-align:right;font-weight:700;color:${tone};">${d.pct}%</td>
        </tr>`;
      }).join("")}
    </table>
    ${diskRows.some((d) => d.pct >= 80) ? `<p style="margin:8px 0 0;font-size:12px;color:#b45309;">⚠ One drive ≥80% — guardian will auto-cleanup; review largest tenants on the over-threshold drive.</p>` : ""}
  </div>

  <!-- User Feedback (24h) -->
  ${feedbackFailed ? `<p style="margin: 0; padding: 0 24px 24px; font-size: 13px; color: #475569;">User feedback: unavailable.</p>` : ""}
  ${feedbackCount > 0 ? `
  <div style="padding: 0 24px 24px;">
    <h2 style="margin: 0 0 12px; font-size: 16px; color: #1e293b; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px;">User Feedback (24h) — ${feedbackCount} item${feedbackCount === 1 ? "" : "s"}, ${feedbackCreditsGranted.toFixed(2)} credits granted</h2>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width: 100%; border-collapse: collapse;">
      ${feedbackRows.map((r) => `
      <tr>
        <td style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; vertical-align: top; width: 60px;">
          <span style="display: inline-block; background: ${Number(r.ai_score) >= 20 ? "#dcfce7" : "#f1f5f9"}; color: ${Number(r.ai_score) >= 20 ? "#166534" : "#475569"}; font-size: 11px; font-weight: 700; padding: 2px 6px; border-radius: 4px;">${Number(r.ai_score) || 0}/30</span>
        </td>
        <td style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; font-size: 13px; color: #475569;">
          <strong style="color: #1e293b;">${escapeHtml(maskEmail(r.email) ?? "anonymous")}</strong>
          <span style="color: #94a3b8; font-size: 11px;"> · ${escapeHtml(r.category ?? "general")}</span>
          ${Number(r.credits_awarded) > 0 ? `<span style="color: #15803d; font-size: 11px; margin-left: 6px;">+${Number(r.credits_awarded).toFixed(2)} cr</span>` : ""}
          <br>
          <a href="${escapeHtml(`${siteUrl}/admin/feedback`)}" style="color: #1d4ed8;">Read it in admin</a>
        </td>
      </tr>`).join("")}
    </table>
  </div>` : ""}

  <!-- C-Level Agent Status -->
  ${agentResults.length > 0 ? `
  <div style="padding: 0 24px 24px;">
    <h2 style="margin: 0 0 12px; font-size: 16px; color: #1e293b; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px;">C-Level Agent Activity</h2>
    <table role="presentation" cellpadding="0" cellspacing="0" style="width: 100%; border-collapse: collapse;">
      ${agentResults.map(r => `
      <tr>
        <td style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; vertical-align: top;">
          <span style="display: inline-block; background: ${r.ok ? "#dcfce7" : "#fee2e2"}; color: ${r.ok ? "#166534" : "#991b1b"}; font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 4px; letter-spacing: 0.5px;">${escapeHtml(r.agent)}</span>
        </td>
        <td style="padding: 8px 12px; border-bottom: 1px solid #f1f5f9; font-size: 13px; color: #475569;">
          <strong style="color: #1e293b;">${escapeHtml(r.task)}</strong><br>
          <span style="color: #64748b;">${escapeHtml(r.result.slice(0, 200))}</span>
        </td>
      </tr>`).join("")}
    </table>
  </div>` : ""}

  <!-- COO Recommendations -->
  ${aiRecommendations ? `
  <div style="padding: 0 24px 24px;">
    <h2 style="margin: 0 0 12px; font-size: 16px; color: #1e293b; border-bottom: 2px solid #e2e8f0; padding-bottom: 8px;">COO Recommendations</h2>
    <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 16px;">
      <p style="margin: 0; font-size: 13px; color: #166534; line-height: 1.7; white-space: pre-line;">${escapeHtml(aiRecommendations)}</p>
    </div>
  </div>` : ""}

  <!-- Footer -->
  <div style="padding: 24px; border-top: 1px solid #e2e8f0; text-align: center;">
    <p style="margin: 0; font-size: 12px; color: #94a3b8;">
      Automated daily report from BlockID.au — COO Agent<br>
      <a href="https://blockid.au/admin" style="color: #3b82f6; text-decoration: none;">View admin dashboard &#8594;</a>
    </p>
  </div>

</div>
</body>
</html>`;

    // ── Send email ─────────────────────────────────────────────────────

    const subject = `BlockID operations, ${dateStr}: ${headline(day)}`;
    const metrics = {
      until,
      numbers: numbersRows({ day, week }),
      aiBudget,
      agentTasks: agentResults.length,
      hasRecommendations: !!aiRecommendations,
    };
    if (new URL(request.url).searchParams.get("dry") === "1") {
      return NextResponse.json({ ok: true, dry: true, date: dateStr, metrics, subject, html: emailHtml });
    }

    const emailResult = await sendEmail({ to: ADMIN_EMAIL, subject, html: emailHtml });

    return NextResponse.json({
      ok: true,
      date: dateStr,
      metrics,
      emailResult,
    });
  } catch (err) {
    console.error("[daily-admin-report] cron failed", err);
    return NextResponse.json(
      { ok: false, error: "Internal server error" },
      { status: 500 },
    );
  }
}

// ── HTML escape helper ──────────────────────────────────────────────────

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export { GET as POST };
