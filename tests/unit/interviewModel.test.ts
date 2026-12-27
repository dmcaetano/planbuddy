import { describe, expect, it } from "vitest";
import { ALL_QUESTIONS, ANY_ID, BANK, ROUND_ONE, validateBank } from "../../src/shared/interview/bank.js";
import { CONSTRAINT_TEXTS, DIMENSIONS, DIMENSION_IDS, SENSITIVE_WORDS, evidenceFromText, poleOf } from "../../src/shared/interview/dimensions.js";
import {
  answerFromOptions,
  answeredQuestionIds,
  buildModel,
  diffProjection,
  isFreshProfile,
  knowledgePercent,
  pickRound,
  project,
  type MemoryInput,
  type StoredAnswer,
} from "../../src/shared/interview/model.js";
import { GUESS_TEMPLATES, chooseGuesses, guessEffects, isSafeWording } from "../../src/shared/interview/guesses.js";
import { QUIZ_QUESTIONS } from "../../src/shared/quiz.js";
import { slotsFor, validateWording } from "../../src/shared/interview/wording.js";
import { wordInterviewRound } from "../../src/server/ai/interview.js";

const empty: MemoryInput = { tastes: [], constraints: [], hunches: [], answers: [] };

function answerRound(questions: typeof BANK, picks: Record<string, string[]>): StoredAnswer[] {
  return questions.map((q) => answerFromOptions(q, picks[q.id] ?? [ANY_ID]));
}

describe("question bank", () => {
  it("has at least 40 well-formed bilingual questions and a fixed first round of four", () => {
    expect(validateBank()).toEqual([]);
    expect(BANK.length).toBeGreaterThanOrEqual(40);
    expect(ROUND_ONE).toHaveLength(4);
    for (const q of ALL_QUESTIONS) {
      expect(q.options.length).toBeGreaterThanOrEqual(3);
      expect(q.options.length).toBeLessThanOrEqual(5);
    }
  });

  it("round 1 contains company, contrasting days, food and hard limits", () => {
    expect(ROUND_ONE.map((q) => q.id)).toEqual(["r1.company", "r1.day", "r1.food", "r1.never"]);
    const day = ROUND_ONE[1];
    for (const o of day.options) expect(new Set(o.effects.map((e) => e.dim)).size).toBeGreaterThanOrEqual(2);
    expect(ROUND_ONE[3].hard).toBe(true);
  });

  it("every option of every question maps only to allowed dimensions, canonical texts and the existing constraint texts", () => {
    for (const q of ALL_QUESTIONS) {
      for (const o of q.options) {
        expect(o.label.en.length).toBeGreaterThan(1);
        expect(o.label.pt.length).toBeGreaterThan(1);
        expect(SENSITIVE_WORDS.test(o.label.en) && !q.hard && q.id !== "k.access").toBe(false);
        const ans = answerFromOptions(q, [o.id]);
        for (const e of ans.effects) expect(DIMENSION_IDS).toContain(e.dim);
        const proj = project([ans]);
        for (const t of proj.tastes.values()) {
          const [dim, pole] = t.key.split(":");
          expect(t.interviewKeywords).toBe(poleOf(dim as never, pole === "pos" ? 1 : -1).text);
          expect(t.weight).toBeGreaterThanOrEqual(0.2);
          expect(t.weight).toBeLessThanOrEqual(0.6);
        }
        for (const c of proj.constraints.values()) expect(c.text).toBe(CONSTRAINT_TEXTS[c.key]);
      }
    }
  });

  it("the hard-limits answers reuse the quiz's constraint texts", () => {
    const stairs = ROUND_ONE[3].options.find((o) => o.id === "stairs")!;
    expect(project([answerFromOptions(ROUND_ONE[3], [stairs.id])]).constraints.get("stairs")?.text).toBe("No stairs; step-free access required");
  });
});

