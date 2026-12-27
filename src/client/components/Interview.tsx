import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Sparkles, ThumbsDown, ThumbsUp, Minus } from "lucide-react";
import { api, ApiError } from "../api/client";
import { interviewLang, tr } from "../lib/interviewText";
import "../styles/interview.css";

export interface InterviewQuestion {
  id: string;
  prompt: string;
  kind: "single" | "compare" | "multi";
  multi: boolean;
  maxSelect?: number;
  anyLabel: string;
  options: Array<{ id: string; label: string }>;
}
interface Knowledge {
  percent: number;
  next: string[];
  done: boolean;
}
interface Round {
  id: string;
  number: number;
  topic: string | null;
  source: string;
  questions: InterviewQuestion[];
}
type RoundResult = { done: false; round: Round; knowledge: Knowledge } | { done: true; round: null; knowledge: Knowledge };
interface Answered {
  guesses: Array<{ id: string; text: string }>;
  knowledge: Knowledge;
  resolved: string[];
}
type GuessTap = "yes" | "no" | "sometimes";

const ANY = "_any";

export interface InterviewProps {
  mode: "onboarding" | "memory";
  topic?: string;
  redo?: boolean;
  /** Top-left Back: previous onboarding step, or out of the interview. */
  onBack: () => void;
  /** Onboarding only: "Skip" in the top bar and "I'm done". */
  onSkip?: () => void;
  /** Onboarding only: round 1's primary button, straight into plan generation. */
  onFirstPlan?: () => void;
  /** Called whenever Memory changed, so lists can refresh. */
  onChanged?: () => void;
}

