// Interview language: the app is English only, so the interview follows the browser language
// (English or European Portuguese) and everything else is left as it is.
export type InterviewLang = "en" | "pt";

export function interviewLang(): InterviewLang {
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("pt") ? "pt" : "en";
}

const STRINGS = {
  title: { en: "Four quick taps", pt: "Quatro toques rápidos" },
  intro: { en: "Tap what fits you. Skip any you like: nothing needs typing.", pt: "Toca no que combina contigo. Podes saltar qualquer uma: não é preciso escrever nada." },
  pickUpTo: { en: "Pick up to {n}", pt: "Escolhe até {n}" },
  selectAll: { en: "Pick all that apply", pt: "Escolhe todas as que se aplicam" },
  answered: { en: "{n} of {total} answered", pt: "{n} de {total} respondidas" },
  continue: { en: "Continue", pt: "Continuar" },
  saving: { en: "Saving…", pt: "A guardar…" },
  loading: { en: "Getting your questions…", pt: "A preparar as tuas perguntas…" },
  preparing: { en: "Preparing your next questions…", pt: "A preparar as próximas perguntas…" },
  back: { en: "Back", pt: "Voltar" },
  skip: { en: "Skip", pt: "Saltar" },
  guessTitle: { en: "Am I right?", pt: "Estou certo?" },
  guessIntro: { en: "My guesses from what you said. Nothing is saved until you tap.", pt: "O que julgo a partir do que disseste. Só guardo depois de tocares." },
  noGuesses: { en: "Nothing to guess yet. Your answers are saved.", pt: "Ainda não tenho palpites. As tuas respostas ficaram guardadas." },
  yes: { en: "Yes", pt: "Sim" },
  sometimes: { en: "Sometimes", pt: "Às vezes" },
  no: { en: "No", pt: "Não" },
  knows: { en: "PlanBuddy knows you", pt: "O PlanBuddy conhece-te" },
  nextClears: { en: "The next round clears up: {list}", pt: "A próxima ronda esclarece: {list}" },
  firstPlan: { en: "Show me my first plan", pt: "Mostra-me o meu primeiro plano" },
  more: { en: "4 more questions", pt: "Mais 4 perguntas" },
  doneBtn: { en: "I'm done", pt: "Já chega" },
  backToMemory: { en: "Back to Memory", pt: "Voltar à Memória" },
  nothingLeft: { en: "Nothing useful left to ask. PlanBuddy knows you well enough for now.", pt: "Já não há mais nada útil para perguntar. O PlanBuddy conhece-te bem por agora." },
  topicDone: { en: "You have answered everything in this topic.", pt: "Já respondeste a tudo neste tema." },
  redo: { en: "Answer again", pt: "Responder outra vez" },
  error: { en: "Something went wrong. Try again.", pt: "Algo correu mal. Tenta outra vez." },
  retry: { en: "Try again", pt: "Tentar outra vez" },
  stale: { en: "That round expired. Here are fresh questions.", pt: "Essa ronda expirou. Aqui estão perguntas novas." },
  replaced: { en: "Replaced older answers that disagreed: {list}", pt: "Substituí respostas antigas que não coincidiam: {list}" },
  round: { en: "Round {n}", pt: "Ronda {n}" },
  interviews: { en: "Interviews", pt: "Entrevistas" },
  interviewsIntro: { en: "Four tappable questions at a time. Everything you answer shows up in your lists below, marked as coming from an interview.", pt: "Quatro perguntas de cada vez, só com toques. Tudo o que responderes aparece nas listas abaixo, marcado como vindo de uma entrevista." },
  nextFour: { en: "Next 4 questions", pt: "Próximas 4 perguntas" },
  topics: { en: "Topics", pt: "Temas" },
  known: { en: "known", pt: "conhecido" },
  never: { en: "not done yet", pt: "ainda por fazer" },
  lastDone: { en: "last done {date}", pt: "feito em {date}" },
  start: { en: "Start", pt: "Começar" },
  fromInterview: { en: "From an interview", pt: "De uma entrevista" },
  location: { en: "Use my current location", pt: "Usar a minha localização atual" },
  locating: { en: "Finding you…", pt: "A localizar…" },
  locationFail: { en: "Could not get your location. Search for your city instead.", pt: "Não consegui obter a localização. Procura a tua cidade." },
} as const;

export type TextKey = keyof typeof STRINGS;

export function tr(key: TextKey, lang: InterviewLang, vars: Record<string, string | number> = {}): string {
  let s: string = STRINGS[key][lang];
  for (const [k, v] of Object.entries(vars)) s = s.replace(`{${k}}`, String(v));
  return s;
}
