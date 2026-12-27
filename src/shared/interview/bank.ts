// Hand-written question bank of the adaptive interview (English + European Portuguese).
//
// The bank alone gives a good interview: the AI layer may only re-word a bank slot, never replace
// its meaning. Every option declares what it is evidence of ("sea+ food-"), plus at most hard
// constraints from the existing quiz texts. The client never sends text: only ids of a stored round.

import { CONSTRAINT_KEYS, fx, type ConstraintKey, type DimensionId, type Effect, type Localized, type TopicId } from "./dimensions.js";

export interface BankOption {
  id: string;
  label: Localized;
  effects: Effect[];
  constraints?: ConstraintKey[];
}

export type QuestionKind = "single" | "compare" | "multi";

export interface BankQuestion {
  id: string;
  topic: TopicId;
  kind: QuestionKind;
  /** Multi-select allowed (picks up to maxSelect). */
  multi: boolean;
  maxSelect?: number;
  prompt: Localized;
  options: BankOption[];
  /** Label of the "way out" option; defaults to "Any of these". */
  anyLabel?: Localized;
  /** Asked only in the fixed first round. */
  fixed?: boolean;
  /** Hard-constraint question: its answers are never reworded by the AI. */
  hard?: boolean;
}

export const ANY_ID = "_any";
export const ANY_LABEL: Localized = { en: "Any of these", pt: "Qualquer uma" };
export const NONE_LABEL: Localized = { en: "None of these", pt: "Nenhuma destas" };

type OptTuple = [id: string, en: string, pt: string, spec: string, constraints?: ConstraintKey[]];

function Q(
  id: string,
  topic: TopicId,
  kind: QuestionKind,
  prompt: [string, string],
  options: OptTuple[],
  extra: Partial<Pick<BankQuestion, "multi" | "maxSelect" | "anyLabel" | "fixed" | "hard">> = {}
): BankQuestion {
  return {
    id,
    topic,
    kind,
    multi: extra.multi ?? kind === "multi",
    maxSelect: extra.maxSelect,
    anyLabel: extra.anyLabel,
    fixed: extra.fixed,
    hard: extra.hard,
    prompt: { en: prompt[0], pt: prompt[1] },
    options: options.map(([oid, en, pt, spec, constraints]) => ({
      id: oid,
      label: { en, pt },
      effects: fx(spec),
      ...(constraints ? { constraints } : {}),
    })),
  };
}

// ---- Round 1 (fixed, instant) -------------------------------------------------------------------
// Chosen because they split the space of possible plans the most: who is along (kids/pets change
// every place), what a good day looks like (4 contrasting days, 3-4 dimensions each), what food
// means (it decides the meal beat) and what must never happen (hard filters).
export const ROUND_ONE: BankQuestion[] = [
  Q("r1.company", "family", "single", ["Who usually comes along?", "Quem costuma ir contigo?"], [
    ["alone", "Just me", "Só eu", "social-- kidsPets--"],
    ["partner", "My partner", "O meu par", "social- kidsPets-- foodFocus+"],
    ["kids", "Kids", "Crianças", "kidsPets+++ activity+"],
    ["friends", "Friends", "Amigos", "social++ kidsPets--"],
    ["dog", "A dog", "Um cão", "kidsPets++ indoorOutdoor+ nature+"],
  ], { anyLabel: { en: "It varies", pt: "Varia" }, fixed: true }),
  Q("r1.day", "nature", "compare", ["Which Saturday would you pick?", "Qual destes sábados escolhias?"], [
    ["sea", "A long lunch by the sea, then a slow walk on the sand", "Almoço demorado junto ao mar e passeio lento na areia", "sea++ foodFocus+ activity- indoorOutdoor+"],
    ["museum", "A museum, a small restaurant and a bookshop", "Um museu, um restaurante pequeno e uma livraria", "culture++ nature- indoorOutdoor- foodStyle+"],
    ["trail", "A trail into the hills with a packed lunch", "Um trilho nas serras com almoço no farnel", "nature++ activity++ foodFocus- distance+"],
    ["market", "A market, street food and a lively bar after dark", "Um mercado, comida de rua e um bar animado à noite", "foodStyle++ social++ timeOfDay++ nature-"],
  ], { multi: true, maxSelect: 2, fixed: true }),
  Q("r1.food", "food", "single", ["What does food mean in a day out?", "O que é a comida num dia de passeio?"], [
    ["event", "The main event: I plan the day around a table", "O centro do dia: planeio tudo à volta da mesa", "foodFocus++ budget+"],
    ["local", "A good local place, nothing fancy", "Um bom sítio local, nada de sofisticado", "foodStyle++ cuisine+ foodFocus+"],
    ["quick", "Quick and simple, so we can keep going", "Rápida e simples, para continuar o passeio", "foodFocus-- activity+"],
    ["picnic", "A picnic or market snacks", "Um piquenique ou petiscos do mercado", "foodFocus- nature+ budget- indoorOutdoor+"],
  ], { fixed: true }),
  Q("r1.never", "food", "multi", ["What must never happen?", "O que nunca pode acontecer?"], [
    ["peanuts", "Nuts (allergy)", "Frutos secos (alergia)", "limits++", ["peanuts"]],
    ["shellfish", "Shellfish (allergy)", "Marisco (alergia)", "limits++", ["shellfish"]],
    ["gluten", "Gluten (celiac)", "Glúten (celíaco)", "limits++", ["gluten"]],
    ["stairs", "Stairs", "Escadas", "limits++ activity-", ["stairs"]],
    ["noise", "Crowds and noise", "Multidões e barulho", "limits++ social--", ["noise"]],
  ], { anyLabel: NONE_LABEL, fixed: true, hard: true }),
];

