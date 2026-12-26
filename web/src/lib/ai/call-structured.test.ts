import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

// Capture every ai_runs insert so tests can assert audit-log rows.
type InsertedRow = Record<string, unknown>;
let inserted: InsertedRow[] = [];
let insertCounter = 0;
/** G24-B: prompt ids the fake FK "knows"; null = every non-null id is accepted. */
let registeredPromptIds: Set<string> | null = null;
let attempted: InsertedRow[] = [];

function fakeSupabase() {
  return {
    from(table: string) {
      if (table !== "ai_runs") throw new Error("unexpected table " + table);
      let payload: InsertedRow = {};
      const api = {
        insert(row: InsertedRow) {
          payload = row;
          return api;
        },
        select(_cols: string) {
          return api;
        },
        async single() {
          attempted.push({ ...payload });
          const pv = payload.prompt_version_id;
          if (registeredPromptIds && typeof pv === "string" && !registeredPromptIds.has(pv)) {
            return { data: null, error: { code: "23503", message: 'insert or update on table "ai_runs" violates foreign key constraint "ai_runs_prompt_version_id_fkey"' } };
          }
          insertCounter += 1;
          const id = `run-${insertCounter}`;
          inserted.push({ id, ...payload });
          return { data: { id }, error: null };
        },
      };
      return api;
    },
  };
}

vi.mock("@/lib/supabase", () => ({
  getSupabaseAdmin: () => fakeSupabase(),
}));

// Import AFTER vi.mock so the module picks up the mock.
import { callStructured, NIL_PROMPT_VERSION_ID, promptVersionIdForRow, structuredMetaFields } from "./call-structured";

const InputSchema = z.object({ q: z.string().min(1) });
const OutputSchema = z.object({ answer: z.string().min(1), score: z.number().min(0).max(100) });

function anthropicResponse(text: string, tokensIn = 100, tokensOut = 50) {
  return {
    ok: true,
    status: 200,
    async text() {
      return "";
    },
    async json() {
      return {
        content: [{ type: "text", text }],
        usage: { input_tokens: tokensIn, output_tokens: tokensOut },
      };
    },
  } as unknown as Response;
}

function errorResponse(status: number, body = "") {
  return {
    ok: false,
    status,
    async text() {
      return body;
    },
    async json() {
      return {};
    },
  } as unknown as Response;
}

beforeEach(() => {
  inserted = [];
  attempted = [];
  insertCounter = 0;
  registeredPromptIds = null;
});

const baseArgs = {
  promptVersionId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  agent: "AIR-004",
  model: "claude-sonnet-5",
  inputSchema: InputSchema,
  outputSchema: OutputSchema,
  input: { q: "hello" },
  systemPrompt: "You are a JSON-emitting assistant.",
  renderUser: (i: { q: string }) => `Question: ${i.q}`,
  purpose: "customer_report",
  apiKey: "test-key",
} as const;

describe("callStructured — happy path", () => {
  it("parses a valid response, writes an ok ai_runs row, returns data", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse(JSON.stringify({ answer: "42", score: 72 }), 120, 40),
    );

    const res = await callStructured({
      ...baseArgs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.data).toEqual({ answer: "42", score: 72 });
    expect(res.runId).toBe("run-1");
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.status).toBe("ok");
    expect(inserted[0]!.tokens_in).toBe(120);
    expect(inserted[0]!.tokens_out).toBe(40);
    expect(inserted[0]!.purpose).toBe("customer_report");
    expect(inserted[0]!.output_hash).toBeTruthy();
    // cost = 120 * 2 / 1M + 40 * 10 / 1M = 0.00024 + 0.0004 = 0.00064 (Sonnet 5 list price, S31-A)
    expect(inserted[0]!.cost_usd).toBeCloseTo(0.00064, 6);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("strips ```json fences before parsing", async () => {
    const fetchImpl = vi.fn(async () =>
      anthropicResponse('```json\n{"answer":"ok","score":50}\n```'),
    );
    const res = await callStructured({
      ...baseArgs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });
    expect(res.ok).toBe(true);
  });
});

