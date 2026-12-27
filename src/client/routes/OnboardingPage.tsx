import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../state/AuthContext";
import { api, ApiError } from "../api/client";
import { MapPin, LocateFixed } from "lucide-react";
import Interview from "../components/Interview";
import { requestNewPlan } from "../lib/newPlan";
import { interviewLang, tr } from "../lib/interviewText";
import "../styles/interview.css";

interface GeocodeResult {
  label: string;
  lat: number;
  lng: number;
  country: string | null;
}

/**
 * Onboarding: home city first (one tap for the current location), then the adaptive interview's
 * first round and its guesses, then straight into the first plan. Who is along, with names, is optional
 * and lives in Memory. With the interview switched off: city -> plan.
 */
export default function OnboardingPage() {
  const { setUser } = useAuth();
  const navigate = useNavigate();
  const lang = interviewLang();
  const [step, setStep] = useState<0 | 1>(0);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GeocodeResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canLocate = typeof navigator !== "undefined" && "geolocation" in navigator;

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults([]);
      return;
    }
    const handle = setTimeout(async () => {
      setSearching(true);
      try {
        const data = await api.get<{ results: GeocodeResult[] }>(`/weather/geocode?q=${encodeURIComponent(query)}`);
        setResults(data.results);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    }, 350);
    return () => clearTimeout(handle);
  }, [query]);

  async function afterHomeBase() {
    let enabled = true;
    try {
      enabled = (await api.get<{ enabled: boolean }>(`/interview/state?lang=${lang}`)).enabled;
    } catch {
      enabled = false;
    }
    if (enabled) setStep(1);
    else navigate("/", { replace: true });
  }

  async function chooseHomeBase(r: { label: string; lat: number; lng: number }) {
    setError(null);
    try {
      const data = await api.put<{ user: Parameters<typeof setUser>[0] }>("/auth/home-base", { label: r.label, lat: r.lat, lng: r.lng });
      if (data.user) setUser(data.user);
      await afterHomeBase();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not save your home base.");
    }
  }

  function useLocation() {
    setError(null);
    setLocating(true);
    navigator.geolocation.getCurrentPosition(
      async (pos) => {
        try {
          const data = await api.get<{ result: GeocodeResult }>(`/weather/reverse?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}`);
          await chooseHomeBase(data.result);
        } catch {
          setError(tr("locationFail", lang));
        } finally {
          setLocating(false);
        }
      },
      () => {
        setError(tr("locationFail", lang));
        setLocating(false);
      },
      { timeout: 8000, maximumAge: 600000 }
    );
  }

  if (step === 1) {
    return (
      <div className="centered-page iv-page">
        <Interview
          mode="onboarding"
          onBack={() => setStep(0)}
          onSkip={() => navigate("/", { replace: true })}
          onFirstPlan={() => requestNewPlan("day", false, navigate)}
        />
      </div>
    );
  }

  return (
    <div className="centered-page">
      <div className="auth-card">
        <div className="eyebrow">{lang === "pt" ? "Passo 1 de 2" : "Step 1 of 2"}</div>
        <h1>{lang === "pt" ? "Onde moras?" : "Where are you based?"}</h1>
        <p>{lang === "pt" ? "Usamos isto para o tempo e as distâncias, e mais nada." : "We use this for weather and distance — nothing else."}</p>
        {error && <div className="error-banner" role="alert">{error}</div>}
        {canLocate && (
          <button type="button" className="iv-btn iv-btn--secondary iv-gps" style={{ width: "100%", marginTop: 0, marginBottom: 16 }} onClick={useLocation} disabled={locating}>
            <LocateFixed size={18} aria-hidden="true" style={{ marginRight: 8 }} /> {locating ? tr("locating", lang) : tr("location", lang)}
          </button>
        )}
        <div className="field">
          <label htmlFor="city">{lang === "pt" ? "Cidade" : "Home city"}</label>
          <input
            id="city"
            style={{ fontSize: "1rem", minHeight: 44 }}
            placeholder={lang === "pt" ? "Procura uma cidade…" : "Search a city…"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus={!canLocate}
          />
        </div>
        {searching && <p className="muted">{lang === "pt" ? "A procurar…" : "Searching…"}</p>}
        <div className="stack">
          {results.map((r) => (
            <button
              key={`${r.label}-${r.lat}`}
              type="button"
              className="btn btn-ghost btn-block justify-start"
              style={{ minHeight: 44, fontSize: "1rem" }}
              onClick={() => void chooseHomeBase(r)}
            >
              <MapPin size={16} aria-hidden="true" /> {r.label}
            </button>
          ))}
          {!searching && query.trim().length >= 2 && results.length === 0 && (
            <div className="empty-state">{lang === "pt" ? "Não encontrei nada: tenta um nome mais geral." : "No places found — try a broader name."}</div>
          )}
        </div>
      </div>
    </div>
  );
}
