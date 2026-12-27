import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import type { DbClient } from "../../src/server/db/client.js";
import type { AiCandidate } from "../../src/shared/schemas.js";

// Model the Neon transport boundary: a Pool opens one socket lazily on its
// first query/connect. SQL is forwarded to the real, migrated PGlite database.
const transport = vi.hoisted(() => ({
  db: null as DbClient | null,
  sockets: 0,
  usageBatches: 0,
  failSnapshotRead: false,
  failedSnapshotReads: 0,
}));
vi.mock("../../src/server/env.js", async (original) => ({ ...await original<typeof import("../../src/server/env.js")>(), isTest: false }));
vi.mock("@neondatabase/serverless", () => ({ Pool: class {
  opened = false;
  open() { if (!this.opened) { this.opened = true; transport.sockets++; } }
  async query(sql: string, params?: unknown[]) {
    this.open();
    if (/INSERT INTO ai_usage/i.test(sql)) transport.usageBatches++;
    if (transport.failSnapshotRead && /SELECT payload FROM place_catalog_cache WHERE cache_key/.test(sql)) {
      transport.failedSnapshotReads++;
      throw new Error("Catalogue socket closed");
    }
    return transport.db!.query(sql, params);
  }
  async connect() { this.open(); return { query: (sql: string, params?: unknown[]) => this.query(sql, params), release() {} }; }
  async end() {}
} }));
vi.mock("../../src/server/resolver/placeResolver.js", async (original) => ({
  ...await original<typeof import("../../src/server/resolver/placeResolver.js")>(),
  resolvePlaces: async () => ({ mode: "resolved", venues: JSON.parse(readFileSync(new URL("../../src/server/resolver/data/lisbon-catalog.json", import.meta.url), "utf8")) }),
}));
vi.mock("../../src/server/weather/openMeteo.js", () => ({ getForecast: async () => ({ temperatureC: null, temperatureMinC: null, apparentTemperatureC: null, precipitationProbability: null, windSpeedKph: null, uvIndex: null, sunrise: null, sunset: null, summary: "Weather unavailable", unavailable: true }) }));
vi.mock("../../src/server/ai/index.js", async (original) => {
  const { env } = await import("../../src/server/env.js");
  return { ...await original<typeof import("../../src/server/ai/index.js")>(), currentAiMode: () => env.OPENROUTER_API_KEY ? "deepseek" : "demo" };
});
import { getTestWorkerApp, WorkerAgent } from "../helpers/testWorkerApp.js";
import { PlanGenerationWorkflow } from "../../src/worker/workflows/planGeneration.js";
import { getDb } from "../../src/server/db/client.js";
import { env } from "../../src/server/env.js";

