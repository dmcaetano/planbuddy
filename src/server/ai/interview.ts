// Optional AI wording for an interview round (DeepSeek V4 Flash through OpenRouter, reasoning off,
// one call per round). The model only words the options and guesses of questions the code chose;
// it never picks the dimensions of a question or what an answer writes. See shared/interview/wording.ts.

import { callAiJson } from "./deepseek.js";
import { currentAiMode } from "./index.js";
import { aiRoundSchema, type AiRound, type WordingSlot } from "../../shared/interview/wording.js";
import { DIMENSIONS, type DimensionId, type Lang } from "../../shared/interview/dimensions.js";
import { logger } from "../logger.js";

export const INTERVIEW_AI_TIMEOUT_MS = 8000;

export interface WordRoundInput {
  lang: Lang;
  slots: WordingSlot[];
  /** Coarse leanings, e.g. "sea: leans yes". Never taste text, names or constraints. */
  leanings: string[];
  guessCandidates: Array<{ id: string; text: string }>;
}

export interface WordRoundDeps {
  enabled?: () => boolean;
  call?: (system: string, user: string) => Promise<AiRound>;
  timeoutMs?: number;
}

function system(lang: Lang): string {
  const language = lang === "pt" ? "European Portuguese (pt-PT, informal tu)" : "English";
  return [
    `You word short tap-to-answer questions for a day-planning app, in ${language}.`,
    "You receive question slots. Each slot lists the ONLY dimensions its options may express, with the meaning of the positive (pos) and negative (neg) pole.",
    "For each slot write one question (max 90 characters) and 3 to 5 options (each max 60 characters, concrete everyday situations, not abstract adjectives).",
    "Each option must list 1 to 3 effects {dim, dir} using only the slot's dimensions. In a 'compare' slot the options must differ in at least two dimensions.",
    "Never mention health, allergies, diets, religion, money problems, relationships or any person's name. Never ask for text.",
    "Also reword up to 3 of the offered guesses (keep their meaning, max 120 characters).",
    'Reply with JSON only: {"questions":[{"slot":0,"prompt":"...","options":[{"label":"...","effects":[{"dim":"sea","dir":"pos"}]}]}],"guesses":[{"id":"...","text":"..."}]}',
  ].join("\n");
}

function user(input: WordRoundInput): string {
  const slots = input.slots.map((s) => ({
    slot: s.slot,
    kind: s.bank.kind,
    example: s.bank.prompt[input.lang],
    dimensions: s.dims.map((d: DimensionId) => ({ id: d, pos: DIMENSIONS[d].pos.en, neg: DIMENSIONS[d].neg.en })),
  }));
  return JSON.stringify({ slots, whatWeAlreadyKnow: input.leanings, guessesYouMayReword: input.guessCandidates });
}

/** Returns the raw (not yet validated for dimensions) wording, or null when AI is off, slow or wrong. */
export async function wordInterviewRound(input: WordRoundInput, deps: WordRoundDeps = {}): Promise<AiRound | null> {
  const enabled = deps.enabled ?? (() => currentAiMode() === "deepseek");
  if (!enabled() || input.slots.length === 0) return null;
  const call =
    deps.call ??
    ((sys: string, usr: string) => callAiJson(sys, usr, aiRoundSchema, { fast: true }));
  const timeoutMs = deps.timeoutMs ?? INTERVIEW_AI_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      call(system(input.lang), user(input)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("interview AI timed out")), timeoutMs);
      }),
    ]);
  } catch (err) {
    logger.warn("Interview wording unavailable; using the question bank", { error: String(err).slice(0, 200) });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
