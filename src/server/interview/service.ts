import { getDb, withPooledDb } from "../db/client.js";
import { newId } from "../db/id.js";
import { wordInterviewRound, INTERVIEW_AI_TIMEOUT_MS, type WordRoundInput } from "../ai/interview.js";
import { ANY_ID, ANY_LABEL, NONE_LABEL, type BankQuestion } from "../../shared/interview/bank.js";
import { DIMENSIONS, TOPIC_IDS, TOPIC_LABELS, evidenceFromText, type DimensionId, type Lang, type TopicId } from "../../shared/interview/dimensions.js";
import {
  answerFromOptions,
  answeredQuestionIds,
  buildModel,
  diffProjection,
  firstRound,
  isFreshProfile,
  knowledgePercent,
  pickRound,
  project,
  topicKnowledge,
  type MemoryInput,
  type Model,
  type StoredAnswer,
} from "../../shared/interview/model.js";
import {
  GUESS_ANSWERS,
  GUESS_TEMPLATES,
  chooseGuesses,
  guessEffects,
  guessTemplate,
  templateHolds,
  type GuessAnswer,
} from "../../shared/interview/guesses.js";
import { slotsFor, validateWording, type StoredQuestion } from "../../shared/interview/wording.js";
import { questionDims } from "../../shared/interview/bank.js";

export const ROUND_TTL_HOURS = 12;

export class InterviewError extends Error {
  constructor(public status: 400 | 404 | 409, message: string) {
    super(message);
  }
}

// ---- Public shapes ------------------------------------------------------------------------------
export interface PublicQuestion {
  id: string;
  prompt: string;
  kind: StoredQuestion["kind"];
  multi: boolean;
  maxSelect?: number;
  anyLabel: string;
  options: Array<{ id: string; label: string }>;
}
export interface PublicGuess {
  id: string;
  text: string;
}
export interface Knowledge {
  percent: number;
  /** Labels of what the next round would clear up. */
  next: string[];
  done: boolean;
}
export interface PublicRound {
  id: string;
  number: number;
  topic: TopicId | null;
  source: "fixed" | "bank" | "ai";
  questions: PublicQuestion[];
}

interface RoundRow {
  id: string;
  user_id: string;
  number: number;
  topic: string | null;
  redo: boolean;
  lang: Lang;
  source: "fixed" | "bank" | "ai";
  questions: StoredQuestion[];
  guesses: Array<{ id: string; text: string; hunchId: string | null }>;
  guess_wording: Record<string, string>;
  status: "open" | "answered" | "closed" | "expired";
  created_at: string;
}

export interface Deps {
  word?: typeof wordInterviewRound;
  aiTimeoutMs?: number;
}

// ---- Loading what is known ---------------------------------------------------------------------
interface Loaded {
  input: MemoryInput;
  tastes: Array<{ id: string; text: string; polarity: "love" | "avoid"; weight: number; source: string; interviewKey: string | null }>;
  hunches: Array<{ id: string; text: string; polarity: "love" | "avoid"; confidence: number }>;
  ownerId: string | null;
  model: Model;
}

