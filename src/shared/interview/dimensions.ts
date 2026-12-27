// Taste dimensions of the adaptive interview.
//
// A dimension is one axis of the "result space" of a person's tastes. Each answer produces
// signed evidence on one or more dimensions; the model (model.ts) turns evidence into a belief
// and a confidence; the selector asks about what is uncertain AND matters for plans.
//
// The texts below are what is written to Memory (as tastes) and therefore what the plan engine
// reads: scoring.ts matches words of 4+ letters against the candidate text, and routeAgent's
// profileOf sends them to the planner as lovedTastes / avoidTastes. They stay English on purpose
// (the engine tokenises a-z only) while labels shown to the user are localised.

export type Lang = "en" | "pt";
export type Localized = Record<Lang, string>;

export const DIMENSION_IDS = [
  "nature",
  "sea",
  "culture",
  "foodFocus",
  "foodStyle",
  "cuisine",
  "activity",
  "social",
  "novelty",
  "budget",
  "distance",
  "timeOfDay",
  "indoorOutdoor",
  "kidsPets",
  "trips",
  "limits",
] as const;
export type DimensionId = (typeof DIMENSION_IDS)[number];

export interface Pole {
  /** What is written to Memory. Absent = evidence only (nothing is written for this pole). */
  text?: string;
  polarity?: "love" | "avoid";
  /** Extra words (besides the words of `text`) that tell the model an existing taste points here. */
  kw?: string;
}

export interface Dimension {
  id: DimensionId;
  /** How much knowing this changes a plan (0..1). */
  weight: number;
  label: Localized;
  /** Human labels of the two poles, for explanations. */
  pos: Localized;
  neg: Localized;
  posPole: Pole;
  negPole: Pole;
  /** Topic of the Memory "Interviews" section. */
  topic: TopicId;
  /** May the app word a guess about it? Never for health, allergies, religion, money or relationships. */
  guessable: boolean;
}

export const TOPIC_IDS = ["food", "nature", "culture", "trips", "evenings", "family", "budget"] as const;
export type TopicId = (typeof TOPIC_IDS)[number];

export const TOPIC_LABELS: Record<TopicId, Localized> = {
  food: { en: "Food", pt: "Comida" },
  nature: { en: "Nature and sea", pt: "Natureza e mar" },
  culture: { en: "Culture", pt: "Cultura" },
  trips: { en: "Trips", pt: "Viagens" },
  evenings: { en: "Evenings", pt: "Serões" },
  family: { en: "With kids or pets", pt: "Com crianças ou animais" },
  budget: { en: "Budget and distance", pt: "Orçamento e distância" },
};

