import { describe, expect, it } from 'vitest';
import { DIMENSION_IDS, poleOf } from '../../src/shared/interview/dimensions.js';
import { project, type StoredAnswer } from '../../src/shared/interview/model.js';
import { participantFit, textMatches } from '../../src/server/plans/engine/scoring.js';
import type { Taste } from '../../src/shared/types.js';
import type { AiCandidate } from '../../src/shared/schemas.js';

// Frozen pre-change pole texts: changes here require an explicit compatibility review.
const LEGACY_POLES = [['nature parks trails scenic gardens', 'love'], ['city streets old-town neighbourhood urban', 'love'], ['beach coastal waterfront seaside', 'love'], ['mountain countryside inland forest', 'love'], ['culture museum historic gallery', 'love'], ['museum gallery exhibition', 'avoid'], ['restaurant lunch dinner tasting meal-centered', 'love'], ['quick simple snack takeaway picnic', 'love'], ['market street-food tavern casual cafe', 'love'], ['special chef tasting-menu fine-dining', 'love'], ['local traditional regional cuisine', 'love'], ['international fusion global cuisine', 'love'], ['active hiking cycling adventure', 'love'], ['relaxed slow unhurried gentle leisurely', 'love'], ['lively buzz music social', 'love'], ['quiet low-key uncrowded peaceful', 'love'], ['new hidden-gem unusual offbeat discovery', 'love'], ['classic favourite familiar traditional', 'love'], ['special-occasion upscale treat', 'love'], ['free low-cost budget picnic', 'love'], ['scenic drive day-trip road-trip', 'love'], ['nearby walkable local close-to-home', 'love'], ['evening dinner sunset late', 'love'], ['morning breakfast sunrise early', 'love'], ['outdoors open-air terrace waterfront', 'love'], ['indoor cosy studio cafe', 'love'], ['family-friendly kids playground dogs', 'love'], ['weekend getaway overnight escape', 'love']] as const;

const answer = (dim: typeof DIMENSION_IDS[number], dir: 1 | -1, s: number): StoredAnswer => ({
  questionId: 'test', kind: 'g', optionIds: [], effects: [{ dim, dir, s }], constraints: [], dims: [dim], topic: null,
});

describe('interview taste presentation', () => {
  it('saves natural wording and distinguishes sometimes from ordinary light evidence', () => {
    const sometimes = answer('culture', 1, 0.2);
    sometimes.optionIds = ['sometimes'];
    const row = project([sometimes]).tastes.get('culture:pos')!;
    expect(row.text).toBe('Sometimes: Museums, galleries and historic places');
    const ordinary = { ...sometimes, kind: 'q' as const, optionIds: ['museum'] };
    expect(project([ordinary]).tastes.get('culture:pos')!.text).toBe('Museums, galleries and historic places');
    expect(project([answer('culture', -1, 0.5)]).tastes.get('culture:neg')!.polarity).toBe('avoid');
    expect(project([answer('foodFocus', 1, 0.6)]).tastes.get('foodFocus:pos')!.text).toBe('Meals as the main event');
    expect(project([sometimes], 'pt').tastes.get('culture:pos')!.text).toContain('Às vezes');
  });

  it('preserves the complete pre-change keyword catalogue', () => {
    const poles = DIMENSION_IDS.flatMap((id) => ([1, -1] as const).map((dir) => poleOf(id, dir))).filter((p) => p.text && p.polarity);
    expect(poles.map((p) => [p.text, p.polarity])).toEqual(LEGACY_POLES);
  });

  it('leaves old planner keywords and real scoring unchanged for yes, no and sometimes projections', () => {
    for (const id of DIMENSION_IDS) for (const dir of [1, -1] as const) for (const strength of [0.6, 0.5, 0.2]) {
      const pole = poleOf(id, dir);
      if (!pole.text || !pole.polarity) continue;
      const row = [...project([answer(id, dir, strength)]).tastes.values()][0];
      // This is the pre-change persisted representation, including legacy rows.
      const old = { id: 't', userId: 'u', participantId: null, text: pole.text, polarity: pole.polarity, weight: row.weight, source: 'interview', createdAt: '', updatedAt: '' } as Taste;
      const current = { ...old, ...row } as Taste;
      for (const candidateText of [pole.text, 'unrelated candidate', 'A museum and picnic by the waterfront']) {
        expect(textMatches(current.interviewKeywords!, candidateText)).toBe(textMatches(old.text, candidateText));
        const candidate = { title: candidateText, rationale: '', category: '', beats: [] } as unknown as AiCandidate;
        expect(participantFit(candidate, { participantId: 'p', tastes: [current], hunches: [] }))
          .toBe(participantFit(candidate, { participantId: 'p', tastes: [old], hunches: [] }));
      }
      expect(current.interviewKeywords).toBe(old.text);
    }
  });
});
