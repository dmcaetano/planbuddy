// The explicit model of what PlanBuddy knows about a person's tastes, and the selector that picks
// the next questions. Pure functions: no I/O, fully testable, shared by server and simulation.

import {
  ALL_QUESTIONS,
  ANY_ID,
  BANK,
  ROUND_ONE,
  bankQuestion,
  questionDims,
  type BankQuestion,
} from "./bank.js";
import {
  CONSTRAINT_TEXTS,
  DIMENSIONS,
  DIMENSION_IDS,
  TOPIC_IDS,
  evidenceFromText,
  poleOf,
  slotKey,
  type ConstraintKey,
  type DimensionId,
  type Effect,
  type Lang,
  type TopicId,
} from "./dimensions.js";
import { interviewTasteText } from "./tasteDisplay.js";

// ---- Stored answers (one row per question or guess, replaced when answered again) --------------
export interface StoredAnswer {
  questionId: string;
  kind: "q" | "g";
  optionIds: string[];
  effects: Effect[];
  constraints: ConstraintKey[];
  /** Dimensions the question touched (so "any of these" still counts as knowledge). */
  dims: DimensionId[];
  topic: TopicId | null;
  answeredAt?: string;
}

// ---- Knowledge model ----------------------------------------------------------------------------
export interface DimensionState {
  /** -1..1, positive = positive pole. */
  belief: number;
  /** 0..1 how sure. */
  confidence: number;
  mass: number;
}
export type Model = Record<DimensionId, DimensionState>;

/** Existing Memory the model learns from (everything except rows the interview itself projected). */
export interface MemoryInput {
  tastes: Array<{ text: string; polarity: "love" | "avoid"; weight: number; source: string }>;
  constraints: Array<{ text: string; source: string }>;
  hunches: Array<{ text: string; polarity: "love" | "avoid"; confidence: number }>;
  /** Plan reactions: the features text of a plan the user liked/loved/disliked. */
  reactions?: Array<{ text: string; reaction: "dislike" | "like" | "love" }>;
  answers: StoredAnswer[];
}

const CONFIDENCE_SCALE = 0.9;
/** Mass added to the dimensions of a question answered with "Any of these"/"None". */
export const ANY_MASS = 0.45;
export const HARD_NONE_MASS = 2;

export function confidenceOf(mass: number): number {
  return 1 - Math.exp(-mass / CONFIDENCE_SCALE);
}

export function buildModel(input: MemoryInput): Model {
  const net: Record<string, number> = {};
  const mass: Record<string, number> = {};
  const add = (e: Effect) => {
    net[e.dim] = (net[e.dim] ?? 0) + e.dir * e.s;
    mass[e.dim] = (mass[e.dim] ?? 0) + e.s;
  };

  for (const a of input.answers) {
    for (const e of a.effects) add(e);
    if (a.effects.length === 0 && a.optionIds.includes(ANY_ID)) {
      // "None" on a hard-limits question is a definite answer; "Any of these" on a taste question is a weak one.
      const hard = a.dims.length === 1 && a.dims[0] === "limits";
      for (const d of a.dims) mass[d] = (mass[d] ?? 0) + (hard ? HARD_NONE_MASS : ANY_MASS);
    } else {
      // dimensions of the question that the chosen options did not touch are still answered
      const touched = new Set(a.effects.map((e) => e.dim));
      for (const d of a.dims) if (!touched.has(d)) mass[d] = (mass[d] ?? 0) + 0.15;
    }
  }
  // Tastes. Rows written by the interview are a projection of its answers: counting them again would double count.
  for (const t of input.tastes) {
    if (t.source === "interview") continue;
    for (const e of evidenceFromText(t.text, t.polarity, Math.max(0.2, Math.min(1, t.weight)) * 0.8)) add(e);
  }
  for (const h of input.hunches) {
    for (const e of evidenceFromText(h.text, h.polarity, Math.max(0.1, Math.min(1, h.confidence)) * 0.4)) add(e);
  }
  for (const c of input.constraints) {
    if (c.source === "interview") continue;
    const text = c.text.toLowerCase();
    add({ dim: "limits", dir: 1, s: 0.6 });
    if (/quiet|noise|crowd|loud/.test(text)) add({ dim: "social", dir: -1, s: 0.4 });
    if (/stairs|step-free|wheelchair|mobility/.test(text)) add({ dim: "activity", dir: -1, s: 0.4 });
  }
  for (const r of input.reactions ?? []) {
    const polarity = r.reaction === "dislike" ? "avoid" : "love";
    for (const e of evidenceFromText(r.text, polarity, r.reaction === "love" ? 0.35 : 0.25)) add(e);
  }

  const model = {} as Model;
  for (const id of DIMENSION_IDS) {
    const m = mass[id] ?? 0;
    const n = net[id] ?? 0;
    model[id] = { belief: m === 0 ? 0 : Math.max(-1, Math.min(1, n / (m + 0.3))), confidence: confidenceOf(m), mass: m };
  }
  return model;
}

