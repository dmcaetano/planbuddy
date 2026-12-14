// Follow-up test (chat-agent P16): turn 1 is about X, turn 2 is an elliptical follow-up ("e quanto custa?").
// The LLM and the other-Buddies hub are mocked: we assert what the turn-2 call RECEIVES.
import { describe, expect, it, beforeAll, vi } from "vitest";
import request from "supertest";
import { getTestApp } from "../helpers/testApp.js";

const aiCalls: { message: string; history?: { role: string; content: string }[] }[] = [];
const hubQueries: string[] = [];

vi.mock("../../src/server/ai/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/ai/index.js")>();
  return {
    ...actual,
    chatRespond: vi.fn(async (ctx: { message: string; history?: { role: string; content: string }[] }) => {
      aiCalls.push({ message: ctx.message, history: ctx.history });
      return {
        mode: "demo" as const,
        response: { reply: `Resposta ${aiCalls.length}: o Tasco da Comadre tem mesa para quatro.`, specUpdate: null, extractions: [], actions: [] },
      };
    }),
  };
});
vi.mock("../../src/server/omni/hub.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/server/omni/hub.js")>();
  return { ...actual, otherBuddiesBlock: vi.fn(async (_userId: string, q = "") => { hubQueries.push(q); return ""; }) };
});

const HDR = "X-PlanBuddy-Client";

describe("follow-up test: conversation continuity", () => {
  let app: Awaited<ReturnType<typeof getTestApp>>;
  beforeAll(async () => {
    app = await getTestApp();
  });

  it("turn 2 (elliptical) carries turn 1 and retrieves with the standalone question", async () => {
    const agent = request.agent(app as never);
    await agent.post("/api/auth/signup").set(HDR, "1").send({ email: "followup@example.com", password: "password123" });
    const session = await agent.get("/api/chat/session");
    const url = `/api/chat/session/${session.body.session.id}/messages`;

    const first = await agent.post(url).set(HDR, "1").send({ content: "Tell me about the Tasco da Comadre restaurant" });
    expect(first.status).toBe(201);
    const second = await agent.post(url).set(HDR, "1").send({ content: "e quanto custa?" });
    expect(second.status).toBe(201);

    expect(aiCalls).toHaveLength(2);
    // turn 1 had no history
    expect(aiCalls[0].history ?? []).toHaveLength(0);
    // (a) the turn-2 call carries turn 1: the user text AND the assistant answer
    const h = aiCalls[1].history ?? [];
    expect(h.map((t) => t.role)).toEqual(["user", "assistant"]);
    expect(h[0].content).toContain("Tasco da Comadre");
    expect(h[1].content).toContain("Resposta 1");
    // (b) the retrieval query for turn 2 mentions X, not just the raw follow-up
    expect(hubQueries[1]).toContain("Tasco da Comadre");
    expect(hubQueries[1]).toContain("quanto custa");
    expect(hubQueries[1].length).toBeLessThanOrEqual(200);

    // persisted per session: a refresh (GET) returns the same thread
    const reload = await agent.get("/api/chat/session");
    expect(reload.body.messages.map((m: { role: string }) => m.role)).toEqual(["user", "assistant", "user", "assistant"]);
  });

  it("the prompt for turn 2 contains turn 1 and the continuity rule", async () => {
    const { buildChatSystemPrompt, buildChatUserPrompt } = await import("../../src/server/ai/prompts.js");
    const prompt = buildChatUserPrompt("e quanto custa?", "{}", undefined, [
      { role: "user", content: "Tell me about the Tasco da Comadre restaurant" },
      { role: "assistant", content: "It is a small tasca in Alfama." },
    ]);
    expect(prompt).toContain("Tasco da Comadre");
    expect(prompt).toContain("small tasca in Alfama");
    expect(prompt.indexOf("Tasco da Comadre")).toBeLessThan(prompt.indexOf("e quanto custa?"));
    expect(buildChatSystemPrompt()).toMatch(/resolve pronouns, ellipsis and short follow-ups/);
  });

  it("history is bounded to the last 6 turns and the retrieval query is standalone only for short messages", async () => {
    const { recentTurns, standaloneQuery } = await import("../../src/server/chat/continuity.js");
    const many = Array.from({ length: 20 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `m${i} ${"x".repeat(2000)}` }));
    const turns = recentTurns(many);
    expect(turns).toHaveLength(6);
    expect(turns[0].content.startsWith("m14")).toBe(true);
    expect(turns.every((t) => t.content.length <= 600)).toBe(true);
    const long = "Please recommend a quiet restaurant near the river for four people on Saturday evening";
    expect(standaloneQuery(long, [{ role: "user", content: "other topic" }])).toBe(long);
  });
});
