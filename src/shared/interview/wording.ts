// Validation of what the model returns when it re-words a round. The model never decides meaning:
// every option must name allowed dimensions (the ones of the bank slot it re-words) and the server
// maps them to effects. Anything slow, wrong or sensitive falls back to the bank, question by question.

import { z } from "zod";
import { ANY_ID, type BankQuestion, type BankOption, questionDims } from "./bank.js";
import { DIMENSION_IDS, SENSITIVE_WORDS, type DimensionId, type Effect } from "./dimensions.js";
import { isSafeWording, GUESS_TEMPLATES } from "./guesses.js";

export const aiRoundSchema = z.object({
  questions: z
    .array(
      z.object({
        slot: z.number().int().min(0).max(7),
        prompt: z.string().min(1).max(200),
        options: z
          .array(
            z.object({
              label: z.string().min(1).max(120),
              effects: z.array(z.object({ dim: z.string(), dir: z.enum(["pos", "neg"]) })).min(1).max(3),
            })
          )
          .min(3)
          .max(5),
      })
    )
    .max(8),
  guesses: z.array(z.object({ id: z.string(), text: z.string().min(1).max(200) })).max(6).default([]),
});
export type AiRound = z.infer<typeof aiRoundSchema>;

/** Strength of every AI-declared effect: the model cannot make an answer count more than a bank answer. */
export const AI_EFFECT_STRENGTH = 0.5;

export interface WordingSlot {
  slot: number;
  bank: BankQuestion;
  dims: DimensionId[];
}

export function slotsFor(questions: BankQuestion[]): WordingSlot[] {
  return questions.map((bank, slot) => ({ slot, bank, dims: questionDims(bank) }));
}

/** Server-held question (language already resolved, effects mapped). The client only ever sees ids and labels. */
export interface StoredQuestion {
  id: string;
  topic: BankQuestion["topic"];
  kind: BankQuestion["kind"];
  multi: boolean;
  maxSelect?: number;
  hard?: boolean;
  prompt: string;
  anyLabel: string;
  options: Array<{ id: string; label: string; effects: Effect[]; constraints?: BankOption["constraints"] }>;
  /** True when the model worded it. */
  ai?: boolean;
}

export interface ValidatedWording {
  questions: Map<number, StoredQuestion>;
  guesses: Record<string, string>;
  rejected: number;
}

const DIM_SET = new Set<string>(DIMENSION_IDS);

export function validateWording(raw: unknown, slots: WordingSlot[], anyLabel: string, offeredGuessIds: string[]): ValidatedWording | null {
  const parsed = aiRoundSchema.safeParse(raw);
  if (!parsed.success) return null;
  const out: ValidatedWording = { questions: new Map(), guesses: {}, rejected: 0 };
  for (const q of parsed.data.questions) {
    const slot = slots.find((s) => s.slot === q.slot);
    if (!slot || out.questions.has(q.slot) || slot.bank.hard || slot.bank.fixed) {
      out.rejected++;
      continue;
    }
    const allowed = new Set<string>(slot.dims);
    const labels = new Set<string>();
    const options: StoredQuestion["options"] = [];
    let ok = isSafeWording(q.prompt) && q.prompt.length <= 140;
    for (const [i, o] of q.options.entries()) {
      const effects: Effect[] = [];
      const seen = new Set<string>();
      for (const e of o.effects) {
        if (!DIM_SET.has(e.dim) || !allowed.has(e.dim) || seen.has(e.dim)) ok = false;
        else effects.push({ dim: e.dim as DimensionId, dir: e.dir === "pos" ? 1 : -1, s: AI_EFFECT_STRENGTH });
        seen.add(e.dim);
      }
      const label = o.label.trim();
      if (label.length < 2 || label.length > 90 || SENSITIVE_WORDS.test(label) || /https?:|www\./i.test(label) || labels.has(label.toLowerCase()) || label === anyLabel) ok = false;
      labels.add(label.toLowerCase());
      options.push({ id: `o${i}`, label, effects });
    }
    const distinctDims = new Set(options.flatMap((o) => o.effects.map((e) => e.dim)));
    if (slot.bank.kind === "compare" && distinctDims.size < 2) ok = false;
    if (!ok) {
      out.rejected++;
      continue;
    }
    out.questions.set(q.slot, {
      id: slot.bank.id,
      topic: slot.bank.topic,
      kind: slot.bank.kind,
      multi: slot.bank.multi,
      maxSelect: slot.bank.maxSelect,
      prompt: q.prompt.trim(),
      anyLabel,
      options,
      ai: true,
    });
  }
  const offered = new Set(offeredGuessIds);
  for (const g of parsed.data.guesses) {
    if (!offered.has(g.id) || !GUESS_TEMPLATES.some((t) => t.id === g.id)) continue;
    if (isSafeWording(g.text)) out.guesses[g.id] = g.text.trim();
  }
  return out;
}

export { ANY_ID };
