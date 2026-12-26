import { z } from "zod";
import { SCALES } from "./scale.js";
import { QUIZ_QUESTIONS } from "./quiz.js";

/* ---------------------------------------------------------------------- */
/* Auth                                                                    */
/* ---------------------------------------------------------------------- */

export const signupSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(8).max(200),
});

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(200),
});

export const homeBaseSchema = z.object({
  label: z.string().trim().min(1).max(200),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

export const travelPreferencesSchema = z.object({
  travelDayKm: z.number().int().min(2).max(200),
  travelWeekendKm: z.number().int().min(2).max(400),
});

/* ---------------------------------------------------------------------- */
/* Participants                                                            */
/* ---------------------------------------------------------------------- */

export const participantCreateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["person", "pet"]),
  relationship: z.string().trim().max(120).optional().nullable(),
});

export const participantUpdateSchema = participantCreateSchema.partial();

/* ---------------------------------------------------------------------- */
/* Memory: constraints / tastes                                            */
/* ---------------------------------------------------------------------- */

export const constraintCreateSchema = z.object({
  participantId: z.string().uuid().nullable().optional(),
  text: z.string().trim().min(1).max(500),
});

export const constraintUpdateSchema = z.object({
  text: z.string().trim().min(1).max(500).optional(),
  participantId: z.string().uuid().nullable().optional(),
  status: z.enum(["verified", "active_unverified"]).optional(),
});

export const tasteCreateSchema = z.object({
  participantId: z.string().uuid().nullable().optional(),
  text: z.string().trim().min(1).max(300),
  polarity: z.enum(["love", "avoid"]),
  weight: z.number().min(0).max(1).optional(),
});

export const tasteUpdateSchema = tasteCreateSchema.partial();

export const hunchUpdateSchema = z.object({
  action: z.enum(["confirm", "dismiss"]),
});

export const hunchEditSchema = z.object({
  text: z.string().trim().min(1).max(300).optional(),
  participantId: z.string().uuid().nullable().optional(),
  polarity: z.enum(["love", "avoid"]).optional(),
}).refine((value) => Object.keys(value).length > 0, { message: "At least one hunch field is required" });

/* ---------------------------------------------------------------------- */
/* Memory: taste quiz                                                      */
/* ---------------------------------------------------------------------- */

export const quizAnswerSchema = z.object({
  questionId: z.string().trim().min(1).max(40),
  optionIds: z.array(z.string().trim().min(1).max(40)).max(10),
});

const QUIZ_QUESTIONS_BY_ID = new Map(QUIZ_QUESTIONS.map((q) => [q.id, q]));

/**
 * Beyond shape validation, guards against "row amplification": a payload
 * that answers the same question twice (each copy would independently
 * produce writes downstream), or that selects more options than a question
 * actually allows (a single-select question accepts exactly 1 option id; a
 * multi-select question is capped at its declared maxSelect, or — for a
 * "select all that apply" question with no maxSelect, like "avoid" — at its
 * total option count). Unknown question/option ids are intentionally left
 * for resolveQuizWrites to silently drop (see src/shared/quiz.ts) rather
 * than rejected here, since the quiz is optional/best-effort by design.
 */
export const quizSubmitSchema = z.object({
  answers: z.array(quizAnswerSchema).max(20),
}).superRefine((body, ctx) => {
  const seenQuestionIds = new Set<string>();
  body.answers.forEach((answer, index) => {
    if (seenQuestionIds.has(answer.questionId)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Duplicate answer for question "${answer.questionId}"`,
        path: ["answers", index, "questionId"],
      });
      return;
    }
    seenQuestionIds.add(answer.questionId);

    const question = QUIZ_QUESTIONS_BY_ID.get(answer.questionId);
    if (!question) return;
    const selectLimit = question.multi ? question.maxSelect ?? question.options.length : 1;
    if (answer.optionIds.length > selectLimit) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Question "${answer.questionId}" allows at most ${selectLimit} selection(s)`,
        path: ["answers", index, "optionIds"],
      });
    }
  });
});

/* ---------------------------------------------------------------------- */
/* Plan specs                                                              */
/* ---------------------------------------------------------------------- */

export const planSpecCreateSchema = z.object({
  scale: z.enum(SCALES),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  radiusKm: z.number().min(1).max(20000).optional(),
  moodContext: z.string().trim().max(280).optional().nullable(),
  participantIds: z.array(z.string().uuid()).min(1),
});

export const notThisSchema = z.object({
  reason: z.string().trim().min(1).max(300),
});

export const reactionSchema = z.enum(["dislike", "like", "love"]);

export const candidateReactionSchema = z.object({
  candidateId: z.string().uuid(),
  reaction: reactionSchema,
});

export const feedbackCreateSchema = z.object({
  rating: z.number().int().min(1).max(5).optional(),
  reaction: reactionSchema.optional(),
  comment: z.string().trim().max(500).optional().nullable(),
}).refine((value) => value.rating !== undefined || value.reaction !== undefined, {
  message: "A reaction is required",
});