function parseJson<T>(value: unknown, fallback: T): T {
  if (value == null) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

async function load(userId: string): Promise<Loaded> {
  const db = await getDb();
  // Sequential on purpose: inside withPooledDb they share one connection (Workers free plan: 50 subrequests).
  const tastes = (
    await db.query<{ id: string; text: string; polarity: "love" | "avoid"; weight: number; source: string; interview_key: string | null }>(
      "SELECT id, text, polarity, weight, source, interview_key FROM tastes WHERE user_id = $1",
      [userId]
    )
  ).rows;
  const constraints = (await db.query<{ text: string; source: string }>("SELECT text, source FROM constraints WHERE user_id = $1", [userId])).rows;
  const hunches = (
    await db.query<{ id: string; text: string; polarity: "love" | "avoid"; confidence: number }>(
      "SELECT id, text, polarity, confidence FROM hunches WHERE user_id = $1 AND status = 'active' AND decay_at > now()",
      [userId]
    )
  ).rows;
  const reactions = (
    await db.query<{ reaction: "dislike" | "like" | "love"; feature_summary: string | null }>(
      "SELECT reaction, feature_summary FROM candidate_reactions WHERE user_id = $1 AND feature_summary IS NOT NULL ORDER BY updated_at DESC LIMIT 30",
      [userId]
    )
  ).rows;
  const answerRows = (
    await db.query<{
      question_id: string;
      kind: "q" | "g";
      option_ids: unknown;
      effects: unknown;
      constraints: unknown;
      dims: unknown;
      topic: string | null;
      answered_at: string;
    }>("SELECT question_id, kind, option_ids, effects, constraints, dims, topic, answered_at FROM interview_answers WHERE user_id = $1", [userId])
  ).rows;
  const owner = (await db.query<{ id: string }>("SELECT id FROM participants WHERE user_id = $1 AND is_owner = true LIMIT 1", [userId])).rows[0];

  const answers: StoredAnswer[] = answerRows.map((r) => ({
    questionId: r.question_id,
    kind: r.kind,
    optionIds: parseJson(r.option_ids, [] as string[]),
    effects: parseJson(r.effects, []),
    constraints: parseJson(r.constraints, []),
    dims: parseJson(r.dims, []),
    topic: (r.topic as TopicId | null) ?? null,
    answeredAt: new Date(r.answered_at).toISOString(),
  }));
  const input: MemoryInput = {
    tastes: tastes.map((t) => ({ text: t.text, polarity: t.polarity, weight: t.weight, source: t.source })),
    constraints,
    hunches,
    reactions: reactions.map((r) => ({ text: r.feature_summary ?? "", reaction: r.reaction })),
    answers,
  };
  return {
    input,
    tastes: tastes.map((t) => ({ id: t.id, text: t.text, polarity: t.polarity, weight: t.weight, source: t.source, interviewKey: t.interview_key })),
    hunches,
    ownerId: owner?.id ?? null,
    model: buildModel(input),
  };
}

// ---- State --------------------------------------------------------------------------------------
export function dimLabel(d: DimensionId, lang: Lang): string {
  return DIMENSIONS[d].label[lang];
}

function nextPreview(model: Model, answers: StoredAnswer[], lang: Lang): { next: string[]; done: boolean } {
  const pick = pickRound(model, answeredQuestionIds(answers));
  return { next: pick.clears.map((d) => dimLabel(d, lang)), done: pick.done };
}

export interface InterviewState {
  enabled: true;
  knowledge: Knowledge;
  answeredQuestions: number;
  fresh: boolean;
  topics: Array<{ id: TopicId; label: string; known: number; lastDoneAt: string | null; remaining: number }>;
}

export async function getState(userId: string, lang: Lang): Promise<InterviewState> {
  return withPooledDb(async () => {
    const l = await load(userId);
    const answers = l.input.answers;
    const answered = answeredQuestionIds(answers);
    const preview = nextPreview(l.model, answers, lang);
    return {
      enabled: true as const,
      knowledge: { percent: knowledgePercent(l.model), ...preview },
      answeredQuestions: answered.size,
      fresh: isFreshProfile(l.model, answers),
      topics: TOPIC_IDS.map((t) => {
        const done = answers.filter((a) => a.topic === t && a.answeredAt).map((a) => a.answeredAt as string).sort();
        const remaining = pickRound(l.model, answered, { topic: t, count: 99 }).questions.length;
        return { id: t, label: TOPIC_LABELS[t][lang], known: topicKnowledge(l.model, t), lastDoneAt: done[done.length - 1] ?? null, remaining };
      }),
    };
  });
}

// ---- Rounds -------------------------------------------------------------------------------------
function resolveBank(q: BankQuestion, lang: Lang): StoredQuestion {
  return {
    id: q.id,
    topic: q.topic,
    kind: q.kind,
    multi: q.multi,
    maxSelect: q.maxSelect,
    hard: q.hard,
    prompt: q.prompt[lang],
    anyLabel: (q.anyLabel ?? (q.hard ? NONE_LABEL : ANY_LABEL))[lang],
    options: q.options.map((o) => ({ id: o.id, label: o.label[lang], effects: o.effects, ...(o.constraints ? { constraints: o.constraints } : {}) })),
  };
}

export function toPublicQuestion(q: StoredQuestion): PublicQuestion {
  return {
    id: q.id,
    prompt: q.prompt,
    kind: q.kind,
    multi: q.multi,
    ...(q.maxSelect ? { maxSelect: q.maxSelect } : {}),
    anyLabel: q.anyLabel,
    options: q.options.map((o) => ({ id: o.id, label: o.label })),
  };
}

function leaningsOf(model: Model): string[] {
  const out: string[] = [];
  for (const id of Object.keys(DIMENSIONS) as DimensionId[]) {
    const s = model[id];
    if (s.confidence < 0.3) continue;
    if (id === "limits") continue;
    out.push(`${DIMENSIONS[id].label.en}: ${s.belief > 0.15 ? "leans " + DIMENSIONS[id].pos.en : s.belief < -0.15 ? "leans " + DIMENSIONS[id].neg.en : "mixed"}`);
  }
  return out;
}

export interface CreateRoundOptions {
  lang: Lang;
  topic?: TopicId;
  redo?: boolean;
}

export type CreateRoundResult = { done: false; round: PublicRound; knowledge: Knowledge } | { done: true; round: null; knowledge: Knowledge };

export async function createRound(userId: string, opts: CreateRoundOptions, deps: Deps = {}): Promise<CreateRoundResult> {
  const { lang } = opts;
  const loaded = await withPooledDb(() => load(userId));
  const answers = loaded.input.answers;
  const answered = answeredQuestionIds(answers);
  const knowledgeBase = (done: boolean, next: string[]): Knowledge => ({ percent: knowledgePercent(loaded.model), next, done });

  const fresh = !opts.topic && isFreshProfile(loaded.model, answers);
  let bankQuestions: BankQuestion[];
  let source: "fixed" | "bank" | "ai" = "bank";
  if (fresh) {
    bankQuestions = firstRound();
    source = "fixed";
  } else {
    const pick = pickRound(loaded.model, answered, { topic: opts.topic, redo: opts.redo });
    if (pick.done) return { done: true, round: null, knowledge: knowledgeBase(true, []) };
    bankQuestions = pick.questions;
  }

  let stored = bankQuestions.map((q) => resolveBank(q, lang));
  let guessWording: Record<string, string> = {};
  if (source !== "fixed") {
    const slots = slotsFor(bankQuestions);
    const dims = new Set<DimensionId>(slots.flatMap((s) => s.dims));
    const candidates = GUESS_TEMPLATES.filter((t) => t.when.some((c) => dims.has(c.dim)) && t.yes.every((e) => DIMENSIONS[e.dim].guessable)).slice(0, 5);
    const input: WordRoundInput = {
      lang,
      slots,
      leanings: leaningsOf(loaded.model),
      guessCandidates: candidates.map((t) => ({ id: t.id, text: t.text[lang] })),
    };
    const raw = await (deps.word ?? wordInterviewRound)(input, { timeoutMs: deps.aiTimeoutMs ?? INTERVIEW_AI_TIMEOUT_MS });
    if (raw) {
      const valid = validateWording(raw, slots, (ANY_LABEL)[lang], candidates.map((t) => t.id));
      if (valid && valid.questions.size > 0) {
        stored = stored.map((q, i) => valid.questions.get(i) ?? q);
        guessWording = valid.guesses;
        source = "ai";
      } else if (valid) {
        guessWording = valid.guesses;
      }
    }
  }

  const id = newId();
  const db = await getDb();
  const number = (await db.query<{ n: string }>("SELECT count(*)::text AS n FROM interview_rounds WHERE user_id = $1 AND status IN ('answered','closed')", [userId])).rows[0];
  const num = Number(number?.n ?? 0) + 1;
  await db.query(
    `WITH expire AS (UPDATE interview_rounds SET status = 'expired' WHERE user_id = $1 AND status = 'open' RETURNING id)
     INSERT INTO interview_rounds (id, user_id, number, topic, redo, lang, source, questions, guess_wording)
     VALUES ($2, $1, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)`,
    [userId, id, num, opts.topic ?? null, Boolean(opts.redo), lang, source, JSON.stringify(stored), JSON.stringify(guessWording)]
  );
  const preview = nextPreview(loaded.model, answers, lang);
  return {
    done: false,
    round: { id, number: num, topic: opts.topic ?? null, source, questions: stored.map(toPublicQuestion) },
    knowledge: knowledgeBase(false, preview.next),
  };
}

async function loadRound(userId: string, roundId: string): Promise<RoundRow> {
  const db = await getDb();
  const row = (
    await db.query<RoundRow>(
      "SELECT id, user_id, number, topic, redo, lang, source, questions, guesses, guess_wording, status, created_at FROM interview_rounds WHERE id = $1 AND user_id = $2",
      [roundId, userId]
    )
  ).rows[0];
  // Another user's round looks exactly like a missing one.
  if (!row) throw new InterviewError(404, "Round not found");
  row.questions = parseJson(row.questions, [] as StoredQuestion[]);
  row.guesses = parseJson(row.guesses, []);
  row.guess_wording = parseJson(row.guess_wording, {});
  return row;
}

function assertFresh(row: RoundRow, status: RoundRow["status"]): void {
  const ageMs = Date.now() - new Date(row.created_at).getTime();
  if (row.status !== status || ageMs > ROUND_TTL_HOURS * 3600 * 1000) {
    throw new InterviewError(409, "This round is no longer current. Start a new round.");
  }
}

// ---- Writing ------------------------------------------------------------------------------------
interface WriteArgs {
  userId: string;
  roundId: string;
  fromStatus: "open" | "answered";
  toStatus: "answered" | "closed";
  written: StoredAnswer[];
  all: StoredAnswer[];
  loaded: Loaded;
  lang: Lang;
  guesses?: RoundRow["guesses"];
  hunchStatus?: Array<{ id: string; status: "promoted" | "dismissed" }>;
}

/** One statement = one transaction: answers, taste/constraint projection, resolved contradictions, round status. */
async function write(a: WriteArgs): Promise<{ resolved: string[] }> {
  const before = project(a.loaded.input.answers, a.lang);
  const after = project(a.all, a.lang);
  const diff = diffProjection(before, after);

  // Contradictions: the newest explicit answer wins. Same text with the opposite polarity is removed;
  // old quiz rows that point the opposite way on a dimension the person just settled are removed too.
  const netAfter: Record<string, number> = {};
  for (const ans of a.all) for (const e of ans.effects) netAfter[e.dim] = (netAfter[e.dim] ?? 0) + e.dir * e.s;
  const resolvedIds = new Set<string>();
  const resolvedText: string[] = [];
  for (const t of a.loaded.tastes) {
    if (t.interviewKey) continue;
    for (const r of diff.upsertTastes) {
      if (r.polarity === t.polarity) continue;
      const text = t.text.toLowerCase();
      if (r.text.toLowerCase() === text || r.interviewKeywords.toLowerCase() === text) resolvedIds.add(t.id);
    }
    if (t.source === "onboarding_quiz") {
      for (const e of evidenceFromText(t.text, t.polarity, 1)) {
        const n = netAfter[e.dim] ?? 0;
        if (Math.abs(n) >= 0.3 && Math.sign(n) !== e.dir) resolvedIds.add(t.id);
      }
    }
    if (resolvedIds.has(t.id)) resolvedText.push(t.text);
  }

  const db = await getDb();
  const tasteRows = diff.upsertTastes.map((r) => ({ id: newId(), key: r.key, text: r.text, keywords: r.interviewKeywords, polarity: r.polarity, weight: r.weight }));
  const constraintRows = diff.upsertConstraints.map((r) => ({ id: newId(), key: r.key, text: r.text }));
  const answerRows = a.written.map((w) => ({
    question_id: w.questionId,
    kind: w.kind,
    option_ids: w.optionIds,
    effects: w.effects,
    constraints: w.constraints,
    dims: w.dims,
    topic: w.topic,
  }));
  await db.query(
    `WITH ok AS (SELECT 1 FROM interview_rounds WHERE id = $2 AND user_id = $1 AND status = $11),
     ans AS (
       INSERT INTO interview_answers (user_id, question_id, round_id, kind, option_ids, effects, constraints, dims, topic)
       SELECT $1, x.question_id, $2, x.kind, x.option_ids, x.effects, x.constraints, x.dims, x.topic
       FROM jsonb_to_recordset($3::jsonb) AS x(question_id text, kind text, option_ids jsonb, effects jsonb, constraints jsonb, dims jsonb, topic text)
       WHERE EXISTS (SELECT 1 FROM ok)
       ON CONFLICT (user_id, question_id) DO UPDATE
         SET round_id = EXCLUDED.round_id, kind = EXCLUDED.kind, option_ids = EXCLUDED.option_ids, effects = EXCLUDED.effects,
             constraints = EXCLUDED.constraints, dims = EXCLUDED.dims, topic = EXCLUDED.topic, answered_at = now()
       RETURNING 1),
     del_t AS (DELETE FROM tastes WHERE user_id = $1 AND source = 'interview' AND interview_key = ANY($4::text[]) AND EXISTS (SELECT 1 FROM ok) RETURNING 1),
     res_t AS (DELETE FROM tastes WHERE user_id = $1 AND id = ANY($5::text[]) AND interview_key IS NULL AND EXISTS (SELECT 1 FROM ok) RETURNING 1),
     ups_t AS (
       INSERT INTO tastes (id, user_id, participant_id, text, polarity, weight, source, interview_key, interview_keywords)
       SELECT x.id, $1, $6, x.text, x.polarity, x.weight, 'interview', x.key, x.keywords
       FROM jsonb_to_recordset($7::jsonb) AS x(id text, key text, text text, keywords text, polarity text, weight double precision)
       WHERE EXISTS (SELECT 1 FROM ok)
       ON CONFLICT (user_id, interview_key) WHERE interview_key IS NOT NULL DO UPDATE
         SET text = EXCLUDED.text, interview_keywords = EXCLUDED.interview_keywords, polarity = EXCLUDED.polarity, weight = EXCLUDED.weight, updated_at = now()
       RETURNING 1),
     del_c AS (DELETE FROM constraints WHERE user_id = $1 AND source = 'interview' AND interview_key = ANY($8::text[]) AND EXISTS (SELECT 1 FROM ok) RETURNING 1),
     ups_c AS (
       INSERT INTO constraints (id, user_id, participant_id, text, status, source, interview_key)
       SELECT x.id, $1, $6, x.text, 'verified', 'interview', x.key
       FROM jsonb_to_recordset($9::jsonb) AS x(id text, key text, text text)
       WHERE EXISTS (SELECT 1 FROM ok)
         AND NOT EXISTS (SELECT 1 FROM constraints c WHERE c.user_id = $1 AND lower(c.text) = lower(x.text))
       ON CONFLICT DO NOTHING
       RETURNING 1),
     hun AS (
       UPDATE hunches h SET status = x.status, updated_at = now()
       FROM jsonb_to_recordset($10::jsonb) AS x(id text, status text)
       WHERE h.id = x.id AND h.user_id = $1 AND h.status = 'active' AND EXISTS (SELECT 1 FROM ok)
       RETURNING 1),
     rnd AS (
       UPDATE interview_rounds SET status = $12, answered_at = now(), guesses = COALESCE($13::jsonb, guesses)
       WHERE id = $2 AND user_id = $1 AND status = $11
       RETURNING 1)
     SELECT (SELECT count(*) FROM rnd)::int AS n`,
    [
      a.userId,
      a.roundId,
      JSON.stringify(answerRows),
      diff.deleteTasteKeys,
      [...resolvedIds],
      a.loaded.ownerId,
      JSON.stringify(tasteRows),
      diff.deleteConstraintKeys,
      JSON.stringify(constraintRows),
      JSON.stringify(a.hunchStatus ?? []),
      a.fromStatus,
      a.toStatus,
      a.guesses ? JSON.stringify(a.guesses) : null,
    ]
  ).then(async (res) => {
    if (Number((res.rows[0] as { n: number } | undefined)?.n ?? 0) === 0) throw new InterviewError(409, "This round is no longer current. Start a new round.");
  });
  return { resolved: resolvedText };
}

// ---- Answers ------------------------------------------------------------------------------------
export interface AnswerInput {
  questionId: string;
  optionIds: string[];
}

export function validateAnswers(round: Pick<RoundRow, "questions">, answers: AnswerInput[]): StoredAnswer[] {
  const out: StoredAnswer[] = [];
  const seen = new Set<string>();
  for (const a of answers) {
    const q = round.questions.find((x) => x.id === a.questionId);
    if (!q) throw new InterviewError(400, `Unknown question ${a.questionId}`);
    if (seen.has(q.id)) throw new InterviewError(400, `Duplicate answer for ${q.id}`);
    seen.add(q.id);
    const ids = [...new Set(a.optionIds)];
    if (ids.length === 0) continue; // nothing tapped = not answered
    if (ids.includes(ANY_ID)) {
      if (ids.length > 1) throw new InterviewError(400, "A way-out answer cannot be combined with other options");
    } else {
      for (const id of ids) if (!q.options.some((o) => o.id === id)) throw new InterviewError(400, `Unknown option ${id}`);
      if (!q.multi && ids.length > 1) throw new InterviewError(400, `${q.id} takes one option`);
      if (q.multi && q.maxSelect && ids.length > q.maxSelect) throw new InterviewError(400, `${q.id} takes at most ${q.maxSelect}`);
    }
    out.push(answerFromOptions(q as unknown as Parameters<typeof answerFromOptions>[0], ids));
  }
  return out;
}

export interface SubmitAnswersResult {
  guesses: PublicGuess[];
  knowledge: Knowledge;
  resolved: string[];
  saved: number;
}

function replaceAnswers(existing: StoredAnswer[], written: StoredAnswer[]): StoredAnswer[] {
  const ids = new Set(written.map((w) => w.questionId));
  return [...existing.filter((e) => !ids.has(e.questionId)), ...written];
}

export async function submitAnswers(userId: string, roundId: string, answers: AnswerInput[]): Promise<SubmitAnswersResult> {
  return withPooledDb(async () => {
    const round = await loadRound(userId, roundId);
    assertFresh(round, "open");
    const written = validateAnswers(round, answers);
    const loaded = await load(userId);
    const all = replaceAnswers(loaded.input.answers, written);
    const modelAfter = buildModel({ ...loaded.input, answers: all });
    const recentDims = [...new Set(written.flatMap((w) => w.dims))];
    const chosen = chooseGuesses(modelAfter, all, recentDims, loaded.hunches);
    const guesses = chosen.map((c) => ({
      id: c.id,
      text: round.guess_wording[c.id] ?? guessTemplate(c.id)!.text[round.lang],
      hunchId: c.hunchId,
    }));
    const { resolved } = await write({ userId, roundId, fromStatus: "open", toStatus: "answered", written, all, loaded, lang: round.lang, guesses });
    const preview = nextPreview(modelAfter, all, round.lang);
    return {
      guesses: guesses.map((g) => ({ id: g.id, text: g.text })),
      knowledge: { percent: knowledgePercent(modelAfter), ...preview },
      resolved,
      saved: written.length,
    };
  });
}

export interface GuessInput {
  id: string;
  answer: GuessAnswer;
}

export async function submitGuesses(userId: string, roundId: string, taps: GuessInput[]): Promise<{ knowledge: Knowledge; resolved: string[]; saved: number }> {
  return withPooledDb(async () => {
    const round = await loadRound(userId, roundId);
    assertFresh(round, "answered");
    const written: StoredAnswer[] = [];
    const hunchStatus: Array<{ id: string; status: "promoted" | "dismissed" }> = [];
    const seen = new Set<string>();
    for (const tap of taps) {
      const stored = round.guesses.find((g) => g.id === tap.id);
      const template = guessTemplate(tap.id);
      if (!stored || !template) throw new InterviewError(400, `Unknown guess ${tap.id}`);
      if (!GUESS_ANSWERS.includes(tap.answer)) throw new InterviewError(400, "Answer must be yes, no or sometimes");
      if (seen.has(tap.id)) throw new InterviewError(400, `Duplicate answer for ${tap.id}`);
      seen.add(tap.id);
      const effects = guessEffects(template, tap.answer);
      written.push({
        questionId: `g:${tap.id}`,
        kind: "g",
        optionIds: [tap.answer],
        effects,
        constraints: [],
        dims: [...new Set(effects.map((e) => e.dim))],
        topic: null,
      });
      if (stored.hunchId && tap.answer !== "sometimes") hunchStatus.push({ id: stored.hunchId, status: tap.answer === "yes" ? "promoted" : "dismissed" });
    }
    const loaded = await load(userId);
    const all = replaceAnswers(loaded.input.answers, written);
    const { resolved } = await write({ userId, roundId, fromStatus: "answered", toStatus: "closed", written, all, loaded, lang: round.lang, hunchStatus });
    const modelAfter = buildModel({ ...loaded.input, answers: all });
    const preview = nextPreview(modelAfter, all, round.lang);
    return { knowledge: { percent: knowledgePercent(modelAfter), ...preview }, resolved, saved: written.length };
  });
}

export { questionDims, templateHolds };
