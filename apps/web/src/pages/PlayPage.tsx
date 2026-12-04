import { Loader2, LogOut, Pause, WifiOff } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AVATAR_IDS, isValidPin } from "@gart/shared";
import { Avatar, Board, Distribution, OPTION_STYLE, BrandBar, OptionLabel, Podium, QuizIntro, TimerBar, Verdict } from "../game/parts";
import { secondsLeft, secondsUntilStart } from "../game/reducer";
import { useGameSocket } from "../game/useGameSocket";
import { useLang, type MessageKey } from "../i18n";
import { mediaUrl } from "../image";
import { Button, Card, ErrorNote } from "../ui";
import { usePinCheck, type PinCheck } from "../game/usePinCheck";
import { SelfPlayPage } from "./SelfPlayPage";
import { useNow } from "../game/useNow";
import { SoundToggle } from "../audio/SoundToggle";
import { useGameSound } from "../audio/useGameSound";

const tokenKey = (pin: string) => `gart.player.${pin}`;
const readToken = (pin: string): string | null => { try { return localStorage.getItem(tokenKey(pin)); } catch { return null; } };
const writeToken = (pin: string, v: string | null) => { try { if (v) localStorage.setItem(tokenKey(pin), v); else localStorage.removeItem(tokenKey(pin)); } catch { /* storage unavailable */ } };

const FATAL = new Set(["game_over", "kicked"]);

/** A PIN either opens a live game (with a host) or a self-paced quiz (taken alone). The PIN tells which. */
export function PlayPage() {
  const { pin = "" } = useParams();
  const valid = isValidPin(pin);
  const exists = usePinCheck(valid ? pin : null);
  if (valid && exists.status === "ok" && exists.info?.selfPaced) return <SelfPlayPage pin={pin} info={exists.info} />;
  return <LivePlayPage pin={pin} exists={exists} />;
}

