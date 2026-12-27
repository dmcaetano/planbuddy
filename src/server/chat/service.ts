import { withAiUsage } from "../ai/usage.js";
// Pure business logic for the Buddy chat, split out of chat/routes.ts
// (2026-10, Cloudflare Worker port) for the same reason as
// moment/resolve.ts: that file did `import { Router } from "express"` and
// `export const chatRouter = Router()` at module scope, which crashes a
// Worker merely by being imported (live-verified for moment/routes.ts:
// "Uncaught TypeError: require_streams(...) is not a function" deep in
// body-parser/iconv-lite). Nothing here imports express.
import { getDb, withPooledDb } from "../db/client.js";
import { newId } from "../db/id.js";
import { aiAppActionSchema } from "../../shared/schemas.js";
import { fold, isExplicitSearch, sanitizeSearchQuery, searchWeb } from "./webSearch.js";
import { otherBuddiesBlock } from "../omni/hub.js";
import { HttpError } from "../http.js";
import { MAX_MESSAGES_PER_SESSION, addMessage, endSession, getOrCreateOpenSession, getSession, listMessages } from "./repo.js";
import type { ChatMessage, ChatSession } from "../../shared/types.js";
import { chatRespond, currentAiMode, type AiMode } from "../ai/index.js";
import { verifyQuote } from "../memory/quoteVerify.js";
import { createConstraint } from "../memory/constraints.repo.js";
import { createTaste } from "../memory/tastes.repo.js";
import { recordHunchEvidence } from "../memory/hunches.repo.js";
import { createParticipant, findParticipantByName, getParticipant, listParticipants, updateParticipant } from "../participants/repo.js";
import { nameKey, parseRelationshipIntent } from "./relationshipIntent.js";
import { parseTimeOffIntent } from "./timeOffIntent.js";
import { formatRange } from "../timeoff/nudge.js";
import type { TimeOffProposal } from "../../shared/momentTypes.js";
import { recentTurns, standaloneQuery } from "./continuity.js";
import { applyAppActions, buildAppSnapshot, composeAssistantReply } from "./appAssistant.js";

export type { TimeOffProposal };

export interface RelationshipProposal {
  /** "set" updates an existing local person; "add" creates a new one. */
  action: "set" | "add";
  participantId: string | null;
  name: string;
  relationship: string;
  previousRelationship: string | null;
}

export async function getChatSession(userId: string): Promise<{ session: ChatSession; messages: ChatMessage[] }> {
  const session = await getOrCreateOpenSession(userId);
  const messages = await listMessages(session.id);
  return { session, messages };
}

export async function endChatSession(userId: string): Promise<ChatSession | null> {
  const session = await getOrCreateOpenSession(userId);
  return endSession(userId, session.id);
}

async function findLocalByName(userId: string, name: string) {
  const key = nameKey(name);
  const all = await listParticipants(userId);
  return all.find((p) => !p.isOwner && !p.isFriendAccount && nameKey(p.name) === key) ?? null;
}

async function proposeRelationship(
  userId: string,
  message: string
): Promise<{ reply: string; proposal: RelationshipProposal | null } | null> {
  const intent = parseRelationshipIntent(message);
  if (!intent) return null;
  const person = await findLocalByName(userId, intent.name);

  // A free (non-vocabulary) word is only trusted for someone already in the household.
  if (!person && !intent.known) return null;

  if (person) {
    if ((person.relationship ?? "").toLowerCase() === intent.relationship) {
      return { reply: `${person.name} is already saved as your ${intent.relationship}.`, proposal: null };
    }
    return {
      reply: `Got it: ${person.name} is your ${intent.relationship}. Tap to save it, or ignore this and nothing changes.`,
      proposal: {
        action: "set",
        participantId: person.id,
        name: person.name,
        relationship: intent.relationship,
        previousRelationship: person.relationship,
      },
    };
  }
  return {
    reply: `I don't have anyone called ${intent.name} yet. Want me to add ${intent.name} as your ${intent.relationship}?`,
    proposal: {
      action: "add",
      participantId: null,
      name: intent.name,
      relationship: intent.relationship,
      previousRelationship: null,
    },
  };
}

