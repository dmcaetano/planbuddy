import { useEffect, useState } from "react";
import { ChevronRight, Sparkles } from "lucide-react";
import { api } from "../api/client";
import { interviewLang, tr } from "../lib/interviewText";
import "../styles/interview.css";

interface State {
  enabled: boolean;
  knowledge?: { percent: number; next: string[]; done: boolean };
  topics?: Array<{ id: string; label: string; known: number; lastDoneAt: string | null; remaining: number }>;
}

export interface InterviewsSectionProps {
  /** Changes whenever Memory was edited, so the percentages refresh. */
  version: number;
  onStart: (opts: { topic?: string; redo?: boolean }) => void;
}

/** Memory > Interviews: "Next 4 questions" (adaptive) plus topics with how well each is known and when last done. */
export default function InterviewsSection({ version, onStart }: InterviewsSectionProps) {
  const lang = interviewLang();
  const [state, setState] = useState<State | null>(null);

  useEffect(() => {
    let live = true;
    api
      .get<State>(`/interview/state?lang=${lang}`)
      .then((s) => live && setState(s))
      .catch(() => live && setState({ enabled: false }));
    return () => {
      live = false;
    };
  }, [lang, version]);

  if (!state?.enabled || !state.knowledge || !state.topics) return null;
  const percent = state.knowledge.percent;
  const date = (iso: string) => new Date(iso).toLocaleDateString(lang === "pt" ? "pt-PT" : "en-GB", { day: "numeric", month: "short" });

  return (
    <section className="card iv-section" aria-labelledby="iv-section-title">
      <div className="eyebrow">{tr("interviews", lang)}</div>
      <h2 id="iv-section-title" className="mb-0">{tr("knows", lang)} {percent}%</h2>
      <div className="iv-bar" role="progressbar" aria-label={tr("knows", lang)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <div className="iv-bar__fill" style={{ width: `${percent}%` }} />
      </div>
      <p className="iv-section__intro">{tr("interviewsIntro", lang)}</p>
      {!state.knowledge.done && state.knowledge.next.length > 0 && <p className="iv-section__intro">{tr("nextClears", lang, { list: state.knowledge.next.join(", ") })}</p>}
      {state.knowledge.done ? (
        <p className="iv-section__intro">{tr("nothingLeft", lang)}</p>
      ) : (
        <button type="button" className="iv-btn iv-btn--primary" onClick={() => onStart({})}>
          <Sparkles size={18} aria-hidden="true" style={{ marginRight: 8 }} /> {tr("nextFour", lang)}
        </button>
      )}
      <div className="eyebrow" style={{ marginTop: 8 }}>{tr("topics", lang)}</div>
      <div className="iv-topics">
        {state.topics.map((t) => (
          <button key={t.id} type="button" className="iv-topic" aria-label={`${t.remaining === 0 ? tr("redo", lang) : tr("start", lang)}: ${t.label}, ${t.known}% ${tr("known", lang)}, ${t.lastDoneAt ? tr("lastDone", lang, { date: date(t.lastDoneAt) }) : tr("never", lang)}`} onClick={() => onStart({ topic: t.id, redo: t.remaining === 0 })}>
            <span className="iv-topic__name">{t.label}</span>
            <span className="iv-topic__meta" aria-hidden="true">{t.known}%</span>
            <ChevronRight className="iv-topic__action" size={20} aria-hidden="true" />
          </button>
        ))}
      </div>
    </section>
  );
}
