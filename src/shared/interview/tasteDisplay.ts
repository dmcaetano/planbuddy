import type { Lang, Localized } from './dimensions.js';

// Natural wording saved alongside the original matching keywords.
const LABELS: Record<string, Localized> = {
  'nature:pos': { en: 'Parks, trails and gardens', pt: 'Parques, trilhos e jardins' },
  'nature:neg': { en: 'City streets and neighbourhoods', pt: 'Ruas e bairros da cidade' },
  'sea:pos': { en: 'Beaches and the coast', pt: 'Praias e costa' },
  'sea:neg': { en: 'Mountains and countryside', pt: 'Montanhas e campo' },
  'culture:pos': { en: 'Museums, galleries and historic places', pt: 'Museus, galerias e lugares históricos' },
  'culture:neg': { en: 'Museums and exhibitions', pt: 'Museus e exposições' },
  'foodFocus:pos': { en: 'Meals as the main event', pt: 'Refeições como atividade principal' },
  'foodFocus:neg': { en: 'Quick, simple meals', pt: 'Refeições rápidas e simples' },
  'foodStyle:pos': { en: 'Food markets, street food and casual cafés', pt: 'Mercados, comida de rua e cafés descontraídos' },
  'foodStyle:neg': { en: 'Special dining experiences', pt: 'Refeições especiais' },
  'cuisine:pos': { en: 'Traditional local cuisine', pt: 'Cozinha tradicional local' },
  'cuisine:neg': { en: 'International cuisine', pt: 'Cozinha internacional' },
  'activity:pos': { en: 'Active outdoor adventures', pt: 'Aventuras ativas ao ar livre' },
  'activity:neg': { en: 'Slow, relaxed days', pt: 'Dias calmos e descontraídos' },
  'social:pos': { en: 'Lively social places', pt: 'Sítios animados e sociais' },
  'social:neg': { en: 'Quiet, peaceful places', pt: 'Sítios sossegados e tranquilos' },
  'novelty:pos': { en: 'Discovering unusual places', pt: 'Descobrir sítios diferentes' },
  'novelty:neg': { en: 'Familiar favourite places', pt: 'Sítios conhecidos e favoritos' },
  'budget:pos': { en: 'Special treats', pt: 'Mimos especiais' },
  'budget:neg': { en: 'Low-cost outings', pt: 'Passeios económicos' },
  'distance:pos': { en: 'Scenic drives and day trips', pt: 'Passeios de carro e de um dia' },
  'distance:neg': { en: 'Places close to home', pt: 'Sítios perto de casa' },
  'timeOfDay:pos': { en: 'Evenings and sunsets', pt: 'Serões e pôr do sol' },
  'timeOfDay:neg': { en: 'Early mornings', pt: 'Manhãs cedo' },
  'indoorOutdoor:pos': { en: 'Being outdoors', pt: 'Estar ao ar livre' },
  'indoorOutdoor:neg': { en: 'Cosy indoor places', pt: 'Espaços interiores acolhedores' },
  'kidsPets:pos': { en: 'Outings with children or dogs', pt: 'Passeios com crianças ou cães' },
  'trips:pos': { en: 'Overnight getaways', pt: 'Escapadinhas com dormida' },
};

export function interviewTasteText(key: string, lang: Lang, sometimes: boolean): string {
  const label = LABELS[key]?.[lang] ?? key;
  return sometimes ? (lang === 'pt' ? `Às vezes: ${label}` : `Sometimes: ${label}`) : label;
}
