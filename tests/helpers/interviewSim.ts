// Simulation harness: invented people with known tastes answer the old fixed quiz and the new adaptive
// interview; the real plan-engine scorer (scoring.ts participantFit) ranks twelve invented day types from
// the Memory rows each produced. Truth = what the person's latent tastes say, independent of any taste text.
import { QUIZ_QUESTIONS } from "../../src/shared/quiz.js";
import { ROUND_ONE } from "../../src/shared/interview/bank.js";
import type { BankQuestion } from "../../src/shared/interview/bank.js";
import { DIMENSION_IDS, DIMENSIONS, type DimensionId } from "../../src/shared/interview/dimensions.js";
import { answerFromOptions, answeredQuestionIds, buildModel, pickRound, project, type StoredAnswer } from "../../src/shared/interview/model.js";
import { participantFit } from "../../src/server/plans/engine/scoring.js";
import type { AiCandidate } from "../../src/shared/schemas.js";
import type { Taste } from "../../src/shared/types.js";

export type Latent = Partial<Record<DimensionId, number>>;

export interface SimUser {
  name: string;
  latent: Latent;
}

export const USERS: SimUser[] = [
  { name: "sea foodie", latent: { sea: 1, foodFocus: 1, foodStyle: -0.3, activity: -0.6, indoorOutdoor: 0.6, culture: -0.4, social: -0.2 } },
  { name: "trail runner", latent: { nature: 1, activity: 1, foodFocus: -0.8, distance: 0.7, social: -0.3, indoorOutdoor: 1, sea: -0.5 } },
  { name: "city culture", latent: { culture: 1, nature: -0.8, indoorOutdoor: -0.6, foodStyle: 0.4, activity: -0.2, novelty: 0.5, social: 0.2 } },
  { name: "night owl", latent: { social: 1, timeOfDay: 1, foodStyle: 0.8, nature: -0.6, culture: 0.3, activity: 0.2, budget: 0.3 } },
  { name: "young family", latent: { kidsPets: 1, nature: 0.6, activity: 0.5, foodFocus: -0.4, budget: -0.5, social: -0.2, indoorOutdoor: 0.8 } },
  { name: "slow couple", latent: { activity: -1, social: -0.8, foodFocus: 0.6, foodStyle: -0.6, budget: 0.8, culture: 0.3, timeOfDay: 0.3 } },
  { name: "budget picnicker", latent: { budget: -1, nature: 0.8, foodFocus: -0.7, activity: 0.3, indoorOutdoor: 0.7, distance: -0.6, sea: 0.3 } },
  { name: "novelty seeker", latent: { novelty: 1, trips: 0.8, distance: 0.8, activity: 0.5, culture: 0.5, foodStyle: 0.4, cuisine: -0.8 } },
  { name: "mountain gourmet", latent: { sea: -0.8, nature: 0.7, foodFocus: 0.9, foodStyle: -0.5, budget: 0.6, activity: 0.2, cuisine: 0.7 } },
];

interface DayType {
  title: string;
  text: string;
  dims: Latent;
}