export const friendTokenSchema = z.string().regex(/^[A-Za-z0-9_-]{32,200}$/);

export const shareCreateSchema = z.object({
  candidateId: z.string().uuid(),
});

export const planChatActionCreateSchema = z.object({
  candidateId: z.string().uuid(),
  message: z.string().trim().min(1).max(1000),
});

/* ---------------------------------------------------------------------- */
/* Chat                                                                     */
/* ---------------------------------------------------------------------- */

export const chatMessageCreateSchema = z.object({
  content: z.string().trim().min(1).max(2000),
});

/* ---------------------------------------------------------------------- */
/* DeepSeek contract: Generate                                             */
/* ---------------------------------------------------------------------- */

export const aiPlanPlaceSchema = z.object({
  name: z.string().min(1).max(160),
  address: z.string().max(240).nullable().optional(),
  kind: z.string().min(1).max(80),
  sourceUrl: z.string().url().max(1000),
  sourceLabel: z.string().min(1).max(160),
  factualNote: z.string().min(1).max(600),
  mapsUrl: z.string().url().max(1500).nullable().optional(),
});

export const aiPlaceResearchResponseSchema = z.object({
  places: z
    .array(
      aiPlanPlaceSchema.extend({
        bestFor: z.array(z.string().min(1).max(100)).min(1).max(5),
        photoSearchTerm: z.string().max(160).nullable().optional(),
      })
    )
    .min(3)
    .max(12),
});
export type AiPlaceResearchResponse = z.infer<typeof aiPlaceResearchResponseSchema>;

export const aiBeatSchema = z.object({
  title: z.string().min(1).max(120),
  description: z.string().min(1).max(400),
  category: z.string().min(1).max(60),
  indoor: z.boolean(),
  startTime: z.string().max(20).nullable().optional(),
  durationMinutes: z.number().int().min(5).max(1440).nullable().optional(),
  travelMode: z.enum(["walking", "driving", "transit", "ferry"]).nullable().optional(),
  distanceFromPreviousKm: z.number().min(0).max(20000).nullable().optional(),
  travelMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  place: aiPlanPlaceSchema.nullable().optional(),
  directionsUrl: z.string().url().max(2000).nullable().optional(),
});

const aiFallbackSchema = z.object({
  title: z.string().min(1).max(140),
  description: z.string().min(1).max(300),
  place: aiBeatSchema.shape.place,
});

const aiPlanImageSchema = z.object({
  url: z.string().url().max(1500),
  sourceUrl: z.string().url().max(1500),
  attribution: z.string().min(1).max(240),
  caption: z.string().min(1).max(240),
});

const aiPreparationSchema = z.object({
  wear: z.array(z.string().min(1).max(200)).max(8),
  bring: z.array(z.string().min(1).max(200)).max(8),
  pet: z.array(z.string().min(1).max(200)).max(8),
  weatherRule: z.string().min(1).max(400),
});

export const aiCitationSchema = z.object({
  factId: z.string().min(1).max(120),
  quote: z.string().min(1).max(300),
  source: z.string().min(1).max(120),
});

export const aiConstraintComplianceSchema = z.object({
  constraintId: z.string().min(1).max(120),
  satisfied: z.boolean(),
});

export const aiCandidateSchema = z.object({
  title: z.string().min(1).max(120),
  rationale: z.string().min(1).max(600),
  category: z.string().min(1).max(60),
  indoor: z.boolean(),
  beats: z.array(aiBeatSchema).min(1).max(10),
  walkingDistanceKm: z.number().min(0).max(200).nullable().optional(),
  walkingMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  estimatedCost: z.string().max(120).nullable().optional(),
  checkBeforeYouGo: z.array(z.string().min(1).max(240)).max(8).default([]),
  fallback: aiFallbackSchema.nullable().optional(),
  photoSearchTerm: z.string().max(160).nullable().optional(),
  heroImage: aiPlanImageSchema.nullable().optional(),
  routeMapsUrl: z.string().url().max(2000).nullable().optional(),
  preparation: aiPreparationSchema.nullable().optional(),
  destinationAnchor: z.string().max(200).nullable().optional(),
  resolverVenueIds: z.array(z.string().max(200)).default([]),
  citations: z.array(aiCitationSchema).default([]),
  constraintCompliance: z.array(aiConstraintComplianceSchema).default([]),
  travelEstimateKm: z.number().min(0).max(20000).nullable().optional(),
});
export type AiCandidate = z.infer<typeof aiCandidateSchema>;

export const aiGenerateResponseSchema = z.object({
  candidates: z.array(aiCandidateSchema).min(1).max(8),
});
export type AiGenerateResponse = z.infer<typeof aiGenerateResponseSchema>;

/* ---------------------------------------------------------------------- */
/* DeepSeek contract: Chat                                                 */
/* ---------------------------------------------------------------------- */

