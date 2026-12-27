import type { Constraint, Participant, PlanSpec, Taste, Hunch, WeatherSnapshot } from "../../../shared/types.js";
import { isTripScale } from "../../../shared/scale.js";
import { listAuthorizedPlanningParticipants } from "../../friends/repo.js";
import { listActiveConstraints } from "../../memory/constraints.repo.js";
import { listTastes } from "../../memory/tastes.repo.js";
import { listActiveHunches, bumpPlansSinceEvidence } from "../../memory/hunches.repo.js";
import { getUserById } from "../../users/repo.js";
import { getForecast } from "../../weather/openMeteo.js";
import { resolvePlaces, type PlaceResolverResult } from "../../resolver/placeResolver.js";
import { insertPlan, lastSurfacedPlans } from "../plans.repo.js";
import { insertCandidates, type CandidateInsert } from "../candidates.repo.js";
import { otherBuddiesBlock } from "../../omni/hub.js";
import { currentAiMode, generateCandidates, type MemoryFact, type GenerateContext } from "../../ai/index.js";
import { filterCandidates } from "./filter.js";
import { scoreCandidates, pickDiverseAlternates, type ParticipantMemory, type ScoredCandidate } from "./scoring.js";
import type { Candidate } from "../../../shared/types.js";
import type { GroundingSource } from "../../ai/deepseek.js";
import { enrichCandidate } from "./enrich.js";
import { HttpError } from "../../http.js";
import type { AiCandidate } from "../../../shared/schemas.js";
import type { ProgressReporter } from "./stages.js";
import { buildCandidateFromPicks, buildCatalogCandidateWithMatch } from "./catalogPlanner.js";
import { generateQuickFallback } from "../../ai/demoAi.js";
import { withAiUsage } from "../../ai/usage.js";
import { selectCatalogMatch, type RoutePick } from "./catalogModelPicker.js";
import { retimeBeatsForMoment } from "../../moment/retime.js";
import { setSpecReasonParts } from "../specs.repo.js";
import { momentLabel } from "../../../shared/moment.js";
import { buildReasonParts, pickTasteByOverlap } from "../../moment/reason.js";

export interface PlanContext {
  selectedParticipants: Participant[];
  scopedConstraints: Constraint[];
  scopedTastes: Taste[];
  scopedHunches: Hunch[];
  weather: WeatherSnapshot;
  resolver: PlaceResolverResult;
  knownFacts: Map<string, string>;
  homeBaseLabel: string | null;
  homeBaseLat: number | null;
  homeBaseLng: number | null;
  groundingSources: GroundingSource[];
  privateMemoryFactIds: Set<string>;
}

export async function gatherPlanContext(userId: string, spec: PlanSpec, report?: ProgressReporter, deferCatalogue = false): Promise<PlanContext> {
  await report?.("loading_memory");
  const [authorizedParticipants, user] = await Promise.all([
    listAuthorizedPlanningParticipants(userId),
    getUserById(userId),
  ]);
  const selectedParticipants = authorizedParticipants.filter((participant) => spec.participantIds.includes(participant.id));
  if (selectedParticipants.length !== new Set(spec.participantIds).size) {
    throw new HttpError(409, "A selected friend is no longer available for planning. Update who's in and try again.");
  }

  const selectedUserIds = Array.from(new Set(selectedParticipants.map((participant) => participant.userId)));
  const memoryByUser = new Map<
    string,
    { constraints: Constraint[]; tastes: Taste[]; hunches: Hunch[] }
  >();
  await Promise.all(
    selectedUserIds.map(async (memoryUserId) => {
      const [constraints, tastes, hunches] = await Promise.all([
        listActiveConstraints(memoryUserId),
        listTastes(memoryUserId),
        memoryUserId === userId ? listActiveHunches(memoryUserId) : Promise.resolve([]),
      ]);
      memoryByUser.set(memoryUserId, { constraints, tastes, hunches });
    })
  );

  const appliesToParticipant = (
    memory: { userId: string; participantId: string | null },
    participant: Participant
  ) => memory.userId === participant.userId && (memory.participantId === null || memory.participantId === participant.id);
  const uniqueById = <T extends { id: string }>(items: T[]) => Array.from(new Map(items.map((item) => [item.id, item])).values());
  const scopedConstraints = uniqueById(
    selectedParticipants.flatMap((participant) =>
      (memoryByUser.get(participant.userId)?.constraints ?? []).filter(
        (constraint) => appliesToParticipant(constraint, participant) &&
          (participant.userId === userId || constraint.status === "verified")
      )
    )
  );
  const scopedTastes = uniqueById(
    selectedParticipants.flatMap((participant) =>
      (memoryByUser.get(participant.userId)?.tastes ?? []).filter((taste) => appliesToParticipant(taste, participant))
    )
  );
  const scopedHunches = uniqueById(
    selectedParticipants.flatMap((participant) =>
      (memoryByUser.get(participant.userId)?.hunches ?? []).filter((hunch) => appliesToParticipant(hunch, participant))
    )
  );
  const privateMemoryFactIds = new Set(
    [...scopedConstraints, ...scopedTastes]
      .filter((fact) => fact.userId !== userId)
      .map((fact) => fact.id)
  );

  await report?.("fetching_weather");
  const weather: WeatherSnapshot =
    user?.homeBaseLat != null && user?.homeBaseLng != null
      ? await getForecast(user.homeBaseLat, user.homeBaseLng, spec.startDate, spec.endDate)
      : {
          temperatureC: null,
          temperatureMinC: null,
          apparentTemperatureC: null,
          precipitationProbability: null,
          windSpeedKph: null,
          uvIndex: null,
          sunrise: null,
          sunset: null,
          summary: "Weather unavailable",
          unavailable: true,
        };

  if (!deferCatalogue) await report?.("grounding_places");
  const resolver: PlaceResolverResult =
    !deferCatalogue && user?.homeBaseLat != null && user?.homeBaseLng != null && !isTripScale(spec.scale)
      ? await resolvePlaces(user.homeBaseLat, user.homeBaseLng, spec.radiusKm)
      : { mode: "inspiration", venues: [] };

  const knownFacts = new Map<string, string>();
  for (const t of scopedTastes) knownFacts.set(t.id, t.text);
  for (const c of scopedConstraints) knownFacts.set(c.id, c.text);

  return {
    selectedParticipants,
    scopedConstraints,
    scopedTastes,
    scopedHunches,
    weather,
    resolver,
    knownFacts,
    homeBaseLabel: user?.homeBaseLabel ?? null,
    homeBaseLat: user?.homeBaseLat ?? null,
    homeBaseLng: user?.homeBaseLng ?? null,
    groundingSources: [],
    privateMemoryFactIds,
  };
}

