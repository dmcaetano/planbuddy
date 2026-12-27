// Assumptions: up to three guesses drawn from what was just learnt, each answered with one tap
// (Yes / Sometimes / No). A guess is never stored as a fact before the tap. Never about health,
// allergies, religion, money problems or relationships: templates only touch `guessable` dimensions
// and a wording check refuses anything sensitive (also for AI-written wording).

import { DIMENSIONS, SENSITIVE_WORDS, fx, type DimensionId, type Effect, type Lang, type Localized } from "./dimensions.js";
import type { Model, StoredAnswer } from "./model.js";
import { confidenceOf } from "./model.js";

export type GuessAnswer = "yes" | "no" | "sometimes";
export const GUESS_ANSWERS: GuessAnswer[] = ["yes", "no", "sometimes"];

export interface GuessCondition {
  dim: DimensionId;
  /** +1: belief must exceed `min`; -1: belief must be below -min. */
  sign: 1 | -1;
  min: number;
}

export interface GuessTemplate {
  id: string;
  text: Localized;
  when: GuessCondition[];
  /** Effects of a Yes. */
  yes: Effect[];
  /** Effects of a No: the opposite, or nothing. */
  no: Effect[];
  /** Effects of a Sometimes (a lighter Yes). */
  sometimes: Effect[];
}

function T(id: string, en: string, pt: string, when: Array<[DimensionId, 1 | -1, number]>, yes: string, no: string): GuessTemplate {
  const yesFx = fx(yes);
  return {
    id,
    text: { en, pt },
    when: when.map(([dim, sign, min]) => ({ dim, sign, min })),
    yes: yesFx.map((e) => ({ ...e, s: 0.6 })),
    no: fx(no).map((e) => ({ ...e, s: 0.5 })),
    sometimes: yesFx.map((e) => ({ ...e, s: 0.2 })),
  };
}

export const GUESS_TEMPLATES: GuessTemplate[] = [
  T("sea_lunch", "You would rather have a long lunch by the sea than visit a museum.", "Preferias um almoço demorado junto ao mar a visitar um museu.", [["sea", 1, 0.2], ["foodFocus", 1, 0.1]], "sea+ foodFocus+ culture-", "culture+"),
  T("trail_picnic", "A trail with a picnic beats a restaurant lunch.", "Um trilho com piquenique vale mais do que um almoço de restaurante.", [["nature", 1, 0.2], ["activity", 1, 0.1]], "nature+ activity+ foodFocus-", "foodFocus+"),
  T("slow_day", "A slow day with one or two stops beats a packed itinerary.", "Um dia calmo com uma ou duas paragens vale mais do que um roteiro cheio.", [["activity", -1, 0.2]], "activity-", "activity+"),
  T("old_town", "Old streets, a museum and a café are your idea of a good day.", "Ruas antigas, um museu e um café são o teu dia ideal.", [["culture", 1, 0.2], ["nature", -1, 0.05]], "culture+ nature-", "culture-"),
  T("late_start", "Your best days start late and end with dinner after sunset.", "Os teus melhores dias começam tarde e acabam num jantar depois do pôr do sol.", [["timeOfDay", 1, 0.2]], "timeOfDay+", "timeOfDay-"),
  T("early_bird", "You like to start early and be home before it gets late.", "Gostas de começar cedo e estar em casa antes de ficar tarde.", [["timeOfDay", -1, 0.2]], "timeOfDay-", "timeOfDay+"),
  T("favourite_place", "You would rather return to a favourite place than try a new one.", "Preferes voltar a um sítio favorito a experimentar um novo.", [["novelty", -1, 0.2]], "novelty-", "novelty+"),
  T("new_place", "A place you have never been beats a safe favourite.", "Um sítio onde nunca estiveste vale mais do que um favorito seguro.", [["novelty", 1, 0.2]], "novelty+", "novelty-"),
  T("stay_near", "You would rather stay near home than travel an hour for something special.", "Preferes ficar perto de casa a viajar uma hora para algo especial.", [["distance", -1, 0.2]], "distance-", "distance+"),
  T("worth_drive", "A longer drive is worth it for a really good place.", "Vale a pena conduzir mais tempo por um sítio mesmo bom.", [["distance", 1, 0.2]], "distance+", "distance-"),
  T("quiet_places", "Small, quiet places beat anywhere with a crowd.", "Sítios pequenos e sossegados valem mais do que qualquer lugar cheio.", [["social", -1, 0.2]], "social-", "social+"),
  T("buzz", "A place with a buzz is better than a peaceful one.", "Um sítio com animação é melhor do que um sossegado.", [["social", 1, 0.2]], "social+", "social-"),
  T("market_over_formal", "A good market or tasca beats a formal restaurant.", "Um bom mercado ou tasca vale mais do que um restaurante formal.", [["foodStyle", 1, 0.2]], "foodStyle+ foodFocus-", "foodStyle-"),
  T("special_meal", "One really special meal is the highlight of a good day.", "Uma refeição mesmo especial é o ponto alto de um bom dia.", [["foodStyle", -1, 0.2], ["foodFocus", 1, 0.1]], "foodStyle- foodFocus+", "foodStyle+"),
  T("night_away", "A night away is worth planning for.", "Uma noite fora vale a pena planear.", [["trips", 1, 0.2]], "trips+", "trips-"),
  T("outside", "Unless it pours, you would rather be outside.", "A não ser que chova a potes, preferes estar ao ar livre.", [["indoorOutdoor", 1, 0.2]], "indoorOutdoor+", "indoorOutdoor-"),
  T("cosy_inside", "A cosy indoor place wins over a nice view in the cold.", "Um sítio acolhedor dentro de portas ganha a uma bela vista com frio.", [["indoorOutdoor", -1, 0.2]], "indoorOutdoor-", "indoorOutdoor+"),
  T("local_cuisine", "You like local, traditional food more than something exotic.", "Gostas mais de comida local e tradicional do que de algo exótico.", [["cuisine", 1, 0.2]], "cuisine+", "cuisine-"),
];