export const DIMENSIONS: Record<DimensionId, Dimension> = {
  nature: {
    id: "nature", weight: 0.9, topic: "nature", guessable: true,
    label: { en: "nature", pt: "natureza" }, pos: { en: "nature", pt: "natureza" }, neg: { en: "city", pt: "cidade" },
    posPole: { text: "nature parks trails scenic gardens", polarity: "love", kw: "forest green hiking" },
    negPole: { text: "city streets old-town neighbourhood urban", polarity: "love", kw: "downtown" },
  },
  sea: {
    id: "sea", weight: 0.8, topic: "nature", guessable: true,
    label: { en: "the sea", pt: "o mar" }, pos: { en: "sea", pt: "mar" }, neg: { en: "inland", pt: "interior" },
    posPole: { text: "beach coastal waterfront seaside", polarity: "love", kw: "swimming sea ocean" },
    negPole: { text: "mountain countryside inland forest", polarity: "love", kw: "hills" },
  },
  culture: {
    id: "culture", weight: 0.9, topic: "culture", guessable: true,
    label: { en: "culture", pt: "cultura" }, pos: { en: "culture", pt: "cultura" }, neg: { en: "no museums", pt: "sem museus" },
    posPole: { text: "culture museum historic gallery", polarity: "love", kw: "learning heritage" },
    negPole: { text: "museum gallery exhibition", polarity: "avoid" },
  },
  foodFocus: {
    id: "foodFocus", weight: 1, topic: "food", guessable: true,
    label: { en: "the role of food", pt: "o papel da comida" }, pos: { en: "food is the event", pt: "a comida é o centro" }, neg: { en: "food is fuel", pt: "a comida é só combustível" },
    posPole: { text: "restaurant lunch dinner tasting meal-centered", polarity: "love", kw: "restaurants foodie" },
    negPole: { text: "quick simple snack takeaway picnic", polarity: "love", kw: "activity-first" },
  },
  foodStyle: {
    id: "foodStyle", weight: 0.7, topic: "food", guessable: true,
    label: { en: "food style", pt: "o estilo de comida" }, pos: { en: "casual", pt: "descontraído" }, neg: { en: "special", pt: "especial" },
    posPole: { text: "market street-food tavern casual cafe", polarity: "love", kw: "tasca stalls" },
    negPole: { text: "special chef tasting-menu fine-dining", polarity: "love", kw: "upscale" },
  },
  cuisine: {
    id: "cuisine", weight: 0.6, topic: "food", guessable: true,
    label: { en: "cuisine", pt: "a cozinha" }, pos: { en: "local classics", pt: "clássicos locais" }, neg: { en: "from far away", pt: "de longe" },
    posPole: { text: "local traditional regional cuisine", polarity: "love", kw: "classics" },
    negPole: { text: "international fusion global cuisine", polarity: "love", kw: "foreign" },
  },
  activity: {
    id: "activity", weight: 1, topic: "nature", guessable: true,
    label: { en: "activity level", pt: "o nível de atividade" }, pos: { en: "active", pt: "ativo" }, neg: { en: "relaxed", pt: "calmo" },
    posPole: { text: "active hiking cycling adventure", polarity: "love", kw: "adrenaline climbing packed energetic" },
    negPole: { text: "relaxed slow unhurried gentle leisurely", polarity: "love", kw: "restorative wellness quiet-day" },
  },
  social: {
    id: "social", weight: 0.7, topic: "evenings", guessable: true,
    label: { en: "social energy", pt: "a energia social" }, pos: { en: "lively", pt: "animado" }, neg: { en: "quiet", pt: "sossegado" },
    posPole: { text: "lively buzz music social", polarity: "love", kw: "nightlife concert crowded" },
    negPole: { text: "quiet low-key uncrowded peaceful", polarity: "love", kw: "intimate" },
  },
  novelty: {
    id: "novelty", weight: 0.5, topic: "culture", guessable: true,
    label: { en: "trying new things", pt: "experimentar o novo" }, pos: { en: "new", pt: "novo" }, neg: { en: "familiar", pt: "conhecido" },
    posPole: { text: "new hidden-gem unusual offbeat discovery", polarity: "love", kw: "undiscovered" },
    negPole: { text: "classic favourite familiar traditional", polarity: "love", kw: "usual" },
  },
  budget: {
    id: "budget", weight: 0.8, topic: "budget", guessable: false,
    label: { en: "budget", pt: "o orçamento" }, pos: { en: "happy to splurge", pt: "disposto a gastar" }, neg: { en: "low-cost", pt: "económico" },
    posPole: { text: "special-occasion upscale treat", polarity: "love", kw: "splurge" },
    negPole: { text: "free low-cost budget picnic", polarity: "love", kw: "cheap" },
  },
  distance: {
    id: "distance", weight: 0.8, topic: "budget", guessable: true,
    label: { en: "how far to go", pt: "a distância" }, pos: { en: "far", pt: "longe" }, neg: { en: "near", pt: "perto" },
    posPole: { text: "scenic drive day-trip road-trip", polarity: "love", kw: "farther" },
    negPole: { text: "nearby walkable local close-to-home", polarity: "love", kw: "neighbourhood" },
  },
  timeOfDay: {
    id: "timeOfDay", weight: 0.6, topic: "evenings", guessable: true,
    label: { en: "time of day", pt: "a hora do dia" }, pos: { en: "evening", pt: "noite" }, neg: { en: "morning", pt: "manhã" },
    posPole: { text: "evening dinner sunset late", polarity: "love", kw: "night" },
    negPole: { text: "morning breakfast sunrise early", polarity: "love", kw: "brunch" },
  },
  indoorOutdoor: {
    id: "indoorOutdoor", weight: 0.9, topic: "nature", guessable: true,
    label: { en: "indoors or outdoors", pt: "dentro ou fora" }, pos: { en: "outdoors", pt: "ao ar livre" }, neg: { en: "indoors", pt: "em espaços fechados" },
    posPole: { text: "outdoors open-air terrace waterfront", polarity: "love", kw: "outside" },
    negPole: { text: "indoor cosy studio cafe", polarity: "love", kw: "inside" },
  },
  kidsPets: {
    id: "kidsPets", weight: 1, topic: "family", guessable: false,
    label: { en: "kids and pets", pt: "crianças e animais" }, pos: { en: "kids or pets along", pt: "com crianças ou animais" }, neg: { en: "adults only", pt: "só adultos" },
    posPole: { text: "family-friendly kids playground dogs", polarity: "love", kw: "children pets" },
    negPole: {},
  },
  trips: {
    id: "trips", weight: 0.5, topic: "trips", guessable: true,
    label: { en: "trips", pt: "viagens" }, pos: { en: "away for a night", pt: "fora uma noite" }, neg: { en: "day outings", pt: "passeios de um dia" },
    posPole: { text: "weekend getaway overnight escape", polarity: "love", kw: "cabin trip" },
    negPole: {},
  },
  limits: {
    id: "limits", weight: 0.9, topic: "food", guessable: false,
    label: { en: "hard limits", pt: "limites" }, pos: { en: "has limits", pt: "tem limites" }, neg: { en: "no limits", pt: "sem limites" },
    posPole: {}, negPole: {},
  },
};