export function activeConstraintsView(
  scopedConstraints: Constraint[],
  viewerUserId?: string
): { id: string; text: string; status: string }[] {
  return scopedConstraints
    .filter((constraint) => !viewerUserId || constraint.userId === viewerUserId)
    .map((c) => ({ id: c.id, text: c.text, status: c.status }));
}

function redactFriendMemory(candidate: import("../../../shared/schemas.js").AiCandidate, privateTerms: string[], privateIds: Set<string>) {
  const redact = (value: string) => {
    let safe = value;
    for (const term of privateTerms.filter((item) => item.trim().length >= 3)) {
      safe = safe.replace(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "the group's preferences");
    }
    return safe;
  };
  return {
    ...candidate,
    title: redact(candidate.title),
    rationale: redact(candidate.rationale),
    beats: candidate.beats.map((beat) => ({
      ...beat,
      title: redact(beat.title),
      description: redact(beat.description),
    })),
    checkBeforeYouGo: candidate.checkBeforeYouGo.map(redact),
    citations: candidate.citations.filter((citation) => !privateIds.has(citation.factId)),
  };
}

export function placeProvenanceView(
  resolver: PlaceResolverResult,
  groundingSources: GroundingSource[] = []
): { mode: "inspiration" | "resolved"; note: string } {
  return groundingSources.length > 0
    ? {
        mode: "resolved",
        note: `Named places are backed by ${groundingSources.length} current web source${groundingSources.length === 1 ? "" : "s"}. Maps routes are live; distances remain estimates. Check hours, booking, prices, and pet policy before leaving.`,
      }
    : resolver.mode === "resolved"
      ? { mode: "resolved", note: "Named places are backed by a live place-resolver lookup." }
    : {
        mode: "inspiration",
        note: "Quick-plan mode: named places have live Google Maps links. Confirm current hours, menu, prices, and pet policy before leaving.",
      };
}

export interface PipelineResult {
  aiMode: "deepseek" | "gemini-grounded" | "demo";
  winner: Candidate | null;
  alternates: Candidate[];
  rejectedCount: number;
  deadEnd: boolean;
  deadEndReasons: string[];
  context: PlanContext;
}

const ALTERNATE_COUNT = 0;

function walkingTargetFromMemory(texts: (string | null | undefined)[]): { min: number; max: number } | null {
  for (const text of texts) {
    const match = text?.match(/\b(\d{1,3})\s*(?:[-\u2013\u2014]|to)\s*(\d{1,3})\s*(?:minutes?|mins?)\b/i);
    if (!match) continue;
    const min = Number(match[1]);
    const max = Number(match[2]);
    if (min >= 10 && max >= min && max <= 240) return { min, max };
  }
  return null;
}

export interface PlanEditDirective {
  request: string;
  mode: "restaurant" | "meal_time" | "budget" | "walking" | "general";
  originalCandidate: Candidate;
}