describe("question choice", () => {
  it("never repeats an answered question, even across many rounds", () => {
    let answers: StoredAnswer[] = [];
    const seen = new Set<string>();
    for (let r = 0; r < 12; r++) {
      const model = buildModel({ ...empty, answers });
      const pick = pickRound(model, answeredQuestionIds(answers));
      if (pick.done) break;
      for (const q of pick.questions) {
        expect(seen.has(q.id)).toBe(false);
        seen.add(q.id);
      }
      answers = [...answers, ...answerRound(pick.questions, {})];
    }
    expect(seen.size).toBeGreaterThan(10);
  });

  it("returns up to four questions, highest expected information first", () => {
    const pick = pickRound(buildModel(empty), new Set());
    expect(pick.questions).toHaveLength(4);
    expect(pick.done).toBe(false);
  });

  it("asks something different of two different profiles", () => {
    const sea = [answerFromOptions(ROUND_ONE[1], ["sea"]), answerFromOptions(ROUND_ONE[0], ["partner"]), answerFromOptions(ROUND_ONE[2], ["event"]), answerFromOptions(ROUND_ONE[3], [ANY_ID])];
    const family = [answerFromOptions(ROUND_ONE[1], ["trail"]), answerFromOptions(ROUND_ONE[0], ["kids"]), answerFromOptions(ROUND_ONE[2], ["picnic"]), answerFromOptions(ROUND_ONE[3], [ANY_ID])];
    const a = pickRound(buildModel({ ...empty, answers: sea }), answeredQuestionIds(sea)).questions.map((q) => q.id);
    const b = pickRound(buildModel({ ...empty, answers: family }), answeredQuestionIds(family)).questions.map((q) => q.id);
    expect(a).not.toEqual(b);
    // someone who said no kid or pet comes along is not asked about kids
    expect(a.filter((id) => id.startsWith("k."))).toHaveLength(0);
  });

  it("prefers comparisons that separate two or more uncertain dimensions", () => {
    const pick = pickRound(buildModel(empty), new Set());
    expect(pick.questions.some((q) => q.kind === "compare")).toBe(true);
    expect(pick.questions[0].kind).toBe("compare");
  });

  it("stays inside a topic and says when nothing useful is left", () => {
    const pick = pickRound(buildModel(empty), new Set(), { topic: "food" });
    expect(pick.questions.every((q) => q.topic === "food")).toBe(true);
    const all = new Set(ALL_QUESTIONS.map((q) => q.id));
    expect(pickRound(buildModel(empty), all).done).toBe(true);
    expect(pickRound(buildModel(empty), all, { topic: "food", redo: true }).questions.length).toBeGreaterThan(0);
  });

  it("knowledge grows with answers", () => {
    const k0 = knowledgePercent(buildModel(empty));
    const answers = answerRound(ROUND_ONE, { "r1.day": ["sea"], "r1.food": ["event"] });
    const k1 = knowledgePercent(buildModel({ ...empty, answers }));
    expect(k0).toBe(0);
    expect(k1).toBeGreaterThan(20);
  });
});

describe("old quiz rows count as knowledge", () => {
  const quizTastes = QUIZ_QUESTIONS.flatMap((q) => q.options.filter((o) => o.taste).slice(0, 1).map((o) => ({ text: o.taste!.text, polarity: o.taste!.polarity, weight: 0.5, source: "onboarding_quiz" })));

  it("an owner with the old quiz is not treated as a new user and is not asked the same again", () => {
    const fresh = buildModel(empty);
    const known = buildModel({ ...empty, tastes: quizTastes });
    expect(isFreshProfile(fresh, [])).toBe(true);
    expect(isFreshProfile(known, [])).toBe(false);
    expect(knowledgePercent(known)).toBeGreaterThan(knowledgePercent(fresh) + 15);
    const pick = pickRound(known, new Set());
    expect(new Set(pick.clears).has("activity")).toBe(false);
  });

  it("maps quiz text to dimensions the same way the interview does", () => {
    expect(evidenceFromText("nature parks trails scenic", "love", 0.5).some((e) => e.dim === "nature" && e.dir === 1)).toBe(true);
    expect(evidenceFromText("quiet relaxed unhurried", "love", 0.5).some((e) => e.dim === "activity" && e.dir === -1)).toBe(true);
    expect(evidenceFromText("beach coastal waterfront swimming", "love", 0.5).some((e) => e.dim === "sea" && e.dir === 1)).toBe(true);
    expect(evidenceFromText("beach coastal", "avoid", 0.5).some((e) => e.dim === "sea" && e.dir === -1)).toBe(true);
  });

  it("a constraint already in Memory settles the limits dimension", () => {
    const m = buildModel({ ...empty, constraints: [{ text: "Shellfish allergy", source: "typed" }] });
    expect(m.limits.confidence).toBeGreaterThan(0.4);
  });
});