/** 0..100: how well PlanBuddy knows the person, weighted by how much each dimension changes a plan. */
export function knowledgePercent(model: Model): number {
  let num = 0;
  let den = 0;
  for (const id of DIMENSION_IDS) {
    num += DIMENSIONS[id].weight * model[id].confidence;
    den += DIMENSIONS[id].weight;
  }
  return Math.round((num / den) * 100);
}

export function topicKnowledge(model: Model, topic: TopicId): number {
  const ids = DIMENSION_IDS.filter((d) => DIMENSIONS[d].topic === topic);
  let num = 0;
  let den = 0;
  for (const id of ids) {
    num += DIMENSIONS[id].weight * model[id].confidence;
    den += DIMENSIONS[id].weight;
  }
  return den === 0 ? 0 : Math.round((num / den) * 100);
}

// ---- Choosing the next questions ----------------------------------------------------------------
/** Below this expected information a question is not worth asking: "nothing useful left". */
export const MIN_USEFUL_INFO = 0.35;

export interface RankedQuestion {
  question: BankQuestion;
  info: number;
  dims: DimensionId[];
}

/** Expected information of a question = how uncertain AND consequential the dimensions it touches are. */
export function expectedInfo(q: BankQuestion, conf: (d: DimensionId) => number, belief: (d: DimensionId) => number = () => 1): number {
  const dims = questionDims(q);
  let info = 0;
  let uncertain = 0;
  for (const d of dims) {
    // Unknown, or known but contradictory (evidence that cancels out), both leave a plan undecided.
    const u = 1 - conf(d) * (0.4 + 0.6 * Math.abs(belief(d)));
    // Questions about kids and pets matter little to someone who has said neither comes along.
    const relevance = d === "kidsPets" ? Math.max(0.1, (1 + belief(d)) / 2) : 1;
    info += DIMENSIONS[d].weight * u * relevance;
    if (u > 0.5) uncertain++;
  }
  // Comparisons that separate two or more still-uncertain dimensions at once are the cheapest way to learn.
  if (q.kind === "compare" && uncertain >= 2) info *= 1.15;
  // A single question cannot clear more than about three dimensions' worth of doubt.
  return info / Math.max(1, Math.sqrt(dims.length));
}

export interface PickOptions {
  count?: number;
  /** Only this topic (Memory "Interviews" topics). */
  topic?: TopicId;
  /** Allow questions that were already answered (a deliberate redo of a topic). */
  redo?: boolean;
  /** Question ids shown in an open round the user never answered (avoid showing the same ones twice in a row). */
  exclude?: Set<string>;
}

