import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  claim: vi.fn(async () => true), complete: vi.fn(), fail: vi.fn(), log: vi.fn(),
  fallback: vi.fn(() => ({ mode: "demo", response: { candidates: [] } })),
  score: vi.fn(async () => ({ enrichedRanked: [{}] })), save: vi.fn(async () => ({ winner: { id: "winner" } })),
  usage: vi.fn(async (_user: string, _feature: string, op: () => Promise<unknown>) => op()),
}));
vi.mock("../../src/server/plans/jobs.js", () => ({ claimJob: mocks.claim, persistStage: vi.fn(async () => {}), completeJob: mocks.complete, failJob: mocks.fail, sanitizeError: () => ({ code: "error", message: "error" }) }));
vi.mock("../../src/server/plans/specs.repo.js", () => ({ getPlanSpec: vi.fn(async () => ({ id: "spec", generationCount: 0 })), incrementGenerationCount: vi.fn(async () => 1) }));
vi.mock("../../src/server/plans/candidates.repo.js", () => ({ getCandidate: vi.fn() }));
vi.mock("../../src/server/db/client.js", () => ({ withPooledDb: (op: () => Promise<unknown>) => op(), withTransaction: (op: () => Promise<unknown>) => op(), getDb: async () => ({ query: async () => ({ rows: [{ status: "running" }] }) }) }));
vi.mock("../../src/server/plans/plan-chat.repo.js", () => ({ addPlanChatMessage: vi.fn() }));
vi.mock("../../src/server/logger.js", () => ({ logger: { error: mocks.log } }));
vi.mock("../../src/server/ai/usage.js", () => ({ withAiUsage: mocks.usage }));
vi.mock("../../src/worker/planSpecs.shared.js", () => ({ pipelineResponse: (_spec: unknown, result: unknown) => result }));
vi.mock("../../src/server/plans/engine/pipeline.js", () => ({
  prepareGeneration: vi.fn(async () => ({ spec: { id: "spec" }, context: { resolver: { mode: "inspiration", venues: [] } } })), serializeGeneration: (x: unknown) => x, restoreGeneration: (x: unknown) => x,
  generateDraft: vi.fn(), deterministicDraft: mocks.fallback, scoreGeneration: mocks.score, saveGeneration: mocks.save,
}));
import { PlanGenerationWorkflow } from "../../src/worker/workflows/planGeneration.js";

describe("plan workflow boundaries", () => {
  it("completes via a separate deterministic step when the runtime rejects the agent step", async () => {
    const names: string[] = [];
    const step = { do: async (name: string, options: unknown, callback?: () => Promise<unknown>) => {
      names.push(name);
      if (name === "agent") throw new Error("CPU limit exceeded");
      const op = callback ?? options as () => Promise<unknown>;
      const value = await op();
      return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
    } };
    await new PlanGenerationWorkflow().run({ payload: { jobId: "job", userId: "user", specId: "spec", attempt: 0, capCheck: false } } as never, step as never);
    expect(names).toEqual(["claim", "context", "catalogue", "agent", "deterministic-fallback", "score-enrich", "save"]);
    expect(mocks.log).toHaveBeenCalledWith(expect.stringContaining("using deterministic fallback"), expect.objectContaining({ error: "Error: CPU limit exceeded", stage: "agent" }));
    expect(mocks.complete).toHaveBeenCalledWith("job", { winner: { id: "winner" } });
    expect(mocks.fail).not.toHaveBeenCalled();
  });
});