export const aiExtractionSchema = z.object({
  participantName: z.string().max(120).nullable().optional(),
  kind: z.enum(["constraint", "taste"]),
  text: z.string().min(1).max(300),
  quote: z.string().max(400).nullable().optional(),
  quoteStart: z.number().int().min(0).nullable().optional(),
  quoteEnd: z.number().int().min(0).nullable().optional(),
  polarity: z.enum(["love", "avoid"]).nullable().optional(),
  confidence: z.number().min(0).max(1),
});
export type AiExtraction = z.infer<typeof aiExtractionSchema>;

export const aiSpecUpdateSchema = z.object({
  scale: z.enum(SCALES).nullable().optional(),
  moodContext: z.string().max(280).nullable().optional(),
});

export const APP_ACTION_TYPES = [
  "set_travel",
  "set_home_base",
  "add_constraint",
  "remove_constraint",
  "add_taste",
  "remove_taste",
  "add_person",
  "set_relationship",
  "remove_person",
  "add_time_off",
  "update_time_off",
  "remove_time_off",
  "confirm_hunch",
  "dismiss_hunch",
  "remove_hunch",
  "new_plan",
] as const;

/** One flat shape for every settings change Buddy may request; the server validates per type before applying. */
export const aiAppActionSchema = z.object({
  type: z.enum(APP_ACTION_TYPES),
  id: z.string().max(64).nullish(),
  personName: z.string().max(120).nullish(),
  text: z.string().max(500).nullish(),
  polarity: z.enum(["love", "avoid"]).nullish(),
  name: z.string().max(120).nullish(),
  kind: z.enum(["person", "pet"]).nullish(),
  relationship: z.string().max(120).nullish(),
  label: z.string().max(80).nullish(),
  startDate: z.string().max(10).nullish(),
  endDate: z.string().max(10).nullish(),
  dayKm: z.number().nullish(),
  weekendKm: z.number().nullish(),
  city: z.string().max(120).nullish(),
  scope: z.enum(["tonight", "day", "weekend"]).nullish(),
});
export type AiAppAction = z.infer<typeof aiAppActionSchema>;

export const aiChatResponseSchema = z.object({
  searchQuery: z.string().nullable().optional(),
  reply: z.string().min(1).max(1200),
  specUpdate: aiSpecUpdateSchema.nullable().optional(),
  extractions: z.array(aiExtractionSchema).max(10).default([]),
  actions: z.array(aiAppActionSchema).max(8).default([]),
});
export type AiChatResponse = z.infer<typeof aiChatResponseSchema>;

/* ---------------------------------------------------------------------- */
/* DeepSeek contract: Feedback                                             */
/* ---------------------------------------------------------------------- */

export const aiFeedbackEvidenceSchema = z.object({
  participantName: z.string().max(120).nullable().optional(),
  text: z.string().min(1).max(300),
  polarity: z.enum(["love", "avoid"]),
  confidence: z.number().min(0).max(1),
});
export type AiFeedbackEvidence = z.infer<typeof aiFeedbackEvidenceSchema>;

export const aiFeedbackResponseSchema = z.object({
  evidence: z.array(aiFeedbackEvidenceSchema).max(5).default([]),
});
export type AiFeedbackResponse = z.infer<typeof aiFeedbackResponseSchema>;

export const aiEventFeatureResponseSchema = z.object({
  summary: z.string().min(1).max(300),
  features: z.array(z.string().min(1).max(160)).min(2).max(6),
});
export type AiEventFeatureResponse = z.infer<typeof aiEventFeatureResponseSchema>;

export const aiPlanActionResponseSchema = z.object({
  action: z.enum(["edit", "react", "lock", "share", "show_another", "invite_friend", "explain", "app"]),
  reaction: reactionSchema.nullable().optional(),
  editMode: z.enum(["restaurant", "meal_time", "budget", "walking", "general"]).nullable().optional(),
  instruction: z.string().min(1).max(500),
  reply: z.string().min(1).max(700),
});
export type AiPlanActionResponse = z.infer<typeof aiPlanActionResponseSchema>;

/* ---------------------------------------------------------------------- */
/* Time off (Increment 2)                                                  */
/* ---------------------------------------------------------------------- */

/** A real calendar date written YYYY-MM-DD. */
export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-24")
  .refine((value) => {
    const [y, m, d] = value.split("-").map(Number);
    const utc = new Date(Date.UTC(y, m - 1, d));
    return y >= 2020 && y <= 2100 && utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d;
  }, "Not a real date");

export const timeOffCreateSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    startDate: isoDateSchema,
    endDate: isoDateSchema,
  })
  .refine((v) => v.endDate >= v.startDate, { message: "The end date can't be before the start date", path: ["endDate"] });

export const timeOffUpdateSchema = z
  .object({
    label: z.string().trim().min(1).max(80).optional(),
    startDate: isoDateSchema.optional(),
    endDate: isoDateSchema.optional(),
  })
  .refine((v) => !(v.startDate && v.endDate) || v.endDate >= v.startDate, {
    message: "The end date can't be before the start date",
    path: ["endDate"],
  });

/** Body of snooze: the device-local date (so a controlled browser clock works); defaults to the server date. */
export const timeOffSnoozeSchema = z.object({ localDate: isoDateSchema.optional() }).strict().default({});