function LivePlayPage({ pin, exists }: { pin: string; exists: PinCheck }) {
  const { t } = useLang();
  const navigate = useNavigate();
  const valid = isValidPin(pin);
  const [nickname, setNickname] = useState("");
  const [avatar, setAvatar] = useState<string>(() => AVATAR_IDS[Math.floor(Math.random() * AVATAR_IDS.length)]!);
  const [joining, setJoining] = useState(false);

  // A link or QR code for a game that does not exist is turned away at once, before any connection is opened.
  const { state, dispatch, send } = useGameSocket({
    pin: valid && exists.status === "ok" && !(exists.info?.over && readToken(pin) === null) ? pin : null,
    firstFrame: async () => {
      const token = readToken(pin);
      return token ? { t: "player.resume", d: { playerToken: token } } : null;
    },
    fatal: (c) => FATAL.has(c),
  });
  const sound = useGameSound(state);
  const now = useNow(state.snap?.state === "QUESTION_ACTIVE" ? 200 : 1000);
  const snap = state.snap;
  const me = snap?.you;

  // Remember the token so a refresh or a dropped connection resumes the same player.
  useEffect(() => { if (state.identity) { writeToken(pin, state.identity.playerToken); setJoining(false); } }, [state.identity, pin]);
  useEffect(() => {
    if (state.error === "unknown_player") { writeToken(pin, null); dispatch({ type: "clearError" }); }
    if (state.error && state.error !== "unknown_player") setJoining(false);
  }, [state.error, pin, dispatch]);
  useEffect(() => { if (state.kicked || state.cancelled) writeToken(pin, null); }, [state.kicked, state.cancelled, pin]);

  const errText = (code: string | null): string | null => (code ? (t(`ws.err.${code}` as MessageKey) as string | undefined) ?? t("ws.err.unknown") : null);

  const q = snap?.question;
  const left = secondsLeft(state, now);
  const toStart = secondsUntilStart(state, now);
  const total = useMemo(() => (q && q.endsAt !== null ? Math.round((q.endsAt - q.startsAt) / 1000) : null), [q]);

  function join(e: FormEvent) {
    e.preventDefault();
    setJoining(true);
    dispatch({ type: "clearError" });
    send({ t: "player.join", d: { nickname: nickname.trim(), avatar } });
  }

  function answer(optionId: string) {
    if (!q || state.pending || snap?.yourAnswer || snap?.paused) return;
    dispatch({ type: "pending", optionId });
    send({ t: "answer.submit", d: { questionIdx: q.index, optionId } });
  }

  if (valid && exists.status === "missing") return <Notice title={t("play.noGame")} body={t("play.noGameHint")} action={<Button onClick={() => navigate("/")}>{t("play.back")}</Button>} />;
  if (valid && exists.status === "checking") return <p className="m-auto flex items-center gap-2 text-ink-muted"><Loader2 className="size-5" aria-hidden />{t("play.connecting")}</p>;
  // Someone who arrives after the game has ended gets a friendly closing screen instead of a nickname form.
  if (exists.status === "ok" && exists.info?.over && readToken(pin) === null) {
    return (
      <section className="m-auto w-full max-w-md space-y-6 text-center">
        <h1 className="text-2xl font-bold">{t("play.finished")}</h1>
        <p className="text-ink-muted">{exists.info.title}</p>
        <QuizIntro cover={exists.info.coverImageId} description={exists.info.description} />
        <p>{t("play.finishedLate")}</p>
        <Button className="w-full" onClick={() => navigate("/")}>{t("play.back")}</Button>
      </section>
    );
  }

  if (!valid) return <Notice title={t("play.badPin")} action={<Button onClick={() => navigate("/")}>{t("play.back")}</Button>} />;
  if (state.kicked) return <Notice title={t("play.kicked")} action={<Button onClick={() => navigate("/")}>{t("play.back")}</Button>} />;
  if (state.cancelled) return <Notice title={t("play.cancelled")} action={<Button onClick={() => navigate("/")}>{t("play.back")}</Button>} />;
  if (state.conn === "failed") return <Notice title={t("play.noGame")} body={t("play.noGameHint")} action={<Button onClick={() => navigate("/")}>{t("play.back")}</Button>} />;
  if (state.error === "game_over") return <Notice title={t("play.over")} action={<Button onClick={() => navigate("/")}>{t("play.back")}</Button>} />;
  const waiting = !snap && (!state.hello || (readToken(pin) !== null && !state.error));
  if (waiting) return <p className="m-auto flex items-center gap-2 text-ink-muted"><Loader2 className="size-5" aria-hidden />{t("play.connecting")}</p>;

  if (!snap || !me) {
    return (
      <section className="m-auto w-full max-w-md">
        <Card>
          <p className="text-sm text-ink-muted">{t("play.game")} · {pin}</p>
          <h1 className="mt-1 text-2xl font-bold">{snap?.title ?? (exists.status === "ok" ? exists.info?.title : undefined) ?? t("play.joinTitle")}</h1>
          <div className="mt-4"><QuizIntro cover={snap?.coverImageId ?? (exists.status === "ok" ? exists.info?.coverImageId : undefined)} description={snap?.description ?? (exists.status === "ok" ? exists.info?.description : undefined)} /></div>
          {state.helloCount !== null ? <p className="mt-4 text-center text-sm text-ink-muted" data-testid="join-count">{t("play.players")}: {state.helloCount}</p> : null}
          <form onSubmit={join} className="mt-6 space-y-5">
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
            <p className="text-center text-xs text-ink-muted"><a href="/privacy" target="_blank" rel="noreferrer" className="underline underline-offset-2">{t("priv.title")}</a></p>
            {state.error && state.error !== "unknown_player" ? <ErrorNote>{errText(state.error)}</ErrorNote> : null}
            <Button type="submit" busy={joining && !state.error} disabled={nickname.trim().length < 2} className="w-full !py-3.5 !text-base">{t("play.join")}</Button>
          </form>
        </Card>
      </section>
    );
  }

  // The sound switch sits in the top-right corner through the whole game; the points moved next to the name.
  const header = (
    <div className="mb-4 flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-3">
        <Avatar id={me.avatar} />
        <div className="min-w-0">
          <p className="truncate font-semibold">{me.nickname}</p>
          <p className="text-sm text-ink-muted"><span className="font-mono text-lg font-bold tabular-nums text-ink">{me.points}</span>{me.rank ? ` · #${me.rank}` : ""}</p>
        </div>
      </div>
      <SoundToggle sound={sound} size="lg" />
    </div>
  );
  const banner = state.conn === "reconnecting" ? <p role="status" className="mb-3 flex items-center gap-2 rounded-xl bg-amber-500/20 p-3 text-sm"><WifiOff className="size-4" aria-hidden />{t("play.reconnecting")}</p> : null;
  const paused = snap.paused ? <p role="status" className="mb-3 flex items-center gap-2 rounded-xl bg-white/15 p-3 text-sm font-medium"><Pause className="size-4" aria-hidden />{t("play.paused")}</p> : null;

  return (
    <section className="mx-auto w-full max-w-xl">
      {header}{banner}{paused}
      {snap.state === "LOBBY" && (
        <Card className="text-center">
          <div className="mb-5"><BrandBar /></div>
          <Avatar id={me.avatar} size="xl" />
          <h1 className="mt-4 text-2xl font-bold">{t("play.in")}</h1>
          <p className="mt-1 font-medium">{snap.title}</p>
          <div className="mt-4"><QuizIntro cover={snap.coverImageId} description={snap.description} /></div>
          <p className="mt-2 text-ink-muted">{t("play.waitStart")}</p>
          <p className="mt-6 text-sm text-ink-muted">{t("play.players")}: {snap.playerCount}</p>
        </Card>
      )}

      {snap.state === "QUESTION_ACTIVE" && q && (
        <div className="space-y-4">
          {snap.settings.showQuestionProgress ? <p className="text-sm text-ink-muted">{q.index + 1} / {q.total}</p> : null}
          {toStart > 0 && snap.settings.countdownSec > 0 ? (
            <Card className="text-center"><p className="text-ink-muted">{t("play.getReady")}</p><p className="mt-2 text-7xl font-black tabular-nums" aria-live="polite">{Math.ceil(toStart)}</p></Card>
          ) : (
            <>
              <TimerBar left={left} total={total} />
              <Card>
                <h1 className="text-xl font-bold sm:text-2xl">{q.text}</h1>
                {q.imageId ? <img src={mediaUrl(q.imageId)} alt="" className="mt-4 max-h-56 w-full rounded-2xl object-contain" /> : null}
              </Card>
              {snap.yourAnswer ? (
                <p role="status" className="rounded-2xl bg-white/10 p-4 text-center font-medium">{t("play.sent")}</p>
              ) : (
                <div className="grid gap-3 sm:grid-cols-2">
                  {q.options.map((o, i) => (
                    <button key={o.id} type="button" disabled={!!state.pending || snap.paused} onClick={() => answer(o.id)}
                      className={`${OPTION_STYLE[i % 4]!.bg} min-h-20 rounded-2xl px-4 py-4 text-white shadow-lg disabled:opacity-60`}>
                      <OptionLabel option={o} index={i} />
                    </button>
                  ))}
                </div>
              )}
              {state.reject && state.reject !== "duplicate" ? <ErrorNote>{t(`play.reject.${state.reject}` as MessageKey)}</ErrorNote> : null}
            </>
          )}
        </div>
      )}

      {snap.state === "QUESTION_RESULTS" && (
        <div className="space-y-4">
          {snap.results?.you ? (
            snap.results.you.answered ? (
              <Verdict ok={snap.results.you.correct}>{snap.results.you.correct ? `${t("play.correct")} +${snap.results.you.points}` : t("play.wrong")}</Verdict>
            ) : <Verdict ok={false}>{t("play.noAnswer")}</Verdict>
          ) : <p className="flex items-center gap-2 text-ink-muted"><Loader2 className="size-4" aria-hidden />{t("play.counting")}</p>}
          {snap.results && q && snap.settings.showCorrectAnswer ? <Card><Distribution options={q.options} results={snap.results} /></Card> : null}
          {snap.results?.explanation ? <Card><p className="text-sm text-ink-muted">{t("play.explanation")}</p><p className="mt-1">{snap.results.explanation}</p></Card> : null}
          <p className="text-center text-sm text-ink-muted">{t("play.waitNext")}</p>
        </div>
      )}

      {snap.state === "LEADERBOARD" && snap.leaderboard && (
        <div className="space-y-4">
          <h1 className="text-xl font-bold">{t("play.leaderboard")}</h1>
          <Board entries={snap.leaderboard.top.slice(0, 5)} meId={me.playerId} />
          {snap.leaderboard.you && !snap.leaderboard.top.slice(0, 5).some((e) => e.playerId === snap.leaderboard!.you!.playerId) ? <Board entries={[snap.leaderboard.you]} meId={snap.leaderboard.you.playerId} /> : null}
        </div>
      )}

      {snap.state === "FINISHED" && (
        <div className="space-y-6">
          <h1 className="text-center text-2xl font-bold">{t("play.finished")}</h1>
          {snap.final ? <Podium top={snap.final.top.slice(0, 3)} /> : null}
          <Card className="text-center">
            <p className="text-ink-muted">{t("play.yourPlace")}</p>
            <p className="mt-1 text-5xl font-black">#{snap.final?.you?.rank ?? me.rank ?? "–"}</p>
            <p className="mt-2 font-mono text-lg">{snap.final?.you?.points ?? me.points} {t("play.pts")}</p>
          </Card>
          <Button variant="ghost" className="w-full" onClick={() => { writeToken(pin, null); window.location.assign("/"); }}><LogOut className="size-4" aria-hidden />{t("play.leave")}</Button>
        </div>
      )}
    </section>
  );
}

function Notice({ title, body, action }: { title: string; body?: string; action: React.ReactNode }) {
  return (
    <section className="m-auto w-full max-w-md"><Card className="space-y-4 text-center"><h1 className="text-xl font-bold">{title}</h1>{body ? <p className="text-sm text-ink-muted">{body}</p> : null}{action}</Card></section>
  );
}