export default function Interview({ mode, topic, redo, onBack, onSkip, onFirstPlan, onChanged }: InterviewProps) {
  const lang = interviewLang();
  const [phase, setPhase] = useState<"loading" | "round" | "saving" | "guesses" | "empty" | "error">("loading");
  const [round, setRound] = useState<Round | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [answered, setAnswered] = useState<Answered | null>(null);
  const [taps, setTaps] = useState<Record<string, GuessTap>>({});
  const [knowledge, setKnowledge] = useState<Knowledge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const prefetch = useRef<Promise<RoundResult> | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);

  const fetchRound = useCallback(() => api.post<RoundResult>("/interview/rounds", { lang, ...(topic ? { topic } : {}), ...(redo ? { redo: true } : {}) }), [lang, topic, redo]);

  const open = useCallback(
    async (promise: Promise<RoundResult>) => {
      setError(null);
      try {
        const res = await promise;
        setKnowledge(res.knowledge);
        if (res.done) {
          setRound(null);
          setPhase("empty");
        } else {
          setRound(res.round);
          setPicked({});
          setAnswered(null);
          setTaps({});
          setPhase("round");
        }
      } catch (err) {
        setError(err instanceof ApiError ? err.message : tr("error", lang));
        setPhase("error");
      }
    },
    [lang]
  );

  useEffect(() => {
    setPhase("loading");
    void open(fetchRound());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    heading.current?.focus({ preventScroll: false });
  }, [phase, round?.id]);

  function toggle(q: InterviewQuestion, optionId: string) {
    setPicked((prev) => {
      const cur = prev[q.id] ?? [];
      if (optionId === ANY) return { ...prev, [q.id]: cur.includes(ANY) ? [] : [ANY] };
      const without = cur.filter((x) => x !== ANY);
      if (without.includes(optionId)) return { ...prev, [q.id]: without.filter((x) => x !== optionId) };
      if (!q.multi) return { ...prev, [q.id]: [optionId] };
      if (q.maxSelect && without.length >= q.maxSelect) return { ...prev, [q.id]: [...without.slice(1), optionId] };
      return { ...prev, [q.id]: [...without, optionId] };
    });
  }

  async function save() {
    if (!round || busy) return;
    setBusy(true);
    setPhase("saving");
    setError(null);
    try {
      const body = { answers: round.questions.map((q) => ({ questionId: q.id, optionIds: picked[q.id] ?? [] })).filter((a) => a.optionIds.length > 0) };
      const out = await api.post<Answered>(`/interview/rounds/${round.id}/answers`, body);
      setAnswered(out);
      setKnowledge(out.knowledge);
      setNotice(out.resolved.length ? tr("replaced", lang, { list: out.resolved.slice(0, 2).join(", ") }) : null);
      onChanged?.();
      setPhase("guesses");
      // Prefetch the next round while the person reads the guesses (the bank is instant, the AI wording takes seconds).
      if (!out.knowledge.done) prefetch.current = fetchRound();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setNotice(tr("stale", lang));
        setPhase("loading");
        await open(fetchRound());
      } else {
        setError(err instanceof ApiError ? err.message : tr("error", lang));
        setPhase("round");
      }
    } finally {
      setBusy(false);
    }
  }

  async function sendTaps(): Promise<boolean> {
    if (!round || !answered) return true;
    try {
      const guesses = Object.entries(taps).map(([id, answer]) => ({ id, answer }));
      const out = await api.post<{ knowledge: Knowledge }>(`/interview/rounds/${round.id}/guesses`, { guesses });
      setKnowledge(out.knowledge);
      if (guesses.length) onChanged?.();
      return true;
    } catch (err) {
      setError(err instanceof ApiError ? err.message : tr("error", lang));
      return false;
    }
  }

  async function nextRound() {
    if (busy) return;
    setBusy(true);
    if (!(await sendTaps())) {
      setBusy(false);
      return;
    }
    setPreparing(true);
    const pending = prefetch.current ?? fetchRound();
    prefetch.current = null;
    await open(pending);
    setPreparing(false);
    setBusy(false);
  }

  async function finish(then: () => void) {
    if (busy) return;
    setBusy(true);
    await sendTaps();
    prefetch.current = null;
    setBusy(false);
    then();
  }

  const firstRoundOnboarding = mode === "onboarding" && (round?.number ?? 1) === 1;
  const answeredCount = round ? round.questions.filter((q) => (picked[q.id] ?? []).length > 0).length : 0;
  const percent = knowledge?.percent ?? 0;

  function renderKnowledge() {
    return (
      <div className="iv-know">
        <div className="iv-know__row">
          <span>{tr("knows", lang)}</span>
          <strong>{percent}%</strong>
        </div>
        <div className="iv-bar" role="progressbar" aria-label={tr("knows", lang)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
          <div className="iv-bar__fill" style={{ width: `${percent}%` }} />
        </div>
        {knowledge && !knowledge.done && knowledge.next.length > 0 && <p className="iv-know__next">{tr("nextClears", lang, { list: knowledge.next.join(", ") })}</p>}
      </div>
    );
  }

  const topBar = (
    <div className="iv-top">
      <button type="button" className="iv-link" onClick={onBack} disabled={busy}>
        <ArrowLeft size={18} aria-hidden="true" /> {tr("back", lang)}
      </button>
      {mode === "onboarding" && onSkip && (
        <button type="button" className="iv-link" onClick={onSkip} disabled={busy}>
          {tr("skip", lang)}
        </button>
      )}
    </div>
  );

  if (phase === "loading" || phase === "saving" || preparing) {
    return (
      <div className="iv-card" aria-busy="true">
        {topBar}
        <h1 className="iv-title" tabIndex={-1} ref={heading}>
          {phase === "saving" ? tr("saving", lang) : preparing ? tr("preparing", lang) : tr("loading", lang)}
        </h1>
        <div className="iv-skeleton" aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="iv-skeleton__q" />
          ))}
        </div>
      </div>
    );
  }

  if (phase === "error") {
    return (
      <div className="iv-card">
        {topBar}
        <div className="error-banner" role="alert">
          {error ?? tr("error", lang)}
        </div>
        <button type="button" className="iv-btn iv-btn--primary" onClick={() => { setPhase("loading"); void open(fetchRound()); }}>
          {tr("retry", lang)}
        </button>
      </div>
    );
  }

  if (phase === "empty") {
    return (
      <div className="iv-card">
        {topBar}
        <h1 className="iv-title" tabIndex={-1} ref={heading}>
          <Sparkles size={20} aria-hidden="true" /> {topic ? tr("topicDone", lang) : tr("nothingLeft", lang)}
        </h1>
        {renderKnowledge()}
        <div className="iv-actions">
          {mode === "onboarding" && onFirstPlan ? (
            <button type="button" className="iv-btn iv-btn--primary" onClick={onFirstPlan}>
              {tr("firstPlan", lang)}
            </button>
          ) : (
            <button type="button" className="iv-btn iv-btn--primary" onClick={onBack}>
              {tr("backToMemory", lang)}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (phase === "guesses" && answered) {
    const more = knowledge && !knowledge.done;
    return (
      <div className="iv-card">
        {topBar}
        <h1 className="iv-title" tabIndex={-1} ref={heading}>
          {tr("guessTitle", lang)}
        </h1>
        {notice && <p className="iv-notice" role="status">{notice}</p>}
        {answered.guesses.length > 0 ? <p className="iv-intro">{tr("guessIntro", lang)}</p> : <p className="iv-intro">{tr("noGuesses", lang)}</p>}
        {error && <div className="error-banner" role="alert">{error}</div>}
        <ul className="iv-guesses">
          {answered.guesses.map((g) => {
            const tap = taps[g.id];
            return (
              <li key={g.id} className="iv-guess">
                <p className="iv-guess__text" id={`guess-${g.id}`}>{g.text}</p>
                <div className="iv-guess__btns" role="group" aria-labelledby={`guess-${g.id}`}>
                  {(["yes", "sometimes", "no"] as const).map((a) => (
                    <button
                      key={a}
                      type="button"
                      className={`iv-chip iv-chip--${a}${tap === a ? " iv-chip--on" : ""}`}
                      aria-pressed={tap === a}
                      onClick={() => setTaps((prev) => (prev[g.id] === a ? Object.fromEntries(Object.entries(prev).filter(([k]) => k !== g.id)) : { ...prev, [g.id]: a }))}
                    >
                      {a === "yes" ? <ThumbsUp size={16} aria-hidden="true" /> : a === "no" ? <ThumbsDown size={16} aria-hidden="true" /> : <Minus size={16} aria-hidden="true" />} {tr(a, lang)}
                    </button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
        {renderKnowledge()}
        {!more && <p className="iv-intro">{tr("nothingLeft", lang)}</p>}
        <div className="iv-actions">
          {firstRoundOnboarding && onFirstPlan ? (
            <>
              <button type="button" className="iv-btn iv-btn--primary" disabled={busy} onClick={() => void finish(onFirstPlan)}>
                {tr("firstPlan", lang)}
              </button>
              {more && (
                <button type="button" className="iv-btn iv-btn--secondary" disabled={busy} onClick={() => void nextRound()}>
                  {tr("more", lang)}
                </button>
              )}
            </>
          ) : (
            <>
              {more && (
                <button type="button" className="iv-btn iv-btn--primary" disabled={busy} onClick={() => void nextRound()}>
                  {tr("more", lang)}
                </button>
              )}
              {mode === "onboarding" && onFirstPlan ? (
                <button type="button" className={`iv-btn ${more ? "iv-btn--secondary" : "iv-btn--primary"}`} disabled={busy} onClick={() => void finish(onFirstPlan)}>
                  {tr("firstPlan", lang)}
                </button>
              ) : (
                <button type="button" className={`iv-btn ${more ? "iv-btn--secondary" : "iv-btn--primary"}`} disabled={busy} onClick={() => void finish(onBack)}>
                  {more ? tr("doneBtn", lang) : tr("backToMemory", lang)}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    );
  }

  if (!round) return null;

  return (
    <div className={`iv-card iv-card--round iv-card--${mode}`}>
      {topBar}
      <div className="iv-head">
        <div className="iv-eyebrow">{tr("round", lang, { n: round.number })}</div>
        <h1 className="iv-title" tabIndex={-1} ref={heading}>{tr("title", lang)}</h1>
        <p className="iv-intro">{tr("intro", lang)}</p>
      </div>
      {notice && <p className="iv-notice" role="status">{notice}</p>}
      {error && <div className="error-banner" role="alert">{error}</div>}
      <div className="iv-questions">
        {round.questions.map((q, qi) => {
          const sel = picked[q.id] ?? [];
          const long = q.kind === "compare" || q.options.some((o) => o.label.length > 24);
          return (
            <fieldset key={q.id} className="iv-q">
              <legend className="iv-q__prompt">
                <span className="iv-q__n" aria-hidden="true">{qi + 1}</span> {q.prompt}
              </legend>
              {q.multi && <p className="iv-q__hint">{q.maxSelect ? tr("pickUpTo", lang, { n: q.maxSelect }) : tr("selectAll", lang)}</p>}
              <div className={`iv-chips${long ? " iv-chips--list" : ""}`}>
                {q.options.map((o) => {
                  const on = sel.includes(o.id);
                  return (
                    <button key={o.id} type="button" className={`iv-chip${on ? " iv-chip--on" : ""}`} aria-pressed={on} onClick={() => toggle(q, o.id)}>
                      {on && <Check size={16} aria-hidden="true" />}
                      <span>{o.label}</span>
                    </button>
                  );
                })}
                <button type="button" className={`iv-chip iv-chip--any${sel.includes(ANY) ? " iv-chip--on" : ""}`} aria-pressed={sel.includes(ANY)} onClick={() => toggle(q, ANY)}>
                  {sel.includes(ANY) && <Check size={16} aria-hidden="true" />}
                  <span>{q.anyLabel}</span>
                </button>
              </div>
            </fieldset>
          );
        })}
      </div>
      <div className={`iv-bar-sticky iv-bar-sticky--${mode}`}>
        <span className="iv-count" aria-live="polite">{tr("answered", lang, { n: answeredCount, total: round.questions.length })}</span>
        <button type="button" className="iv-btn iv-btn--primary" onClick={() => void save()} disabled={busy}>
          {tr("continue", lang)}
        </button>
      </div>
    </div>
  );
}
