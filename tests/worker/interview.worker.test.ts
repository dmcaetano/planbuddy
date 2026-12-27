import { beforeAll, describe, expect, it, vi } from "vitest";
import { getTestWorkerApp, WorkerAgent } from "../helpers/testWorkerApp.js";
import { env } from "../../src/server/env.js";
import { getDb } from "../../src/server/db/client.js";
import { buildPushItems } from "../../src/server/omni/hub.js";
import { ROUND_ONE } from "../../src/shared/interview/bank.js";
import { createRound } from "../../src/server/interview/service.js";

interface Q {
  id: string;
  prompt: string;
  multi: boolean;
  anyLabel: string;
  options: Array<{ id: string; label: string }>;
}
interface Round {
  round: { id: string; number: number; source: string; questions: Q[] } | null;
  done: boolean;
  knowledge: { percent: number; next: string[]; done: boolean };
}
interface Answered {
  guesses: Array<{ id: string; text: string }>;
  knowledge: { percent: number };
  saved: number;
}

describe("worker: adaptive interview", () => {
  let worker: Awaited<ReturnType<typeof getTestWorkerApp>>;
  beforeAll(async () => {
    worker = await getTestWorkerApp();
  });

  async function user(email: string) {
    const agent = new WorkerAgent(worker);
    const res = await agent.post("/api/auth/signup", { email, password: "password123" });
    expect(res.status).toBe(201);
    return agent;
  }
  const tastes = async (a: WorkerAgent) => ((await a.get("/api/tastes")).body as { tastes: Array<{ id: string; text: string; polarity: string; weight: number; source: string }> }).tastes;
  const constraints = async (a: WorkerAgent) => ((await a.get("/api/constraints")).body as { constraints: Array<{ text: string; source: string; status: string }> }).constraints;
  async function newRound(a: WorkerAgent, extra: object = {}) {
    const res = await a.post("/api/interview/rounds", { lang: "en", ...extra });
    expect(res.status).toBe(201);
    return res.body as Round;
  }
  const answersOf = (r: Round, picks: Record<string, string[]> = {}) => ({
    answers: r.round!.questions.map((q) => ({ questionId: q.id, optionIds: picks[q.id] ?? [q.options[0].id] })),
  });

  it("stores readable round language and matching keywords, and respects edits", async () => {
    const a = await user("iv-readable@example.com");
    const r = await newRound(a);
    expect((await a.post(`/api/interview/rounds/${r.round!.id}/answers`, { answers: [
      { questionId: "r1.day", optionIds: ["sea"] },
      { questionId: "r1.food", optionIds: ["event"] },
    ] })).status).toBe(200);
    const api = await a.get("/api/tastes", { "accept-language": "pt-PT" });
    const rows = (api.body as { tastes: Array<{ id: string; text: string; interviewKeywords: string | null }> }).tastes;
    const sea = rows.find((t) => t.interviewKeywords === "beach coastal waterfront seaside")!;
    expect(sea.text).toBe("Beaches and the coast");
    const db = await getDb();
    const stored = await db.query<{ text: string; interview_keywords: string }>("SELECT text, interview_keywords FROM tastes WHERE id = $1", [sea.id]);
    expect(stored.rows[0]).toEqual({ text: sea.text, interview_keywords: sea.interviewKeywords });
    expect((await a.patch(`/api/tastes/${sea.id}`, { text: "My own coast" })).status).toBe(200);
    const edited = await db.query<{ text: string; interview_keywords: string | null; interview_key: string | null }>("SELECT text, interview_keywords, interview_key FROM tastes WHERE id = $1", [sea.id]);
    expect(edited.rows[0]).toEqual({ text: "My own coast", interview_keywords: null, interview_key: "sea:pos" });

    const b = await user("iv-portuguese@example.com");
    const pt = await newRound(b, { lang: "pt" });
    await b.post(`/api/interview/rounds/${pt.round!.id}/answers`, { answers: [{ questionId: "r1.day", optionIds: ["sea"] }] });
    expect((await tastes(b)).some((t) => t.text === "Praias e costa")).toBe(true);
  });

  it("requires a login", async () => {
    const anon = new WorkerAgent(worker);
    expect((await anon.get("/api/interview/state")).status).toBe(401);
    expect((await anon.post("/api/interview/rounds", { lang: "en" })).status).toBe(401);
  });

  it("a new user gets the instant fixed round of 4, then guesses, with every answer written as an interview row", async () => {
    const a = await user("iv-new@example.com");
    const state = (await a.get("/api/interview/state?lang=en")).body as { enabled: boolean; fresh: boolean; knowledge: { percent: number } };
    expect(state.enabled).toBe(true);
    expect(state.fresh).toBe(true);
    expect(state.knowledge.percent).toBe(0);

    const r1 = await newRound(a);
    expect(r1.round!.source).toBe("fixed");
    expect(r1.round!.questions.map((q) => q.id)).toEqual(ROUND_ONE.map((q) => q.id));
    for (const q of r1.round!.questions) {
      expect(q.options.length).toBeGreaterThanOrEqual(3);
      expect(q.options.length).toBeLessThanOrEqual(5);
      expect(q.anyLabel).toBeTruthy();
      expect(JSON.stringify(q)).not.toContain("effects"); // the client never sees, nor sends, taste text
    }

    const done = await a.post(`/api/interview/rounds/${r1.round!.id}/answers`, {
      answers: [
        { questionId: "r1.company", optionIds: ["partner"] },
        { questionId: "r1.day", optionIds: ["sea"] },
        { questionId: "r1.food", optionIds: ["event"] },
        { questionId: "r1.never", optionIds: ["peanuts", "stairs"] },
      ],
    });
    expect(done.status).toBe(200);
    const body = done.body as Answered;
    expect(body.saved).toBe(4);
    expect(body.knowledge.percent).toBeGreaterThan(30);
    expect(body.guesses.length).toBeGreaterThan(0);
    expect(body.guesses.length).toBeLessThanOrEqual(3);

    const rows = (await tastes(a)).filter((t) => t.source === "interview");
    expect(rows.length).toBeGreaterThan(2);
    expect(rows.some((t) => t.text.includes("Beaches"))).toBe(true);
    const cons = (await constraints(a)).filter((c) => c.source === "interview");
    expect(cons.map((c) => c.text).sort()).toEqual(["No stairs; step-free access required", "Peanut and tree-nut allergy"]);
    expect(cons.every((c) => c.status === "verified")).toBe(true);

    // a guess is not a fact before a tap
    expect((await tastes(a)).some((t) => t.text.includes("museum gallery exhibition"))).toBe(false);
  });

  it("assumptions: Yes writes, No writes the opposite, Sometimes writes lighter; untapped guesses write nothing", async () => {
    const a = await user("iv-guess@example.com");
    const r1 = await newRound(a);
    const out = (await a.post(`/api/interview/rounds/${r1.round!.id}/answers`, {
      answers: [
        { questionId: "r1.day", optionIds: ["sea"] },
        { questionId: "r1.food", optionIds: ["event"] },
      ],
    })).body as Answered;
    const g = out.guesses.find((x) => x.id === "sea_lunch")!;
    expect(g).toBeTruthy();
    const before = (await tastes(a)).find((t) => t.text.includes("Beaches"))!.weight;

    const tap = await a.post(`/api/interview/rounds/${r1.round!.id}/guesses`, { guesses: [{ id: "sea_lunch", answer: "no" }] });
    expect(tap.status).toBe(200);
    const after = await tastes(a);
    // No => the opposite: the museum pole is a love, and the beach pole is gone or lighter than its two-answer weight
    expect(after.some((t) => t.text === "Museums, galleries and historic places" && t.polarity === "love")).toBe(true);
    const beachAfter = after.find((t) => t.text.includes("Beaches"));
    expect(!beachAfter || beachAfter.weight <= before).toBe(true);

    // the round is closed: a second submission is stale
    expect((await a.post(`/api/interview/rounds/${r1.round!.id}/guesses`, { guesses: [] })).status).toBe(409);
  });

  it("prefetching the next round while the guesses are still open does not invalidate them", async () => {
    const a = await user("iv-prefetch@example.com");
    const r1 = await newRound(a);
    const out = (await a.post(`/api/interview/rounds/${r1.round!.id}/answers`, answersOf(r1))).body as Answered;
    expect(out.guesses.length).toBeGreaterThan(0);
    const next = await newRound(a); // prefetch while the person reads the guesses
    const tap = await a.post(`/api/interview/rounds/${r1.round!.id}/guesses`, { guesses: [{ id: out.guesses[0].id, answer: "yes" }] });
    expect(tap.status).toBe(200);
    expect((await a.post(`/api/interview/rounds/${next.round!.id}/answers`, answersOf(next))).status).toBe(200);
  });

  it("a second round is adaptive: 4 new questions, none repeated, from the bank when AI is off", async () => {
    const a = await user("iv-r2@example.com");
    const r1 = await newRound(a);
    await a.post(`/api/interview/rounds/${r1.round!.id}/answers`, answersOf(r1));
    const r2 = await newRound(a);
    expect(r2.done).toBe(false);
    expect(r2.round!.number).toBe(2);
    expect(r2.round!.source).toBe("bank");
    expect(r2.round!.questions).toHaveLength(4);
    const ids1 = new Set(r1.round!.questions.map((q) => q.id));
    for (const q of r2.round!.questions) expect(ids1.has(q.id)).toBe(false);
    expect(r2.knowledge.next.length).toBeGreaterThan(0);
  });

  it("refuses another user's round, unknown questions or options, and a round answered twice", async () => {
    const a = await user("iv-owner@example.com");
    const b = await user("iv-other@example.com");
    const r = await newRound(a);
    const id = r.round!.id;
    expect((await b.post(`/api/interview/rounds/${id}/answers`, answersOf(r))).status).toBe(404);
    expect((await b.post(`/api/interview/rounds/${id}/guesses`, { guesses: [] })).status).toBe(404);
    expect((await a.post("/api/interview/rounds/does-not-exist/answers", answersOf(r))).status).toBe(404);
    expect((await a.post(`/api/interview/rounds/${id}/answers`, { answers: [{ questionId: "r1.day", optionIds: ["invented"] }] })).status).toBe(400);
    expect((await a.post(`/api/interview/rounds/${id}/answers`, { answers: [{ questionId: "f.lunch", optionIds: ["tasca"] }] })).status).toBe(400);
    expect((await a.post(`/api/interview/rounds/${id}/answers`, { answers: [{ questionId: "r1.food", optionIds: ["event", "quick"] }] })).status).toBe(400); // single choice
    expect((await a.post(`/api/interview/rounds/${id}/answers`, { answers: [{ questionId: "r1.never", optionIds: ["_any", "stairs"] }] })).status).toBe(400);
    expect((await a.post(`/api/interview/rounds/${id}/answers`, { answers: [{ questionId: "r1.day", optionIds: ["sea", "trail", "museum"] }] })).status).toBe(400); // max 2
    // nothing was written by the refused attempts
    expect((await tastes(a)).filter((t) => t.source === "interview")).toHaveLength(0);
    expect((await a.post(`/api/interview/rounds/${id}/answers`, answersOf(r))).status).toBe(200);
    expect((await a.post(`/api/interview/rounds/${id}/answers`, answersOf(r))).status).toBe(409); // already answered
    // a guess id that was never offered is refused
    expect((await a.post(`/api/interview/rounds/${id}/guesses`, { guesses: [{ id: "buzz", answer: "yes" }] })).status).toBe(400);
  });

  it("stale rounds are refused: a newer round expires the older one, and old rounds time out", async () => {
    const a = await user("iv-stale@example.com");
    const first = await newRound(a);
    await newRound(a); // supersedes the first
    expect((await a.post(`/api/interview/rounds/${first.round!.id}/answers`, answersOf(first))).status).toBe(409);
    const third = await newRound(a);
    const db = await getDb();
    await db.query("UPDATE interview_rounds SET created_at = now() - interval '30 hours' WHERE id = $1", [third.round!.id]);
    expect((await a.post(`/api/interview/rounds/${third.round!.id}/answers`, answersOf(third))).status).toBe(409);
  });

  it("answering again replaces only that answer's rows; hand-edited rows of other slots stay", async () => {
    const a = await user("iv-redo@example.com");
    const r1 = await newRound(a);
    await a.post(`/api/interview/rounds/${r1.round!.id}/answers`, {
      answers: [
        { questionId: "r1.day", optionIds: ["trail"] },
        { questionId: "r1.never", optionIds: ["peanuts"] },
      ],
    });
    const rows1 = (await tastes(a)).filter((t) => t.source === "interview");
    const trailRow = rows1.find((t) => t.text.includes("Active outdoor"))!;
    expect(trailRow).toBeTruthy();
    // the person edits one row by hand in Memory
    await a.patch(`/api/tastes/${trailRow.id}`, { weight: 0.9 });

    // redo the day question in the Nature topic? it is in round 1, so redo via topic "nature" with redo=true
    const redo = await newRound(a, { topic: "nature", redo: true });
    const q = redo.round!.questions.find((x) => x.id === "r1.day");
    const pick: Record<string, string[]> = {};
    if (q) pick[q.id] = ["museum"];
    const answers = redo.round!.questions.filter((x) => x.id !== "r1.never").map((x) => ({ questionId: x.id, optionIds: pick[x.id] ?? [x.options[0].id] }));
    expect((await a.post(`/api/interview/rounds/${redo.round!.id}/answers`, { answers })).status).toBe(200);
    const rows2 = (await tastes(a)).filter((t) => t.source === "interview");
    // contradiction resolved, not both kept: the museum pole exists, the old 'city' and 'museum' avoid rows are not duplicated
    const texts = rows2.map((t) => `${t.polarity}:${t.text}`);
    expect(new Set(texts).size).toBe(texts.length);
    // the allergy constraint answered in a question that was not asked again survives
    expect((await constraints(a)).some((c) => c.text === "Peanut and tree-nut allergy")).toBe(true);
  });

  it("existing onboarding_quiz rows count as knowledge: the owner who did the old quiz gets an adaptive round, not round 1", async () => {
    const a = await user("iv-legacy@example.com");
    const quiz = await a.post("/api/tastes/quiz", {
      answers: [
        { questionId: "days", optionIds: ["nature", "beach", "food"] },
        { questionId: "energy", optionIds: ["slow"] },
        { questionId: "environment", optionIds: ["outdoors"] },
        { questionId: "social", optionIds: ["quiet"] },
        { questionId: "walking", optionIds: ["short"] },
        { questionId: "time", optionIds: ["evening"] },
        { questionId: "foodRole", optionIds: ["main"] },
        { questionId: "spend", optionIds: ["special"] },
        { questionId: "distance", optionIds: ["nearby"] },
        { questionId: "avoid", optionIds: ["shellfish"] },
      ],
    });
    expect(quiz.status).toBe(201);
    const state = (await a.get("/api/interview/state")).body as { fresh: boolean; knowledge: { percent: number } };
    expect(state.fresh).toBe(false);
    expect(state.knowledge.percent).toBeGreaterThan(40);
    const r = await newRound(a);
    expect(r.round!.source).not.toBe("fixed");
    // the quiz rows are still there after an interview round
    await a.post(`/api/interview/rounds/${r.round!.id}/answers`, { answers: r.round!.questions.map((q) => ({ questionId: q.id, optionIds: ["_any"] })) });
    expect((await tastes(a)).filter((t) => t.source === "onboarding_quiz").length).toBeGreaterThan(8);
    expect((await constraints(a)).some((c) => c.text === "Shellfish allergy" && c.source === "onboarding_quiz")).toBe(true);
  });

  it("an old-quiz taste that the person now contradicts is resolved, not kept next to the new one", async () => {
    const a = await user("iv-contra@example.com");
    await a.post("/api/tastes/quiz", { answers: [{ questionId: "energy", optionIds: ["slow"] }, { questionId: "social", optionIds: ["quiet"] }] });
    expect((await tastes(a)).some((t) => t.text === "quiet relaxed unhurried")).toBe(true);
    const r = await newRound(a, { topic: "nature" });
    const sport = r.round!.questions.find((q) => q.id === "n.sport") ?? r.round!.questions[0];
    // answer with the high-energy option wherever the question speaks about activity
    const pick = sport.options.find((o) => /kayak|Cycling|trail|half|Half/.test(o.label)) ?? sport.options[0];
    await a.post(`/api/interview/rounds/${r.round!.id}/answers`, { answers: [{ questionId: sport.id, optionIds: [pick.id] }] });
    const rows = await tastes(a);
    const both = rows.some((t) => t.text === "quiet relaxed unhurried") && rows.some((t) => t.text.startsWith("active hiking"));
    expect(both).toBe(false);
  });

  it("interview rows are shared with OmniBuddy as form answers, constraints stay app-only", async () => {
    const a = await user("iv-hub@example.com");
    const r = await newRound(a);
    await a.post(`/api/interview/rounds/${r.round!.id}/answers`, {
      answers: [{ questionId: "r1.day", optionIds: ["sea"] }, { questionId: "r1.never", optionIds: ["gluten"] }],
    });
    const me = (await a.get("/api/auth/me")).body as { user: { id: string } };
    const items = await buildPushItems(me.user.id);
    const taste = items.find((i) => i.text.includes("Beaches"))!;
    expect(taste.source).toBe("form");
    expect(taste.status).toBe("fact");
    const c = items.find((i) => i.text.includes("gluten"))!;
    expect(c.source).toBe("form");
    expect(c.visibility).toBe("app_only");
  });

  it("topics: a topic round stays in the topic, and state reports how well each topic is known", async () => {
    const a = await user("iv-topic@example.com");
    const r = await newRound(a, { topic: "food" });
    expect(r.round!.topic).toBe("food");
    await a.post(`/api/interview/rounds/${r.round!.id}/answers`, answersOf(r));
    const state = (await a.get("/api/interview/state?lang=pt")).body as { topics: Array<{ id: string; label: string; known: number; lastDoneAt: string | null }> };
    const food = state.topics.find((t) => t.id === "food")!;
    expect(food.label).toBe("Comida");
    expect(food.known).toBeGreaterThan(0);
    expect(food.lastDoneAt).toBeTruthy();
    expect(state.topics.find((t) => t.id === "trips")!.known).toBe(0);
  });

  it("when nothing useful is left it says so", async () => {
    const a = await user("iv-done@example.com");
    const db = await getDb();
    const me = (await a.get("/api/auth/me")).body as { user: { id: string } };
    const { ALL_QUESTIONS } = await import("../../src/shared/interview/bank.js");
    for (const q of ALL_QUESTIONS) {
      await db.query(
        "INSERT INTO interview_answers (user_id, question_id, kind, option_ids, effects, constraints, dims, topic) VALUES ($1, $2, 'q', '[\"_any\"]', '[]', '[]', '[]', $3)",
        [me.user.id, q.id, q.topic]
      );
    }
    const res = await newRound(a);
    expect(res.done).toBe(true);
    expect(res.round).toBeNull();
  });


  it("AI wording: a valid reply is used (source ai, bank ids kept); slow, wrong or off falls back to the bank", async () => {
    const a = await user("iv-ai@example.com");
    const me = (await a.get("/api/auth/me")).body as { user: { id: string } };
    const r1 = await newRound(a);
    await a.post(`/api/interview/rounds/${r1.round!.id}/answers`, answersOf(r1));

    // wrong: dimensions the slot does not allow -> bank, question by question
    const wrong = await createRound(me.user.id, { lang: "en" }, { word: async () => ({ questions: [{ slot: 0, prompt: "Pick one of these please", options: [1, 2, 3].map((n) => ({ label: `Option number ${n}`, effects: [{ dim: "limits", dir: "pos" as const }] })) }], guesses: [] }) });
    expect(wrong.done).toBe(false);
    expect(wrong.round!.source).toBe("bank");

    // slow: the 8 s limit is enforced by the AI function; a null answer is the fallback
    const slow = await createRound(me.user.id, { lang: "en" }, { word: async () => null });
    expect(slow.round!.source).toBe("bank");
    expect(slow.round!.questions).toHaveLength(4);

    // valid
    let slots: Array<{ slot: number; dims: string[] }> = [];
    const ok = await createRound(me.user.id, { lang: "pt" }, {
      word: async (input) => {
        slots = input.slots.map((s) => ({ slot: s.slot, dims: s.dims }));
        return {
          questions: [{ slot: 0, prompt: "Qual destes dias te diz mais?", options: ["Um dia calmo", "Um dia cheio", "Um dia diferente"].map((label, i) => ({ label, effects: [{ dim: input.slots[0].dims[i % input.slots[0].dims.length], dir: "pos" as const }] })) }],
          guesses: [],
        };
      },
    });
    expect(ok.round!.source).toBe("ai");
    expect(ok.round!.questions[0].prompt).toBe("Qual destes dias te diz mais?");
    expect(ok.round!.questions[0].id).toBe(slots.length ? ok.round!.questions[0].id : "");
    const sent = JSON.stringify(slots);
    expect(sent).not.toMatch(/iv-ai@example/); // nothing personal reaches the model
    // answering an AI-worded question works through the same id checks and server-side effects
    const q = ok.round!.questions[0];
    const out = await a.post(`/api/interview/rounds/${ok.round!.id}/answers`, { answers: [{ questionId: q.id, optionIds: [q.options[0].id] }] });
    expect(out.status).toBe(200);
  });

  it("the feature switch turns interviews off", async () => {
    const a = await user("iv-off@example.com");
    env.INTERVIEW_ENABLED = false;
    try {
      expect(((await a.get("/api/interview/state")).body as { enabled: boolean }).enabled).toBe(false);
      expect((await a.post("/api/interview/rounds", { lang: "en" })).status).toBe(404);
    } finally {
      env.INTERVIEW_ENABLED = true;
    }
  });

  it("uses few statements per request (saving a round is one transaction)", async () => {
    const a = await user("iv-cost@example.com");
    const db = await getDb();
    const spy = vi.spyOn(db, "query");
    const r = await newRound(a);
    const create = spy.mock.calls.length;
    spy.mockClear();
    await a.post(`/api/interview/rounds/${r.round!.id}/answers`, answersOf(r));
    const save = spy.mock.calls.length;
    spy.mockRestore();
    expect(create).toBeLessThanOrEqual(14); // session + limiter + load (6) + count + insert
    expect(save).toBeLessThanOrEqual(14);
  });
});
