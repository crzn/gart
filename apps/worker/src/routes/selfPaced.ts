import {
  AVATAR_IDS,
  SELF_GRACE_MS,
  isValidPin,
  selfAnswerScore,
  selfLimitSec,
  selfMaxPoints,
  selfScoring,
  shuffled,
  validateNickname,
  type GameSnapshot,
  type SelfResponse,
  type SelfState,
  type SelfVerdict,
  type SnapshotQuestion,
  type QuizSettings,
} from "@gart/shared";
import { Hono } from "hono";
import { z } from "zod";
import type { AppEnv } from "../middleware/context";
import { LIMITS, rlKey } from "../security/rateLimitPolicy";
import { randomId, randomToken, sha256Hex } from "../security/tokens";
import { rateLimitHit } from "../services/rateLimit";
import { readJson } from "./util";

/**
 * Self-paced play (a quiz taken alone, no host). The player's phone only shows what the server sends: the question, the
 * order of its answers and the time left. The server keeps the position, the clock and the points. The correct flag
 * never leaves the server before the answer is in.
 */
export const selfRoutes = new Hono<AppEnv>();

const StartSchema = z.object({ nickname: z.string().max(200), avatar: z.string().max(32) });
const AnswerSchema = z.object({ optionId: z.string().min(1).max(64).nullable() });

interface AttemptRow {
  id: string;
  game_id: string;
  nickname: string;
  avatar: string;
  question_order_json: string;
  position: number;
  phase: "ask" | "feedback" | "done";
  served_at_ms: number | null;
  served_options_json: string | null;
  answer_option_id: string | null;
  answer_correct: number | null;
  answer_points: number;
  points: number;
  correct_count: number;
  max_points: number;
  game_status: string;
  snapshot_json: string;
}

const ATTEMPT_SELECT = `SELECT a.id, a.game_id, a.nickname, a.avatar, a.question_order_json, a.position, a.phase, a.served_at_ms,
  a.served_options_json, a.answer_option_id, a.answer_correct, a.answer_points, a.points, a.correct_count, a.max_points,
  g.status AS game_status, g.quiz_snapshot_json AS snapshot_json
  FROM self_attempts a JOIN game_sessions g ON g.id = a.game_id`;

function parseSnapshot(json: string): GameSnapshot {
  return JSON.parse(json) as GameSnapshot;
}

async function attemptById(db: D1Database, id: string): Promise<AttemptRow | null> {
  return db.prepare(`${ATTEMPT_SELECT} WHERE a.id = ?`).bind(id).first<AttemptRow>();
}

/** The attempt a request belongs to, from its secret header. Unknown or missing secrets get a 401; a closed game a 409. */
async function fromRequest(c: { req: { header: (n: string) => string | undefined }; env: AppEnv["Bindings"] }) {
  const token = c.req.header("x-attempt-token") ?? "";
  if (token.length < 16 || token.length > 128) return { error: "unknown_attempt" as const, status: 401 as const };
  const row = await c.env.DB.prepare(`${ATTEMPT_SELECT} WHERE a.token_hash = ?`).bind(await sha256Hex(token)).first<AttemptRow>();
  if (!row) return { error: "unknown_attempt" as const, status: 401 as const };
  if (row.game_status === "CANCELLED") return { error: "game_closed" as const, status: 409 as const };
  return { row };
}

/** The question for the phone: its options in the order this player sees them, and the time left on the server's clock. */
function questionOf(row: AttemptRow, snap: GameSnapshot): SnapshotQuestion {
  const order = JSON.parse(row.question_order_json) as number[];
  return snap.questions[order[row.position] ?? -1] as SnapshotQuestion;
}

