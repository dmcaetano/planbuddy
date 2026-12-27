import { WorkflowEntrypoint, waitUntil, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { claimJob, persistStage, completeJob, failJob, sanitizeError } from "../../server/plans/jobs.js";
import { getPlanSpec, incrementGenerationCount } from "../../server/plans/specs.repo.js";
import { getCandidate } from "../../server/plans/candidates.repo.js";
import { prepareGeneration, serializeGeneration, restoreGeneration, generateDraft, deterministicDraft, scoreGeneration, saveGeneration, type PlanEditDirective } from "../../server/plans/engine/pipeline.js";
import { withAiUsage } from "../../server/ai/usage.js";
import { logger } from "../../server/logger.js";
import { pipelineResponse } from "../planSpecs.shared.js";
import { getDb, withTransaction, withPooledDb } from "../../server/db/client.js";
import { addPlanChatMessage } from "../../server/plans/plan-chat.repo.js";
import { MAX_GENERATIONS_PER_SPEC } from "../../server/plans/limits.js";
import { currentAiMode } from "../../server/ai/index.js";
import { env } from "../../server/env.js";
import { pickRouteWithAgent } from "../../server/plans/engine/routeAgent.js";
import { selectCatalogModelPick, type RoutePick } from "../../server/plans/engine/catalogModelPicker.js";
import { resolvePlaces, snapshotPlaceCatalogue, type ResolvedVenue } from "../../server/resolver/placeResolver.js";
import { isTripScale } from "../../shared/scale.js";
import type { StageKey } from "../../server/plans/engine/stages.js";

export interface PlanGenerationParams {
  jobId: string;
  userId: string;
  specId: string;
  /** generationCount to pass as runGeneration's batchIndex, AND the cap check for "regenerate". */
  attempt: number;
  /** "regenerate" pre-checks the MAX_GENERATIONS_PER_SPEC cap before running; "create"/"tweak" never do (fresh spec, count 0). */
  capCheck: boolean;
  /**
   * Plan-chat's "edit" action (runGeneration's 4th argument,
   * PlanEditDirective). Workflow params must stay JSON-serializable, so
   * this carries the original candidate's id, not the full Candidate
   * object — the generate step re-fetches it from the DB. Omitted for
   * plain create/regenerate/tweak (plan-specs, moment).
   */
  edit?: {
    request: string;
    mode: PlanEditDirective["mode"];
    originalCandidateId: string;
  };
  /**
   * Plan-chat's "show_another"/"edit" actions each follow a successful
   * generation with their own narrated chat message (e.g. "I changed the
   * meal stop..."), written by jobs.ts's runDetached `execute` closure on
   * the Node path. The Workflow's generate step is generic (shared with
   * plan-specs/moment, which have no chat thread), so that follow-up is
   * carried here instead and written once generation succeeds.
   */
  planChatFollowUp?: {
    threadSpecId: string;
    candidateId: string;
    kind: "show_another" | "edit";
    editMode?: PlanEditDirective["mode"];
  };
}

export class PlanGenerationWorkflow extends WorkflowEntrypoint<unknown, PlanGenerationParams> {
  async run(event: WorkflowEvent<PlanGenerationParams>, step: WorkflowStep) {
    const { jobId, userId, specId, attempt, capCheck, edit, planChatFollowUp } = event.payload;

    const claimed = await step.do("claim", async () => claimJob(jobId));
    if (!claimed) return; // already claimed/terminal — shouldn't happen, mirrors runDetached's guard

    try {
      const report = (stage: StageKey, detail?: string) =>
        persistStage(jobId, stage, detail ?? null).catch(() => {});
      const initial = await step.do("context", { retries: { limit: 0, delay: 0 }, timeout: "3 minutes" }, () => withPooledDb(async () => {
        const spec = await getPlanSpec(userId, specId);
        if (!spec) throw new Error("Plan spec not found (deleted between enqueue and run?)");
        if (capCheck && spec.generationCount >= MAX_GENERATIONS_PER_SPEC) {
          return { capped: true as const, spec };
        }
        let directive: PlanEditDirective | undefined;
        if (edit) {
          const originalCandidate = await getCandidate(edit.originalCandidateId);
          if (!originalCandidate) throw new Error("Original candidate not found for edit (deleted between enqueue and run?)");
          directive = { request: edit.request, mode: edit.mode, originalCandidate };
        }
        const prepared = await prepareGeneration(userId, spec, attempt, directive, report, true);
        return { capped: false as const, prepared: serializeGeneration(prepared) };
      }));
      let result;
      if (initial.capped) {
        const spec = initial.spec;
        result = { spec, aiMode: "demo" as const, deadEnd: false, deadEndReasons: [], winner: null, alternates: [], generationsUsed: spec.generationCount, generationsRemaining: 0, looseners: ["Widen the search radius", "Temporarily relax a soft taste preference", "Try a different date range"] };
      } else {
        const prepared = initial.prepared;
        const snapshotKey = `workflow:${jobId}`;
        const loadSnapshot = async (hasCatalogue: boolean) => {
          const restored = restoreGeneration(prepared);
          if (!hasCatalogue) return restored;
          const db = await getDb();
          const { rows } = await db.query<{ payload: ResolvedVenue[] | string }>(
            "SELECT payload FROM place_catalog_cache WHERE cache_key = $1", [snapshotKey]
          );
          if (!rows.length) throw new Error("Catalogue snapshot missing");
          const { payload } = rows[0];
          restored.context.resolver = {
            mode: "resolved",
            venues: typeof payload === "string" ? JSON.parse(payload) as ResolvedVenue[] : payload,
          };
          return restored;
        };
        const withEvidence = (draft: Awaited<ReturnType<typeof generateDraft>>, venues: ResolvedVenue[]) => {
          const requested = new Set(draft.response.candidates.flatMap(candidate => candidate.resolverVenueIds));
          const evidence = requested.size ? venues.filter(venue => requested.has(venue.id)).map(venue => venue.id) : [];
          return { draft, evidence };
        };
        const trackUsage = <T>(operation: () => Promise<T>) => withAiUsage(userId, "plan", operation, waitUntil, jobId);

        let hasCatalogue = false;
        let fallbackUsed = false;
        let quickFallbackUsed = false;
        let generationStage = "catalogue";
        const quickFallback = () => step.do("quick-fallback", { retries: { limit: 0, delay: 0 }, timeout: "1 minute" }, async () =>
          withEvidence(deterministicDraft(restoreGeneration(prepared)), [])
        );
        let output;
        try {
          hasCatalogue = await step.do("catalogue", { retries: { limit: 0, delay: 0 }, timeout: "2 minutes" }, () => withPooledDb(async () => {
            await report("grounding_places");
            const { homeBaseLat: lat, homeBaseLng: lng } = prepared.context;
            if (lat == null || lng == null || isTripScale(prepared.spec.scale)) return false;
            const radius = prepared.spec.radiusKm;
            if (await snapshotPlaceCatalogue(snapshotKey, lat, lng, radius)) return true;
            const resolved = await resolvePlaces(lat, lng, radius);
            if (resolved.mode !== "resolved") return false;
            if (await snapshotPlaceCatalogue(snapshotKey, lat, lng, radius)) return true;
            const db = await getDb();
            await db.query(
              `INSERT INTO place_catalog_cache (cache_key, center_lat, center_lng, radius_km, payload)
               VALUES ($1, $2, $3, $4, $5) ON CONFLICT (cache_key) DO NOTHING`,
              [snapshotKey, lat, lng, radius, JSON.stringify(resolved.venues)]
            );
            return true;
          }));
          generationStage = "agent";
          const deadline = await step.do("agent", { retries: { limit: 0, delay: 0 } }, async () =>
            hasCatalogue && !prepared.edit && env.AI_AGENT_ENABLED && currentAiMode() !== "demo"
              ? Date.now() + env.AI_AGENT_TIMEOUT_MS : null
          );
          const liveVenues: ResolvedVenue[] = [];
          let pick: RoutePick | null = null;
          if (deadline !== null) {
            let progress = Promise.resolve();
            pick = await pickRouteWithAgent(prepared.genCtx, [], (detail) => {
              progress = progress.then(() => report("composing_plan", detail));
            }, {
              deadline,
              liveVenues,
              loadVenues: async () => (await loadSnapshot(true)).context.resolver.venues,
              checkpoint: (turn, operation) => step.do(
                `agent-turn-${turn}`,
                { retries: { limit: 0, delay: 0 }, timeout: "5 minutes" },
                () => trackUsage(() => withPooledDb(async () => {
                  try { return await operation(); }
                  finally { await progress; }
                }))
              ),
            });
          }
          if (!pick && hasCatalogue && !prepared.edit && currentAiMode() !== "demo") {
            generationStage = "shortlist-pick";
            pick = await step.do("shortlist-pick", { retries: { limit: 0, delay: 0 }, timeout: "1 minute" }, () => trackUsage(() => withPooledDb(async () => {
              const restored = await loadSnapshot(true);
              return selectCatalogModelPick(restored.genCtx, restored.context.resolver.venues, report);
            })));
          }
          generationStage = "compose";
          output = await step.do("compose", { retries: { limit: 0, delay: 0 }, timeout: "3 minutes" }, () => trackUsage(() => withPooledDb(async () => {
            const restored = await loadSnapshot(hasCatalogue);
            if (liveVenues.length) restored.context.resolver.venues.push(...liveVenues);
            return withEvidence(await generateDraft(restored, report, pick), restored.context.resolver.venues);
          })));
        } catch (error) {
          logger.error("Plan generation step failed; using deterministic fallback", { error: String(error), jobId, stage: generationStage });
          fallbackUsed = true;
          try {
            output = await step.do("deterministic-fallback", { retries: { limit: 0, delay: 0 }, timeout: "2 minutes" }, () => withPooledDb(async () => {
              const restored = await loadSnapshot(hasCatalogue);
              return withEvidence(deterministicDraft(restored), restored.context.resolver.venues);
            }));
          } catch (fallbackError) {
            logger.error("Catalogue fallback failed; using quick deterministic plan", { error: String(fallbackError), jobId });
            hasCatalogue = false;
            quickFallbackUsed = true;
            output = await quickFallback();
          }
        }
        const restoreForOutput = () => {
          const restored = restoreGeneration(prepared);
          if (hasCatalogue) restored.context.resolver = { mode: "resolved", venues: [] };
          return restored;
        };
        const scoreOutput = (name: string) => step.do(name, { retries: { limit: 0, delay: 0 }, timeout: "3 minutes" }, () => withPooledDb(() =>
          scoreGeneration(restoreForOutput(), output.draft, report, output.evidence)
        ));
        let scored = await scoreOutput("score-enrich");
        if (fallbackUsed && scored.enrichedRanked.length === 0) {
          if (!quickFallbackUsed && hasCatalogue) {
            hasCatalogue = false;
            output = await quickFallback();
            scored = await scoreOutput("score-quick-fallback");
          }
          if (scored.enrichedRanked.length === 0) {
            throw new Error("Deterministic fallback could not produce a plan within the active constraints");
          }
        }
        result = await step.do("save", { retries: { limit: 0, delay: 0 }, timeout: "3 minutes" }, () => withTransaction(async () => {
          const db = await getDb();
          const existing = await db.query<{ status: string; result: unknown }>(`SELECT status, result FROM plan_generation_jobs WHERE id = $1 FOR UPDATE`, [jobId]);
          if (!existing.rows.length) throw new Error("Job missing");
          if (existing.rows[0].status === "succeeded") return typeof existing.rows[0].result === "string" ? JSON.parse(existing.rows[0].result) : existing.rows[0].result;
          if (existing.rows[0].status !== "running") throw new Error("Job is no longer running");
          const pipelineResult = await saveGeneration(restoreForOutput(), scored, report);
          const count = await incrementGenerationCount(specId);
          const response = pipelineResponse({ ...prepared.spec, generationCount: count }, pipelineResult, userId);
          await completeJob(jobId, response);
          await db.query("DELETE FROM place_catalog_cache WHERE cache_key = $1", [snapshotKey]);
          return response;
        }));
      }
      if (initial.capped) await step.do("complete", { retries: { limit: 2, delay: "5 seconds" } }, async () => completeJob(jobId, result));
      if (planChatFollowUp) {
        try { await step.do("plan-chat-follow-up", { retries: { limit: 2, delay: "5 seconds" } }, async () => {
          const hasWinner = Boolean((result as { winner?: unknown }).winner);
          const text =
            planChatFollowUp.kind === "show_another"
              ? hasWinner
                ? "I found another grounded option. Your previous version is still available."
                : "I couldn't find another option that cleared every constraint."
              : hasWinner
                ? `${
                    planChatFollowUp.editMode === "restaurant" || planChatFollowUp.editMode === "budget"
                      ? "I changed the meal stop and kept the two other stops."
                      : planChatFollowUp.editMode === "meal_time"
                        ? "I reorganized the timing around the new meal time and kept the existing venues where viable."
                        : "I made the smallest grounded revision I could."
                  } The original remains one tap away.`
                : "I couldn't make that change without breaking a constraint or the route, so I left your plan untouched.";
          await addPlanChatMessage(
            userId,
            planChatFollowUp.threadSpecId,
            planChatFollowUp.candidateId,
            "assistant",
            text,
            planChatFollowUp.kind === "show_another"
              ? { action: "show_another", completed: true }
              : { action: "edit", editMode: planChatFollowUp.editMode ?? null, completed: true }
          );
        }); } catch (error) { logger.warn("Plan chat follow-up failed", { jobId, error: String(error) }); }
      }
    } catch (err) {
      const { code, message } = sanitizeError(err);
      await step.do("fail", { retries: { limit: 2, delay: "5 seconds" } }, async () => failJob(jobId, code, message));
    }
  }
}