// Written as ordinary plan prose (not in the words of the quiz or the interview) so matching is not rigged.
export const DAY_TYPES: DayType[] = [
  { title: "Seafront lunch and a slow stroll", text: "Long fish lunch at a harbour restaurant, then a calm stroll along the promenade and the sand.", dims: { sea: 1, foodFocus: 1, activity: -0.6, indoorOutdoor: 0.5 } },
  { title: "Old town, museum and bookshop", text: "A historic museum in the morning, a small restaurant for lunch and an afternoon among old streets and bookshops.", dims: { culture: 1, nature: -0.8, indoorOutdoor: -0.6, foodStyle: 0.3 } },
  { title: "Hill trail with a packed lunch", text: "A full-day hike on a scenic trail through the hills with sandwiches and fruit in a rucksack.", dims: { nature: 1, activity: 1, foodFocus: -0.8, distance: 0.5, indoorOutdoor: 1 } },
  { title: "Street food and live music", text: "Graze through market stalls, then lively bars and a concert that runs until late at night.", dims: { foodStyle: 1, social: 1, timeOfDay: 1, nature: -0.6 } },
  { title: "Spa and quiet afternoon", text: "Thermal pools, a massage and a peaceful tea room, with nothing scheduled and no crowds.", dims: { activity: -1, social: -0.8, indoorOutdoor: -0.5, budget: 0.5 } },
  { title: "Playground park and picnic", text: "A big green park with swings and space to run for children and dogs, snacks on a blanket.", dims: { kidsPets: 1, nature: 0.7, foodFocus: -0.5, budget: -0.5, indoorOutdoor: 0.8 } },
  { title: "Weekend cabin escape", text: "Drive two hours to a wooden cabin by a lake, stay overnight, cook outside and walk the forest.", dims: { trips: 1, distance: 1, nature: 1, sea: -0.6, activity: 0.4 } },
  { title: "Chef's tasting menu evening", text: "An elegant seven-course dinner prepared by a chef, with paired wines, at a quiet table after sunset.", dims: { foodFocus: 1, foodStyle: -1, budget: 1, timeOfDay: 0.6, social: -0.4 } },
  { title: "Kayak and cycling adventure", text: "Paddle a river in the morning, then cycle a coastal track; energetic and sporty from start to finish.", dims: { activity: 1, novelty: 0.6, nature: 0.7, sea: 0.4, indoorOutdoor: 1 } },
  { title: "Cafe hopping and slow reading", text: "Move between three warm cafes with pastries and a paperback, never far from the front door.", dims: { activity: -0.9, indoorOutdoor: -1, foodStyle: 0.4, social: -0.4, distance: -0.8 } },
  { title: "Gallery opening and late dinner", text: "Contemporary art exhibition in the evening followed by a buzzing restaurant with a big crowd.", dims: { culture: 0.9, novelty: 0.8, social: 0.8, timeOfDay: 0.9, budget: 0.4 } },
  { title: "Tavern lunch and village tour", text: "Family-run tavern serving regional recipes, then a wander through a traditional village and its crafts.", dims: { cuisine: 1, foodStyle: 0.6, culture: 0.6, novelty: -0.4, distance: 0.4 } },
];

function candidateOf(d: DayType): AiCandidate {
  return {
    title: d.title,
    rationale: d.text,
    category: "general",
    indoor: false,
    beats: [{ title: d.title, description: d.text, category: "general", indoor: false }],
    checkBeforeYouGo: [],
    resolverVenueIds: [],
    citations: [],
    constraintCompliance: [],
  } as unknown as AiCandidate;
}

export function trueScore(u: Latent, d: DayType): number {
  let s = 0;
  for (const id of DIMENSION_IDS) s += (u[id] ?? 0) * (d.dims[id] ?? 0) * DIMENSIONS[id].weight;
  return s;
}

function tasteRow(text: string, polarity: "love" | "avoid", weight: number, i: number): Taste {
  return { id: `t${i}`, userId: "u", participantId: null, text, polarity, weight, source: "interview", createdAt: "", updatedAt: "" };
}

/** Expected number of the true top-k found in the engine's top-k (ties broken at random). */
export function expectedHits(scores: number[], truth: Set<number>, k: number): number {
  const order = scores.map((s, i) => ({ s, i })).sort((a, b) => b.s - a.s);
  let hits = 0;
  let pos = 0;
  while (pos < order.length && pos < k) {
    let end = pos;
    while (end + 1 < order.length && Math.abs(order[end + 1].s - order[pos].s) < 1e-9) end++;
    const group = order.slice(pos, end + 1);
    const slots = Math.min(k, end + 1) - pos;
    const truthInGroup = group.filter((g) => truth.has(g.i)).length;
    hits += (truthInGroup * slots) / group.length;
    pos = end + 1;
  }
  return hits;
}

export function engineScores(tastes: Taste[]): number[] {
  const memory = { participantId: "p", tastes, hunches: [] };
  return DAY_TYPES.map((d) => participantFit(candidateOf(d), memory));
}

export function truthTopK(u: Latent, k: number): Set<number> {
  const order = DAY_TYPES.map((d, i) => ({ s: trueScore(u, d), i })).sort((a, b) => b.s - a.s);
  return new Set(order.slice(0, k).map((o) => o.i));
}

