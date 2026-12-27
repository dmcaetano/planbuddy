import { it, expect, vi } from "vitest";
import request from "supertest";
import { getTestApp } from "../helpers/testApp.js";
import { getDb } from "../../src/server/db/client.js";
import { env } from "../../src/server/env.js";

vi.mock("../../src/server/ai/index.js", async (load) => {
  const actual = await load<typeof import("../../src/server/ai/index.js")>();
  const { callAiJson } = await import("../../src/server/ai/deepseek.js");
  const { aiChatResponseSchema } = await import("../../src/shared/schemas.js");
  return { ...actual, chatRespond: async () => ({ mode: "deepseek", response: await callAiJson("system", "message", aiChatResponseSchema) }) };
});

it("records provider usage from the actual chat HTTP path", async () => {
  const app = await getTestApp();
  const old = env.OPENROUTER_API_KEY;
  env.OPENROUTER_API_KEY = "test";
  const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ usage: { prompt_tokens: 11, prompt_tokens_details: { cached_tokens: 0 }, completion_tokens: 4, cost: 0.02 }, choices: [{ message: { content: JSON.stringify({ reply: "Hello", specUpdate: null, extractions: [], actions: [] }) } }] })));
  vi.stubGlobal("fetch", fetchMock);
  try {
    const agent = request.agent(app as never);
    await agent.post("/api/auth/signup").set("X-PlanBuddy-Client", "1").send({ email: "usage-chat@example.com", password: "password123" });
    const session = await agent.get("/api/chat/session");
    const result = await agent.post(`/api/chat/session/${session.body.session.id}/messages`).set("X-PlanBuddy-Client", "1").send({ content: "Hello there" });
    expect(result.status).toBe(201);
    await vi.waitFor(async () => {
      const { rows } = await (await getDb()).query<{ feature: string; prompt_tokens: number; cached_tokens: number; cost_usd: string }>("SELECT feature, prompt_tokens, cached_tokens, cost_usd FROM ai_usage WHERE feature = 'chat'");
      expect(rows).toHaveLength(1);
      expect(Number(rows[0].prompt_tokens)).toBe(11);
      expect(Number(rows[0].cached_tokens)).toBe(0);
      expect(Number(rows[0].cost_usd)).toBe(0.02);
    });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).usage).toEqual({ include: true });
  } finally { env.OPENROUTER_API_KEY = old; vi.unstubAllGlobals(); }
});
