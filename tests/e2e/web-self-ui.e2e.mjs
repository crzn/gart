// The self-paced quiz in the browser: the operator launches it from the quiz list, a player takes it on a phone-sized
// screen, the host page lists the result. Run: npm run build && node tests/e2e/web-self-ui.e2e.mjs
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const workerDir = join(root, "apps", "worker");
const wr = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
const PORT = 8817, BASE = `http://127.0.0.1:${PORT}`;
const SHOTS = "/tmp/self-ui";
const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { chromium } = createRequire((process.env.PLAYWRIGHT_ROOT ?? execFileSync("npm", ["root", "-g"]).toString().trim()) + "/")("playwright");

copyFileSync(join(workerDir, ".dev.vars.example"), join(workerDir, ".dev.vars"));
rmSync(join(workerDir, ".wrangler", "state"), { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
execFileSync(process.execPath, [wr, "d1", "migrations", "apply", "DB", "--local", "-c", "wrangler.dev.jsonc"], { cwd: workerDir, env, stdio: "ignore" });
const server = spawn(process.execPath, [wr, "dev", "-c", "wrangler.dev.jsonc", "--port", String(PORT)], { cwd: workerDir, env, stdio: "ignore", detached: true });
for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2000) })).ok) break; } catch { /* starting */ } await sleep(1000); }
mkdirSync(SHOTS, { recursive: true });

let bad = 0;
const check = (name, cond, extra = "") => { console.log(`  ${cond ? "ok  " : "FAIL"} ${name} ${cond ? "" : extra}`); if (!cond) bad++; };
const PW = "Correct-Horse-Battery-9";
const browser = await chromium.launch();
try {
  let cookie = null;
  const call = async (method, path, body) => {
    const res = await fetch(BASE + path, { method, headers: { "x-gart-csrf": "1", ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    const c = res.headers.getSetCookie?.()[0]; if (c) cookie = c.split(";")[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  await call("POST", "/api/setup", { token: "local-dev-setup-token-0123456789", email: "owner@example.com", displayName: "Olena", password: PW });
  await call("POST", "/api/auth/login", { email: "owner@example.com", password: PW });
  const o = (text, isCorrect = false) => ({ text, isCorrect });
  const quiz = (await call("POST", "/api/quizzes", { title: "Безпека паролів" })).json.quiz;
  await call("PATCH", `/api/quizzes/${quiz.id}`, { description: "Короткий тест про паролі" });
  await call("POST", `/api/quizzes/${quiz.id}/questions`, { type: "single", text: "Який пароль найкращий?", explanation: "Довгий і з різними символами.", options: [o("123456"), o("Довгий із символами", true)] });
  await call("POST", `/api/quizzes/${quiz.id}/questions`, { type: "single", text: "Чи можна ділитися паролем?", options: [o("Так"), o("Ні", true)] });
  await call("PATCH", `/api/quizzes/${quiz.id}`, { status: "active" });
  const [cookieName, cookieValue] = cookie.split("=");

  // Operator: the quiz list has the new launch button; it opens the self-paced host page.
  const adminCtx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await adminCtx.addCookies([{ name: cookieName, value: cookieValue, url: BASE }]);
  const admin = await adminCtx.newPage();
  await admin.goto(`${BASE}/admin`);
  const launch = admin.getByRole("button", { name: "Як тест" }).first();
  await launch.waitFor({ timeout: 15000 });
  check("the quiz list offers the self-paced launch next to the live one", await admin.getByRole("button", { name: "Запустити гру" }).count() > 0);
  await launch.click();
  await admin.waitForURL(/\/host\//, { timeout: 15000 });
  await admin.getByText("Тест самостійно").first().waitFor({ timeout: 15000 });
  const pinText = await admin.locator("[data-testid=join-url]").textContent({ timeout: 15000 });
  const pin = pinText.match(/\/play\/(\d{6})/)?.[1];
  check("the operator's page shows the join link with the PIN", !!pin, pinText);
  await admin.screenshot({ path: `${SHOTS}/1-host-waiting.png`, fullPage: true });

  // Player: a phone-sized screen; nickname, avatar, then the quiz.
  const phoneCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const phone = await phoneCtx.newPage();
  await phone.goto(`${BASE}/play/${pin}`);
  await phone.locator("#nick").waitFor({ timeout: 15000 });
  await phone.fill("#nick", "Олена");
  await phone.getByRole("button", { name: "Почати тест" }).click();
  await phone.getByText("Який пароль найкращий?").waitFor({ timeout: 15000 });
  check("the first question appears with its answers and the timer", await phone.getByRole("timer").count() > 0);
  await phone.screenshot({ path: `${SHOTS}/2-phone-question.png`, fullPage: true });
  await phone.getByRole("button", { name: "Довгий із символами" }).click();
  await phone.getByText("Правильно!").waitFor({ timeout: 15000 });
  check("a correct answer shows the verdict with the points", (await phone.textContent("body")).includes("+"));
  await phone.getByText("Довгий і з різними символами.").waitFor({ timeout: 15000 });
  await phone.screenshot({ path: `${SHOTS}/3-phone-feedback.png`, fullPage: true });
  await phone.getByRole("button", { name: "Далі" }).click();
  await phone.getByText("Чи можна ділитися паролем?").waitFor({ timeout: 15000 });
  await phone.getByRole("button", { name: "Ні" }).click();
  await phone.getByRole("button", { name: "Завершити тест" }).waitFor({ timeout: 15000 });
  await phone.getByRole("button", { name: "Завершити тест" }).click();
  await phone.getByText("Набрано").waitFor({ timeout: 15000 });
  const resultText = await phone.textContent("body");
  check("the result reads points out of the most possible", /Набрано \d+ з 3000 балів/.test(resultText), resultText.slice(0, 300));
  check("the result reads correct answers out of the total", resultText.includes("Правильних відповідей: 2 з 2"));
  check("the phone has no sideways scrolling", await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await phone.screenshot({ path: `${SHOTS}/4-phone-result.png`, fullPage: true });

  // Operator sees the finished player on the same page (it refreshes on its own).
  await admin.reload();
  const row = admin.getByTestId("self-results").getByText("Олена");
  await row.waitFor({ timeout: 15000 });
  check("the host page lists the player as finished", (await admin.getByTestId("self-results").textContent()).includes("завершив"));
  await admin.screenshot({ path: `${SHOTS}/5-host-results.png`, fullPage: true });
  console.log(bad ? `\n${bad} FAILED` : "\nall passed");
} catch (e) { bad++; console.log("  FAIL (exception)", e instanceof Error ? e.message : e); }
finally {
  await browser.close().catch(() => {});
  try { process.kill(-server.pid, "SIGTERM"); } catch { /* already stopped */ }
}
process.exit(bad ? 1 : 0);