it.each([false, true])("bounds physical outbound attempts across the whole workflow (catalogue socket failure: %s)", async (failSnapshotRead) => {
  const agent = new WorkerAgent(await getTestWorkerApp());
  await agent.post("/api/auth/signup", { email: `physical-budget-${failSnapshotRead}@example.com`, password: "password123" });
  const participants = (await agent.get("/api/participants")).body as { participants: Array<{ id: string; isOwner: boolean }> };
  const response = await agent.post("/api/plan-specs", { scale: "day_off", startDate: "2026-12-01", endDate: "2026-12-01", radiusKm: 25, participantIds: [participants.participants.find(p => p.isOwner)!.id] });
  expect(response.status).toBe(202);
  const jobId = (response.body as { jobId: string }).jobId;
  const db = await getDb(); transport.db = db;
  const job = (await db.query<{ user_id: string; request_payload: { specId: string } }>("SELECT user_id, request_payload FROM plan_generation_jobs WHERE id = $1", [jobId])).rows[0];
  await db.query("UPDATE users SET home_base_label = $2, home_base_lat = $3, home_base_lng = $4 WHERE id = $1", [job.user_id, "Lisbon", 38.7223, -9.1393]);
  const spec = (await db.query<{ id: string }>("SELECT id FROM plan_specs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1", [job.user_id])).rows[0];
  const { DATABASE_URL, OPENROUTER_API_KEY, AI_AGENT_ENABLED, AI_AGENT_MAX_STEPS } = env;
  Object.assign(transport, { sockets: 0, usageBatches: 0, failSnapshotRead, failedSnapshotReads: 0 });
  env.DATABASE_URL = "postgres://test:test@localhost/test"; env.OPENROUTER_API_KEY = "test-key"; env.AI_AGENT_ENABLED = true; env.AI_AGENT_MAX_STEPS = 20;
  let requests = 0, turns = 0, overpass = 0, modelRequests = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    requests++;
    if (String(input).includes("openrouter")) {
      modelRequests++;
      const body = JSON.parse(String(init?.body));
      if (body.tools) {
        turns++;
        return Response.json({
          model: "test",
          usage: { prompt_tokens: 10, completion_tokens: 5 },
          choices: [{ message: {
            content: "Checking options",
            tool_calls: [{
              id: `live-${turns}`,
              type: "function",
              function: { name: "live_search_places", arguments: '{"kind":"restaurant"}' },
            }, {
              id: `catalogue-${turns}`,
              type: "function",
              function: { name: "search_restaurants", arguments: "{}" },
            }],
          } }],
        });
      }
      return Response.json({ model: "test", usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [{ message: { content: "{}" } }] });
    }
    if (String(input).includes("overpass") || String(input).includes("kumi.systems")) {
      overpass++;
      if (overpass % 3 !== 0) return new Response("unavailable", { status: 503 });
      return Response.json({ elements: [{ type: "node", id: 10000 + overpass, lat: 38.72, lon: -9.14, tags: { name: `Live ${overpass}`, amenity: "restaurant" } }] });
    }
    return Response.json({ query: { pages: [] } });
  }));
  const checkpoints: Record<string, unknown> = {};
  let snapshot: { center_lat: number; center_lng: number; radius_km: number; payload: unknown } | undefined;
  const step = { do: async (name: string, options: unknown, callback?: () => Promise<unknown>) => {
    const value = await (callback ?? options as () => Promise<unknown>)();
    if (name === "catalogue") snapshot = (await db.query<typeof snapshot>("SELECT center_lat, center_lng, radius_km, payload FROM place_catalog_cache WHERE cache_key = $1", [`workflow:${jobId}`])).rows[0];
    checkpoints[name] = value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    return checkpoints[name];
  } };
  try {
    await new PlanGenerationWorkflow().run({ payload: { jobId, userId: job.user_id, specId: spec.id, attempt: 0, capCheck: false } } as never, step as never);
    // Allow mocked waitUntil usage writes to settle before counting.
    await new Promise(resolve => setTimeout(resolve, 100));
    const saved = (await db.query<{ status: string; result: { winner: unknown } }>("SELECT status, result FROM plan_generation_jobs WHERE id = $1", [jobId])).rows[0];
    console.log("physical workflow totals", { sockets: transport.sockets, fetches: requests, turns, overpass, modelRequests, usageBatches: transport.usageBatches, total: transport.sockets + requests, status: saved.status });
    expect(saved.status).toBe("succeeded");
    expect(saved.result.winner).toBeTruthy();
    if (failSnapshotRead) {
      expect(transport.sockets + requests).toBeLessThanOrEqual(44);
      expect(turns).toBe(1);
      expect(transport.failedSnapshotReads).toBe(2);
      expect(overpass).toBe(0);
      expect(checkpoints).toHaveProperty("quick-fallback");
      expect(transport.usageBatches).toBe(1);
      return;
    }
    const candidates = await db.query<{ payload: AiCandidate }>("SELECT payload FROM candidates WHERE plan_spec_id = $1 AND rejected = false", [spec.id]);
    expect(candidates.rows.length).toBeGreaterThan(0);
    const { beats } = candidates.rows[0].payload;
    expect(beats).toHaveLength(5);
    expect(beats.slice(0, 3).filter(beat => beat.category === "food")).toHaveLength(1);
    expect(new Set(beats.map(beat => beat.place?.sourceUrl)).size).toBe(5);
    for (const beat of beats) expect(beat.place?.sourceUrl).toMatch(/^https:\/\/www\.openstreetmap\.org\//);
    expect(transport.sockets + requests).toBeLessThanOrEqual(44);
    expect(overpass).toBe(9);
    expect(turns).toBe(8);
    expect(transport.usageBatches).toBe(1);
    const usage = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM ai_usage WHERE operation_id = $1", [jobId]);
    expect(usage.rows[0].count).toBe(modelRequests);

    // Simulate resuming with the first four turns checkpointed and the usage
    // checkpoint not yet committed. Keep the saved result cached so this
    // isolates usage reconstruction without inserting a second plan.
    await db.query("DELETE FROM ai_usage WHERE operation_id = $1", [jobId]);
    expect(snapshot).toBeTruthy();
    await db.query("INSERT INTO place_catalog_cache (cache_key, center_lat, center_lng, radius_km, payload) VALUES ($1, $2, $3, $4, $5)", [`workflow:${jobId}`, snapshot!.center_lat, snapshot!.center_lng, snapshot!.radius_km, JSON.stringify(snapshot!.payload)]);
    const replay = { do: async (name: string, options: unknown, callback?: () => Promise<unknown>) => {
      if (/^agent-turn-[5-9]/.test(name) || name === "shortlist-pick" || name === "compose" || name === "plan-usage") {
        return (callback ?? options as () => Promise<unknown>)();
      }
      expect(checkpoints).toHaveProperty(name);
      return checkpoints[name];
    } };
    const beforeReplay = { overpass, turns, requests, sockets: transport.sockets };
    const event = { payload: { jobId, userId: job.user_id, specId: spec.id, attempt: 0, capCheck: false } };
    await new PlanGenerationWorkflow().run(event as never, replay as never);
    expect(overpass).toBe(beforeReplay.overpass);
    expect(turns - beforeReplay.turns).toBe(4);
    expect(transport.sockets - beforeReplay.sockets + requests - beforeReplay.requests).toBeLessThanOrEqual(44);
    const replayUsage = await db.query<{ count: number }>("SELECT count(*)::int AS count FROM ai_usage WHERE operation_id = $1", [jobId]);
    expect(replayUsage.rows[0].count).toBe(usage.rows[0].count);
    expect(transport.usageBatches).toBe(2);
    // The batch already committed, but the Workflow lost the checkpoint result.
    await new PlanGenerationWorkflow().run(event as never, replay as never);
    expect(transport.usageBatches).toBe(2);
    const generation = await db.query<{ generation_count: number }>("SELECT generation_count FROM plan_specs WHERE id = $1", [spec.id]);
    expect(generation.rows[0].generation_count).toBe(1);
  } finally {
    Object.assign(env, { DATABASE_URL, OPENROUTER_API_KEY, AI_AGENT_ENABLED, AI_AGENT_MAX_STEPS });
    vi.unstubAllGlobals();
  }
}, 60000);