export function rankQuestions(model: Model, answeredIds: Set<string>, opts: PickOptions = {}): RankedQuestion[] {
  const mass: Record<string, number> = {};
  for (const id of DIMENSION_IDS) mass[id] = model[id].mass;
  const conf = (d: DimensionId) => confidenceOf(mass[d] ?? 0);
  const pool = BANK.filter((q) => (opts.redo || !answeredIds.has(q.id)) && (!opts.topic || q.topic === opts.topic) && !opts.exclude?.has(q.id));
  const picked: RankedQuestion[] = [];
  const count = opts.count ?? 4;
  const usedTopicCount: Record<string, number> = {};
  const remaining = [...pool];
  while (picked.length < count && remaining.length > 0) {
    let bestIdx = -1;
    let best = -1;
    for (let i = 0; i < remaining.length; i++) {
      const q = remaining[i];
      let info = expectedInfo(q, conf, (d) => model[d].belief);
      // Variety inside a round: do not stack the same topic.
      if (!opts.topic) info *= Math.pow(0.8, usedTopicCount[q.topic] ?? 0);
      // Single-answer questions about one thing come after comparisons that cover it.
      if (info > best + 1e-9 || (Math.abs(info - best) <= 1e-9 && bestIdx >= 0 && q.id < remaining[bestIdx].id)) {
        best = info;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) break;
    const q = remaining.splice(bestIdx, 1)[0];
    picked.push({ question: q, info: best, dims: questionDims(q) });
    usedTopicCount[q.topic] = (usedTopicCount[q.topic] ?? 0) + 1;
    // Asking it will reduce doubt on its dimensions: simulate that so the next pick covers something else.
    for (const d of questionDims(q)) mass[d] = (mass[d] ?? 0) + 0.5;
  }
  return picked;
}

export interface PickResult {
  questions: BankQuestion[];
  /** Dimensions the round will clear up (for "what the next round clears up"). */
  clears: DimensionId[];
  /** True when nothing worth asking is left. */
  done: boolean;
}

export function pickRound(model: Model, answeredIds: Set<string>, opts: PickOptions = {}): PickResult {
  const ranked = rankQuestions(model, answeredIds, opts).filter((r) => opts.redo || r.info >= MIN_USEFUL_INFO);
  const dims: DimensionId[] = [];
  for (const r of ranked) for (const d of r.dims) if (model[d].confidence < 0.7 && !dims.includes(d)) dims.push(d);
  return { questions: ranked.map((r) => r.question), clears: dims.sort((a, b) => DIMENSIONS[b].weight - DIMENSIONS[a].weight).slice(0, 4), done: ranked.length === 0 };
}

/** Round 1 is fixed unless the person is already known (old quiz rows, earlier interviews). */
export function isFreshProfile(model: Model, answers: StoredAnswer[]): boolean {
  return answers.length === 0 && knowledgePercent(model) < 20;
}

export function firstRound(): BankQuestion[] {
  return ROUND_ONE;
}

// ---- Projecting answers into Memory rows --------------------------------------------------------
export interface TasteRow {
  key: string;
  text: string;
  polarity: "love" | "avoid";
  weight: number;
  interviewKeywords: string;
}
export interface ConstraintRow {
  key: ConstraintKey;
  text: string;
}
export interface Projection {
  tastes: Map<string, TasteRow>;
  constraints: Map<string, ConstraintRow>;
}

const MIN_NET = 0.1;

export function weightForNet(absNet: number): number {
  return Math.round(Math.max(0.2, Math.min(0.6, 0.2 + 0.4 * absNet)) * 100) / 100;
}

/**
 * What Memory should hold because of these answers. Rows are a pure function of the answers: a changed
 * answer changes only the slots it influenced, and a pole that loses to its opposite is removed
 * (contradictions are resolved, never both kept).
 */
export function project(answers: StoredAnswer[], lang: Lang = "en"): Projection {
  const net: Record<string, number> = {};
  for (const a of answers) for (const e of a.effects) net[e.dim] = (net[e.dim] ?? 0) + e.dir * e.s;
  const tastes = new Map<string, TasteRow>();
  for (const id of DIMENSION_IDS) {
    const n = net[id] ?? 0;
    if (Math.abs(n) < MIN_NET) continue;
    const dir = n > 0 ? 1 : -1;
    const pole = poleOf(id, dir);
    if (!pole.text || !pole.polarity) continue;
    const key = slotKey(id, dir);
    const supporting = answers.filter((a) => a.effects.some((e) => e.dim === id && e.dir === dir));
    const sometimes = supporting.length > 0 && supporting.every((a) => a.kind === "g" && a.optionIds.includes("sometimes"));
    tastes.set(key, { key, text: interviewTasteText(key, lang, sometimes), interviewKeywords: pole.text, polarity: pole.polarity, weight: weightForNet(Math.abs(n)) });
  }
  const constraints = new Map<string, ConstraintRow>();
  for (const a of answers) {
    if (a.kind !== "q") continue;
    for (const c of a.constraints) constraints.set(c, { key: c, text: CONSTRAINT_TEXTS[c] });
  }
  return { tastes, constraints };
}

export interface ProjectionDiff {
  upsertTastes: TasteRow[];
  deleteTasteKeys: string[];
  upsertConstraints: ConstraintRow[];
  deleteConstraintKeys: string[];
}

/** Only slots whose content changed are touched, so rows the user edited or deleted by hand stay as they are. */
export function diffProjection(before: Projection, after: Projection): ProjectionDiff {
  const upsertTastes: TasteRow[] = [];
  const deleteTasteKeys: string[] = [];
  for (const [key, row] of after.tastes) {
    const old = before.tastes.get(key);
    if (!old || old.weight !== row.weight || old.text !== row.text || old.polarity !== row.polarity) upsertTastes.push(row);
  }
  for (const key of before.tastes.keys()) if (!after.tastes.has(key)) deleteTasteKeys.push(key);
  const upsertConstraints: ConstraintRow[] = [];
  const deleteConstraintKeys: string[] = [];
  for (const [key, row] of after.constraints) if (!before.constraints.has(key)) upsertConstraints.push(row);
  for (const key of before.constraints.keys()) if (!after.constraints.has(key)) deleteConstraintKeys.push(key);
  return { upsertTastes, deleteTasteKeys, upsertConstraints, deleteConstraintKeys };
}

/** Resolve the effects of the chosen options of a bank (or server-validated) question. */
export function answerFromOptions(
  question: Pick<BankQuestion, "id" | "topic" | "options"> & { hard?: boolean },
  optionIds: string[]
): StoredAnswer {
  const dims: DimensionId[] = question.hard ? ["limits"] : questionDims(question);
  const chosen = optionIds.filter((o) => o !== ANY_ID);
  const effects: Effect[] = [];
  const constraints: ConstraintKey[] = [];
  const scale = chosen.length > 1 ? 0.7 : 1; // two picks share the certainty
  for (const oid of chosen) {
    const opt = question.options.find((o) => o.id === oid);
    if (!opt) continue;
    for (const e of opt.effects) effects.push({ ...e, s: Math.round(e.s * scale * 100) / 100 });
    for (const c of opt.constraints ?? []) if (!constraints.includes(c)) constraints.push(c);
  }
  return { questionId: question.id, kind: "q", optionIds: chosen.length ? chosen : [ANY_ID], effects, constraints, dims, topic: question.topic };
}

export function answeredQuestionIds(answers: StoredAnswer[]): Set<string> {
  return new Set(answers.filter((a) => a.kind === "q").map((a) => a.questionId));
}

export { ALL_QUESTIONS, TOPIC_IDS, bankQuestion };