function mealBeatScore(beat: {
  category: string;
  title: string;
  description?: string;
  place?: { name?: string; kind: string } | null;
}): number {
  const identity = `${beat.title} ${beat.description ?? ""}`;
  const place = `${beat.place?.name ?? ""} ${beat.place?.kind ?? ""}`;
  const mealTerms = /food|meal|dinner|lunch|breakfast|restaurant|cafe|café|dining|bistro|tavern|bakery|kitchen|grill|steak|fish|seafood|shellfish|shack|petiscos|churrasc/i;
  let score = mealTerms.test(identity) ? 6 : 0;
  if (mealTerms.test(place)) score += 8;
  if (mealTerms.test(beat.category)) score += 1;
  if (/walk|stroll|arrival|museum|garden|park|viewpoint/i.test(identity) && score <= 1) score -= 2;
  return score;
}

export function findMealBeatIndex(beats: Array<Parameters<typeof mealBeatScore>[0]>): number {
  let bestIndex = -1;
  let bestScore = 0;
  beats.forEach((beat, index) => {
    const score = mealBeatScore(beat);
    if (score > bestScore) {
      bestIndex = index;
      bestScore = score;
    }
  });
  return bestIndex;
}

function replaceVenueName(value: string, from: string | null, to: string): string {
  if (!from) return value;
  const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return value.replace(new RegExp(escaped, "gi"), to);
}

export function buildGroundedRestaurantSwap(original: Candidate): AiCandidate | null {
  const replacement = original.fallback;
  if (!replacement?.place) return null;
  const replacementIdentity = `${replacement.title} ${replacement.description} ${replacement.place.name} ${replacement.place.kind}`;
  if (!/food|meal|dinner|lunch|restaurant|cafe|café|dining|bistro|tavern|grill|fish|seafood|shellfish|petiscos|churrasc/i.test(replacementIdentity)) {
    return null;
  }
  const mealIndex = findMealBeatIndex(original.beats);
  if (mealIndex < 0) return null;
  const currentMeal = original.beats[mealIndex];
  const currentName = currentMeal.place?.name ?? null;
  if ((currentName ?? currentMeal.title).trim().toLowerCase() === replacement.place.name.trim().toLowerCase()) return null;

  const revisedBeat = {
    ...currentMeal,
    title: `Meal at ${replacement.place.name}`.slice(0, 120),
    description: `${replacement.description} ${replacement.place.factualNote}`.trim().slice(0, 400),
    place: replacement.place,
    directionsUrl: null,
  };
  return {
    title: `${original.title} — alternate restaurant`.slice(0, 120),
    rationale: `The same route and outdoor stops, with only the meal changed to ${replacement.place.name}, an already-grounded nearby fallback.`.slice(0, 600),
    category: original.category,
    indoor: original.indoor,
    beats: original.beats.map((beat, index) => index === mealIndex ? revisedBeat : { ...beat, directionsUrl: null }),
    walkingDistanceKm: original.walkingDistanceKm,
    walkingMinutes: original.walkingMinutes,
    estimatedCost: original.estimatedCost,
    checkBeforeYouGo: original.checkBeforeYouGo.map((item) => replaceVenueName(item, currentName, replacement.place!.name)),
    fallback: {
      title: `Original meal: ${currentName ?? currentMeal.title}`.slice(0, 140),
      description: "Return to the original meal without changing the rest of the route.",
      place: currentMeal.place ?? null,
    },
    photoSearchTerm: original.photoSearchTerm,
    heroImage: original.heroImage,
    routeMapsUrl: null,
    preparation: original.preparation,
    destinationAnchor: original.destinationAnchor,
    resolverVenueIds: [],
    citations: original.citations,
    constraintCompliance: original.constraintCompliance,
    travelEstimateKm: original.travelEstimateKm,
  };
}

function shiftedClock(value: string | null | undefined, minutes: number): string | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value ?? "");
  if (!match) return value ?? null;
  const total = (Number(match[1]) * 60 + Number(match[2]) + minutes + 1440) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}

/** Immediate, reversible edits for controls that do not require discovering a
 * new route. This keeps tweaks fast and guarantees untouched venues survive. */