const BY_ID = new Map(GUESS_TEMPLATES.map((t) => [t.id, t]));
export function guessTemplate(id: string): GuessTemplate | undefined {
  return BY_ID.get(id);
}

export function guessEffects(template: GuessTemplate, answer: GuessAnswer): Effect[] {
  return answer === "yes" ? template.yes : answer === "no" ? template.no : template.sometimes;
}

/** True when a piece of wording is safe to show as a guess. */
export function isSafeWording(text: string): boolean {
  return text.trim().length >= 12 && text.length <= 160 && !SENSITIVE_WORDS.test(text) && !/https?:|www\./i.test(text);
}

export interface ChosenGuess {
  id: string;
  /** Hunch the guess reuses (it is closed by the tap). */
  hunchId: string | null;
}

export function templateHolds(t: GuessTemplate, model: Model): boolean {
  return t.when.every((c) => {
    const s = model[c.dim];
    if (confidenceOf(s.mass) < 0.25) return false;
    return c.sign === 1 ? s.belief > c.min : s.belief < -c.min;
  });
}

/**
 * Up to `max` guesses worth asking: the template holds, was not answered yet, and touches a dimension
 * learnt in this round first. Hunches that already say the same are reused (and closed by the tap).
 */
export function chooseGuesses(
  model: Model,
  answers: StoredAnswer[],
  recentDims: DimensionId[],
  hunches: Array<{ id: string; text: string; polarity: "love" | "avoid" }>,
  max = 3
): ChosenGuess[] {
  const answeredIds = new Set(answers.filter((a) => a.kind === "g").map((a) => a.questionId.slice(2)));
  const recent = new Set(recentDims);
  const scored: Array<{ t: GuessTemplate; score: number }> = [];
  for (const t of GUESS_TEMPLATES) {
    if (answeredIds.has(t.id)) continue;
    if (!t.when.every((c) => DIMENSIONS[c.dim].guessable)) continue;
    if (!t.yes.every((e) => DIMENSIONS[e.dim].guessable) || !t.no.every((e) => DIMENSIONS[e.dim].guessable)) continue;
    if (!isSafeWording(t.text.en) || !isSafeWording(t.text.pt)) continue;
    if (!templateHolds(t, model)) continue;
    const touchesRecent = t.when.some((c) => recent.has(c.dim)) ? 1 : 0;
    // Prefer guesses that rest on strong beliefs of the round just answered, then the least settled ones.
    const strength = t.when.reduce((sum, c) => sum + Math.abs(model[c.dim].belief), 0) / t.when.length;
    scored.push({ t, score: touchesRecent * 2 + strength });
  }
  scored.sort((a, b) => b.score - a.score || (a.t.id < b.t.id ? -1 : 1));
  const chosen: ChosenGuess[] = [];
  const usedDims = new Set<DimensionId>();
  for (const { t } of scored) {
    if (chosen.length >= max) break;
    const primary = t.yes[0].dim;
    if (usedDims.has(primary)) continue;
    usedDims.add(primary);
    const hunch = hunches.find((h) => h.polarity === "love" && matchesGuess(h.text, t));
    chosen.push({ id: t.id, hunchId: hunch?.id ?? null });
  }
  return chosen;
}

function matchesGuess(hunchText: string, t: GuessTemplate): boolean {
  const e = t.yes[0];
  const pole = e.dir === 1 ? DIMENSIONS[e.dim].posPole : DIMENSIONS[e.dim].negPole;
  const words = (pole.text ?? "").toLowerCase().split(/[^a-z]+/).filter((w) => w.length >= 5);
  const h = hunchText.toLowerCase();
  return words.some((w) => h.includes(w));
}

export function guessText(id: string, lang: Lang): string | null {
  return guessTemplate(id)?.text[lang] ?? null;
}
