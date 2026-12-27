import { appLanguage } from "../lib/appLanguage";
import { requestNewPlan } from "../lib/newPlan";
import WebActionProposal, { type WebAction } from "../components/WebActionProposal";
import { postChat } from "../api/chatStream";
import ChatSources from "../components/ChatSources";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, ApiError } from "../api/client";
import type { ChatMessage, ChatSession } from "../api/types";
import { Send } from "lucide-react";
import { SkeletonList } from "../components/Skeleton";
import RelationshipProposalChips, { type RelationshipProposal } from "../components/RelationshipProposalChips";
import TimeOffProposalChips from "../components/TimeOffProposalChips";
import AppliedChanges, { announceAppChange, type AppliedChange } from "../components/AppliedChanges";
import { useAuth } from "../state/AuthContext";
import type { PublicUser } from "../api/types";
import type { TimeOffProposal } from "@shared/momentTypes";

interface MemoryUpdate {
  kind: "constraint" | "taste" | "hunch";
  text: string;
  verified: boolean;
}

export default function ChatPage() {
  const [session, setSession] = useState<ChatSession | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [searching, setSearching] = useState(false);
  const [webAction, setWebAction] = useState<{ id: string; value: WebAction } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdates, setLastUpdates] = useState<MemoryUpdate[]>([]);
  const [specUpdate, setSpecUpdate] = useState<{ scale: string | null; moodContext: string | null } | null>(null);
  const [loading, setLoading] = useState(true);
  const [proposal, setProposal] = useState<{ id: string; value: RelationshipProposal } | null>(null);
  const [timeOffProposal, setTimeOffProposal] = useState<{ id: string; value: TimeOffProposal } | null>(null);
  const [applied, setApplied] = useState<{ id: string; changes: AppliedChange[] } | null>(null);
  const auth = useAuth();
  const bottomRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    api
      .get<{ session: ChatSession; messages: ChatMessage[] }>("/chat/session")
      .then((d) => {
        setSession(d.session);
        setMessages(d.messages);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Couldn't load the chat."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function send() {
    if (!session || !input.trim() || sending) return;
    setError(null);
    setWebAction(null);
    setSending(true);
    setProposal(null);
    setTimeOffProposal(null);
    const content = input.trim();
    setInput("");
    setMessages((prev) => [
      ...prev,
      { id: `temp-${Date.now()}`, sessionId: session.id, role: "user", content, createdAt: new Date().toISOString() },
    ]);
    try {
      const data = await postChat<{
        userMessage: ChatMessage;
        assistantMessage: ChatMessage;
        memoryUpdates: MemoryUpdate[];
        specUpdate: { scale: string | null; moodContext: string | null } | null;
        session: ChatSession;
        actionProposal?: WebAction | null; relationshipProposal?: RelationshipProposal | null;
        timeOffProposal?: TimeOffProposal | null;
        applied?: AppliedChange[];
        user?: PublicUser | null;
      }>(`/chat/session/${session.id}/messages`, { content }, () => setSearching(true));
      setMessages((prev) => [...prev.slice(0, -1), data.userMessage, data.assistantMessage]);
      setLastUpdates(data.memoryUpdates);
      setSpecUpdate(data.specUpdate);
      setSession(data.session);
      setWebAction(data.actionProposal ? { id: data.assistantMessage.id, value: data.actionProposal } : null);
      setProposal(data.relationshipProposal ? { id: data.assistantMessage.id, value: data.relationshipProposal } : null);
      setTimeOffProposal(data.timeOffProposal ? { id: data.assistantMessage.id, value: data.timeOffProposal } : null);
      setApplied(data.applied?.length ? { id: data.assistantMessage.id, changes: data.applied } : null);
      if (data.applied?.length) announceAppChange(data.user, auth.setUser);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Message didn't send. Please try again.");
    } finally {
      setSending(false); setSearching(false);
    }
  }

  async function startNewSession() {
    if (session) await api.post("/chat/session/end");
    const d = await api.get<{ session: ChatSession; messages: ChatMessage[] }>("/chat/session");
    setSession(d.session);
    setMessages(d.messages);
    setLastUpdates([]);
    setSpecUpdate(null);
  }

  return (
    <div className="stack chat-page">
      <div>
        <div className="eyebrow">Chat</div>
        <h1>Talk it through</h1>
        <p>Mention a household constraint or a taste directly and PlanBuddy will remember it, with the exact quote to prove it. You can also ask Buddy to look up current information on the web.</p>
      </div>

      {session?.status === "ended" && (
        <div className="hint-banner">
          This chat session ended.{" "}
          <button className="btn btn-ghost btn-sm" onClick={startNewSession}>
            Start a new one
          </button>
        </div>
      )}

      {error && <div className="error-banner">{error}</div>}

      {loading ? (
        <SkeletonList rows={1} lines={4} label="Loading chat" />
      ) : (
        <div className="card chat-card">
          <div className="stack chat-messages">
            {messages.length === 0 && (
              <div className="empty-state">
                Try: "We're allergic to peanuts" or "We love hiking" — PlanBuddy will protect or personalize immediately.
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`chat-bubble ${m.role === "user" ? "chat-bubble--user" : "chat-bubble--assistant"}`}>
                {m.content}
                {m.role === "assistant" && <ChatSources sources={m.sources} />}
              </div>
            ))}
            {searching && <div className="chat-bubble chat-bubble--assistant" role="status">{appLanguage() === "pt" ? "A pesquisar na web…" : "Searching the web…"}</div>}
            {webAction && <WebActionProposal key={webAction.id} proposal={webAction.value} onPlanRequest={(scope) => requestNewPlan(scope, false, navigate)} />}
      {proposal && <RelationshipProposalChips key={proposal.id} proposal={proposal.value} />}
            {timeOffProposal && <TimeOffProposalChips key={timeOffProposal.id} proposal={timeOffProposal.value} />}
            {applied && <AppliedChanges key={applied.id} changes={applied.changes} />}
            <div ref={bottomRef} />
          </div>

          {lastUpdates.length > 0 && (
            <div className="hint-banner mt-3">
              {lastUpdates.map((u, i) => (
                <div key={i}>
                  {u.verified
                    ? `Added to Memory as a${u.kind === "constraint" ? " constraint" : " taste"}: "${u.text}"`
                    : `Couldn't verify that quote — saved as a soft hunch instead: "${u.text}"`}
                </div>
              ))}
            </div>
          )}

          {specUpdate?.moodContext && (
            <button className="btn btn-secondary btn-sm mt-2 self-start" onClick={() => navigate("/plan")}>
              Use this in Plan
            </button>
          )}

          <div className="row-gap mt-3">
            <input
              className="input grow"
              aria-label="Message"
              value={input}
              disabled={session?.status === "ended"}
              placeholder="Say something…"
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button className="btn btn-primary" onClick={send} disabled={sending || session?.status === "ended"}>
              <Send size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