/** Dimensions the interview may never word a guess about (health, allergies, religion, money, family/relationships). */
export const SENSITIVE_WORDS =
  /allerg|alerg|celiac|coeliac|gluten|lactose|diabet|medic|inj[uú]r|lesã|pregnan|gr[aá]vid|asthma|asma|surgery|cirurg|disab|defici|wheelchair|cadeira de rodas|mobility|mobilidade|illness|doen[cç]a|health|saúde|cancer|religi|church|igreja|mosque|mesquita|halal|kosher|\bgod\b|deus|poor\b|pobre|debt|d[ií]vida|afford|broke|salary|sal[aá]rio|divorc|breakup|girlfriend|boyfriend|namorad|husband|wife|marido|mulher|casad|ex-/i;

export interface Effect {
  dim: DimensionId;
  /** +1 = positive pole, -1 = negative pole. */
  dir: 1 | -1;
  /** Strength 0..1. */
  s: number;
}

const STRENGTH: Record<string, number> = { "+": 0.5, "-": 0.5, "++": 0.8, "--": 0.8, "+++": 1, "---": 1 };

/** "sea+ food++ act-" -> effects. Used by the hand-written bank; unknown dimensions throw so typos fail the tests. */
export function fx(spec: string): Effect[] {
  const out: Effect[] = [];
  for (const part of spec.split(/\s+/).filter(Boolean)) {
    const m = /^([a-zA-Z]+)(\+{1,3}|-{1,3})$/.exec(part);
    if (!m) throw new Error(`bad effect "${part}"`);
    const dim = m[1] as DimensionId;
    if (!(dim in DIMENSIONS)) throw new Error(`unknown dimension "${dim}"`);
    out.push({ dim, dir: m[2][0] === "+" ? 1 : -1, s: STRENGTH[m[2]] });
  }
  return out;
}

export function poleOf(dim: DimensionId, dir: 1 | -1): Pole {
  return dir === 1 ? DIMENSIONS[dim].posPole : DIMENSIONS[dim].negPole;
}

/** The slot key under which a pole's taste row is stored in Memory (`tastes.interview_key`). */
export function slotKey(dim: DimensionId, dir: 1 | -1): string {
  return `${dim}:${dir === 1 ? "pos" : "neg"}`;
}

function words(text: string, min = 4): string[] {
  return text.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= min);
}

// Words too generic to say anything about one dimension on their own.
const GENERIC = new Set(["special", "local", "free", "cafe", "family", "friendly", "late", "early", "new", "near", "close", "home", "city", "love", "like"]);

const POLE_KEYWORDS: Array<{ dim: DimensionId; dir: 1 | -1; kw: string[] }> = [];
for (const d of Object.values(DIMENSIONS)) {
  for (const dir of [1, -1] as const) {
    const pole = poleOf(d.id, dir);
    const kw = [...words(pole.text ?? ""), ...words(pole.kw ?? "", 3)].filter((w) => !GENERIC.has(w));
    if (kw.length) POLE_KEYWORDS.push({ dim: d.id, dir, kw });
  }
}

/**
 * Evidence an existing taste/hunch/constraint/reaction text carries on each dimension, by keyword.
 * `polarity` flips the direction for "avoid" texts. Whole-word (or prefix of 4+ letter) match only.
 */
export function evidenceFromText(text: string, polarity: "love" | "avoid", s: number): Effect[] {
  const toks = words(text);
  if (toks.length === 0) return [];
  const hits = new Map<string, Effect>();
  for (const entry of POLE_KEYWORDS) {
    const kw = entry.kw;
    const matched = kw.some((k) => toks.some((t) => t === k || (k.length >= 5 && (t.startsWith(k) || k.startsWith(t)) && t.length >= 5)));
    if (!matched) continue;
    const dir = (polarity === "love" ? entry.dir : -entry.dir) as 1 | -1;
    const key = `${entry.dim}:${dir}`;
    if (!hits.has(key)) hits.set(key, { dim: entry.dim, dir, s });
  }
  return [...hits.values()];
}

export const CONSTRAINT_TEXTS = {
  peanuts: "Peanut and tree-nut allergy",
  shellfish: "Shellfish allergy",
  dairy: "Dairy/lactose-free only",
  gluten: "Celiac; gluten-free only",
  alcohol: "No alcohol",
  stairs: "No stairs; step-free access required",
  noise: "Avoid loud places and crowds; quiet only",
  seafood: "No seafood",
  spicy: "No spicy food",
} as const;
export type ConstraintKey = keyof typeof CONSTRAINT_TEXTS;
export const CONSTRAINT_KEYS = Object.keys(CONSTRAINT_TEXTS) as ConstraintKey[];