describe("callStructured — repair pass", () => {
  it("recovers when first attempt fails schema, second succeeds", async () => {
    const fetchImpl = vi
      .fn()
      // first: missing `score`
      .mockResolvedValueOnce(anthropicResponse('{"answer":"hi"}', 100, 20))
      // second (repair): valid
      .mockResolvedValueOnce(anthropicResponse('{"answer":"hi","score":80}', 30, 10));

    const res = await callStructured({
      ...baseArgs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.data).toEqual({ answer: "hi", score: 80 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.status).toBe("ok");
    // Tokens summed across both attempts.
    expect(inserted[0]!.tokens_in).toBe(130);
    expect(inserted[0]!.tokens_out).toBe(30);

    // The repair prompt must include the previous assistant turn + the
    // error hint so the model can self-correct.
    const secondCallBody = JSON.parse(
      (fetchImpl.mock.calls[1]![1] as { body: string }).body,
    );
    expect(secondCallBody.messages).toHaveLength(3);
    expect(secondCallBody.messages[1].role).toBe("assistant");
    expect(secondCallBody.messages[2].role).toBe("user");
    expect(secondCallBody.messages[2].content).toMatch(/schema validation/i);
  });
});

describe("callStructured — schema fail twice", () => {
  it("returns ok:false with runId + writes schema_fail row", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(anthropicResponse('{"answer":"a"}'))
      .mockResolvedValueOnce(anthropicResponse('{"still":"bad"}'));

    const res = await callStructured({
      ...baseArgs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.runId).toBe("run-1");
    expect(res.reason).toMatch(/schema_fail/);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.status).toBe("schema_fail");
    expect(inserted[0]!.output_hash).toBeNull();
  });
});

describe("callStructured — model error", () => {
  it("writes model_error row and returns runId when fetch throws", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("ECONNRESET");
    });

    const res = await callStructured({
      ...baseArgs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(res.ok).toBe(false);
    if (res.ok) throw new Error("unreachable");
    expect(res.runId).toBe("run-1");
    expect(res.reason).toMatch(/ECONNRESET/);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.status).toBe("model_error");
    expect(inserted[0]!.tokens_in).toBe(0);
    expect(inserted[0]!.tokens_out).toBe(0);
  });

  it("writes model_error row for a non-429 HTTP failure", async () => {
    const fetchImpl = vi.fn(async () => errorResponse(500, "internal server error"));

    const res = await callStructured({
      ...baseArgs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(res.ok).toBe(false);
    expect(inserted[0]!.status).toBe("model_error");
  });

  it("writes rate_limited row for a 429", async () => {
    const fetchImpl = vi.fn(async () => errorResponse(429, ""));

    const res = await callStructured({
      ...baseArgs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(res.ok).toBe(false);
    expect(inserted[0]!.status).toBe("rate_limited");
  });
});

describe("callStructured — input validation", () => {
  it("throws when the input fails inputSchema (programmer error)", async () => {
    const fetchImpl = vi.fn();
    await expect(
      callStructured({
        ...baseArgs,
        input: { q: "" } as unknown as { q: string },
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/inputSchema rejected/);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(inserted).toHaveLength(0);
  });
});

// ── Injected transport (used by the report pipeline's free chain) ──────

describe("callStructured — injected modelCaller", () => {
  it("uses the injected transport instead of fetch and still logs ai_runs", async () => {
    const fetchImpl = vi.fn();
    const seen: Array<{ model: string; turns: number }> = [];

    const res = await callStructured({
      ...baseArgs,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      modelCaller: async ({ model, messages }) => {
        seen.push({ model, turns: messages.length });
        return {
          ok: true,
          text: JSON.stringify({ answer: "42", score: 72 }),
          tokensIn: 11,
          tokensOut: 7,
        };
      },
    });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(res.ok).toBe(true);
    expect(seen).toEqual([{ model: "claude-sonnet-5", turns: 1 }]);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.status).toBe("ok");
    expect(inserted[0]!.tokens_in).toBe(11);
  });

  it("W1: records the provider / model that ANSWERED and its real price — never the nominal Claude label", async () => {
    const res = await callStructured({
      ...baseArgs,
      model: "claude-opus-5#synthesis",
      modelCaller: async () => ({
        ok: true as const,
        text: JSON.stringify({ answer: "42", score: 72 }),
        tokensIn: 10_000,
        tokensOut: 1_000,
        provider: "deepinfra",
        model: "deepseek-ai/DeepSeek-V3.2",
      }),
    });
    expect(res.ok).toBe(true);
    expect(res.servedBy).toEqual({ provider: "deepinfra", model: "deepseek-ai/DeepSeek-V3.2" });
    expect(inserted[0]!.model).toBe("deepinfra:deepseek-ai/DeepSeek-V3.2");
    // DeepInfra V3.2 $0.26 / $0.38 per 1M — not Opus $5 / $25
    expect(inserted[0]!.cost_usd).toBeCloseTo(0.0026 + 0.00038, 8);
  });

  it("W1: a transport-reported cost wins; repair-pass costs are summed; the accepted answer's model is recorded", async () => {
    let call = 0;
    const res = await callStructured({
      ...baseArgs,
      modelCaller: async () => {
        call += 1;
        return call === 1
          ? { ok: true as const, text: "not json", tokensIn: 5, tokensOut: 5, provider: "deepinfra", model: "deepseek-ai/DeepSeek-V4-Flash", costUsd: 0.001 }
          : { ok: true as const, text: JSON.stringify({ answer: "42", score: 30 }), tokensIn: 5, tokensOut: 5, provider: "gemini", model: "gemini-2.5-flash", costUsd: 0.002 };
      },
    });
    expect(res.ok).toBe(true);
    expect(inserted[0]!.model).toBe("gemini:gemini-2.5-flash");
    expect(inserted[0]!.cost_usd).toBeCloseTo(0.003, 8);
  });

  it("W1 / G37: an injected transport that names no model costs 0 and is 'unattributed' — never the caller's Claude label", async () => {
    await callStructured({
      ...baseArgs,
      modelCaller: async () => ({ ok: true as const, text: JSON.stringify({ answer: "42", score: 72 }), tokensIn: 1_000_000, tokensOut: 1_000_000 }),
    });
    expect(inserted[0]!.model).toBe("unattributed");
    expect(inserted[0]!.cost_usd).toBe(0);
  });

  it("G37: a refused / failed dispatcher call is logged 'unserved' (not 'claude-opus-5#synthesis'); a known attempt is logged as provider:model", async () => {
    await callStructured({
      ...baseArgs,
      model: "claude-opus-5#synthesis",
      modelCaller: async () => ({ ok: false as const, status: "model_error" as const, reason: "report US$0.50 limit reached" }),
    });
    expect(inserted[0]!.model).toBe("unserved");
    expect(inserted[0]!).toMatchObject({ status: "model_error", cost_usd: 0 });
    await callStructured({
      ...baseArgs,
      model: "claude-opus-5#synthesis",
      modelCaller: async () => ({ ok: false as const, status: "rate_limited" as const, reason: "429", provider: "deepinfra", model: "zai-org/GLM-5.3-Flash" }),
    });
    expect(inserted[1]!.model).toBe("deepinfra:zai-org/GLM-5.3-Flash");
    await callStructured({
      ...baseArgs,
      model: "claude-opus-5#synthesis",
      modelCaller: async () => ({ ok: true as const, text: "   ", provider: "deepinfra", model: "deepseek-ai/DeepSeek-V3.2" }),
    });
    expect(inserted[2]!.model).toBe("deepinfra:deepseek-ai/DeepSeek-V3.2");
    for (const row of inserted) expect(String(row.model)).not.toMatch(/claude/);
  });

  it("W1: structuredMetaFields uses real usage when reported, the chars/4 estimate otherwise", () => {
    expect(structuredMetaFields({ provider: "deepinfra", model: "m", tokensIn: 120, tokensOut: 30, costUsd: 0.01 }, 400, "x".repeat(40))).toEqual({ tokensIn: 120, tokensOut: 30, provider: "deepinfra", model: "m", costUsd: 0.01 });
    expect(structuredMetaFields(null, 400, "x".repeat(40))).toEqual({ tokensIn: 100, tokensOut: 10 });
  });

  it("runs the repair pass through the injected transport", async () => {
    let call = 0;
    const res = await callStructured({
      ...baseArgs,
      modelCaller: async ({ messages }) => {
        call += 1;
        return {
          ok: true,
          text:
            call === 1
              ? "here you go: not json"
              : JSON.stringify({ answer: "42", score: 30 }),
          tokensIn: messages.length,
          tokensOut: 1,
        };
      },
    });

    expect(call).toBe(2);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.data.score).toBe(30);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.status).toBe("ok");
  });

  it("records schema_fail when the injected transport never returns valid JSON", async () => {
    const res = await callStructured({
      ...baseArgs,
      modelCaller: async () => ({ ok: true as const, text: "nope" }),
    });

    expect(res.ok).toBe(false);
    expect(inserted[0]!.status).toBe("schema_fail");
  });

  it("treats a throwing transport as a model_error", async () => {
    const res = await callStructured({
      ...baseArgs,
      modelCaller: async () => {
        throw new Error("chain exhausted");
      },
    });

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.reason).toMatch(/chain exhausted/);
    expect(inserted[0]!.status).toBe("model_error");
  });

  it("treats an empty completion as a model_error", async () => {
    const res = await callStructured({
      ...baseArgs,
      modelCaller: async () => ({ ok: true as const, text: "   " }),
    });

    expect(res.ok).toBe(false);
    expect(inserted[0]!.status).toBe("model_error");
  });
});

// G23-A fix (b): an output cut short by its token budget is rewound to its
// last complete value before the parse — one call, `overrun: true`, no
// repair pass; a cut answer the salvage cannot validate still goes to the
// repair pass and the final result carries the overrun flag either way.
describe("callStructured — truncated output salvage (G23-A)", () => {
  const Prose = z.object({ answer: z.string().min(1), score: z.number().min(0).max(100), body: z.string().min(1).optional() });

  it("salvages a response cut inside a prose value: ok on the first call, overrun flagged, no repair turn", async () => {
    let calls = 0;
    const full = JSON.stringify({ answer: "42", score: 72, body: "Sentence one. Sentence two. Sentence thr" });
    const res = await callStructured({ ...baseArgs, outputSchema: Prose, modelCaller: async () => { calls += 1; return { ok: true, text: full.slice(0, full.length - 2) }; } });
    expect(calls).toBe(1);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.overrun).toBe(true);
      expect(res.data.body).toBe("Sentence one. Sentence two.");
    }
    expect(inserted[0]!.status).toBe("ok");
  });

  it("a cut the salvage cannot validate still runs the repair pass; the repaired result keeps overrun: true", async () => {
    let calls = 0;
    const res = await callStructured({ ...baseArgs, outputSchema: Prose, modelCaller: async () => { calls += 1; return { ok: true, text: calls === 1 ? `{"answer": "fo` : JSON.stringify({ answer: "42", score: 10 }) }; } });
    expect(calls).toBe(2);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.overrun).toBe(true);
  });

  it("a clean first answer carries overrun: false", async () => {
    const res = await callStructured({ ...baseArgs, modelCaller: async () => ({ ok: true, text: JSON.stringify({ answer: "42", score: 72 }) }) });
    expect(res.ok && res.overrun).toBe(false);
  });
});

