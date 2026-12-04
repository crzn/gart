import { describe, expect, it } from "vitest";
import type { GameSnapshot, SnapshotQuestion } from "./game";
import { SELF_GRACE_MS, selfAnswerScore, selfLimitSec, selfMaxPoints } from "./selfPaced";
import { QuizSettingsSchema } from "./settings";

const q = (over: Partial<SnapshotQuestion> = {}): SnapshotQuestion => ({
  id: "q1", type: "single", text: "?", imageId: null, timeLimitSec: null, points: null, explanation: "why",
  options: [{ id: "a", text: "A", imageId: null, correct: true }, { id: "b", text: "B", imageId: null, correct: false }],
  ...over,
});
const snap = (questions: SnapshotQuestion[], settings = QuizSettingsSchema.parse({})): GameSnapshot =>
  ({ quizId: "z", title: "T", questions, settings });

describe("self-paced scoring", () => {
  it("the most possible is every question right and at once: base plus the full speed bonus", () => {
    // Defaults: 1000 base, 50 % speed bonus, 15 s limit -> 1500 per question.
    expect(selfMaxPoints(snap([q(), q({ id: "q2" })]))).toBe(3000);
  });

  it("a question's own points win over the quiz default, in the maximum too", () => {
    expect(selfMaxPoints(snap([q({ points: 200 }), q()]))).toBe(300 + 1500);
  });

  it("without a timer there is no speed bonus, so the maximum is the base", () => {
    const s = QuizSettingsSchema.parse({ timerEnabled: false });
    expect(selfMaxPoints(snap([q(), q({ id: "q2" })], s))).toBe(2000);
    expect(selfLimitSec(q(), s)).toBe(0);
  });

  it("a correct answer at once scores the maximum; later answers lose the bonus step by step", () => {
    const s = QuizSettingsSchema.parse({});
    expect(selfAnswerScore(q(), s, "a", 0)).toEqual({ correct: true, points: 1500 });
    // 5 s of 15 s used: 1000 + floor(1000 * 50 * 10000 / (100 * 15000)) = 1333
    expect(selfAnswerScore(q(), s, "a", 5000)).toEqual({ correct: true, points: 1333 });
  });

  it("a wrong answer, no answer and a missing option score nothing", () => {
    const s = QuizSettingsSchema.parse({});
    expect(selfAnswerScore(q(), s, "b", 0).points).toBe(0);
    expect(selfAnswerScore(q(), s, null, 0)).toEqual({ correct: false, points: 0 });
    expect(selfAnswerScore(q(), s, "zzz", 0)).toEqual({ correct: false, points: 0 });
  });

  it("the grace after the limit is a fixed, small number of milliseconds", () => {
    expect(SELF_GRACE_MS).toBeGreaterThan(0);
    expect(SELF_GRACE_MS).toBeLessThanOrEqual(3000);
  });
});
