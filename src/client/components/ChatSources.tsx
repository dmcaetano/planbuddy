import { appLanguage } from "../lib/appLanguage";
/** Sources are untrusted metadata, including when loaded from conversation history. */
export default function ChatSources({ sources }: { sources: unknown }) {
  if (!Array.isArray(sources)) return null;
  const safe = sources.flatMap((source: unknown) => {
    if (!source || typeof source !== "object") return [];
    const { title, url } = source as { title?: unknown; url?: unknown };
    if (typeof title !== "string" || !title.trim() || typeof url !== "string") return [];
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password) return [];
      return [{ title: title.trim().slice(0, 200), url: parsed.href }];
    } catch { return []; }
  }).slice(0, 4);
  if (!safe.length) return null;
  const pt = appLanguage() === "pt";
  return <div className="chat-sources"><span>{pt ? "Fontes" : "Sources"}</span><ul>{safe.map((source, i) => <li key={`${source.url}-${i}`}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a></li>)}</ul></div>;
}