// ── G24-B: the ai_runs row always lands (prompt_version_id NULL when unregistered) ──

describe("callStructured — prompt_version_id integrity (G24-B)", () => {
  const okFetch = () => vi.fn(async () => anthropicResponse(JSON.stringify({ answer: "42", score: 72 }))) as unknown as typeof fetch;

  it("promptVersionIdForRow: a real uuid passes through; NIL, empty and non-uuid become NULL", () => {
    expect(promptVersionIdForRow("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa")).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(promptVersionIdForRow(NIL_PROMPT_VERSION_ID)).toBeNull();
    expect(promptVersionIdForRow("")).toBeNull();
    expect(promptVersionIdForRow("local-123")).toBeNull();
    expect(promptVersionIdForRow(undefined)).toBeNull();
  });

  it("a registered id is written as-is (the register-on-first-use path)", async () => {
    registeredPromptIds = new Set(["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"]);
    const res = await callStructured({ ...baseArgs, fetchImpl: okFetch() });
    expect(res.ok).toBe(true);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.prompt_version_id).toBe("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    expect(attempted).toHaveLength(1);
  });

  it("the NIL placeholder is written as NULL in ONE insert — the row is never dropped", async () => {
    registeredPromptIds = new Set();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await callStructured({ ...baseArgs, promptVersionId: NIL_PROMPT_VERSION_ID, fetchImpl: okFetch() });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.runId).toBe("run-1");
    expect(attempted).toHaveLength(1);
    expect(inserted[0]!.prompt_version_id).toBeNull();
    expect(inserted[0]!.status).toBe("ok");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("an unregistered (stale) uuid rejected by the FK is retried once with NULL and still yields a real runId", async () => {
    registeredPromptIds = new Set(["11111111-1111-4111-8111-111111111111"]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const res = await callStructured({ ...baseArgs, promptVersionId: "22222222-2222-4222-8222-222222222222", fetchImpl: okFetch() });
    expect(res.ok).toBe(true);
    if (!res.ok) throw new Error("unreachable");
    expect(res.runId).toBe("run-1");
    expect(attempted).toHaveLength(2);
    expect(attempted[0]!.prompt_version_id).toBe("22222222-2222-4222-8222-222222222222");
    expect(attempted[1]!.prompt_version_id).toBeNull();
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.prompt_version_id).toBeNull();
    expect(inserted[0]!.tokens_in).toBe(100);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/not registered — writing NULL/);
    warn.mockRestore();
  });

  it("a failed call (model_error) also lands with NULL — every terminal status keeps its row", async () => {
    registeredPromptIds = new Set();
    const fetchImpl = vi.fn(async () => errorResponse(500, "boom")) as unknown as typeof fetch;
    const res = await callStructured({ ...baseArgs, promptVersionId: NIL_PROMPT_VERSION_ID, fetchImpl });
    expect(res.ok).toBe(false);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]!.prompt_version_id).toBeNull();
    expect(inserted[0]!.status).toBe("model_error");
  });
});

describe("ai_runs evidence_ids (G42)", () => {
  it("keeps uuids and drops readable ids, so the uuid[] column never rejects the row", async () => {
    const ev = "11111111-2222-4333-8444-555555555555";
    const before = inserted.length;
    await callStructured({
      ...baseArgs,
      evidenceIds: ["ev-12", ev],
      modelCaller: async () => ({ ok: true, text: JSON.stringify({ answer: "42", score: 72 }), tokensIn: 1, tokensOut: 1 }),
    });
    expect(inserted.slice(before).at(-1)?.evidence_ids).toEqual([ev]);
  });
});
