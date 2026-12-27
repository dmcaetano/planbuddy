import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";
import { callAiJson } from "../../src/server/ai/deepseek.js";
import { env } from "../../src/server/env.js";
const query = vi.fn();
vi.mock("../../src/server/db/client.js", () => ({ getDb: async () => ({ query }) }));
import { recordAiUsage, withAiUsage } from "../../src/server/ai/usage.js";

beforeEach(() => { query.mockReset().mockResolvedValue({ rows: [] }); });
describe("AI usage", () => {
  it("records router-provided cost on a plan model call and attaches it to the job", async () => {
    const origKey = env.OPENROUTER_API_KEY;
    env.OPENROUTER_API_KEY = "test-key";
    const fetch = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body)).usage).toEqual({ include: true });
      return Response.json({
        model: "test/plan",
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 31, prompt_tokens_details: { cached_tokens: 5 }, completion_tokens: 3, cost: 0.0007 },
      });
    });
    vi.stubGlobal("fetch", fetch);
    try {
      const pending: Promise<void>[] = [];
      await expect(withAiUsage("planner", "plan", () =>
        callAiJson("system", "private plan prompt", z.object({ ok: z.boolean() })),
        (work) => pending.push(work), "job-1"
      )).resolves.toEqual({ ok: true });
      await Promise.all(pending);
      expect(query).toHaveBeenCalledTimes(1);
      expect(query.mock.calls[0][1].slice(2)).toEqual(["plan", "test/plan", 31, 5, 3, 0.0007, "job-1", "plan"]);
      expect(JSON.stringify(query.mock.calls[0])).not.toContain("private plan prompt");
    } finally {
      env.OPENROUTER_API_KEY = origKey;
      vi.unstubAllGlobals();
    }
  });
  it("inserts one parameterized row per call, preserves zero and scopes features to one operation", async () => {
    const pending: Promise<void>[] = [];
    await withAiUsage("u", "chat", async () => {
      recordAiUsage({ usage: { prompt_tokens: 0, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens: 3, cost: 0 } }, "fallback");
      await withAiUsage("u", "web_search", async () => recordAiUsage({ model: "web", usage: {} }));
    }, p => pending.push(p));
    await Promise.all(pending);
    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0];
    expect(sql).toContain("VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10), ($11");
    expect(params.slice(2, 8)).toEqual(["chat", "fallback", 0, 0, 3, 0]);
    expect(params.slice(12, 18)).toEqual(["web_search", "web", null, null, null, null]);
    expect(params[8]).toBe(params[18]);
  });
  it("does not wait for writes and catches failures", async () => {
    let reject!: (e: Error) => void;
    query.mockReturnValue(new Promise((_resolve, fail) => { reject = fail; }));
    const pending: Promise<void>[] = [];
    expect(await withAiUsage("u", "chat", async () => { recordAiUsage({ usage: { cost: 1 } }); return 42; }, p => pending.push(p))).toBe(42);
    await vi.waitFor(() => expect(query).toHaveBeenCalled());
    reject(new Error("unavailable"));
    await expect(Promise.all(pending)).resolves.toBeDefined();
  });
});
