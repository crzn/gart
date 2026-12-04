import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { AVATAR_IDS, type SelfResponse } from "@gart/shared";
import { api, ApiError } from "../api";
import { errorKey } from "../errors";
import { Avatar, OPTION_STYLE, OptionLabel, QuizIntro, TimerBar, Verdict } from "../game/parts";
import type { PinInfo } from "../game/usePinCheck";
import { useNow } from "../game/useNow";
import { useLang } from "../i18n";
import { mediaUrl } from "../image";
import { Button, Card, ErrorNote } from "../ui";

/** A self-paced quiz on the player's own phone. The server keeps the clock and the points; this page only shows them. */
const tokenKey = (pin: string) => `gart.self.${pin}`;
const readToken = (pin: string): string | null => { try { return localStorage.getItem(tokenKey(pin)); } catch { return null; } };
const writeToken = (pin: string, v: string | null) => { try { if (v) localStorage.setItem(tokenKey(pin), v); else localStorage.removeItem(tokenKey(pin)); } catch { /* storage unavailable */ } };

interface Props { pin: string; info: PinInfo | null }

export function SelfPlayPage({ pin, info }: Props) {
  const { t } = useLang();
  const navigate = useNavigate();
  const [token, setToken] = useState<string | null>(() => readToken(pin));
  const [data, setData] = useState<SelfResponse | null>(null);
  /** Local time at which the server's remaining time runs out; null when the question has no timer. */
  const [deadline, setDeadline] = useState<number | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [nickname, setNickname] = useState("");
  const [avatar, setAvatar] = useState<string>(() => AVATAR_IDS[Math.floor(Math.random() * AVATAR_IDS.length)]!);
  const timedOut = useRef<number | null>(null);
  // Re-renders the timer about four times a second; the time itself is read from the clock at each render.
  useNow(250);

  function accept(res: SelfResponse) {
    setError(null);
    setData(res);
    setDeadline(res.state.phase === "ask" && res.state.question.remainingMs !== null ? Date.now() + res.state.question.remainingMs : null);
  }

  // A lost secret (cleared storage, a finished attempt elsewhere) means starting again; any other failure is shown.
  function failed(e: unknown) {
    if (e instanceof ApiError && e.code === "unknown_attempt") { writeToken(pin, null); setToken(null); setData(null); return; }
    setError(e);
  }

  useEffect(() => {
    if (!token) return;
    let alive = true;
    api<SelfResponse>("/api/self/state", { headers: { "x-attempt-token": token } })
      .then((res) => { if (alive) accept(res); })
      .catch((e) => { if (alive) failed(e); });
    return () => { alive = false; };
  }, [token, pin]);

  async function act(path: string, body: unknown) {
    if (!token || busy) return;
    setBusy(true);
    try { accept(await api<SelfResponse>(path, { method: "POST", body, headers: { "x-attempt-token": token } })); }
    catch (e) { failed(e); }
    finally { setBusy(false); }
  }

  async function start(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ token: string }>(`/api/self/${pin}/start`, { method: "POST", body: { nickname: nickname.trim(), avatar } });
      writeToken(pin, r.token);
      setToken(r.token);
    } catch (err) { setError(err); }
    finally { setBusy(false); }
  }

  const ask = data?.state.phase === "ask" ? data.state : null;
  const askIndex = ask?.question.index ?? null;
  const left = deadline === null ? null : Math.max(0, (deadline - Date.now()) / 1000);

  // The phone's clock only decides when to report "no answer"; the server checks the time again on arrival.
  useEffect(() => {
    if (askIndex === null || deadline === null || left === null || left > 0 || busy) return;
    if (timedOut.current === askIndex) return;
    timedOut.current = askIndex;
    void act("/api/self/answer", { optionId: null });
  }, [left, askIndex, deadline, busy]);

  if (info?.over && !token) {
    return (
      <section className="m-auto w-full max-w-md space-y-6 text-center">
        <h1 className="text-2xl font-bold">{info.title}</h1>
        <QuizIntro cover={info.coverImageId} description={info.description} />
        <p>{t("self.closedForYou")}</p>
        <Button className="w-full" onClick={() => navigate("/")}>{t("play.back")}</Button>
      </section>
    );
  }

  if (!token) {
    return (
      <section className="m-auto w-full max-w-md">
        <Card>
          <p className="text-sm text-ink-muted">{t("self.hostTitle")} · {pin}</p>
          <h1 className="mt-1 text-2xl font-bold">{info?.title ?? t("play.joinTitle")}</h1>
          <div className="mt-4"><QuizIntro cover={info?.coverImageId} description={info?.description} /></div>
          <p className="mt-4 text-center text-sm text-ink-muted">{t("self.intro")}</p>
          <form onSubmit={start} className="mt-6 space-y-5">
            <div>
              <label htmlFor="nick" className="mb-1.5 block text-sm font-medium">{t("play.nickname")}</label>
              <input id="nick" value={nickname} maxLength={20} autoComplete="off" autoFocus required onChange={(e) => setNickname(e.target.value)}
                className="w-full rounded-2xl border border-slate-500 bg-slate-950/70 px-4 py-3 text-lg outline-none focus:border-accent focus:ring-2 focus:ring-accent/40" />
              <p className="mt-1.5 text-xs text-ink-muted">{t("play.nicknameHint")}</p>
            </div>
            <fieldset>
              <legend className="mb-2 text-sm font-medium">{t("play.avatar")}</legend>
              <div className="grid grid-cols-6 gap-2">
                {AVATAR_IDS.map((id) => (
                  <button key={id} type="button" aria-pressed={avatar === id} aria-label={id} onClick={() => setAvatar(id)}
                    className={`grid place-items-center rounded-2xl p-1 ${avatar === id ? "bg-brand ring-2 ring-accent" : "bg-white/5 hover:bg-white/15"}`}><Avatar id={id} /></button>
                ))}
              </div>
            </fieldset>
            {error ? <ErrorNote>{t(errorKey(error))}</ErrorNote> : null}
            <Button type="submit" busy={busy} disabled={nickname.trim().length < 2} className="w-full !py-3.5 !text-base">{t("self.start")}</Button>
          </form>
        </Card>
      </section>
    );
  }

  if (!data) {
    return error ? <section className="m-auto w-full max-w-md"><ErrorNote>{t(errorKey(error))}</ErrorNote></section>
      : <p className="m-auto flex items-center gap-2 text-ink-muted"><Loader2 className="size-5" aria-hidden />{t("play.connecting")}</p>;
  }

  const s = data.state;
  const header = (
    <div className="mb-4 flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar id={data.you.avatar} />
        <div className="min-w-0">
          <p className="truncate font-semibold">{data.you.nickname}</p>
          <p className="text-sm text-ink-muted"><span className="font-mono text-lg font-bold tabular-nums text-ink">{s.points}</span> {t("play.pts")}</p>
        </div>
      </div>
    </div>
  );
  const fail = error ? <ErrorNote>{t(errorKey(error))}</ErrorNote> : null;

  if (s.phase === "ask") {
    const q = s.question;
    return (
      <section className="mx-auto w-full max-w-xl">
        {header}
        <div className="space-y-4">
          <p className="text-sm text-ink-muted">{t("self.progress").replace("{n}", String(q.index + 1)).replace("{total}", String(q.total))}</p>
          <TimerBar left={left} total={q.timeLimitSec || null} />
          <Card>
            <h1 className="text-xl font-bold sm:text-2xl">{q.text}</h1>
            {q.imageId ? <img src={mediaUrl(q.imageId)} alt="" className="mt-4 max-h-56 w-full rounded-2xl object-contain" /> : null}
          </Card>
          <div className="grid gap-3 sm:grid-cols-2">
            {q.options.map((o, i) => (
              <button key={o.id} type="button" disabled={busy || (left !== null && left <= 0)} onClick={() => void act("/api/self/answer", { optionId: o.id })}
                className={`${OPTION_STYLE[i % 4]!.bg} min-h-20 rounded-2xl px-4 py-4 text-white shadow-lg disabled:opacity-60`}>
                <OptionLabel option={o} index={i} />
              </button>
            ))}
          </div>
          {fail}
        </div>
      </section>
    );
  }

  if (s.phase === "feedback") {
    const v = s.verdict;
    return (
      <section className="mx-auto w-full max-w-xl">
        {header}
        <div className="space-y-4">
          {v.answered ? (
            <Verdict ok={v.correct}>{v.correct ? `${t("play.correct")} ${t("self.gained").replace("{n}", String(v.points))}` : t("play.wrong")}</Verdict>
          ) : <Verdict ok={false}>{t("self.timeUp")}</Verdict>}
          {v.correctOption ? (
            <Card>
              <p className="text-sm text-ink-muted">{t("self.correctAnswer")}</p>
              <p className="mt-1 font-semibold">{v.correctOption.text}</p>
            </Card>
          ) : null}
          {v.explanation ? <Card><p className="text-sm text-ink-muted">{t("play.explanation")}</p><p className="mt-1">{v.explanation}</p></Card> : null}
          <Button className="w-full !py-3.5 !text-base" disabled={busy} onClick={() => void act("/api/self/next", {})}>
            {s.last ? t("self.finish") : t("self.next")}
          </Button>
          {fail}
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto w-full max-w-xl space-y-6">
      <h1 className="text-center text-2xl font-bold">{t("self.result")}</h1>
      <Card className="text-center">
        <p className="text-5xl font-black tabular-nums">{s.points}</p>
        <p className="mt-2 text-lg">{t("self.scored").replace("{points}", String(s.points)).replace("{max}", String(s.maxPoints))}</p>
        <p className="mt-3 text-sm text-ink-muted">{t("self.correctOf").replace("{correct}", String(s.correctCount)).replace("{total}", String(s.total))}</p>
      </Card>
      <Button variant="ghost" className="w-full" onClick={() => navigate("/")}>{t("play.back")}</Button>
    </section>
  );
}