// ---- Adaptive bank ------------------------------------------------------------------------------
export const BANK: BankQuestion[] = [
  // Food
  Q("f.lunch", "food", "compare", ["Pick a lunch", "Escolhe um almoço"], [
    ["tasca", "The daily special at a family tasca", "O prato do dia numa tasca de bairro", "foodStyle++ cuisine+ budget-"],
    ["tasting", "A two-hour tasting menu", "Um menu de degustação de duas horas", "foodFocus++ foodStyle-- budget++"],
    ["bench", "A sandwich on a park bench", "Uma sandes num banco de jardim", "foodFocus-- nature+ budget-"],
    ["stalls", "Street-food stalls in a busy market", "Bancas de comida de rua num mercado cheio", "foodStyle+ social+ novelty+"],
  ]),
  Q("f.start", "food", "single", ["How do you like to start a day?", "Como gostas de começar o dia?"], [
    ["brunch", "A slow brunch with good coffee", "Um brunch calmo com bom café", "timeOfDay-- foodFocus+ activity-"],
    ["quick", "Quick coffee, then off we go", "Um café rápido e vamos", "foodFocus- activity+ timeOfDay-"],
    ["late", "Late start, lunch comes first", "Começar tarde, o almoço é a primeira refeição", "timeOfDay++ activity-"],
  ]),
  Q("f.new", "food", "single", ["New place or old favourite?", "Sítio novo ou favorito de sempre?"], [
    ["new", "Always somewhere new", "Sempre um sítio novo", "novelty++ cuisine-"],
    ["mix", "A mix of both", "Um pouco de cada", "novelty+ cuisine+"],
    ["fav", "My safe favourites", "Os meus favoritos seguros", "novelty-- cuisine+"],
  ]),
  Q("f.dinner", "food", "compare", ["Your ideal dinner?", "O jantar ideal?"], [
    ["table", "A long table with a loud group of friends", "Uma mesa comprida com um grupo de amigos animados", "social++ foodFocus+ timeOfDay+"],
    ["two", "A quiet dinner for two", "Um jantar tranquilo a dois", "social-- foodFocus+ budget+"],
    ["early", "Early and simple, home by nine", "Cedo e simples, em casa às nove", "timeOfDay-- foodFocus- social-"],
    ["street", "A street snack on the move", "Um petisco de rua a andar", "foodStyle++ foodFocus-- activity+"],
  ]),
  Q("f.menu", "food", "single", ["What kind of menu pulls you in?", "Que tipo de ementa te atrai?"], [
    ["classics", "Regional classics", "Clássicos da região", "cuisine++ novelty-"],
    ["far", "Something from far away", "Algo de muito longe", "cuisine-- novelty++"],
    ["sea", "Fresh fish and the sea", "Peixe fresco e o mar", "sea+ cuisine+"],
    ["bakery", "Bakeries and cafés", "Pastelarias e cafés", "foodStyle+ foodFocus- activity-"],
  ]),
  Q("f.cafe", "food", "single", ["Café stops during the day?", "Paragens de café durante o dia?"], [
    ["many", "Yes, they are the best part", "Sim, são o melhor do dia", "activity-- foodStyle+ indoorOutdoor-"],
    ["one", "One good stop is enough", "Uma boa paragem chega", "activity-"],
    ["few", "I would rather keep moving", "Prefiro não parar", "activity++ foodFocus-"],
  ]),
  Q("f.spend", "food", "single", ["What do you spend on a meal out?", "Quanto gastas numa refeição fora?"], [
    ["low", "Little: simple and cheap", "Pouco: simples e barato", "budget-- foodStyle+"],
    ["mid", "A comfortable middle", "Um meio-termo confortável", "foodFocus+"],
    ["high", "Happy to pay for something special", "Pago bem por algo especial", "budget++ foodStyle-- foodFocus+"],
  ]),
  Q("f.never2", "food", "multi", ["Anything else that must never be on the table?", "Mais alguma coisa que nunca pode estar na mesa?"], [
    ["dairy", "Dairy", "Lacticínios", "limits++", ["dairy"]],
    ["alcohol", "Alcohol", "Álcool", "limits++", ["alcohol"]],
    ["seafood", "Seafood", "Peixe e marisco", "limits++", ["seafood"]],
    ["spicy", "Spicy food", "Comida picante", "limits++", ["spicy"]],
  ], { anyLabel: NONE_LABEL, hard: true }),

  // Nature and sea
  Q("n.free", "nature", "compare", ["A free afternoon: where to?", "Uma tarde livre: para onde?"], [
    ["beach", "The beach and a swim", "A praia e um mergulho", "sea++ activity- indoorOutdoor+"],
    ["forest", "A forest walk", "Um passeio na floresta", "nature++ sea- activity+"],
    ["old", "Wandering the old town", "Vaguear pelo centro histórico", "culture+ nature- activity-"],
    ["book", "A café and a good book", "Um café e um bom livro", "indoorOutdoor-- activity-- social-"],
  ]),
  Q("n.sm", "nature", "single", ["Sea or mountain?", "Mar ou montanha?"], [
    ["sea", "The sea", "O mar", "sea++ nature+"],
    ["mountain", "The mountains", "A montanha", "sea-- nature++ activity+"],
    ["river", "A river or a lake", "Um rio ou uma lagoa", "nature+ activity-"],
    ["neither", "Neither, give me a city", "Nenhum, dá-me uma cidade", "nature-- sea- culture+"],
  ]),
  Q("n.walk", "nature", "single", ["How much walking feels good?", "Quanto andar a pé sabe bem?"], [
    ["short", "Up to 30 minutes", "Até 30 minutos", "activity--"],
    ["hour", "About an hour", "Cerca de uma hora", "activity+"],
    ["long", "Half a day on a trail", "Meio dia num trilho", "activity+++ nature+"],
  ]),
  Q("n.rain", "nature", "single", ["It is raining. And now?", "Está a chover. E agora?"], [
    ["in", "Indoors, please", "Dentro de portas, por favor", "indoorOutdoor--"],
    ["jacket", "Rain jacket and go", "Impermeável e toca a andar", "indoorOutdoor++ activity+"],
    ["move", "Move it to another day", "Passar para outro dia", "indoorOutdoor+ novelty-"],
  ]),
  Q("n.view", "nature", "compare", ["Which view would you go for?", "Que vista escolhias?"], [
    ["miradouro", "A viewpoint at golden hour", "Um miradouro à hora dourada", "nature+ timeOfDay+ activity-"],
    ["promenade", "A waterfront promenade", "Um passeio à beira-mar", "sea++ activity-"],
    ["park", "A big park with a picnic", "Um parque grande com piquenique", "nature+ foodFocus- budget-"],
    ["garden", "A botanical garden", "Um jardim botânico", "nature+ culture+ social-"],
  ]),
  Q("n.water", "nature", "single", ["On the water, you would...", "À beira da água, preferias..."], [
    ["swim", "Swim", "Nadar", "sea++ activity+"],
    ["boat", "Take a boat trip", "Fazer um passeio de barco", "sea+ novelty+"],
    ["walk", "Just walk beside it", "Só passear junto dela", "sea+ activity-"],
    ["no", "Water is not my thing", "A água não é para mim", "sea--"],
  ]),
  Q("n.sport", "nature", "single", ["Active things to try?", "Atividades para experimentar?"], [
    ["lots", "Cycling, kayak, climbing: yes", "Bicicleta, caiaque, escalada: sim", "activity+++ novelty+"],
    ["some", "A bike ride or a swim now and then", "Uma volta de bicicleta ou um mergulho de vez em quando", "activity+"],
    ["calm", "I prefer calm things", "Prefiro coisas calmas", "activity--"],
  ]),

  // Culture
  Q("c.sunday", "culture", "compare", ["A rainy Sunday goes like...", "Um domingo de chuva é assim..."], [
    ["museum", "A museum, then coffee", "Um museu e depois café", "culture++ indoorOutdoor-"],
    ["cinema", "Cinema or a show", "Cinema ou um espetáculo", "culture+ social+ timeOfDay+"],
    ["cook", "Cooking something good at home", "Cozinhar algo bom em casa", "foodFocus+ social-- culture-"],
    ["walk", "A walk in the rain anyway", "Passear à chuva na mesma", "indoorOutdoor++ activity+ nature+"],
  ]),
  Q("c.era", "culture", "single", ["Which kind of culture?", "Que tipo de cultura?"], [
    ["old", "Old stones and castles", "Pedras antigas e castelos", "culture++ novelty-"],
    ["modern", "Modern art and design", "Arte moderna e design", "culture+ novelty++"],
    ["craft", "Local crafts and workshops", "Artesanato e oficinas locais", "novelty+ social+"],
    ["none", "Not really my thing", "Não é bem para mim", "culture--"],
  ]),
  Q("c.guided", "culture", "single", ["Guided or on your own?", "Visita guiada ou por conta própria?"], [
    ["guided", "A guide who tells stories", "Um guia que conta histórias", "culture+ social+"],
    ["own", "On my own, at my pace", "Por minha conta, ao meu ritmo", "culture+ social-"],
    ["skip", "I skip the visits", "Dispenso as visitas", "culture-"],
  ]),
  Q("c.music", "culture", "single", ["Live music and shows?", "Música ao vivo e espetáculos?"], [
    ["love", "Yes, whenever there is one", "Sim, sempre que houver", "social++ timeOfDay+ culture+"],
    ["small", "Small and intimate ones", "Pequenos e intimistas", "social- culture+ timeOfDay+"],
    ["no", "Not for me", "Não é para mim", "social- culture-"],
  ]),
  Q("c.make", "culture", "single", ["Make something with your hands?", "Fazer algo com as mãos?"], [
    ["yes", "Yes: pottery, painting, cooking class", "Sim: cerâmica, pintura, aula de culinária", "novelty++ indoorOutdoor-"],
    ["maybe", "Once, as a novelty", "Uma vez, como novidade", "novelty+"],
    ["no", "I would rather watch than do", "Prefiro ver a fazer", "novelty-"],
  ]),
  Q("c.neigh", "culture", "compare", ["Which neighbourhood feels right?", "Que bairro te diz mais?"], [
    ["market", "Markets, tile shops and tascas", "Mercados, lojas de azulejos e tascas", "culture+ foodStyle+ nature-"],
    ["quiet", "Quiet streets with a view", "Ruas calmas com vista", "social-- activity-"],
    ["trendy", "New openings and trendy spots", "Aberturas novas e sítios da moda", "novelty++ social+ budget+"],
    ["green", "Green and spread out", "Verde e espaçoso", "nature++ culture-"],
  ]),

  // Trips
  Q("t.weekend", "trips", "single", ["A weekend away: how often?", "Um fim de semana fora: com que frequência?"], [
    ["often", "Whenever I can", "Sempre que posso", "trips++ distance+"],
    ["some", "A few times a year", "Algumas vezes por ano", "trips+"],
    ["rare", "Rarely: I like my own area", "Raramente: gosto da minha zona", "trips-- distance-"],
  ]),
  Q("t.kind", "trips", "compare", ["Pick a long weekend", "Escolhe um fim de semana prolongado"], [
    ["cabin", "A cabin in the mountains", "Uma cabana na serra", "nature++ activity+ sea- trips+"],
    ["beach", "A beach town off-season", "Uma vila de praia fora de época", "sea++ activity- trips+ social-"],
    ["city", "A city break", "Uma escapadinha urbana", "culture++ nature- trips+"],
    ["inn", "A countryside inn with great food", "Uma estalagem no campo com boa mesa", "foodFocus+ cuisine+ social- trips+"],
  ]),
  Q("t.time", "trips", "single", ["How long a trip each way?", "Quanto tempo de viagem em cada sentido?"], [
    ["30", "Up to 30 minutes", "Até 30 minutos", "distance--"],
    ["60", "Up to an hour", "Até uma hora", "distance+"],
    ["120", "Two hours is fine", "Duas horas não custam", "distance++ trips+"],
    ["fly", "I would even fly", "Até de avião", "distance+++ trips++"],
  ]),
  Q("t.style", "trips", "single", ["Planning a trip, you...", "Ao planear uma viagem, tu..."], [
    ["plan", "Plan every hour", "Planeias cada hora", "novelty- activity+"],
    ["key", "Fix two or three key things", "Fixas duas ou três coisas", "novelty+"],
    ["wander", "Wander and see", "Vais ao sabor do dia", "novelty++ activity-"],
  ]),
  Q("t.sleep", "trips", "single", ["Where do you like to sleep away?", "Onde gostas de dormir fora?"], [
    ["hotel", "A comfortable hotel", "Um hotel confortável", "budget+ activity-"],
    ["guest", "A cosy guesthouse", "Uma casa de hóspedes acolhedora", "social- novelty+"],
    ["camp", "Camping or a hut", "Campismo ou um abrigo", "activity++ nature++ budget-"],
  ]),
  Q("t.go", "trips", "single", ["A day trip somewhere new this month?", "Uma ida de um dia a um sítio novo este mês?"], [
    ["yes", "Yes, please", "Sim, por favor", "trips+ novelty+ distance+"],
    ["maybe", "If it is easy to reach", "Se for fácil de chegar", "distance-"],
    ["no", "I prefer to stay local", "Prefiro ficar por perto", "trips- distance--"],
  ]),

  // Evenings
  Q("e.friday", "evenings", "compare", ["A Friday evening, you would pick...", "Numa sexta à noite, escolhias..."], [
    ["walk", "Dinner and a quiet walk", "Jantar e um passeio calmo", "social-- timeOfDay+ foodFocus+"],
    ["music", "Live music in a busy room", "Música ao vivo numa sala cheia", "social++ timeOfDay++"],
    ["show", "Cinema or theatre", "Cinema ou teatro", "culture+ indoorOutdoor- timeOfDay+"],
    ["home", "An early night in", "Ficar em casa cedo", "timeOfDay-- activity-- social-"],
  ]),
  Q("e.sunset", "evenings", "single", ["Sunset...", "O pôr do sol..."], [
    ["terrace", "On a terrace with a drink", "Numa esplanada com uma bebida", "timeOfDay+ indoorOutdoor+ activity-"],
    ["walk", "On a walk", "A passear", "timeOfDay+ activity+"],
    ["skip", "I am usually home by then", "Costumo estar em casa", "timeOfDay-"],
  ]),
  Q("e.late", "evenings", "single", ["How late do you like to stay out?", "Até que horas gostas de ficar fora?"], [
    ["early", "Home by 22h", "Em casa às 22h", "timeOfDay-- social-"],
    ["mid", "Until midnight", "Até à meia-noite", "timeOfDay+"],
    ["late", "After midnight is fine", "Depois da meia-noite é bom", "timeOfDay+++ social++"],
  ]),
  Q("e.group", "evenings", "single", ["Best group size for an outing?", "Melhor tamanho de grupo para um passeio?"], [
    ["two", "Just two", "Só dois", "social--"],
    ["small", "Four or five", "Quatro ou cinco", "social+"],
    ["big", "A big gang", "Uma grande malta", "social+++"],
  ]),
  Q("e.bar", "evenings", "compare", ["Where does a drink go best?", "Onde sabe melhor uma bebida?"], [
    ["roof", "A rooftop at sunset", "Num terraço ao pôr do sol", "timeOfDay+ indoorOutdoor+ budget+"],
    ["tasca", "A tasca counter", "Ao balcão de uma tasca", "foodStyle++ social+ cuisine+"],
    ["quiet", "A quiet bar with jazz", "Um bar calmo com jazz", "social- culture+ indoorOutdoor-"],
    ["none", "I rarely go for drinks", "Raramente saio para beber", "social- timeOfDay-"],
  ]),
  Q("e.early", "evenings", "single", ["Early mornings?", "Manhãs cedo?"], [
    ["love", "Love them: sunrise and fresh air", "Adoro: nascer do sol e ar fresco", "timeOfDay-- activity+ nature+"],
    ["ok", "Fine when there is a reason", "Bem, quando há motivo", "timeOfDay-"],
    ["no", "Not before ten", "Nunca antes das dez", "timeOfDay++"],
  ]),

  // With kids or pets
  Q("k.kids", "family", "single", ["With kids, what works best?", "Com crianças, o que funciona melhor?"], [
    ["run", "Space to run around", "Espaço para correr", "kidsPets++ activity+ nature+"],
    ["calm", "Calm places with seating", "Sítios calmos com onde sentar", "kidsPets+ activity-- social-"],
    ["animals", "Farms, zoos and aquariums", "Quintas, zoos e aquários", "kidsPets++ novelty+"],
    ["none", "No kids in my outings", "Sem crianças nos meus passeios", "kidsPets--"],
  ], { anyLabel: { en: "It varies", pt: "Varia" } }),
  Q("k.pace", "family", "single", ["Pace with little ones?", "O ritmo com os mais pequenos?"], [
    ["short", "Short stops and many breaks", "Paragens curtas e muitas pausas", "kidsPets+ activity--"],
    ["long", "A long outing fuelled by snacks", "Um passeio longo à base de lanches", "kidsPets+ activity+ foodFocus-"],
    ["na", "Not relevant for me", "Não se aplica", "kidsPets-"],
  ]),
  Q("k.dog", "family", "compare", ["With a dog, you would go to...", "Com um cão, ias para..."], [
    ["trail", "A trail off the lead", "Um trilho com o cão à solta", "kidsPets++ nature++ activity+"],
    ["patio", "A dog-friendly café patio", "Uma esplanada que aceita cães", "kidsPets+ foodStyle+ indoorOutdoor+"],
    ["beach", "A beach where dogs are allowed", "Uma praia que aceita cães", "kidsPets+ sea++"],
    ["home", "The dog stays home", "O cão fica em casa", "kidsPets-"],
  ]),
  Q("k.snack", "family", "single", ["Meals with kids or pets along?", "Refeições com crianças ou animais?"], [
    ["patio", "Outdoor tables, easy and flexible", "Mesas ao ar livre, fáceis e flexíveis", "kidsPets+ indoorOutdoor+ foodStyle+"],
    ["fam", "A proper family restaurant", "Um restaurante familiar a sério", "kidsPets+ foodFocus+"],
    ["pic", "Picnic: we bring everything", "Piquenique: levamos tudo", "kidsPets+ foodFocus- nature+ budget-"],
  ]),
  Q("k.access", "family", "single", ["Is step-free access important?", "O acesso sem escadas é importante?"], [
    ["yes", "Yes, stairs are a problem", "Sim, as escadas são um problema", "limits++", ["stairs"]],
    ["stroller", "A stroller: easier is better", "Carrinho de bebé: quanto mais fácil melhor", "limits+ kidsPets+ activity-"],
    ["no", "Stairs are fine", "As escadas não custam", "limits+ activity+"],
  ], { hard: true }),

  // Budget and distance
  Q("b.treat", "budget", "single", ["A treat now and then?", "Um mimo de vez em quando?"], [
    ["often", "Yes: I like to treat myself", "Sim: gosto de me mimar", "budget++"],
    ["rare", "Rarely and on purpose", "Raramente e de propósito", "budget+"],
    ["free", "I prefer free or cheap days", "Prefiro dias grátis ou baratos", "budget--"],
  ]),
  Q("b.day", "budget", "compare", ["A Saturday budget", "O orçamento de um sábado"], [
    ["free", "Free: a park and a picnic", "Grátis: um parque e um piquenique", "budget-- nature+ foodFocus-"],
    ["mid", "Middle: market lunch and a museum", "Médio: almoço no mercado e um museu", "foodStyle+ culture+ budget+"],
    ["splurge", "Splurge: a tasting menu and a spa", "Gastar: menu de degustação e spa", "budget+++ foodFocus++ activity--"],
    ["act", "Experiences: a boat trip or a class", "Experiências: passeio de barco ou aula", "novelty++ budget+ activity+"],
  ]),
  Q("b.far", "budget", "single", ["On a normal day, how far from home?", "Num dia normal, a que distância de casa?"], [
    ["walk", "Walking distance", "A pé", "distance--"],
    ["short", "A short ride", "Um pequeno trajeto", "distance-"],
    ["hour", "Up to an hour", "Até uma hora", "distance+"],
    ["any", "Distance does not matter", "A distância não importa", "distance++ trips+"],
  ]),
  Q("b.paid", "budget", "single", ["Paid experiences?", "Experiências pagas?"], [
    ["yes", "Yes, if they are special", "Sim, se forem especiais", "budget+ novelty+"],
    ["some", "Only a few a year", "Só algumas por ano", "budget-"],
    ["no", "I prefer free things to do", "Prefiro coisas gratuitas", "budget--"],
  ]),
  Q("b.move", "budget", "single", ["How do you like to get around?", "Como preferes deslocar-te?"], [
    ["foot", "On foot or public transport", "A pé ou de transportes públicos", "distance-- activity+"],
    ["car", "By car, wherever", "De carro, para qualquer lado", "distance++ trips+"],
    ["bike", "By bike", "De bicicleta", "activity++ distance- nature+"],
  ]),
];

