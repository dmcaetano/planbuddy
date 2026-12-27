import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { aiGenerateResponseSchema } from "../src/shared/schemas.js";
import type { WeatherSnapshot } from "../src/shared/types.js";
import type { GenerateContext } from "../src/server/ai/demoAi.js";
import type { ResolvedVenue } from "../src/server/resolver/placeResolver.js";
import * as planner from "../src/server/plans/engine/catalogPlanner.js";
import { enrichCandidate } from "../src/server/plans/engine/enrich.js";
import { filterCandidates } from "../src/server/plans/engine/filter.js";
import { scoreCandidates } from "../src/server/plans/engine/scoring.js";

const baseline = process.argv[2] ?? "0ef1b28";
const plannerPath = "src/server/plans/engine/catalogPlanner.ts";
const legacySource = execFileSync("git", ["show", `${baseline}:${plannerPath}`], { encoding: "utf8" });
const { outputFiles } = await build({
  bundle: true,
  format: "esm",
  platform: "node",
  stdin: {
    contents: legacySource + "\nexport { normalized, venueText };",
    loader: "ts",
    resolveDir: fileURLToPath(new URL("../src/server/plans/engine/", import.meta.url)),
  },
  write: false,
});
const legacy: typeof planner & {
  normalized: (name: string) => string;
  venueText: (venue: ResolvedVenue) => string;
} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`);

const raw = readFileSync(new URL("../src/server/resolver/data/lisbon-catalog.json", import.meta.url), "utf8");
const ctx: GenerateContext = {
  scale: "weekend", homeBaseLabel: "Lisbon", homeBaseLat: 38.7223, homeBaseLng: -9.1393,
  participants: [], moodContext: "seafood and a walk", radiusKm: 20,
  activeConstraints: [], loveTastes: [], recentSuggestions: [], seed: "bench",
};
const home = { lat: 38.7223, lng: -9.1393 };
const parse = (): ResolvedVenue[] => JSON.parse(raw);
const metric = (fn: () => unknown, repetitions = 10) => {
  const start = process.cpuUsage();
  for (let i = 0; i < repetitions; i++) fn();
  return elapsed(start, repetitions);
};
function elapsed(start: NodeJS.CpuUsage, repetitions: number) {
  const used = process.cpuUsage(start);
  return Number(((used.user + used.system) / (1000 * repetitions)).toFixed(3));
}

const parseStart = process.cpuUsage();
const venues = parse();
const coldParse = elapsed(parseStart, 1);
const ids = venues.filter((venue) => venue.category === "food" && venue.subcategory === "restaurant").slice(0, 4).map((venue) => venue.id);
const queries = ["", "seafood", "sushi", "portuguese"];
const originalTools = () => ({
  restaurants: queries.map((query) => legacy.searchRestaurants(ctx, venues, { query, limit: 8 })),
  stops: ids.map((id) => legacy.stopsNearVenue(ctx, venues, id, { limit: 8 })),
});
const indexedTools = (index = planner.createCatalogIndex(ctx, venues)) => ({
  restaurants: queries.map((query) => index.search({ query, limit: 8 })),
  stops: ids.map((id) => index.stopsNear(id, { limit: 8 })),
});
const legacyShortlist = () => legacy.buildCatalogShortlist(ctx, venues);
const shortlist = () => planner.buildCatalogShortlist(ctx, venues);
const legacyFallback = () => legacy.buildCatalogCandidateWithMatch(ctx, venues);
const fallback = () => planner.buildCatalogCandidateWithMatch(ctx, venues);
const cold = {
  parse: coldParse,
  legacyTools: metric(originalTools, 1),
  indexedToolsWithBuild: metric(() => indexedTools(), 1),
  legacyShortlist: metric(legacyShortlist, 1),
  shortlist: metric(shortlist, 1),
  legacyFallback: metric(legacyFallback, 1),
  fallback: metric(fallback, 1),
};

assert.deepEqual(indexedTools(), originalTools());
for (const context of [
  ctx,
  { ...ctx, seed: "other", moodContext: "Setting: indoors Walking: 20-40 minutes", radiusKm: 5 },
  { ...ctx, seed: "third", moodContext: "day trip vegetarian Setting: outdoors", radiusKm: 30 },
  { ...ctx, scale: "tonight" as const, seed: "fourth", moodContext: "dinner sushi" },
]) {
  assert.deepEqual(planner.buildCatalogShortlist(context, venues), legacy.buildCatalogShortlist(context, venues));
  assert.deepEqual(planner.buildCatalogCandidateWithMatch(context, venues), legacy.buildCatalogCandidateWithMatch(context, venues));
}
const index = planner.createCatalogIndex(ctx, venues);
const legacyMatch = legacyFallback();
const match = fallback();
assert(legacyMatch && match);

const weather: WeatherSnapshot = {
  temperatureC: 16, precipitationProbability: 15, windSpeedKph: 10,
  sunrise: null, sunset: null, summary: "Clear in Lisbon", unavailable: false,
};
const filterContext = {
  activeConstraints: [],
  knownFacts: new Map<string, string>(),
  resolverMode: "resolved" as const,
  resolvedVenueIds: venues.map((venue) => venue.id),
  radiusKm: ctx.radiusKm,
  isTripScale: false,
};
const validate = (candidate: typeof match.candidate) => aiGenerateResponseSchema.parse({ candidates: [candidate] }).candidates;
const score = (candidate: typeof match.candidate) => scoreCandidates(filterCandidates([candidate], filterContext).kept, [], weather, ctx.radiusKm, []);
const enrich = (candidate: typeof match.candidate) => enrichCandidate(candidate, { homeBaseLabel: "Lisbon", weather, participants: [] });
const repetitions = 20;
const originalFetch = globalThis.fetch;
globalThis.fetch = async () => Response.json({ query: { pages: [] } });
async function enrichCpu(candidate: typeof match.candidate) {
  const start = process.cpuUsage();
  for (let i = 0; i < repetitions; i++) await enrich(candidate);
  return elapsed(start, repetitions);
}
try {
  assert.deepEqual(await enrich(match.candidate), await enrich(legacyMatch.candidate));
  const warm = {
    parse: metric(parse),
    normalizationPerFullScan: metric(() => venues.map((venue) => [legacy.normalized(venue.name), legacy.venueText(venue)])),
    distancePerFullScan: metric(() => venues.map((venue) => legacy.distanceKm(home, venue))),
    index: metric(() => planner.createCatalogIndex(ctx, venues)),
    legacyTools: metric(originalTools),
    indexedTools: metric(() => indexedTools(index)),
    indexedToolsWithBuild: metric(() => indexedTools()),
    legacyShortlist: metric(legacyShortlist),
    shortlist: metric(shortlist),
    legacyFallback: metric(legacyFallback),
    fallback: metric(fallback),
    zod: { baseline: metric(() => validate(legacyMatch.candidate), repetitions), current: metric(() => validate(match.candidate), repetitions) },
    filterAndScore: { baseline: metric(() => score(legacyMatch.candidate), repetitions), current: metric(() => score(match.candidate), repetitions) },
    enrich: { baseline: await enrichCpu(legacyMatch.candidate), current: await enrichCpu(match.candidate) },
  };
  console.log(JSON.stringify({ baseline, node: process.version, venues: venues.length, bytes: Buffer.byteLength(raw), units: "CPU ms/run", cold, warm }, null, 2));
} finally {
  globalThis.fetch = originalFetch;
}
