import { Check, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import { errorKey } from "../errors";
import { Avatar } from "../game/parts";
import { useLang } from "../i18n";
import { Button, Card, ErrorNote } from "../ui";
import { JoinLink } from "./HostPage";

interface GameInfo { id: string; pin: string; title: string; status: string }
interface Attempt { nickname: string; avatar: string; done: boolean; answered: number; total: number; points: number; maxPoints: number; correctCount: number }

/** The host page of a self-paced quiz: the link, and how far each player has got. Nothing is driven from here. */
export function SelfHostPage({ id }: { id: string }) {
  const { t } = useLang();
  const navigate = useNavigate();
  const [game, setGame] = useState<GameInfo | null>(null);
  const [attempts, setAttempts] = useState<Attempt[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api<{ game: GameInfo }>(`/api/games/${id}`).then((r) => { if (alive) setGame(r.game); }).catch((e) => { if (alive) setError(e); });
    return () => { alive = false; };
  }, [id]);

  // The list refreshes every few seconds while the page is open.
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const r = await api<{ attempts: Attempt[] }>(`/api/games/${id}/attempts`);
        if (alive) setAttempts(r.attempts);
      } catch (e) {
        if (alive) setError(e);
      }
      if (alive) timer = setTimeout(() => void poll(), 3000);
    };
    void poll();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [id]);

  async function close() {
    setBusy(true);
    try {
      await api(`/api/games/${id}/cancel`, { method: "POST" });
      setGame((g) => (g ? { ...g, status: "FINISHED" } : g));
      setConfirm(false);
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  }

  if (error && !game) return <section className="m-auto w-full max-w-md"><Card className="space-y-4 text-center"><ErrorNote>{t(errorKey(error))}</ErrorNote><Link to="/admin" className="inline-block rounded-xl bg-white/10 px-4 py-2 text-sm hover:bg-white/20">{"←"}</Link></Card></section>;
  if (!game) return <p className="m-auto text-sm text-ink-muted">{t("admin.loading")}</p>;

  const closed = game.status !== "LOBBY";
  const done = (attempts ?? []).filter((a) => a.done).length;

  return (
    <section className="w-full space-y-5 pb-24">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-muted">{game.title} · PIN {game.pin} · {t("self.hostTitle")}</p>
        <Link to="/admin" className="inline-flex items-center rounded-xl bg-white/10 px-3 py-2 text-sm hover:bg-white/20">{t("host.toAdmin")}</Link>
      </div>
      <p className="text-sm text-ink-muted">{t("self.hostHint")}</p>
      {!closed ? <JoinLink pin={game.pin} /> : <p className="rounded-2xl bg-white/10 px-4 py-3 text-sm">{t("self.closed")}</p>}

      <Card>
        <p className="mb-4 text-sm text-ink-muted" data-testid="self-count">{t("self.count").replace("{n}", String(attempts?.length ?? 0)).replace("{done}", String(done))}</p>
        {attempts && attempts.length === 0 ? <p className="text-ink-muted">{t("self.none")}</p> : null}
        {attempts && attempts.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm" data-testid="self-results">
              <thead className="text-ink-muted">
                <tr><th className="py-2 pr-3 font-medium">{t("self.colPlayer")}</th><th className="py-2 pr-3 font-medium">{t("self.colProgress")}</th><th className="py-2 pr-3 font-medium">{t("self.colPoints")}</th><th className="py-2 font-medium">{t("self.colCorrect")}</th></tr>
              </thead>
              <tbody>
                {attempts.map((a, i) => (
                  <tr key={i} className="border-t border-white/10">
                    <td className="py-2 pr-3"><span className="inline-flex items-center gap-2"><Avatar id={a.avatar} size="sm" /><span className="font-medium">{a.nickname}</span></span></td>
                    <td className="py-2 pr-3">{a.done ? <span className="inline-flex items-center gap-1 text-emerald-300"><Check className="size-4" aria-hidden />{t("self.finished")}</span> : `${a.answered} / ${a.total} · ${t("self.inProgress")}`}</td>
                    <td className="py-2 pr-3 font-mono tabular-nums">{a.points} / {a.maxPoints}</td>
                    <td className="py-2 font-mono tabular-nums">{a.correctCount} / {a.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>

      {error ? <ErrorNote>{t(errorKey(error))}</ErrorNote> : null}

      {!closed ? (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-slate-600 bg-slate-950/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-3 [&_button]:!px-5 [&_button]:!py-3 [&_button]:!text-base">
            {confirm ? (
              <Button variant="danger" busy={busy} onClick={() => void close()}>{t("self.close")}</Button>
            ) : (
              <Button variant="danger" onClick={() => setConfirm(true)}><XCircle className="size-4" aria-hidden />{t("self.close")}</Button>
            )}
            {confirm ? <span className="text-sm text-ink-muted">{t("self.confirmClose")}</span> : null}
            <Button variant="ghost" onClick={() => navigate("/admin")}>{t("host.toAdmin")}</Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}