export function buildDeterministicEdit(edit: PlanEditDirective): AiCandidate | null {
  const original = edit.originalCandidate;
  if (edit.mode === "restaurant" || edit.mode === "budget") {
    const swapped = buildGroundedRestaurantSwap(original);
    if (!swapped) return null;
    return edit.mode === "budget"
      ? {
          ...swapped,
          title: `${original.title} — lower-cost meal`.slice(0, 120),
          rationale: `${swapped.rationale} Use the live menu to keep the order within the requested budget.`.slice(0, 600),
          estimatedCost: "Lower-cost target: confirm current menu prices before booking",
        }
      : swapped;
  }
  if (edit.mode === "meal_time") {
    const wantsDinner = /\bdinner|evening|night\b/i.test(edit.request);
    const wantsLunch = /\blunch|midday|noon\b/i.test(edit.request);
    const shift = /\bearlier\b/i.test(edit.request) ? -60 : /\blater\b/i.test(edit.request) ? 60 : 0;
    const schedule = wantsDinner ? ["17:30", "19:30", "21:15"] : wantsLunch ? ["11:00", "12:30", "14:15"] : null;
    return {
      ...original,
      title: `${original.title} — retimed`.slice(0, 120),
      rationale: `The same places and route, reorganized around the requested timing. ${original.rationale}`.slice(0, 600),
      beats: original.beats.map((beat, index) => ({
        ...beat,
        startTime: schedule?.[index] ?? shiftedClock(beat.startTime, shift),
        directionsUrl: null,
      })),
      routeMapsUrl: null,
      resolverVenueIds: [],
    };
  }
  if (edit.mode === "walking") {
    const wantsMore = /\bmore|longer\b/i.test(edit.request);
    const factor = wantsMore ? 1.35 : 0.55;
    return {
      ...original,
      title: `${original.title} — ${wantsMore ? "longer" : "lighter"} walking`.slice(0, 120),
      rationale: `The same anchor places with ${wantsMore ? "more time" : "shorter loops"} on foot; the meal and route remain intact.`.slice(0, 600),
      beats: original.beats.map((beat) => ({
        ...beat,
        durationMinutes: /food|meal|restaurant/i.test(`${beat.category} ${beat.place?.kind ?? ""}`)
          ? beat.durationMinutes
          : Math.max(5, Math.round((beat.durationMinutes ?? 20) * factor)),
        directionsUrl: null,
      })),
      walkingMinutes: original.walkingMinutes == null ? null : Math.max(10, Math.round(original.walkingMinutes * factor)),
      walkingDistanceKm: original.walkingDistanceKm == null ? null : Math.round(original.walkingDistanceKm * factor * 10) / 10,
      routeMapsUrl: null,
      resolverVenueIds: [],
    };
  }
  if (edit.mode === "general" && /\bmore outdoors|outdoor|outside\b/i.test(edit.request)) {
    return {
      ...original,
      title: `${original.title} — more time outside`.slice(0, 120),
      rationale: `The same compact route with more time assigned to its outdoor stops; the meal remains unchanged.`.slice(0, 600),
      beats: original.beats.map((beat) => ({
        ...beat,
        durationMinutes: beat.indoor ? beat.durationMinutes : Math.min(180, Math.round((beat.durationMinutes ?? 20) * 1.35)),
        directionsUrl: null,
      })),
      routeMapsUrl: null,
      resolverVenueIds: [],
    };
  }
  return null;
}

function applyEditPreservation(candidate: AiCandidate, edit: PlanEditDirective): AiCandidate | null {
  const original = edit.originalCandidate;
  if (edit.mode === "restaurant" || edit.mode === "budget") {
    const detectedMealIndex = findMealBeatIndex(original.beats);
    const originalMealIndex = detectedMealIndex >= 0 ? detectedMealIndex : Math.min(1, original.beats.length - 1);
    const replacementMealIndex = findMealBeatIndex(candidate.beats);
    const replacementMeal = candidate.beats[replacementMealIndex >= 0 ? replacementMealIndex : originalMealIndex];
    if (originalMealIndex < 0 || !replacementMeal) return null;
    const originalMeal = original.beats[originalMealIndex];
    const replacementIdentity = replacementMeal.place?.name ?? replacementMeal.title;
    const originalIdentity = originalMeal.place?.name ?? originalMeal.title;
    if (replacementIdentity.trim().toLowerCase() === originalIdentity.trim().toLowerCase()) return null;
    const beats = original.beats.map((beat, index) => {
      if (index === originalMealIndex) return replacementMeal;
      const generatedMatch = candidate.beats.find(
        (item) => item.place?.name && item.place.name.toLowerCase() === beat.place?.name.toLowerCase()
      );
      return {
        ...beat,
        startTime: generatedMatch?.startTime ?? beat.startTime ?? null,
        travelMode: index === originalMealIndex + 1 ? generatedMatch?.travelMode ?? beat.travelMode ?? null : beat.travelMode ?? null,
        distanceFromPreviousKm: index === originalMealIndex + 1
          ? generatedMatch?.distanceFromPreviousKm ?? beat.distanceFromPreviousKm ?? null
          : beat.distanceFromPreviousKm ?? null,
        travelMinutes: index === originalMealIndex + 1
          ? generatedMatch?.travelMinutes ?? beat.travelMinutes ?? null
          : beat.travelMinutes ?? null,
      };
    });
    return {
      ...candidate,
      beats,
      heroImage: original.heroImage,
      photoSearchTerm: original.photoSearchTerm,
      preparation: original.preparation,
      destinationAnchor: original.destinationAnchor,
    };
  }
  if (edit.mode === "meal_time") {
    const originalMealIndex = findMealBeatIndex(original.beats);
    const generatedMealIndex = findMealBeatIndex(candidate.beats);
    const mealIndex = originalMealIndex >= 0 ? originalMealIndex : generatedMealIndex >= 0 ? generatedMealIndex : Math.min(1, candidate.beats.length - 1);
    const wantsDinner = /\bdinner|evening|night\b/i.test(edit.request);
    const wantsLunch = /\blunch|midday|noon\b/i.test(edit.request);
    const requestedSchedule = wantsDinner
      ? ["17:30", "19:30", "21:15"]
      : wantsLunch
        ? ["11:00", "12:30", "14:15"]
        : null;
    return {
      ...candidate,
      beats: candidate.beats.map((beat, index) => ({
        ...beat,
        place: original.beats[index]?.place ?? beat.place,
        startTime: requestedSchedule
          ? requestedSchedule[index === mealIndex ? 1 : index < mealIndex ? 0 : 2]
          : beat.startTime,
      })),
      heroImage: original.heroImage,
      photoSearchTerm: original.photoSearchTerm,
      destinationAnchor: original.destinationAnchor,
    };
  }
  return candidate;
}

