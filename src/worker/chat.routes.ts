import { withAiUsage } from "../server/ai/usage.js";
import { Hono } from "hono";
import { chatMessageCreateSchema, timeOffCreateSchema } from "../shared/schemas.js";
import { createTimeOff } from "../server/timeoff/repo.js";
import { confirmChatAction, confirmRelationship, endChatSession, getChatSession, postChatMessage } from "../server/chat/service.js";
import { requireAuth } from "./middleware.js";
import { parseBody } from "./http.js";
import { aiRateLimiter } from "./rateLimit.js";
import { syncToHub } from "../server/omni/hub.js";
import { z } from "zod";

const confirmRelationshipSchema = z
  .object({
    participantId: z.string().trim().min(1).max(64).optional(),
    name: z.string().trim().min(1).max(120).optional(),
    relationship: z.string().trim().min(1).max(120),
  })
  .refine((v) => v.participantId || v.name, { message: "participantId or name is required" });

export const chatRouter = new Hono();
chatRouter.use("*", requireAuth);

chatRouter.get("/session", async (c) => {
  return c.json(await getChatSession(c.get("user")!.id));
});

chatRouter.post("/session/end", async (c) => {
  return c.json({ session: await endChatSession(c.get("user")!.id) });
});

chatRouter.post("/session/:id/messages", aiRateLimiter, async (c) => {
  const body = await parseBody(c, chatMessageCreateSchema);
  if (body instanceof Response) return body;
  if (!c.req.header("accept")?.includes("application/x-ndjson")) {
    const userId = c.get("user")!.id;
    return c.json(await withAiUsage(userId, "chat", () => postChatMessage(userId, c.req.param("id"), body.content), (promise) => c.executionCtx.waitUntil(promise)), 201);
  }
  const userId = c.get("user")!.id;
  const id = c.req.param("id");
  const encoder = new TextEncoder();
  let cancelled = false;
  const stream = new ReadableStream({
    cancel() { cancelled = true; },
    start(controller) {
      const work = (async () => {
      const send = (value: unknown) => { if (!cancelled) { try { controller.enqueue(encoder.encode(JSON.stringify(value) + "\n")); } catch { cancelled = true; } } };
      try {
        const result = await withAiUsage(userId, "chat", () => postChatMessage(userId, id, body.content, () => send({ type: "searching" })), (promise) => c.executionCtx.waitUntil(promise));
        if (result.memoryUpdates.length || (Array.isArray(result.applied) && result.applied.length)) {
          c.executionCtx.waitUntil(syncToHub(userId));
        }
        send({ type: "result", result });
      }
      catch { send({ type: "error", message: "Could not complete chat." }); }
      finally { if (!cancelled) { try { controller.close(); } catch { /* disconnected */ } } }
      })();
      c.executionCtx.waitUntil(work);
    },
  });
  return new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
});

chatRouter.post("/confirm-relationship", async (c) => {
  const body = await parseBody(c, confirmRelationshipSchema);
  if (body instanceof Response) return body;
  const result = await confirmRelationship(c.get("user")!.id, body);
  return c.json(result, result.created ? 201 : 200);
});

chatRouter.post("/confirm-time-off", async (c) => {
  const body = await parseBody(c, timeOffCreateSchema);
  if (body instanceof Response) return body;
  const timeOff = await createTimeOff(c.get("user")!.id, body);
  return c.json({ timeOff }, 201);
});

chatRouter.post("/confirm-action", async (c) => {
  const body = await parseBody(c, z.object({ proposalId: z.string().min(1).max(64) }));
  if (body instanceof Response) return body;
  return c.json(await confirmChatAction(c.get("user")!.id, body.proposalId));
});
