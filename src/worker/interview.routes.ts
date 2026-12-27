import { Hono } from "hono";
import { z } from "zod";
import { env } from "../server/env.js";
import { TOPIC_IDS } from "../shared/interview/dimensions.js";
import { InterviewError, createRound, getState, submitAnswers, submitGuesses } from "../server/interview/service.js";
import { makeDbLimiter } from "./rateLimit.js";
import { requireAuth } from "./middleware.js";
import { parseBody } from "./http.js";

export const interviewRouter = new Hono();
interviewRouter.use("*", requireAuth);

const lang = z.enum(["en", "pt"]).default("en");
const idString = z.string().min(1).max(64);

const roundSchema = z.object({
  lang,
  topic: z.enum(TOPIC_IDS).optional(),
  redo: z.boolean().optional(),
});
const answersSchema = z.object({
  answers: z.array(z.object({ questionId: idString, optionIds: z.array(idString).max(6) })).max(8),
});
const guessesSchema = z.object({
  guesses: z.array(z.object({ id: idString, answer: z.enum(["yes", "no", "sometimes"]) })).max(6),
});

// Round creation may call the model: cap it per person.
const roundLimiter = makeDbLimiter({
  bucket: "interview",
  windowMs: 10 * 60_000,
  limit: 40,
  message: "That is a lot of interviews at once. Try again in a few minutes.",
  shape: "error",
  failClosed: false,
  keyFn: (c) => `u:${c.get("user")?.id ?? "anon"}`,
});

// Feature switch (INTERVIEW_ENABLED=false): state says so, everything else is not there.
interviewRouter.get("/state", async (c) => {
  if (!env.INTERVIEW_ENABLED) return c.json({ enabled: false });
  const parsed = lang.safeParse(c.req.query("lang") ?? "en");
  return c.json(await getState(c.get("user")!.id, parsed.success ? parsed.data : "en"));
});

interviewRouter.use("*", async (c, next) => {
  if (!env.INTERVIEW_ENABLED) return c.json({ error: "Interviews are switched off" }, 404);
  await next();
});

function fail(c: import("hono").Context, err: unknown): Response {
  if (err instanceof InterviewError) return c.json({ error: err.message }, err.status);
  throw err;
}

interviewRouter.post("/rounds", roundLimiter, async (c) => {
  const body = await parseBody(c, roundSchema);
  if (body instanceof Response) return body;
  try {
    return c.json(await createRound(c.get("user")!.id, body), 201);
  } catch (err) {
    return fail(c, err);
  }
});

interviewRouter.post("/rounds/:id/answers", async (c) => {
  const body = await parseBody(c, answersSchema);
  if (body instanceof Response) return body;
  try {
    return c.json(await submitAnswers(c.get("user")!.id, c.req.param("id"), body.answers));
  } catch (err) {
    return fail(c, err);
  }
});

interviewRouter.post("/rounds/:id/guesses", async (c) => {
  const body = await parseBody(c, guessesSchema);
  if (body instanceof Response) return body;
  try {
    return c.json(await submitGuesses(c.get("user")!.id, c.req.param("id"), body.guesses));
  } catch (err) {
    return fail(c, err);
  }
});
