import { AsyncLocalStorage } from "node:async_hooks";
import * as dbClient from "../db/client.js";
import { logger } from "../logger.js";

type Feature = "plan" | "chat" | "plan_chat" | "web_search" | "memory" | "interview" | "other";
type Entry = { feature: Feature; model: string | null; prompt: number | null; cached: number | null; completion: number | null; cost: number | null; created: Date };
type Context = { userId: string; feature: Feature; operationId: string; operationFeature: Feature; entries: Entry[] };
const context = new AsyncLocalStorage<Context>();

/** Capture provider-reported numbers only, including zero; never retain prompts. */
export function recordAiUsage(value: unknown, fallbackModel?: string, featureOverride?: Feature): void {
  const ctx = context.getStore();
  if (!ctx || !value || typeof value !== "object") return;
  const data = value as Record<string, unknown>;
  const usage = data.usage && typeof data.usage === "object" ? data.usage as Record<string, unknown> : {};
  const details = usage.prompt_tokens_details && typeof usage.prompt_tokens_details === "object" ? usage.prompt_tokens_details as Record<string, unknown> : {};
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
  ctx.entries.push({ feature: featureOverride ?? ctx.feature, model: typeof data.model === "string" && data.model ? data.model : fallbackModel ?? null, prompt: num(usage.prompt_tokens), cached: num(details.cached_tokens), completion: num(usage.completion_tokens), cost: num(usage.cost), created: new Date() });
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
            const db = await dbClient.getDb();
            const params: unknown[] = [];
            const rows = entries.map(e => {
              const start = params.length;
              params.push(userId, e.created, e.feature, e.model, e.prompt, e.cached, e.completion, e.cost, ctx.operationId, ctx.operationFeature);
              return `(${Array.from({ length: 10 }, (_, i) => `$${start + i + 1}`).join(", ")})`;
            });
            await db.query(`INSERT INTO ai_usage (user_id, created_at, feature, model, prompt_tokens, cached_tokens, completion_tokens, cost_usd, operation_id, operation_feature) VALUES ${rows.join(", ")}`, params);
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