export interface PostMessageResult {
  userMessage: ChatMessage;
  assistantMessage: ChatMessage;
  aiMode: AiMode;
  specUpdate: unknown;
  memoryUpdates: { kind: "constraint" | "taste" | "hunch"; text: string; verified: boolean }[];
  relationshipProposal: RelationshipProposal | null;
  timeOffProposal: TimeOffProposal | null;
  session: ChatSession;
  applied?: unknown;
  user?: unknown;
  planRequest?: unknown;
  actionProposal?: { id: string; actions: unknown[] } | null;
}

export async function postChatMessage(userId: string, sessionId: string, content: string, onSearching?: () => void): Promise<PostMessageResult> {
  return withAiUsage(userId, "chat", () => withPooledDb(() => postChatMessageInner(userId, sessionId, content, onSearching)));
}

async function postChatMessageInner(userId: string, sessionId: string, content: string, onSearching?: () => void): Promise<PostMessageResult> {
  const session = await getSession(userId, sessionId);
  if (!session) throw new HttpError(404, "Not found");
  if (session.status !== "open") {
    throw new HttpError(400, "This chat session has ended. Start a new one.");
  }

  // Earlier turns of this session, read from the DB BEFORE the new message is stored (P16: every call sees the conversation).
  const savedHistory = await listMessages(session.id);
  const history = recentTurns(savedHistory);
  const userMessage = await addMessage(session.id, "user", content);

  // "<Name> is my <relationship>": propose only; nothing is written until the confirm endpoint is called.
  const proposed = await proposeRelationship(userId, content);
  if (proposed) {
    const assistantMessage = await addMessage(session.id, "assistant", proposed.reply);
    let endedSession = session;
    if (session.messageCount + 2 >= MAX_MESSAGES_PER_SESSION) {
      endedSession = (await endSession(userId, session.id)) ?? session;
    }
    return {
      userMessage,
      assistantMessage,
      aiMode: currentAiMode(),
      specUpdate: null,
      memoryUpdates: [],
      relationshipProposal: proposed.proposal,
      timeOffProposal: null,
      session: endedSession,
    };
  }

  // "I'm off Dec 24 to 31": propose only; saved by the confirm endpoint on one tap.
  const today = new Date().toISOString().slice(0, 10);
  const timeOffProposal = parseTimeOffIntent(content, today);
  if (timeOffProposal) {
    const range = formatRange(timeOffProposal.startDate, timeOffProposal.endDate, today);
    const assistantMessage = await addMessage(
      session.id,
      "assistant",
      `Got it: ${timeOffProposal.label}, ${range}. Tap to save it to your Time off, or ignore this and nothing changes.`
    );
    let endedSession = session;
    if (session.messageCount + 2 >= MAX_MESSAGES_PER_SESSION) {
      endedSession = (await endSession(userId, session.id)) ?? session;
    }
    return {
      userMessage,
      assistantMessage,
      aiMode: currentAiMode(),
      specUpdate: null,
      memoryUpdates: [],
      relationshipProposal: null,
      timeOffProposal,
      session: endedSession,
    };
  }

  const snapshot = await buildAppSnapshot(userId);
  const context = {
    message: content, seed: userMessage.id, snapshot,
    otherBuddies: (await otherBuddiesBlock(userId, standaloneQuery(content, history))) || undefined,
    history,
  };
  const first = await chatRespond(context);
  const appQuestion = /\b(?:my|our|meu|minha|meus|minhas|nosso|nossa)\b.{0,80}\b(?:plan\w*|people|circle|settings|preferences|tastes|plano\w*|pessoas|prefer[eê]ncias|dados)\b/i.test(content);
  const explicit = !appQuestion && isExplicitSearch(content);
  const asked = appQuestion ? null : first.response.searchQuery?.trim() || null;
  // Private parts are removed from the model's rewrite; if nothing public is left there is no search.
  const query = asked ? sanitizeSearchQuery(asked, snapshot, content) : null;
  const blocked = !!asked && !query;
  const invalidQuery = false;
  const web = query ? await searchWeb(userId, query, onSearching) : null;
  const hasWeb = web?.status === "ok" && !!web.text && web.sources.length > 0;
  const { mode, response } = hasWeb ? await chatRespond({ ...context, webData: web.text }) : first;
  const webInfluenced = hasWeb || savedHistory.some((m) => m.webInfluenced);
  const automatic = !webInfluenced && !asked && !explicit;
  const appResult = await applyAppActions(userId, automatic ? response.actions : [], content);
  let actionProposal: PostMessageResult["actionProposal"] = null;
  // A web-influenced turn needs approval before any application data changes.
  if (!automatic && !blocked && !invalidQuery && response.actions.length) {
    const id = newId();
    const db = await getDb();
    await db.query(
      "INSERT INTO chat_action_proposals (id, user_id, actions, source_message_id) VALUES ($1, $2, $3, $4)",
      [id, userId, JSON.stringify(response.actions), userMessage.id]
    );
    actionProposal = { id, actions: response.actions };
  }
  const pt = /[ãõçáéíóú]|\b(?:procura|pesquisa|hoje|qual|onde|quanto|obrigad[oa])\b/i.test(content);
  const status = blocked || invalidQuery ? (pt ? "Não pesquisei: depois de retirar dados pessoais não sobrou nada público para pesquisar." : "I didn't search: after removing personal data nothing public was left to search.") : web?.status === "off" ? (pt ? "A pesquisa na internet está desativada." : "Web search is turned off.") : web?.status === "limit" ? (pt ? "Atingiste o limite diário de pesquisas." : "The daily web search limit has been reached.") : web?.status === "failed" ? (pt ? "Não consegui pesquisar na internet agora." : "I couldn't search the web right now.") : web?.status === "ok" && !hasWeb ? (pt ? "Não encontrei resultados com fontes." : "I found no results with sources.") : explicit && !asked ? (pt ? "Não foi possível formular uma pesquisa pública segura." : "I couldn't form a safe public search query.") : "";
  const safeReply = response.reply
    .replace(/\[([^\]]+)\]\(https?:\/\/[^)]+\)/gi, "$1")
    .replace(/<?(?:https?:\/\/|www\.)[^\s<>]+>?/gi, "");
  const assistantMessage = await addMessage(session.id, "assistant",
    [automatic ? composeAssistantReply(safeReply, response.actions.length, appResult) : safeReply, status, actionProposal ? (pt ? "Confirma a alteração proposta para a guardar." : "Confirm the proposed change to save it.") : ""].filter(Boolean).join(" "),
    { sources: hasWeb ? web.sources : [], webInfluenced });

  const memoryUpdates: PostMessageResult["memoryUpdates"] = [];

  for (const extraction of response.extractions) {
    const quoteValid = verifyQuote(content, extraction.quote, extraction.quoteStart, extraction.quoteEnd);
    // After a web answer (or a search request) a preference is saved only when its own words were typed by the user in this message.
    if (!automatic && !(quoteValid && typedByUser(content, extraction.text))) continue;
    const participant = extraction.participantName ? await findParticipantByName(userId, extraction.participantName) : null;

    if (extraction.kind === "constraint") {
      if (quoteValid) {
        await createConstraint(userId, {
          participantId: participant?.id ?? null,
          text: extraction.text,
          status: "active_unverified",
          source: "chat",
          sourceQuote: extraction.quote,
          sourceMessageId: userMessage.id,
        });
        memoryUpdates.push({ kind: "constraint", text: extraction.text, verified: true });
      } else {
        await recordHunchEvidence(userId, {
          participantId: participant?.id ?? null,
          text: extraction.text,
          polarity: "avoid",
          sessionId: session.id,
          note: "Demoted from an unverifiable constraint quote in chat",
        });
        memoryUpdates.push({ kind: "hunch", text: extraction.text, verified: false });
      }
    } else if (extraction.kind === "taste" && extraction.polarity) {
      if (quoteValid) {
        await createTaste(userId, {
          participantId: participant?.id ?? null,
          text: extraction.text,
          polarity: extraction.polarity,
          weight: Math.max(0.3, extraction.confidence),
          source: "stated",
        });
        memoryUpdates.push({ kind: "taste", text: extraction.text, verified: true });
      } else {
        await recordHunchEvidence(userId, {
          participantId: participant?.id ?? null,
          text: extraction.text,
          polarity: extraction.polarity,
          sessionId: session.id,
          note: "Demoted from an unverifiable taste quote in chat",
        });
        memoryUpdates.push({ kind: "hunch", text: extraction.text, verified: false });
      }
    }
  }

  let endedSession = session;
  if (session.messageCount + 2 >= MAX_MESSAGES_PER_SESSION) {
    endedSession = (await endSession(userId, session.id)) ?? session;
  }

  return {
    userMessage,
    assistantMessage,
    aiMode: mode,
    specUpdate: response.specUpdate ?? null,
    memoryUpdates,
    relationshipProposal: null,
    timeOffProposal: null,
    actionProposal,
    applied: appResult.applied,
    user: appResult.user,
    planRequest: appResult.planRequest,
    session: endedSession,
  };
}