export const ALL_QUESTIONS: BankQuestion[] = [...ROUND_ONE, ...BANK];
const BY_ID = new Map(ALL_QUESTIONS.map((q) => [q.id, q]));

export function bankQuestion(id: string): BankQuestion | undefined {
  return BY_ID.get(id);
}

/** Dimensions a question gives evidence about (the union over its options). */
export function questionDims(q: Pick<BankQuestion, "options">): DimensionId[] {
  const set = new Set<DimensionId>();
  for (const o of q.options) for (const e of o.effects) set.add(e.dim);
  return [...set];
}

// Fail fast in tests if the hand-written bank is malformed.
export function validateBank(): string[] {
  const errors: string[] = [];
  const seen = new Set<string>();
  for (const q of ALL_QUESTIONS) {
    if (seen.has(q.id)) errors.push(`duplicate question ${q.id}`);
    seen.add(q.id);
    if (q.options.length < 3 || q.options.length > 5) errors.push(`${q.id}: ${q.options.length} options`);
    const ids = new Set<string>();
    for (const o of q.options) {
      if (ids.has(o.id)) errors.push(`${q.id}: duplicate option ${o.id}`);
      ids.add(o.id);
      if (!o.label.en || !o.label.pt) errors.push(`${q.id}.${o.id}: missing label`);
      for (const c of o.constraints ?? []) if (!CONSTRAINT_KEYS.includes(c)) errors.push(`${q.id}.${o.id}: bad constraint`);
    }
    if (q.kind === "compare" && new Set(q.options.flatMap((o) => o.effects.map((e) => e.dim))).size < 2) errors.push(`${q.id}: compare needs 2+ dimensions`);
  }
  return errors;
}