function toState(row: AttemptRow, snap: GameSnapshot, now: number): SelfState {
  const order = JSON.parse(row.question_order_json) as number[];
  const totals = { points: row.points, maxPoints: row.max_points, correctCount: row.correct_count, total: order.length };
  if (row.phase === "done") return { phase: "done", ...totals };
  const q = questionOf(row, snap);
  const s: QuizSettings = snap.settings;
  if (row.phase === "feedback") {
    const verdict: SelfVerdict = { answered: row.answer_option_id !== null, correct: row.answer_correct === 1, points: row.answer_points };
    if (s.showCorrectAnswer) {
      const correct = q.options.find((o) => o.correct);
      if (correct) verdict.correctOption = { id: correct.id, text: correct.text, ...(correct.imageId ? { imageId: correct.imageId } : {}) };
    }
    if (s.showExplanations && q.explanation) verdict.explanation = q.explanation;
    return { phase: "feedback", index: row.position, last: row.position + 1 >= order.length, verdict, ...totals };
  }
  const served = JSON.parse(row.served_options_json ?? "[]") as string[];
  const options = served.flatMap((id) => {
    const o = q.options.find((x) => x.id === id);
    return o ? [{ id: o.id, text: o.text, ...(o.imageId ? { imageId: o.imageId } : {}) }] : [];
  });
  const limitSec = selfLimitSec(q, s);
  const remainingMs = limitSec > 0 && row.served_at_ms !== null ? Math.max(0, row.served_at_ms + limitSec * 1000 - now) : null;
  return {
    phase: "ask",
    question: { index: row.position, total: order.length, text: q.text, ...(q.imageId ? { imageId: q.imageId } : {}), options, timeLimitSec: limitSec, remainingMs },
    ...totals,
  };
}

/** Starts the clock for the question on screen the first time it is shown. A reload never restarts it. */
async function serveIfNeeded(db: D1Database, row: AttemptRow, snap: GameSnapshot, now: number): Promise<AttemptRow> {
  if (row.phase !== "ask" || row.served_at_ms !== null) return row;
  const q = questionOf(row, snap);
  const ids = q.options.map((o) => o.id);
  const served = snap.settings.randomizeAnswers ? shuffled(ids) : ids;
  await db.prepare(
    "UPDATE self_attempts SET served_at_ms = ?, served_options_json = ? WHERE id = ? AND position = ? AND phase = 'ask' AND served_at_ms IS NULL",
  ).bind(now, JSON.stringify(served), row.id, row.position).run();
  return (await attemptById(db, row.id)) ?? row;
}

async function respond(c: { env: AppEnv["Bindings"]; json: (b: unknown, s?: number) => Response }, row: AttemptRow, now = Date.now()) {
  const fresh = await serveIfNeeded(c.env.DB, row, parseSnapshot(row.snapshot_json), now);
  const body: SelfResponse = {
    you: { nickname: fresh.nickname, avatar: fresh.avatar },
    state: toState(fresh, parseSnapshot(fresh.snapshot_json), now),
  };
  return c.json(body);
}

