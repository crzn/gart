import { ArrowRight, Check, Copy, Flag, MonitorPlay, Pause, Play, Square, Trophy, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate, useParams } from "react-router-dom";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { loadGuest, projectorHref, takeGuestFromHash, type GuestGame } from "../guest";
import { errorKey } from "../errors";
import { SoundToggle } from "../audio/SoundToggle";
import { useGameSound } from "../audio/useGameSound";
import { LiveView } from "../game/LiveView";
import { BrandBar } from "../game/parts";
import { useGameSocket } from "../game/useGameSocket";
import { useLang, type MessageKey } from "../i18n";
import { Button, Card, ErrorNote } from "../ui";
import { SelfHostPage } from "./SelfHostPage";

interface GameInfo { id: string; pin: string; title: string; status: string }

/** Loads the game, then connects with a single-use ticket (a fresh one on every reconnect). */
function useControlledGame(id: string, role: "host" | "screen", guest: GuestGame | null) {
  const [game, setGame] = useState<GameInfo | null>(guest ? { id, pin: guest.pin, title: guest.title, status: "LOBBY" } : null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    if (guest) return; // a visitor's game: the server answers only to the host secret, so there is nothing to load
    let alive = true;
    api<{ game: GameInfo }>(`/api/games/${id}`).then((r) => { if (alive) setGame(r.game); }).catch((e) => { if (alive) setError(e); });
    return () => { alive = false; };
  }, [id, guest]);
  const socket = useGameSocket({
    pin: game && !["CANCELLED"].includes(game.status) ? game.pin : null,
    firstFrame: async () => {
      const { ticket } = guest
        ? await api<{ ticket: string }>(`/api/showcase/games/${id}/ticket`, { method: "POST", body: { role }, headers: { "x-host-token": guest.hostToken } })
        : await api<{ ticket: string }>(`/api/games/${id}/ticket`, { method: "POST", body: { role } });
      return role === "host" ? { t: "host.auth", d: { ticket } } : { t: "screen.attach", d: { ticket } };
    },
  });
  return { game, error, ...socket };
}

