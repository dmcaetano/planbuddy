import { expect, it } from "vitest";
import { restoreGeneration, serializeGeneration, type PreparedGeneration } from "../../src/server/plans/engine/pipeline.js";

it("preserves memory lookup and privacy IDs through a workflow JSON checkpoint", () => {
  const prepared = { context: { resolver: { mode: "inspiration", venues: [] }, knownFacts: new Map([["fact", "value"]]), privateMemoryFactIds: new Set(["private"]) } } as PreparedGeneration;
  const checkpoint = JSON.parse(JSON.stringify(serializeGeneration(prepared)));
  const restored = restoreGeneration(checkpoint);
  expect(restored.context.knownFacts.get("fact")).toBe("value");
  expect(restored.context.privateMemoryFactIds.has("private")).toBe(true);
});
