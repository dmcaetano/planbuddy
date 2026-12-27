import { AsyncLocalStorage } from "node:async_hooks";
import * as dbClient from "../db/client.js";
import { logger } from "../logger.js";

type Feature = "plan" | "chat" | "plan_chat" | "web_search" | "memory" | "interview" | "other";
export type AiUsageEntry = { feature: Feature; model: string | null; prompt: number | null; cached: number | null; completion: number | null; cost: number | null; created: string };
type Context = { userId: string; feature: Feature; operationId: string; operationFeature: Feature; entries: AiUsageEntry[]; checkpointed?: boolean };
const context = new AsyncLocalStorage<Context>();

async function insertUsage(db: dbClient.DbClient, userId: string, operationId: string, operationFeature: Feature, entries: AiUsageEntry[]): Promise<void> {
  const params: unknown[] = [];
  const rows = entries.map(e => {
    const start = params.length;
    params.push(userId, e.created, e.feature, e.model, e.prompt, e.cached, e.completion, e.cost, operationId, operationFeature);
    return `(${Array.from({ length: 10 }, (_, i) => `$${start + i + 1}`).join(", ")})`;
  });
  await db.query(`INSERT INTO ai_usage (user_id, created_at, feature, model, prompt_tokens, cached_tokens, completion_tokens, cost_usd, operation_id, operation_feature) VALUES ${rows.join(", ")}`, params);
}

export function isCheckpointingPlanUsage(): boolean {
  return context.getStore()?.checkpointed === true;
}

export async function collectPlanUsage<T>(userId: string, jobId: string, operation: () => Promise<T>) {
  const usage: AiUsageEntry[] = [];
  return context.run({ userId, feature: "plan", operationId: jobId, operationFeature: "plan", entries: usage, checkpointed: true }, async () => {
    try {
      return { ok: true as const, value: await operation(), usage };
    } catch (error) {
      return { ok: false as const, error: String(error), usage };
    }
  });
}

export async function flushPlanUsage(userId: string, jobId: string, entries: AiUsageEntry[]): Promise<void> {
  await dbClient.withTransaction(async () => {
    const db = await dbClient.getDb();
    // Serialize a replay after an uncertain commit with the original batch.
    const job = await db.query("SELECT id FROM plan_generation_jobs WHERE id = $1 AND user_id = $2 FOR UPDATE", [jobId, userId]);
    if (!job.rows.length) return;
    const existing = await db.query("SELECT 1 FROM ai_usage WHERE user_id = $1 AND operation_id = $2 AND operation_feature = 'plan' LIMIT 1", [userId, jobId]);
    if (!existing.rows.length) await insertUsage(db, userId, jobId, "plan", entries);
  });
}

/** Capture provider-reported numbers only, including zero; never retain prompts. */
export function recordAiUsage(value: unknown, fallbackModel?: string, featureOverride?: Feature): void {
  const ctx = context.getStore();
  if (!ctx || !value || typeof value !== "object") return;
  const data = value as Record<string, unknown>;
  const usage = data.usage && typeof data.usage === "object" ? data.usage as Record<string, unknown> : {};
  const details = usage.prompt_tokens_details && typeof usage.prompt_tokens_details === "object" ? usage.prompt_tokens_details as Record<string, unknown> : {};
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
  ctx.entries.push({ feature: featureOverride ?? ctx.feature, model: typeof data.model === "string" && data.model ? data.model : fallbackModel ?? null, prompt: num(usage.prompt_tokens), cached: num(details.cached_tokens), completion: num(usage.completion_tokens), cost: num(usage.cost), created: new Date().toISOString() });
}

/** Nested scopes share an operation, while retaining their own feature attribution. */
export async function withAiUsage<T>(userId: string, feature: Feature, operation: () => Promise<T>, defer?: (promise: Promise<void>) => void, operationId?: string): Promise<T> {
  const parent = context.getStore();
  if (parent?.userId === userId) return context.run({ ...parent, feature }, operation);
  const ctx: Context = { userId, feature, operationId: operationId ?? crypto.randomUUID(), operationFeature: feature, entries: [] };
  return context.run(ctx, async () => {
    try { return await operation(); }
    finally {
      if (ctx.entries.length) {
        const entries = ctx.entries.slice();
        const write = async () => {
          try {
            await insertUsage(await dbClient.getDb(), userId, ctx.operationId, ctx.operationFeature, entries);
          } catch (error) { logger.warn("AI usage insert failed", { error: String(error) }); }
        };
        let pending: Promise<void>;
        try { pending = typeof dbClient.withPooledDb === "function" ? dbClient.withPooledDb(write) : write(); }
        catch { pending = write(); }
        pending = pending.catch(error => { logger.warn("AI usage persistence failed", { error: String(error) }); });
        if (defer) { try { defer(pending); } catch { /* no execution context in some tests */ } }
      }
    }
  });
}