/** The address with the PIN already in it: copy it and send it in a messenger, nobody has to type the code. */
export function JoinLink({ pin }: { pin: string }) {
  const { t } = useLang();
  const [copied, setCopied] = useState(false);
  const url = `${location.origin}/play/${pin}`;
  async function copy() {
    try { await navigator.clipboard.writeText(url); }
    catch {
      // Clipboard API unavailable (plain http, old browser): select the text so Ctrl+C works.
      const el = document.getElementById("join-url");
      if (el) { const r = document.createRange(); r.selectNodeContents(el); const sel = getSelection(); sel?.removeAllRanges(); sel?.addRange(r); }
      return;
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-white/10 px-4 py-3 text-sm">
      <span className="text-ink-muted">{t("host.joinLink")}</span>
      <code id="join-url" className="select-all break-all rounded-lg bg-black/25 px-2 py-1 font-mono" data-testid="join-url">{url}</code>
      <button type="button" onClick={() => void copy()} className="inline-flex items-center gap-2 rounded-xl bg-white/10 px-3 py-1.5 font-medium hover:bg-white/20">
        {copied ? <Check className="size-4 text-emerald-300" aria-hidden /> : <Copy className="size-4" aria-hidden />}{copied ? t("host.copied") : t("host.copyLink")}
      </button>
    </div>
  );
}

/** Opens the host screen of a live game, or the results page of a self-paced quiz (no room, no host). */
export function HostPage() {
  const { t } = useLang();
  const { id = "" } = useParams();
  const [guest] = useState<GuestGame | null>(() => loadGuest(id));
  const [kind, setKind] = useState<"loading" | "self" | "live">(guest ? "live" : "loading");
  useEffect(() => {
    if (guest) return;
    let alive = true;
    // If the game cannot be read, the live page takes over and shows the usual message (or sends the person to sign in).
    api<{ game: { mode?: string } }>(`/api/games/${id}`)
      .then((r) => { if (alive) setKind(r.game.mode === "self" ? "self" : "live"); })
      .catch(() => { if (alive) setKind("live"); });
    return () => { alive = false; };
  }, [id, guest]);
  if (kind === "loading") return <p className="m-auto text-sm text-ink-muted">{t("admin.loading")}</p>;
  if (kind === "self") return <SelfHostPage id={id} />;
  return <LiveHostPage />;
}

function LiveHostPage() {
  const { t } = useLang();
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const { state: auth } = useAuth();
  const [guest] = useState<GuestGame | null>(() => loadGuest(id));
  const { game, error, state, dispatch, send } = useControlledGame(id, "host", guest);
  const sound = useGameSound(state);
  const [confirmEnd, setConfirmEnd] = useState(false);

  if (auth.status === "anonymous" && !guest) return <Navigate to="/login" replace state={{ from: `/host/${id}` }} />;
  if (error instanceof ApiError && error.status === 401 && !guest) return <Navigate to="/login" replace state={{ from: `/host/${id}` }} />;
  if (error) return <Notice title={t(errorKey(error))} />;
  if (!game) return <p className="m-auto text-sm text-ink-muted">{t("admin.loading")}</p>;
  if (game.status === "CANCELLED") return <Notice title={t("host.cancelled")} />;
  if (state.error === "replaced") return <Notice title={t("host.replaced")} />;
  if (state.conn === "failed") return <Notice title={t("play.noGame")} />;

  const snap = state.snap;
  const joinUrl = `${location.host}`;
  const q = snap?.question;
  const last = q ? q.index + 1 >= q.total : false;
  const s = snap?.state;
  const kick = (playerId: string) => { send({ t: "host.kick", d: { playerId } }); dispatch({ type: "removePlayer", playerId }); };
  const errText = state.error ? ((t(`ws.err.${state.error}` as MessageKey) as string | undefined) ?? t("ws.err.unknown")) : null;

  return (
    <section className="w-full space-y-5 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">{game.title} · PIN {game.pin}{state.conn === "reconnecting" ? ` · ${t("play.reconnecting")}` : ""}</p>
        <a href={projectorHref(guest, id)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-xl bg-white/10 px-3 py-2 text-sm hover:bg-white/20"><MonitorPlay className="size-4" aria-hidden />{t("host.projector")}</a>
      </div>
      {guest ? <p className="rounded-2xl bg-white/10 px-4 py-3 text-sm text-ink-muted">{t("guest.limitNote").replace("{n}", String(guest.maxPlayers))}</p> : null}
      <JoinLink pin={game.pin} />
      <SoundToggle sound={sound} />
      <Card><LiveView state={state} joinUrl={joinUrl} fx onKick={s === "LOBBY" ? kick : undefined} /></Card>
      {errText ? <ErrorNote>{errText}</ErrorNote> : null}
      {snap ? (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-slate-600 bg-slate-950/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]" data-testid="host-controls">
        <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-3 [&_button]:!px-5 [&_button]:!py-3 [&_button]:!text-base">
          {s === "LOBBY" && <>
            <Button onClick={() => send({ t: "host.start" })} disabled={snap.playerCount < 1}><Play className="size-4" aria-hidden />{t("host.start")}</Button>
            {snap.playerCount < 1 ? <span className="text-sm text-ink-muted">{t("host.needPlayer")}</span> : null}
            <Button variant="danger" onClick={() => { if (window.confirm(t("host.confirmCancel"))) void (guest ? api(`/api/showcase/games/${id}/cancel`, { method: "POST", headers: { "x-host-token": guest.hostToken } }) : api(`/api/games/${id}/cancel`, { method: "POST" })).then(() => navigate(guest ? "/showcase" : "/admin")); }}><XCircle className="size-4" aria-hidden />{t("host.cancel")}</Button>
          </>}
          {s === "QUESTION_ACTIVE" && <>
            <Button onClick={() => send({ t: "host.closeQuestion" })}><Square className="size-4" aria-hidden />{t("host.close")}</Button>
            {snap.paused ? <Button variant="ghost" onClick={() => send({ t: "host.resume" })}><Play className="size-4" aria-hidden />{t("host.resume")}</Button> : <Button variant="ghost" onClick={() => send({ t: "host.pause" })}><Pause className="size-4" aria-hidden />{t("host.pause")}</Button>}
          </>}
          {s === "QUESTION_RESULTS" && <>
            {snap.settings.leaderboardEnabled && !last ? <Button onClick={() => send({ t: "host.showLeaderboard" })}><Trophy className="size-4" aria-hidden />{t("host.leaderboard")}</Button> : null}
            <Button variant={snap.settings.leaderboardEnabled && !last ? "ghost" : "primary"} onClick={() => send({ t: "host.next" })}>{last ? <Flag className="size-4" aria-hidden /> : <ArrowRight className="size-4" aria-hidden />}{last ? t("host.finish") : t("host.next")}</Button>
          </>}
          {s === "LEADERBOARD" && <Button onClick={() => send({ t: "host.next" })}>{last ? <Flag className="size-4" aria-hidden /> : <ArrowRight className="size-4" aria-hidden />}{last ? t("host.finish") : t("host.next")}</Button>}
          {s === "FINISHED" && <Link to={guest ? "/showcase" : "/admin"} className="inline-flex items-center rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-on-brand">{guest ? t("guest.backToShowcase") : t("host.toAdmin")}</Link>}
          {(s === "QUESTION_ACTIVE" || s === "QUESTION_RESULTS" || s === "LEADERBOARD") && (
            confirmEnd
              ? <Button variant="danger" onClick={() => { send({ t: "host.end" }); setConfirmEnd(false); }}>{t("host.confirmEnd")}</Button>
              : <Button variant="ghost" onClick={() => setConfirmEnd(true)}>{t("host.end")}</Button>
          )}
        </div>
        </div>
      ) : null}
    </section>
  );
}

export function ScreenPage() {
  const { t } = useLang();
  const { id = "" } = useParams();
  const { state: auth } = useAuth();
  const [guest] = useState<GuestGame | null>(() => takeGuestFromHash(id));
  const { game, error, state } = useControlledGame(id, "screen", guest);
  const sound = useGameSound(state);
  if (!guest && (auth.status === "anonymous" || (error instanceof ApiError && error.status === 401))) return <Navigate to="/login" replace state={{ from: `/screen/${id}` }} />;
  if (error) return <Notice title={t(errorKey(error))} />;
  if (!game) return <p className="m-auto text-sm text-ink-muted">{t("admin.loading")}</p>;
  if (state.error === "replaced") return <Notice title={t("host.replaced")} />;
  return (
    <section className="w-full" data-testid="screen">
      {state.snap && state.snap.state !== "LOBBY" ? <p className="mb-4 text-right text-[2.2vmin] text-ink-muted">{t("host.joinAt")} {location.host} · PIN <b className="font-mono text-ink">{game.pin}</b></p> : null}
      <div className="mb-4"><BrandBar big to="/showcase" newTab /></div>
      <LiveView state={state} big fx joinUrl={location.host} />
      <div className="fixed bottom-4 right-4 opacity-60 hover:opacity-100 focus-within:opacity-100"><SoundToggle sound={sound} /></div>
    </section>
  );
}

function Notice({ title }: { title: string }) {
  return <section className="m-auto w-full max-w-md"><Card className="space-y-4 text-center"><h1 className="text-xl font-bold">{title}</h1><Link to="/admin" className="inline-block rounded-xl bg-white/10 px-4 py-2 text-sm hover:bg-white/20">{"←"}</Link></Card></section>;
}