export async function prepareGeneration(userId: string, spec: PlanSpec, batchIndex: number, edit?: PlanEditDirective, report?: ProgressReporter, deferCatalogue = false) {
  const context = await gatherPlanContext(userId, spec, report, deferCatalogue);
  const { selectedParticipants, scopedConstraints, scopedTastes, scopedHunches, weather } = context;
  const recentPlans = await lastSurfacedPlans(userId, 100);
  const recentSuggestions = recentPlans.map((plan) => ({
    title: plan.title,
    category: plan.category,
    placeNames: Array.from(new Set(plan.beats.map((beat) => beat.place?.name).filter((name): name is string => Boolean(name)))),
  }));

  const loveTastes: MemoryFact[] = scopedTastes
    .filter((t) => t.polarity === "love")
    .map((t) => ({
      id: t.id,
      text: t.interviewKeywords ?? t.text,
      source: "taste" as const,
      tags: (t.interviewKeywords ?? t.text).toLowerCase().split(/\W+/).filter(Boolean),
    }));

  const otherBuddies = await otherBuddiesBlock(userId);
  const genCtx: GenerateContext = {
    otherBuddies: otherBuddies || undefined,
    scale: spec.scale,
    startDate: spec.startDate,
    endDate: spec.endDate,
    homeBaseLabel: context.homeBaseLabel,
    homeBaseLat: context.homeBaseLat,
    homeBaseLng: context.homeBaseLng,
    participants: selectedParticipants.map((p) => ({ name: p.name, kind: p.kind, relationship: p.relationship })),
    weather,
    moodContext: spec.moodContext,
    radiusKm: spec.radiusKm,
    activeConstraints: scopedConstraints.map((c) => ({ id: c.id, text: c.text })),
    loveTastes,
    avoidTastes: scopedTastes
      .filter((t) => t.polarity === "avoid")
      .map((t) => ({ id: t.id, text: t.interviewKeywords ?? t.text, source: "taste" as const })),
    preferenceHunches: scopedHunches.map((h) => ({
      text: h.text,
      polarity: h.polarity,
      confidence: h.confidence,
    })),
    recentSuggestions,
    seed: `${spec.id}:${batchIndex}`,
    moment:
      !edit && spec.momentKind && spec.momentTimes
        ? {
            kind: spec.momentKind,
            startTime: spec.momentTimes.startTime,
            mealFirst: spec.momentTimes.mealFirst,
            mealStart: spec.momentTimes.mealStart,
            romantic: spec.momentTimes.romantic,
            lateMealFirst: spec.momentTimes.lateMealFirst,
            firstStopMinutes: spec.momentTimes.firstStopMinutes,
          }
        : undefined,
    edit: edit
      ? {
          request: edit.request,
          mode: edit.mode,
          originalPlan: {
            title: edit.originalCandidate.title,
            category: edit.originalCandidate.category,
            estimatedCost: edit.originalCandidate.estimatedCost,
            walkingMinutes: edit.originalCandidate.walkingMinutes,
            beats: edit.originalCandidate.beats.map((beat) => ({
              title: beat.title,
              category: beat.category,
              startTime: beat.startTime ?? null,
              durationMinutes: beat.durationMinutes ?? null,
              place: beat.place
                ? {
                    name: beat.place.name,
                    address: beat.place.address ?? null,
                    kind: beat.place.kind,
                    sourceUrl: beat.place.sourceUrl,
                    sourceLabel: beat.place.sourceLabel,
                    factualNote: beat.place.factualNote,
                  }
                : null,
            })),
          },
        }
      : undefined,
  };

  return { userId, spec, edit, context, recentPlans: recentPlans.map((plan) => ({ title: plan.title, category: plan.category, placeNames: plan.beats.map((beat) => beat.place?.name).filter((name): name is string => Boolean(name)) })), genCtx };
}
export type PreparedGeneration = Awaited<ReturnType<typeof prepareGeneration>>;
export type JsonPreparedGeneration = Omit<PreparedGeneration, "context"> & { context: Omit<PlanContext, "knownFacts" | "privateMemoryFactIds"> & { knownFacts: [string, string][]; privateMemoryFactIds: string[] } };
export function serializeGeneration(p: PreparedGeneration): JsonPreparedGeneration {
  return { ...p, context: { ...p.context, knownFacts: [...p.context.knownFacts], privateMemoryFactIds: [...p.context.privateMemoryFactIds] } };
}
export function restoreGeneration(p: JsonPreparedGeneration): PreparedGeneration {
  return { ...p, context: { ...p.context, resolver: { ...p.context.resolver }, knownFacts: new Map(p.context.knownFacts), privateMemoryFactIds: new Set(p.context.privateMemoryFactIds) } };
}
export async function generateDraft(prepared: PreparedGeneration, report?: ProgressReporter, modelPick?: RoutePick | null) {
  const { genCtx, context, edit, spec } = prepared;
  const { resolver } = context;
  const cachedLocalEdit = edit ? buildDeterministicEdit(edit) : null;
  const catalogMatch = !edit && !isTripScale(spec.scale) && resolver.mode === "resolved"
    ? modelPick === undefined ? await selectCatalogMatch(genCtx, resolver.venues, report) : (modelPick ? buildCandidateFromPicks(genCtx, resolver.venues, modelPick, { title: modelPick.title, rationale: modelPick.why }) : null) ?? buildCatalogCandidateWithMatch(genCtx, resolver.venues)
    : null;
  const catalogCandidate = catalogMatch?.candidate ?? null;
  // The cached-swap path never touches grounding_places (already stamped
  // by gatherPlanContext) or generateCandidates, so it must self-report the
  // composing_plan transition. The real path leaves this stage transition to
  // generateCandidates itself, since it narrates grounding_places sub-events
  // first and progress must stay monotonic (grounding_places=35 <
  // composing_plan=55) — reporting composing_plan here first would make a
  // later grounding_places detail update look like progress went backwards.
  if (catalogCandidate) {
    if (currentAiMode() === "demo") {
      await report?.("composing_plan", `Choosing a fresh compact route from ${resolver.venues.length.toLocaleString()} nearby places`);
    }
  } else if (cachedLocalEdit) {
    await report?.("composing_plan", "Applying the smallest change while preserving the route");
  }
  const generated = catalogCandidate
    ? {
        mode: "demo" as const,
        response: { candidates: [catalogCandidate] },
        groundingSources: [
          ...catalogCandidate.beats.flatMap((beat) => beat.place ? [{ url: beat.place.sourceUrl, title: beat.place.sourceLabel }] : []),
          ...(catalogCandidate.fallback?.place
            ? [{ url: catalogCandidate.fallback.place.sourceUrl, title: catalogCandidate.fallback.place.sourceLabel }]
            : []),
        ],
      }
    : cachedLocalEdit
    ? { mode: "demo" as const, response: { candidates: [cachedLocalEdit] }, groundingSources: [] }
    : await generateCandidates(genCtx, report);
  return { catalogMatch, catalogCandidate, ...generated };
}
export type GenerationDraft = Awaited<ReturnType<typeof generateDraft>>;
export function deterministicDraft(prepared: PreparedGeneration): GenerationDraft {
  const { context, genCtx, edit, spec } = prepared;
  const catalogMatch = !edit && !isTripScale(spec.scale) && context.resolver.mode === "resolved"
    ? buildCatalogCandidateWithMatch(genCtx, context.resolver.venues) : null;
  const catalogCandidate = catalogMatch?.candidate ?? null;
  const candidate = catalogCandidate ?? (edit ? buildDeterministicEdit(edit) : null);
  return { catalogMatch, catalogCandidate, mode: "demo", response: candidate ? { candidates: [candidate] } : generateQuickFallback(genCtx), groundingSources: candidate ? [...candidate.beats.flatMap(beat => beat.place ? [{ url: beat.place.sourceUrl, title: beat.place.sourceLabel }] : []), ...(candidate.fallback?.place ? [{ url: candidate.fallback.place.sourceUrl, title: candidate.fallback.place.sourceLabel }] : [])] : [] };
}
export async function scoreGeneration(prepared: PreparedGeneration, draft: GenerationDraft, report?: ProgressReporter, resolvedVenueIds?: string[], photoCandidateLimit = Infinity) {
  const { context, edit, spec, userId, recentPlans } = prepared;
  const { selectedParticipants, scopedConstraints, scopedTastes, scopedHunches, weather, resolver, knownFacts } = context;
  const { mode, response, groundingSources, catalogCandidate, catalogMatch } = draft;
  const originalSources = edit
    ? [
        ...edit.originalCandidate.beats.flatMap((beat) => beat.place ? [{ url: beat.place.sourceUrl, title: beat.place.sourceLabel }] : []),
        ...(edit.originalCandidate.fallback?.place
          ? [{ url: edit.originalCandidate.fallback.place.sourceUrl, title: edit.originalCandidate.fallback.place.sourceLabel }]
          : []),
      ]
    : [];
  context.groundingSources = Array.from(
    new Map([...groundingSources, ...originalSources].map((source) => [source.url, source])).values()
  );
  const editSafeResponse = edit
    ? { ...response, candidates: response.candidates.map((candidate) => applyEditPreservation(candidate, edit)).filter((candidate): candidate is AiCandidate => Boolean(candidate)) }
    : response;

  const privateTerms = [
    ...selectedParticipants.filter((participant) => participant.userId !== userId).map((participant) => participant.name),
    ...scopedConstraints.filter((constraint) => constraint.userId !== userId).map((constraint) => constraint.text),
    ...scopedTastes.filter((taste) => taste.userId !== userId).flatMap((taste) =>
      taste.interviewKeywords ? [taste.text, taste.interviewKeywords] : [taste.text]
    ),
  ];
  // Model and demo drafts carry their own clock times; a moment proposal must start at the moment's
  // times (the catalogue planner is already moment-aware), otherwise reuse would see it as stale.
  const momentTimedCandidate = (candidate: AiCandidate): AiCandidate => {
    if (edit || catalogCandidate || !spec.momentKind || spec.momentKind === "weekend" || !spec.momentTimes) return candidate;
    const retimed = retimeBeatsForMoment(candidate.beats, spec.momentKind, spec.momentTimes, true);
    return retimed ? { ...candidate, beats: retimed.beats, routeMapsUrl: null } : candidate;
  };
  const privacySafeResponse = {
    ...response,
    candidates: editSafeResponse.candidates.map((candidate) =>
      redactFriendMemory(momentTimedCandidate(candidate), privateTerms, context.privateMemoryFactIds)
    ),
  };

  await report?.(
    "validating_scoring",
    `Checking ${privacySafeResponse.candidates.length} idea${privacySafeResponse.candidates.length === 1 ? "" : "s"} against your constraints`
  );
  const { kept, rejected } = filterCandidates(privacySafeResponse.candidates, {
    activeConstraints: scopedConstraints.map((c) => ({ id: c.id, text: c.text })),
    knownFacts,
    resolverMode: resolver.mode,
    resolvedVenueIds: resolvedVenueIds ?? resolver.venues.map((venue) => venue.id),
    groundedSourceUrls: context.groundingSources.map((source) => source.url),
    radiusKm: spec.radiusKm,
    isTripScale: isTripScale(spec.scale),
  });

  const memories: ParticipantMemory[] = selectedParticipants.map((p) => ({
    participantId: p.id,
    tastes: scopedTastes.filter((t) => t.userId === p.userId && (t.participantId === null || t.participantId === p.id)),
    hunches: scopedHunches.filter((h) => h.userId === p.userId && (h.participantId === null || h.participantId === p.id)),
  }));

  const recentSummaries = recentPlans.map((p) => ({
    title: p.title,
    category: p.category,
    placeNames: p.placeNames,
  }));
  await report?.("validating_scoring", "Scoring for the whole group");
  const ranked: ScoredCandidate[] = scoreCandidates(kept, memories, weather, spec.radiusKm, recentSummaries);
  await report?.("enriching_saving", "Mapping walking legs on Google Maps");
  const enrichedRanked: ScoredCandidate[] = await Promise.all(
    ranked.map(async (sc, index) => ({
      ...sc,
      candidate: await enrichCandidate(sc.candidate, {
        homeBaseLabel: context.homeBaseLabel,
        weather,
        participants: selectedParticipants,
        fetchPhoto: index < photoCandidateLimit,
        walkingTargetMinutes: walkingTargetFromMemory([
          spec.moodContext,
          ...scopedTastes.map((taste) => taste.text),
        ]),
      }),
    }))
  );
  await report?.("enriching_saving", "Adding weather, wardrobe and checklists");

  return { mode, catalogCandidate, catalogMatch, ranked, enrichedRanked, rejected, groundingSources: context.groundingSources };
}
export type ScoredGeneration = Awaited<ReturnType<typeof scoreGeneration>>;
export async function saveGeneration(prepared: PreparedGeneration, scored: ScoredGeneration, report?: ProgressReporter): Promise<PipelineResult> {
  const { context, edit, spec, userId } = prepared;
  const { selectedParticipants, scopedTastes } = context;
  const { mode, catalogCandidate, catalogMatch, ranked, enrichedRanked, rejected } = scored;
  context.groundingSources = scored.groundingSources;
  const inserts: CandidateInsert[] = [
    ...enrichedRanked.map((sc, idx) => ({
      payload: sc.candidate,
      scoreBreakdown: {
        groupFit: sc.groupFit,
        feasibility: sc.feasibility,
        novelty: sc.novelty,
        finalScore: sc.finalScore,
        perParticipantFit: sc.perParticipantFit,
      },
      rank: idx + 1,
      rejected: false,
      rejectionReason: null,
    })),
    ...rejected.map((r) => ({
      payload: r.candidate,
      scoreBreakdown: null,
      rank: null,
      rejected: true,
      rejectionReason: r.reason,
    })),
  ];

  await report?.("enriching_saving", "Saving your plan");
  const savedCandidates = await insertCandidates(spec.id, inserts);
  const savedRanked = savedCandidates.slice(0, enrichedRanked.length);

  await bumpPlansSinceEvidence(userId);

  if (savedRanked.length === 0) {
    return {
      aiMode: mode,
      winner: null,
      alternates: [],
      rejectedCount: rejected.length,
      deadEnd: true,
      deadEndReasons: rejected.map((r) => r.reason),
      context,
    };
  }

  const winner = savedRanked[0];
  const alternateScored = pickDiverseAlternates(ranked, ALTERNATE_COUNT);
  const alternates = alternateScored
    .map((sc) => savedRanked.find((c) => c.title === sc.candidate.title))
    .filter((c): c is Candidate => Boolean(c));

  if (!edit && spec.momentKind && spec.momentKey) {
    // Spec rule 11: the reason line is assembled by the server from stored facts. A taste is quoted
    // only from the viewer's own and household-scoped memory, never from a friend account.
    const ownLoves = scopedTastes.filter((taste) => taste.polarity === "love" && taste.userId === userId);
    const winnerText = [
      winner.title,
      winner.rationale,
      ...winner.beats.flatMap((beat) => [beat.title, beat.description, beat.place?.name ?? "", beat.place?.kind ?? ""]),
    ].join(" ");
    const taste = catalogCandidate
      ? ownLoves.find((item) => item.id === catalogMatch?.matchedTasteId) ?? null
      : pickTasteByOverlap(ownLoves, winnerText);
    await setSpecReasonParts(
      userId,
      spec.id,
      buildReasonParts({
        momentLabel: momentLabel(spec.momentKind, spec.planDate ?? spec.startDate),
        participants: selectedParticipants.filter((participant) => participant.userId === userId && !participant.isFriendAccount),
        romantic: spec.momentTimes?.romantic ?? false,
        taste: taste ? { id: taste.id, text: taste.text } : null,
        weather: context.weather,
      })
    );
  }

  for (const candidate of [winner, ...alternates]) {
    const candidateSources = Array.from(new Map([
      ...candidate.beats.flatMap((beat) => beat.place
        ? [[beat.place.sourceUrl, { url: beat.place.sourceUrl, title: beat.place.sourceLabel }] as const]
        : []),
      ...(candidate.fallback?.place
        ? [[candidate.fallback.place.sourceUrl, {
            url: candidate.fallback.place.sourceUrl,
            title: candidate.fallback.place.sourceLabel,
          }] as const]
        : []),
    ]).values());
    await insertPlan({
      userId,
      planSpecId: spec.id,
      candidateId: candidate.id,
      status: "suggested",
      title: candidate.title,
      rationale: candidate.rationale,
      category: candidate.category,
      beats: candidate.beats,
      weather: context.weather,
      distanceKm: candidate.travelEstimateKm,
      placeProvenance: placeProvenanceView(context.resolver, candidateSources),
      activeConstraints: activeConstraintsView(context.scopedConstraints, userId),
      citations: candidate.citations,
      rejectionReason: null,
      locked: false,
    });
  }

  return {
    aiMode: mode,
    winner,
    alternates,
    rejectedCount: rejected.length,
    deadEnd: false,
    deadEndReasons: [],
    context,
  };
}

export async function runGeneration(userId: string, spec: PlanSpec, batchIndex: number, edit?: PlanEditDirective, report?: ProgressReporter): Promise<PipelineResult> {
  const prepared = await prepareGeneration(userId, spec, batchIndex, edit, report);
  const draft = await withAiUsage(userId, "plan", () => generateDraft(prepared, report));
  const scored = await scoreGeneration(prepared, draft, report);
  return saveGeneration(prepared, scored, report);
}
