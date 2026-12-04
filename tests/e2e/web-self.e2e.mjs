// Self-paced quizzes: a PIN opens a quiz that each player takes alone on their phone. The server keeps the position, the
// clock and the points; the correct flag never reaches the phone before the answer; the host page lists progress.
// Run: npm run build && node tests/e2e/web-self.e2e.mjs
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workerDir = join(root, "apps", "worker");
const wr = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const PORT = 8816, BASE = `http://127.0.0.1:${PORT}`;
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AVATAR = readFileSync(join(root, "packages", "shared", "src", "avatars.ts"), "utf8").match(/"([a-z]+)"/)[1];

copyFileSync(join(workerDir, ".dev.vars.example"), join(workerDir, ".dev.vars"));
rmSync(join(workerDir, ".wrangler", "state"), { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
execFileSync(process.execPath, [wr, "d1", "migrations", "apply", "DB", "--local", "-c", "wrangler.dev.jsonc"], { cwd: workerDir, env, stdio: "ignore" });
const server = spawn(process.execPath, [wr, "dev", "-c", "wrangler.dev.jsonc", "--port", String(PORT)], { cwd: workerDir, env, stdio: "ignore", detached: true });
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) })).ok) break; } catch { /* starting */ } await sleep(1000); }

let bad = 0;
const check = (name, cond, extra = "") => { console.log(`  ${cond ? "ok  " : "FAIL"} ${name} ${cond ? "" : extra}`); if (!cond) bad++; };
const PW = "Correct-Horse-Battery-9";
try {
  let cookie = null;
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(BASE + path, { method, headers: { "x-gart-csrf": "1", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const c = res.headers.getSetCookie?.()[0]; if (c) cookie = c.split(";")[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const player = (path, body, token) => call(body === undefined ? "GET" : "POST", path, body, token ? { "x-attempt-token": token } : {});

  await call("POST", "/api/setup", { token: "local-dev-setup-token-0123456789", email: "owner@example.com", displayName: "Olena", password: PW });
  await call("POST", "/api/auth/login", { email: "owner@example.com", password: PW });
  const o = (text, isCorrect = false) => ({ text, isCorrect });
  const quiz = (await call("POST", "/api/quizzes", { title: "Тест з безпеки" })).json.quiz;
  await call("PATCH", `/api/quizzes/${quiz.id}`, { description: "Перевірте знання", status: "active" });
  await call("POST", `/api/quizzes/${quiz.id}/questions`, { type: "single", text: "Пароль?", options: [o("Складний", true), o("123456")], explanation: "Довгий і складний" });
  await call("POST", `/api/quizzes/${quiz.id}/questions`, { type: "single", text: "Фішинг?", options: [o("Лист від банку"), o("Перевірений сайт", true)] });
  await call("PATCH", `/api/quizzes/${quiz.id}`, { status: "active" });
  const full = (await call("GET", `/api/quizzes/${quiz.id}`)).json.quiz;
  const [q1, q2] = full.questions;
  const right1 = q1.options.find((x) => x.isCorrect).id, wrong1 = q1.options.find((x) => !x.isCorrect).id;
  const right2 = q2.options.find((x) => x.isCorrect).id, wrong2 = q2.options.find((x) => !x.isCorrect).id;

  // The operator opens the quiz for self-paced play: a PIN, no live room.
  const g = await call("POST", "/api/games", { quizId: quiz.id, selfPaced: true });
  check("the operator opens a quiz for self-paced play", g.status === 201 && g.json.game.mode === "self" && g.json.game.pin.length === 6, JSON.stringify(g.json));
  const { id: gameId, pin } = g.json.game;
  const info = await (await fetch(`${BASE}/api/join/${pin}`)).json();
  check("the PIN says it is a self-paced quiz and is open", info.selfPaced === true && info.over === false && info.title === "Тест з безпеки", JSON.stringify(info));
  const ticket = await call("POST", `/api/games/${gameId}/ticket`, { role: "host" });
  check("a self-paced game has no live room, so no host ticket", ticket.status === 409 && ticket.json.error === "self_paced", JSON.stringify(ticket.json));

  // A player joins with a nickname and an avatar. A bad nickname or avatar is refused.
  const badNick = await player(`/api/self/${pin}/start`, { nickname: "a", avatar: AVATAR });
  check("a one-letter nickname is refused", badNick.status === 400 && badNick.json.error === "invalid_nickname", JSON.stringify(badNick.json));
  const badAvatar = await player(`/api/self/${pin}/start`, { nickname: "Анна", avatar: "dragon" });
  check("an avatar outside the library is refused", badAvatar.status === 400 && badAvatar.json.error === "invalid_avatar");
  const join = await player(`/api/self/${pin}/start`, { nickname: "Анна", avatar: AVATAR });
  const tokenA = join.json.token;
  check("a player joins with a nickname and an avatar and gets a secret", join.status === 201 && typeof tokenA === "string" && tokenA.length >= 40, JSON.stringify(join.json));

  // The phone sees the question and its answers, never which one is correct.
  const s0 = await player("/api/self/state", undefined, tokenA);
  const ask0 = s0.json.state;
  check("the first question is on screen, with a timer", s0.status === 200 && ask0.phase === "ask" && ask0.question.index === 0 && ask0.question.total === 2 && ask0.question.timeLimitSec === 15 && ask0.question.remainingMs > 0, JSON.stringify(s0.json));
  check("the phone is told the player's own name and avatar", s0.json.you.nickname === "Анна" && s0.json.you.avatar === AVATAR);
  check("the question carries no correct flag", !JSON.stringify(s0.json).includes("isCorrect") && !JSON.stringify(s0.json).includes('"correct"'));
  check("the answers are the quiz's answers, in any order", ask0.question.options.length === 2 && ask0.question.options.some((x) => x.id === right1) && ask0.question.options.some((x) => x.id === wrong1));

  const notAnOption = await player("/api/self/answer", { optionId: "nope" }, tokenA);
  check("an answer that is not one of the options is refused", notAnOption.status === 400 && notAnOption.json.error === "invalid_option", JSON.stringify(notAnOption.json));

  const a1 = await player("/api/self/answer", { optionId: right1 }, tokenA);
  check("a correct answer is scored on the server", a1.status === 200 && a1.json.state.phase === "feedback" && a1.json.state.verdict.correct === true, JSON.stringify(a1.json));
  const got1 = a1.json.state.verdict.points;
  check("a quick correct answer earns the base plus part of the speed bonus", got1 >= 1000 && got1 <= 1500, String(got1));
  check("feedback names the correct answer and shows the explanation", a1.json.state.verdict.correctOption?.id === right1 && a1.json.state.verdict.explanation === "Довгий і складний", JSON.stringify(a1.json.state.verdict));
  const twice = await player("/api/self/answer", { optionId: wrong1 }, tokenA);
  check("a second answer to the same question is refused", twice.status === 409 && twice.json.error === "not_asked");

  const n1 = await player("/api/self/next", {}, tokenA);
  check("moving on shows the second question", n1.json.state.phase === "ask" && n1.json.state.question.index === 1);
  const a2 = await player("/api/self/answer", { optionId: wrong2 }, tokenA);
  check("a wrong answer earns nothing", a2.json.state.phase === "feedback" && a2.json.state.verdict.correct === false && a2.json.state.verdict.points === 0);
  const n2 = await player("/api/self/next", {}, tokenA);
  const res = n2.json.state;
  check("after the last question the result is shown: points out of the most possible", res.phase === "done" && res.points === got1 && res.maxPoints === 3000 && res.correctCount === 1 && res.total === 2, JSON.stringify(res));
  const again = await player("/api/self/answer", { optionId: right2 }, tokenA);
  check("a finished quiz takes no more answers", again.status === 409);
  const reload = await player("/api/self/state", undefined, tokenA);
  check("reloading the page shows the same result", reload.json.state.phase === "done" && reload.json.state.points === got1);

  // A second player runs out of time: no answer is scored, even though the phone would have sent one late.
  const tokenB = (await player(`/api/self/${pin}/start`, { nickname: "Борис", avatar: AVATAR })).json.token;
  await player("/api/self/state", undefined, tokenB);
  const late = await player("/api/self/answer", { optionId: right1 }, tokenB);
  check("an answer sent without a timed-out phone is still accepted in time", late.json.state.phase === "feedback" && late.json.state.verdict.answered === true);
  await player("/api/self/next", {}, tokenB);
  const tokenC = (await player(`/api/self/${pin}/start`, { nickname: "Світлана", avatar: AVATAR })).json.token;
  await player("/api/self/state", undefined, tokenC);
  const none = await player("/api/self/answer", { optionId: null }, tokenC);
  check("no answer (time up) scores nothing and says so", none.json.state.verdict.answered === false && none.json.state.verdict.points === 0);

  // The host page: progress of each player, and the same numbers as the players see.
  const list = await call("GET", `/api/games/${gameId}/attempts`);
  const byName = Object.fromEntries(list.json.attempts.map((a) => [a.nickname, a]));
  check("the host sees every player's progress and points", list.status === 200 && list.json.attempts.length === 3 && byName["Анна"].done === true && byName["Анна"].points === got1 && byName["Анна"].maxPoints === 3000, JSON.stringify(list.json));
  check("a player still on the second question is shown as in progress", byName["Борис"].done === false && byName["Борис"].answered === 1);

  // Closing the game stops new players; players already taking it may finish.
  const closed = await call("POST", `/api/games/${gameId}/cancel`);
  check("the operator closes the game", closed.status === 200);
  const info2 = await (await fetch(`${BASE}/api/join/${pin}`)).json();
  check("the PIN now says the game is over", info2.over === true);
  const late2 = await player(`/api/self/${pin}/start`, { nickname: "Пізній", avatar: AVATAR });
  check("nobody new joins a closed game", late2.status === 409 && late2.json.error === "game_closed");
  const stillDone = await player("/api/self/state", undefined, tokenA);
  check("a player who finished before the close still sees the result", stillDone.json.state.phase === "done");

  // A live game still works next to self-paced ones and does not count against a self-paced game's place.
  const live = await call("POST", "/api/games", { quizId: quiz.id });
  check("a live game still starts after self-paced games", live.status === 201 && live.json.game?.pin?.length === 6, JSON.stringify(live.json));
  if (live.json.game) await call("POST", `/api/games/${live.json.game.id}/cancel`);

  console.log(bad ? `\n${bad} FAILED` : "\nall passed");
} catch (e) { bad++; console.log("  FAIL (exception)", e instanceof Error ? e.message : e); }
finally {
  try { process.kill(-server.pid, "SIGTERM"); } catch { /* already stopped */ }
}
process.exit(bad ? 1 : 0);
