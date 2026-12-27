import { expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
vi.mock("../../src/server/resolver/placeResolver.js", async (original) => ({
  ...await original<typeof import("../../src/server/resolver/placeResolver.js")>(),
  resolvePlaces: async () => ({ mode: "resolved", venues: JSON.parse(readFileSync(new URL("../../src/server/resolver/data/lisbon-catalog.json", import.meta.url), "utf8")) }),
}));
vi.mock("../../src/server/weather/openMeteo.js", () => ({ getForecast: async () => ({ temperatureC: null, temperatureMinC: null, apparentTemperatureC: null, precipitationProbability: null, windSpeedKph: null, uvIndex: null, sunrise: null, sunset: null, summary: "Weather unavailable", unavailable: true }) }));
vi.mock("../../src/server/ai/index.js", async (original) => {
  const { env } = await import("../../src/server/env.js");
  return {
    ...await original<typeof import("../../src/server/ai/index.js")>(),
    currentAiMode: () => env.OPENROUTER_API_KEY ? "deepseek" : "demo",
  };
});
import { getTestWorkerApp, WorkerAgent } from "../helpers/testWorkerApp.js";
import { PlanGenerationWorkflow } from "../../src/worker/workflows/planGeneration.js";
import { getDb } from "../../src/server/db/client.js";
import { env } from "../../src/server/env.js";

it.each([false, true])("saves a deterministic plan after agent rejection (catalogue fallback rejected: %s)", async (rejectCatalogueFallback) => {
  const app = await getTestWorkerApp();
  const agent = new WorkerAgent(app);
  await agent.post("/api/auth/signup", { email: `workflow-fallback-${rejectCatalogueFallback}@example.com`, password: "password123" });
  const participants = (await agent.get("/api/participants")).body as { participants: Array<{ id: string; isOwner: boolean }> };
  const participant = participants.participants.find(p => p.isOwner)!;
  const response = await agent.post("/api/plan-specs", { scale: "day_off", startDate: "2026-12-01", endDate: "2026-12-01", radiusKm: 25, participantIds: [participant.id] });
  expect(response.status).toBe(202);
  const jobId = (response.body as { jobId: string }).jobId;
  const db = await getDb();
  const job = (await db.query<{ user_id: string; request_payload: { specId: string } }>("SELECT user_id, request_payload FROM plan_generation_jobs WHERE id = $1", [jobId])).rows[0];
  await db.query("UPDATE users SET home_base_label = $2, home_base_lat = $3, home_base_lng = $4 WHERE id = $1", [job.user_id, "Lisbon", 38.7223, -9.1393]);
  const spec = (await db.query<{ id: string }>("SELECT id FROM plan_specs WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1", [job.user_id])).rows[0];
  const checkpoints: Record<string, unknown> = {};
  let replayedSave: unknown;
  const step = { do: async (name: string, options: unknown, callback?: () => Promise<unknown>) => {
    if (name === "agent-turn-1") throw new Error("Worker exceeded CPU time limit");
    if (name === "deterministic-fallback" && rejectCatalogueFallback) throw new Error("catalogue runtime rejected");
    const op = callback ?? options as () => Promise<unknown>;
    const value = await op();
    if (name === "save") replayedSave = await op();
    if (value !== undefined) {
      const serialized = JSON.stringify(value);
      expect(Buffer.byteLength(serialized)).toBeLessThan(1024 * 1024);
      checkpoints[name] = JSON.parse(serialized);
      return checkpoints[name];
    }
  } };
  const originalKey = env.OPENROUTER_API_KEY;
  const originalAgentEnabled = env.AI_AGENT_ENABLED;
  const fetch = vi.fn(async (_input: RequestInfo | URL) => Response.json({ query: { pages: [] } }));
  vi.stubGlobal("fetch", fetch);
  env.OPENROUTER_API_KEY = "test-key";
  env.AI_AGENT_ENABLED = true;
  try {
    await new PlanGenerationWorkflow().run({ payload: { jobId, userId: job.user_id, specId: spec.id, attempt: 0, capCheck: false } } as never, step as never);
    expect(fetch.mock.calls.every(([url]) => String(url).includes("wikimedia.org"))).toBe(true);
  } finally {
    env.OPENROUTER_API_KEY = originalKey;
    env.AI_AGENT_ENABLED = originalAgentEnabled;
    vi.unstubAllGlobals();
  }
  const context = checkpoints.context as { prepared: { context: { resolver: { venues: unknown[] } } } };
  expect(context.prepared.context.resolver.venues).toHaveLength(0);
  expect(JSON.parse(JSON.stringify(replayedSave))).toEqual(checkpoints.save);
  expect(Boolean(checkpoints["quick-fallback"])).toBe(rejectCatalogueFallback);
  const saved = (await db.query<{ status: string; result: { winner: { candidate: { id: string } } | null }; error_message: string }>("SELECT status, result, error_message FROM plan_generation_jobs WHERE id = $1", [jobId])).rows[0];
  expect(saved.error_message).toBeNull();
  expect(saved.status).toBe("succeeded");
  expect(saved.result.winner?.candidate.id).toBeTruthy();
  const candidates = await db.query("SELECT id FROM candidates WHERE id = $1", [saved.result.winner!.candidate.id]);
  expect(candidates.rows).toHaveLength(1);
  const count = await db.query<{ generation_count: number }>("SELECT generation_count FROM plan_specs WHERE id = $1", [spec.id]);
  expect(count.rows[0].generation_count).toBe(1);
  const snapshot = await db.query("SELECT cache_key FROM place_catalog_cache WHERE cache_key = $1", [`workflow:${jobId}`]);
  expect(snapshot.rows).toHaveLength(0);
});