describe("projection into Memory", () => {
  it("opposite answers on one dimension resolve to one pole, never both", () => {
    const a = answerFromOptions(ALL_QUESTIONS.find((q) => q.id === "n.water")!, ["walk"]);
    const proj1 = project([a]);
    expect(proj1.tastes.has("sea:pos")).toBe(true);
    const b = answerFromOptions(ALL_QUESTIONS.find((q) => q.id === "n.sm")!, ["mountain"]);
    const proj2 = project([a, b]);
    expect(proj2.tastes.has("sea:pos")).toBe(false);
    expect(proj2.tastes.has("sea:neg")).toBe(true);
  });

  it("a changed answer touches only its own slots", () => {
    const q = ALL_QUESTIONS.find((x) => x.id === "f.new")!;
    const other = answerFromOptions(ALL_QUESTIONS.find((x) => x.id === "n.walk")!, ["long"]);
    const before = project([other, answerFromOptions(q, ["new"])]);
    const after = project([other, answerFromOptions(q, ["fav"])]);
    const diff = diffProjection(before, after);
    // only the two dimensions this question speaks about change; the walking answer's rows are untouched
    expect(diff.upsertTastes.map((t) => t.key).sort()).toEqual(["cuisine:pos", "novelty:neg"]);
    expect(diff.deleteTasteKeys.sort()).toEqual(["cuisine:neg", "novelty:pos"]);
    expect(diff.upsertConstraints).toEqual([]);
  });

  it("a constraint answer removed on a redo is deleted, an unchanged one is left alone", () => {
    const q = ROUND_ONE[3];
    const before = project([answerFromOptions(q, ["peanuts", "stairs"])]);
    const after = project([answerFromOptions(q, ["stairs"])]);
    const diff = diffProjection(before, after);
    expect(diff.deleteConstraintKeys).toEqual(["peanuts"]);
    expect(diff.upsertConstraints).toEqual([]);
  });
});

