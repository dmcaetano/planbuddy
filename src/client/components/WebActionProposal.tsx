import { appLanguage } from "../lib/appLanguage";
import { useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../state/AuthContext";
import AppliedChanges, { announceAppChange, type AppliedChange } from "./AppliedChanges";
import type { PublicUser } from "../api/types";
import type { NewPlanScope } from "../lib/newPlan";

const actionLabels: Record<string, [string, string]> = {
  new_plan: ["Create a plan", "Criar um plano"], set_travel: ["Change travel distance", "Alterar distância de viagem"], set_home_base: ["Change home base", "Alterar local de partida"],
  add_constraint: ["Add constraint", "Adicionar restrição"], remove_constraint: ["Remove constraint", "Remover restrição"], add_taste: ["Add preference", "Adicionar preferência"], remove_taste: ["Remove preference", "Remover preferência"],
  add_person: ["Add person or pet", "Adicionar pessoa ou animal"], set_relationship: ["Change relationship", "Alterar relação"], remove_person: ["Remove person or pet", "Remover pessoa ou animal"],
  add_time_off: ["Add time off", "Adicionar férias"], update_time_off: ["Update time off", "Alterar férias"], remove_time_off: ["Remove time off", "Remover férias"],
  confirm_hunch: ["Confirm hunch", "Confirmar hipótese"], dismiss_hunch: ["Dismiss hunch", "Dispensar hipótese"], remove_hunch: ["Remove hunch", "Remover hipótese"],
};
const fieldLabels: Record<string, [string, string]> = {
  id: ["Record ID", "ID do registo"], personName: ["Person", "Pessoa"], text: ["Details", "Detalhes"], polarity: ["Preference", "Preferência"], name: ["Name", "Nome"], kind: ["Kind", "Tipo"], relationship: ["Relationship", "Relação"], label: ["Label", "Nome"], startDate: ["Start", "Início"], endDate: ["End", "Fim"], dayKm: ["Day distance (km)", "Distância diária (km)"], weekendKm: ["Weekend distance (km)", "Distância de fim de semana (km)"], city: ["City", "Cidade"], scope: ["Plan", "Plano"],
};
function describeAction(action: unknown, pt: boolean): string {
  if (!action || typeof action !== "object") return String(action);
  const fields = Object.entries(action);
  const type = fields.find(([key]) => key === "type")?.[1];
  const title = typeof type === "string" && actionLabels[type] ? actionLabels[type][pt ? 1 : 0] : (pt ? "Alteração proposta" : "Proposed change");
  const details = fields.filter(([key, value]) => key !== "type" && value != null && typeof value !== "object").map(([key, value]) => `${fieldLabels[key]?.[pt ? 1 : 0] ?? key}: ${String(value)}`);
  return [title, ...details].join(" · ");
}

export interface WebAction { id: string; actions: unknown[] }
export default function WebActionProposal({ proposal, onPlanRequest }: { proposal: WebAction; onPlanRequest: (scope: NewPlanScope) => void }) {
  const [state, setState] = useState<"idle" | "saving" | "done" | "declined" | "failed">("idle");
  const [result, setResult] = useState<{ applied: AppliedChange[]; failed: string[] } | null>(null);
  const auth = useAuth();
  const pt = appLanguage() === "pt";
  async function confirm() {
    setState("saving");
    try {
      const data = await api.post<{ applied: AppliedChange[]; failed: string[]; user: PublicUser | null; planRequest: { scope: NewPlanScope } | null }>("/chat/confirm-action", { proposalId: proposal.id });
      setResult(data); setState("done");
      if (data.applied?.length) announceAppChange(data.user, auth.setUser);
      if (data.planRequest) onPlanRequest(data.planRequest.scope);
    } catch { setState("failed"); }
  }
  if (state === "declined") return <div role="status">{pt ? "Nenhuma alteração feita." : "No change made."}</div>;
  if (state === "failed") return <div role="alert">{pt ? "Não foi possível confirmar. Verifica os teus dados antes de tentares novamente." : "Could not confirm. Check your data before trying again."}</div>;
  if (state === "done") return <><AppliedChanges changes={result?.applied ?? []} />{result?.failed?.map((message, i) => <div role="alert" key={i}>{message}</div>)}</>;
  return <div className="buddy-chips" role="group" aria-label={pt ? "Confirmar alterações propostas" : "Confirm proposed changes"}>
    <div>{pt ? "Alterações propostas:" : "Proposed changes:"}</div>
    {proposal.actions.map((action, i) => <div className="web-action-detail" key={i}>{describeAction(action, pt)}</div>)}
    <button className="buddy-chip buddy-chip--confirm" disabled={state === "saving"} onClick={() => void confirm()}>{pt ? "Confirmar" : "Confirm"}</button>
    <button className="buddy-chip buddy-chip--decline" disabled={state === "saving"} onClick={() => setState("declined")}>{pt ? "Agora não" : "Not now"}</button>
  </div>;
}