/** Joins a self-paced quiz: nickname and avatar. Returns the player's secret, which is the only key to this attempt. */
selfRoutes.post("/:pin/start", async (c) => {
  const pin = c.req.param("pin");
  if (!isValidPin(pin)) return c.json({ error: "not_found" }, 404);
  const rl = await rateLimitHit(c.env, rlKey.selfStartIp(c.get("ip")), LIMITS.selfStartPerIp);
  if (!rl.allowed) { c.header("Retry-After", String(rl.retryAfterSec)); return c.json({ error: "rate_limited" }, 429); }
  const body = await readJson(c, StartSchema);
  if (!body.ok) return body.res;

  const game = await c.env.DB.prepare(
    "SELECT id, quiz_snapshot_json FROM game_sessions WHERE pin = ? AND mode = 'self' AND status = 'LOBBY' LIMIT 1",
  ).bind(pin).first<{ id: string; quiz_snapshot_json: string }>();
  if (!game) return c.json({ error: "game_closed" }, 409);
  const snap = parseSnapshot(game.quiz_snapshot_json);

  const nick = validateNickname(body.data.nickname, { minLength: snap.settings.nicknameMinLength, maxLength: snap.settings.nicknameMaxLength });
  if (!nick.ok) return c.json({ error: "invalid_nickname", reason: nick.reason }, 400);
  if (!(AVATAR_IDS as readonly string[]).includes(body.data.avatar)) return c.json({ error: "invalid_avatar" }, 400);

  const count = (await c.env.DB.prepare("SELECT COUNT(*) AS n FROM self_attempts WHERE game_id = ?").bind(game.id).first<{ n: number }>())?.n ?? 0;
  if (count >= snap.settings.maxParticipants) return c.json({ error: "game_full" }, 409);

  const indexes = snap.questions.map((_, i) => i);
  const questionOrder = snap.settings.randomizeQuestions ? shuffled(indexes) : indexes;
  const token = randomToken();
  await c.env.DB.prepare(
    `INSERT INTO self_attempts (id, game_id, nickname, avatar, token_hash, question_order_json, max_points) VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).bind(randomId(), game.id, nick.nickname, body.data.avatar, await sha256Hex(token), JSON.stringify(questionOrder), selfMaxPoints(snap)).run();
  return c.json({ token }, 201);
});

selfRoutes.get("/state", async (c) => {
  const r = await fromRequest(c);
  if ("error" in r) return c.json({ error: r.error }, r.status);
  return respond(c, r.row);
});

/** Records the answer for the question on screen. `optionId` null means the time ran out. The server decides the points. */
selfRoutes.post("/answer", async (c) => {
  const r = await fromRequest(c);
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const body = await readJson(c, AnswerSchema);
  if (!body.ok) return body.res;
  const row = r.row;
  if (row.phase !== "ask" || row.served_at_ms === null) return c.json({ error: "not_asked" }, 409);

  const snap = parseSnapshot(row.snapshot_json);
  const q = questionOf(row, snap);
  const now = Date.now();
  const served = JSON.parse(row.served_options_json ?? "[]") as string[];
  let optionId = body.data.optionId;
  if (optionId !== null && !served.includes(optionId)) return c.json({ error: "invalid_option" }, 400);
  const elapsedMs = now - row.served_at_ms;
  const { limitMs } = selfScoring(q, snap.settings);
  // A click after the limit plus a short grace counts as no answer: the clock is the server's, not the phone's.
  if (limitMs > 0 && elapsedMs > limitMs + SELF_GRACE_MS) optionId = null;
  const { correct, points } = selfAnswerScore(q, snap.settings, optionId, elapsedMs);

  const res = await c.env.DB.prepare(
    `UPDATE self_attempts SET phase = 'feedback', answer_option_id = ?, answer_correct = ?, answer_points = ?,
     points = points + ?, correct_count = correct_count + ? WHERE id = ? AND position = ? AND phase = 'ask'`,
  ).bind(optionId, correct ? 1 : 0, points, points, correct ? 1 : 0, row.id, row.position).run();
  if (!res.meta.changes) return c.json({ error: "not_asked" }, 409);
  const fresh = await attemptById(c.env.DB, row.id);
  return respond(c, fresh ?? row, now);
});

/** Moves on from the feedback to the next question, or to the result. */
selfRoutes.post("/next", async (c) => {
  const r = await fromRequest(c);
  if ("error" in r) return c.json({ error: r.error }, r.status);
  const row = r.row;
  if (row.phase !== "feedback") return c.json({ error: "not_feedback" }, 409);
  const total = (JSON.parse(row.question_order_json) as number[]).length;
  const now = new Date().toISOString();
  const res = row.position + 1 >= total
    ? await c.env.DB.prepare("UPDATE self_attempts SET phase = 'done', finished_at = ? WHERE id = ? AND position = ? AND phase = 'feedback'")
      .bind(now, row.id, row.position).run()
    : await c.env.DB.prepare(
      `UPDATE self_attempts SET position = position + 1, phase = 'ask', served_at_ms = NULL, served_options_json = NULL,
       answer_option_id = NULL, answer_correct = NULL, answer_points = 0 WHERE id = ? AND position = ? AND phase = 'feedback'`,
    ).bind(row.id, row.position).run();
  if (!res.meta.changes) return c.json({ error: "not_feedback" }, 409);
  const fresh = await attemptById(c.env.DB, row.id);
  return respond(c, fresh ?? row);
});