describe("assumptions", () => {
  const answers = answerRound(ROUND_ONE, { "r1.day": ["sea"], "r1.food": ["event"] });
  const model = buildModel({ ...empty, answers });

  it("draws up to three guesses from the answers and never about health, allergies, religion, money or relationships", () => {
    const guesses = chooseGuesses(model, answers, ["sea", "foodFocus"], []);
    expect(guesses.length).toBeGreaterThan(0);
    expect(guesses.length).toBeLessThanOrEqual(3);
    for (const t of GUESS_TEMPLATES) {
      expect(isSafeWording(t.text.en)).toBe(true);
      expect(isSafeWording(t.text.pt)).toBe(true);
      for (const e of [...t.yes, ...t.no]) expect(DIMENSIONS[e.dim].guessable).toBe(true);
    }
    expect(guesses[0].id).toBe("sea_lunch");
  });

  it("yes writes the taste, no writes the opposite, sometimes writes a lighter weight", () => {
    const t = GUESS_TEMPLATES.find((x) => x.id === "sea_lunch")!;
    const mk = (answer: "yes" | "no" | "sometimes"): StoredAnswer => {
      const effects = guessEffects(t, answer);
      return { questionId: "g:sea_lunch", kind: "g", optionIds: [answer], effects, constraints: [], dims: [...new Set(effects.map((e) => e.dim))], topic: null };
    };
    const yes = project([mk("yes")]).tastes.get("sea:pos")!;
    const sometimes = project([mk("sometimes")]).tastes.get("sea:pos")!;
    const no = project([mk("no")]);
    expect(yes.weight).toBeGreaterThan(sometimes.weight);
    expect(no.tastes.has("sea:pos")).toBe(false);
    expect(no.tastes.get("culture:pos")?.polarity).toBe("love");
    expect(project([]).tastes.size).toBe(0); // nothing is stored before a tap
  });

  it("does not ask a guess twice and reuses a matching hunch", () => {
    const g = { questionId: "g:sea_lunch", kind: "g" as const, optionIds: ["yes"], effects: guessEffects(GUESS_TEMPLATES[0], "yes"), constraints: [], dims: ["sea" as const], topic: null };
    const again = chooseGuesses(buildModel({ ...empty, answers: [...answers, g] }), [...answers, g], ["sea"], []);
    expect(again.find((x) => x.id === "sea_lunch")).toBeUndefined();
    const withHunch = chooseGuesses(model, answers, ["sea"], [{ id: "h1", text: "likes coastal walks", polarity: "love" }]);
    expect(withHunch.find((x) => x.id === "sea_lunch")?.hunchId).toBe("h1");
  });
});

describe("AI wording", () => {
  const slots = slotsFor(BANK.slice(0, 2));
  const dims = slots[0].dims;
  const good = {
    questions: [
      {
        slot: 0,
        prompt: "Which lunch feels like you?",
        options: [
          { label: "A long table by the water", effects: [{ dim: dims[0], dir: "pos" }, { dim: dims[1], dir: "neg" }] },
          { label: "Something quick on the move", effects: [{ dim: dims[1], dir: "pos" }] },
          { label: "A cosy place near home", effects: [{ dim: dims[2], dir: "neg" }] },
        ],
      },
    ],
    guesses: [{ id: "sea_lunch", text: "A lunch by the sea beats a museum visit." }],
  };

  it("keeps a valid question, maps effects server-side and keeps the bank id", () => {
    const out = validateWording(good, slots, "Any of these", ["sea_lunch"])!;
    expect(out.questions.get(0)?.id).toBe(BANK[0].id);
    expect(out.questions.get(0)?.options.every((o) => o.effects.every((e) => e.s === 0.5))).toBe(true);
    expect(out.guesses.sea_lunch).toBeDefined();
  });

  it("rejects dimensions that were not allowed, sensitive wording, and unknown guess ids", () => {
    const bad = JSON.parse(JSON.stringify(good));
    bad.questions[0].options[0].effects[0].dim = "limits";
    expect(validateWording(bad, slots, "Any of these", [])!.questions.size).toBe(0);
    const sensitive = JSON.parse(JSON.stringify(good));
    sensitive.questions[0].options[1].label = "Because of my allergy";
    expect(validateWording(sensitive, slots, "Any of these", [])!.questions.size).toBe(0);
    expect(validateWording({ ...good, guesses: [{ id: "invented", text: "A made up guess for you." }] }, slots, "Any", ["sea_lunch"])!.guesses).toEqual({});
    expect(validateWording({ nonsense: true }, slots, "Any", [])).toBeNull();
  });

  it("is off, slow or invalid without breaking: returns null", async () => {
    const input = { lang: "en" as const, slots, leanings: [], guessCandidates: [] };
    expect(await wordInterviewRound(input, { enabled: () => false })).toBeNull();
    expect(await wordInterviewRound(input, { enabled: () => true, timeoutMs: 30, call: () => new Promise(() => undefined) })).toBeNull();
    expect(await wordInterviewRound(input, { enabled: () => true, call: async () => { throw new Error("bad json"); } })).toBeNull();
    expect(await wordInterviewRound(input, { enabled: () => true, call: async () => good as never })).not.toBeNull();
  });
});
