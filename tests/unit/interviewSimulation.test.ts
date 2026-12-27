import { describe, expect, it } from "vitest";
import { USERS, engineScores, expectedHits, oldQuizTastes, runInterview, truthTopK } from "../helpers/interviewSim.js";

describe("simulation: invented users with known tastes", () => {
  it("after 2 rounds (8 questions) the real engine scorer finds the person's true top day types clearly more often than the old 10-question quiz", () => {
    expect(USERS.length).toBeGreaterThanOrEqual(6);
    let oldHits = 0;
    let newHits = 0;
    for (const u of USERS) {
      const truth = truthTopK(u.latent, 3);
      oldHits += expectedHits(engineScores(oldQuizTastes(u.latent)), truth, 3);
      const run = runInterview(u.latent, 2);
      expect(run.questions.flat()).toHaveLength(8);
      const currentScores = engineScores(run.tastes);
      const legacyTastes = run.tastes.map(({ interviewKeywords, text, ...taste }) => ({
        ...taste,
        text: interviewKeywords ?? text,
      }));
      expect(currentScores, u.name).toEqual(engineScores(legacyTastes));
      newHits += expectedHits(currentScores, truth, 3);
    }
    const oldRate = oldHits / (USERS.length * 3);
    const newRate = newHits / (USERS.length * 3);
    // eslint-disable-next-line no-console
    console.log(`SIMULATION top-3 overlap with the true day types: old quiz (10 questions) ${oldRate.toFixed(3)}, interview (8 questions) ${newRate.toFixed(3)}, ${USERS.length} users`);
    expect(newRate).toBeGreaterThan(oldRate + 0.1);
  });

  it("the second round differs between people", () => {
    const rounds = USERS.map((u) => runInterview(u.latent, 2).questions[1].join(","));
    expect(new Set(rounds).size).toBeGreaterThanOrEqual(3);
  });
});