export async function confirmRelationship(
  userId: string,
  body: { participantId?: string; name?: string; relationship: string }
): Promise<{ participant: unknown; created: boolean }> {
  const { participantId, name, relationship } = body;

  if (participantId) {
    const existing = await getParticipant(userId, participantId);
    if (!existing) throw new HttpError(404, "Not found");
    if (existing.isOwner) {
      throw new HttpError(400, "Your own entry has no relationship to set.");
    }
    const participant = await updateParticipant(userId, participantId, { relationship });
    if (!participant) throw new HttpError(404, "Not found");
    return { participant, created: false };
  }

  const match = await findLocalByName(userId, name!);
  if (match) {
    const participant = await updateParticipant(userId, match.id, { relationship });
    return { participant, created: false };
  }
  const participant = await createParticipant(userId, { name: name!, kind: "person", relationship });
  return { participant, created: true };
}

/** Claim a stored proposal once, scoped to its owner; never trust client-supplied actions. */
export async function confirmChatAction(userId: string, proposalId: string) {
  const db = await getDb();
  const { rows } = await db.query<{ actions: unknown; source_message: string }>(
    `UPDATE chat_action_proposals AS proposal
     SET claimed_at = now()
     FROM chat_messages AS message
     WHERE proposal.id = $1 AND proposal.user_id = $2 AND proposal.claimed_at IS NULL
       AND message.id = proposal.source_message_id
     RETURNING proposal.actions, message.content AS source_message`,
    [proposalId, userId]
  );
  if (!rows[0]) throw new HttpError(404, "Proposal not found or already used");
  const actions = aiAppActionSchema.array().max(8).parse(rows[0].actions);
  // Everything confirmed from a web-influenced turn is stored with a web origin and only as a short plain label.
  return applyAppActions(userId, actions, rows[0].source_message, "web");
}

/** True when every word of `text` appears, accent-folded, in the message the user typed. */
export function typedByUser(message: string, text: string): boolean {
  const words = (v: string) => fold(v).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const typed = new Set(words(message));
  const needed = words(text);
  return needed.length > 0 && needed.every((w) => typed.has(w));
}