// ---- Old fixed quiz -----------------------------------------------------------------------------
// What each old option says about a person, in the simulation's own terms (not the interview's mapping).
const OLD_LATENT: Record<string, Latent> = {
  "days.nature": { nature: 1 }, "days.food": { foodFocus: 1 }, "days.arts": { culture: 1 }, "days.active": { activity: 1 },
  "days.cozy": { social: -0.3, indoorOutdoor: -0.5 }, "days.wellness": { activity: -1 }, "days.beach": { sea: 1 }, "days.making": { novelty: 0.5 },
  "energy.slow": { activity: -1 }, "energy.easy": { activity: -0.3 }, "energy.full": { activity: 1 },
  "environment.outdoors": { indoorOutdoor: 1 }, "environment.indoors": { indoorOutdoor: -1 }, "environment.either": {},
  "social.quiet": { social: -1 }, "social.smallgroup": { social: 0.2 }, "social.lively": { social: 1 },
  "walking.short": { activity: -0.8 }, "walking.medium": { activity: 0.2 }, "walking.long": { activity: 0.9 },
  "time.morning": { timeOfDay: -1 }, "time.afternoon": { timeOfDay: 0 }, "time.evening": { timeOfDay: 1 }, "time.flexible": {},
  "foodRole.main": { foodFocus: 1 }, "foodRole.casual": { foodStyle: 1 }, "foodRole.activity": { foodFocus: -1 },
  "spend.free": { budget: -1 }, "spend.casual": { budget: -0.2 }, "spend.special": { budget: 1 }, "spend.flexible": {},
  "distance.nearby": { distance: -1 }, "distance.shortdrive": { distance: 0.3 }, "distance.weekend": { distance: 0.8, trips: 0.8 }, "distance.bigtrip": { distance: 1, trips: 1 },
};

function align(u: Latent, l: Latent): number {
  let s = 0;
  for (const [d, v] of Object.entries(l)) s += (u[d as DimensionId] ?? 0) * (v ?? 0);
  return s;
}

export function oldQuizTastes(u: Latent): Taste[] {
  const out: Taste[] = [];
  for (const q of QUIZ_QUESTIONS) {
    if (q.id === "avoid") continue;
    const scored = q.options.map((o) => ({ o, s: align(u, OLD_LATENT[`${q.id}.${o.id}`] ?? {}) })).sort((a, b) => b.s - a.s);
    const take = q.multi ? scored.filter((x) => x.s > 0.2).slice(0, q.maxSelect ?? 3) : scored.slice(0, 1);
    for (const x of take) if (x.o.taste && (q.multi || x.s > 0.05 || Object.keys(OLD_LATENT[`${q.id}.${x.o.id}`] ?? {}).length === 0 ? true : true)) {
      if (x.o.taste && (q.multi || x.s >= 0)) out.push(tasteRow(x.o.taste.text, x.o.taste.polarity, 0.5, out.length));
    }
  }
  return out;
}

// ---- New interview ------------------------------------------------------------------------------
export function simulatedPick(u: Latent, q: BankQuestion): string[] {
  // A person does not pick an option that claims something about them they have no basis for (kids, a dog...).
  const scored = q.options
    .map((o) => ({ o, s: o.effects.reduce((sum, e) => sum + (e.dim in u ? e.dir * e.s * (u[e.dim] ?? 0) : -0.5 * e.s), 0) }))
    .sort((a, b) => b.s - a.s);
  if (q.hard) return [ANY];
  if (scored[0].s <= 0.05) return [ANY];
  const n = q.multi ? Math.min(q.maxSelect ?? 2, scored.filter((x) => x.s > 0.4).length || 1) : 1;
  return scored.slice(0, n).map((x) => x.o.id);
}
const ANY = "_any";

export function runInterview(u: Latent, rounds: number): { answers: StoredAnswer[]; tastes: Taste[]; questions: string[][] } {
  let answers: StoredAnswer[] = [];
  const questions: string[][] = [];
  for (let r = 0; r < rounds; r++) {
    let qs: BankQuestion[];
    if (r === 0) qs = ROUND_ONE;
    else {
      const model = buildModel({ tastes: [], constraints: [], hunches: [], answers });
      qs = pickRound(model, answeredQuestionIds(answers)).questions;
    }
    questions.push(qs.map((q) => q.id));
    for (const q of qs) answers = [...answers, answerFromOptions(q, simulatedPick(u, q))];
  }
  const tastes = [...project(answers).tastes.values()].map((t, i) => ({
    ...tasteRow(t.text, t.polarity, t.weight, i),
    interviewKeywords: t.interviewKeywords,
  }));
  return { answers, tastes, questions };
}
