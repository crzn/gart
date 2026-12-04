import type { GameSnapshot, SnapshotQuestion } from "./game";
import type { PublicOption } from "./protocol";
import { scoreBreakdown } from "./scoring";
import type { QuizSettings } from "./settings";

/**
 * Self-paced play: the quiz is taken alone on each player's own phone, with no host. Every number here is computed on the
 * server; the phone only shows what it is told. The scoring rules are the live game's rules (see scoring.ts).
 */

/** A click that left the phone just before the clock ran out still counts. */
export const SELF_GRACE_MS = 2000;

export interface SelfScoring {
  basePoints: number;
  speedBonusPercent: number;
  /** 0 = no time limit (and no speed bonus). */
  limitMs: number;
}

/** The scoring of one question under a quiz's settings. Mirrors the live game: a question's own points win over the quiz default. */
export function selfScoring(q: SnapshotQuestion, s: QuizSettings): SelfScoring {
  return {
    basePoints: q.points ?? s.basePoints,
    speedBonusPercent: s.timerEnabled ? s.speedBonusPercent : 0,
    limitMs: s.timerEnabled ? (q.timeLimitSec ?? s.defaultTimeLimitSec) * 1000 : 0,
  };
}

/** The time limit shown to the player, in whole seconds (0 when the quiz has no timer). */
export function selfLimitSec(q: SnapshotQuestion, s: QuizSettings): number {
  return s.timerEnabled ? (q.timeLimitSec ?? s.defaultTimeLimitSec) : 0;
}

/** Points for one answer. `optionId` null means no answer (the time ran out). */
export function selfAnswerScore(q: SnapshotQuestion, s: QuizSettings, optionId: string | null, elapsedMs: number): { correct: boolean; points: number } {
  const correct = optionId !== null && q.options.some((o) => o.id === optionId && o.correct);
  const sc = selfScoring(q, s);
  const { total } = scoreBreakdown({ correct, ...sc, elapsedMs });
  return { correct, points: total };
}

/** The most a player can score: every question answered correctly and as fast as possible. This is the "out of" number. */
export function selfMaxPoints(snapshot: GameSnapshot): number {
  return snapshot.questions.reduce((sum, q) => {
    const { total } = scoreBreakdown({ correct: true, ...selfScoring(q, snapshot.settings), elapsedMs: 0 });
    return sum + total;
  }, 0);
}

/** What the phone shows for the question on screen. The correct flag never leaves the server. */
export interface SelfQuestionView {
  index: number;
  total: number;
  text: string;
  imageId?: string;
  options: PublicOption[];
  /** Whole seconds, 0 when the quiz has no timer. */
  timeLimitSec: number;
  /** Milliseconds left on the server's clock when the response was made; null without a timer. */
  remainingMs: number | null;
}

export interface SelfVerdict {
  answered: boolean;
  correct: boolean;
  points: number;
  /** Present when the quiz shows the correct answer. */
  correctOption?: PublicOption;
  /** Present when the quiz shows explanations. */
  explanation?: string;
}

interface SelfTotals { points: number; maxPoints: number; correctCount: number; total: number }

export type SelfState =
  | ({ phase: "ask"; question: SelfQuestionView } & SelfTotals)
  | ({ phase: "feedback"; index: number; last: boolean; verdict: SelfVerdict } & SelfTotals)
  | ({ phase: "done" } & SelfTotals);

/** Every answer from a self-paced player comes back in this shape. */
export interface SelfResponse {
  you: { nickname: string; avatar: string };
  state: SelfState;
}
