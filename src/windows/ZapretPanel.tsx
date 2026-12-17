import { useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import AsciiAnimation from "./AsciiAnimation";
import { useText } from "./language";
import "./ConsolePanel.css";
import "./SettingsPanel.css";
import "./ZapretPanel.css";

type Phase = "off" | "starting" | "running" | "stopping";
type Snapshot = {
  folder: string | null;
  profiles: string[];
  profile: string | null;
  phase: Phase;
  issue: string | null;
};

const problems: Record<string, [string, string]> = {
  invalidFolder: ["Нужна папка Flowseal 2.x с профилями general*.bat.", "Choose a Flowseal 2.x folder with general*.bat profiles."],
  invalidProfile: ["Профиль не найден. Выбери папку заново.", "Profile not found. Choose the folder again."],
  inUse: ["Zapret уже запущен вне Нико.", "Zapret is already running outside Niko."],
  cancelled: ["Запуск отменён.", "Start cancelled."],
  launchFailed: ["Не удалось запустить Zapret.", "Could not start Zapret."],
  unexpectedExit: ["Zapret завершился.", "Zapret exited."],
  stopFailed: ["Не удалось остановить Zapret.", "Could not stop Zapret."],
  saveFailed: ["Не удалось сохранить папку или профиль.", "Could not save the folder or profile."],
};

export default function ZapretPanel({ onClose }: { onClose: () => void }) {
  const t = useText();
  const supported = isTauri() && /Windows/i.test(navigator.userAgent);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [selection, setSelection] = useState("");
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const [error, setError] = useState("");
  const phase = snapshot?.phase ?? "off";
  const running = phase !== "off";
  const profile = snapshot?.profiles.includes(selection) ? selection : snapshot?.profile ?? "";

  useEffect(() => {
    if (!supported || busy) return;
    let active = true;
    let timer: number | undefined;
    const refresh = async () => {
      try {
        const next = await invoke<Snapshot>("zapret_state");
        if (!active || operation.current) return;
        setSnapshot(next);
        if (next.phase !== "off") timer = window.setTimeout(refresh, 700);
      } catch (reason) {
        if (active && !operation.current) setError(String(reason));
      }
    };
    void refresh();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [supported, busy, phase]);

  async function change(command: "zapret_choose_folder" | "zapret_forget_folder" | "zapret_start" | "zapret_stop") {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setError("");
    try {
      const next = await invoke<Snapshot>(command, command === "zapret_start" ? { profile } : undefined);
      setSnapshot(next);
      if (next.folder !== snapshot?.folder) {
        setSelection(next.profile ?? "");
      }
    } catch (reason) {
      setError(String(reason));
    } finally {
      operation.current = false;
      setBusy(false);
    }
  }

  const issue = error || snapshot?.issue;
  const problem = issue ? problems[issue] ?? ["Zapret недоступен.", "Zapret is unavailable."] : null;
  const status = {
    off: t("Выключен", "Off"),
    starting: t("Запускается…", "Starting…"),
    running: t("Запущен", "Running"),
    stopping: t("Останавливается…", "Stopping…"),
  }[phase];

  return (
    <section className="settings-panel zapret-panel console-panel panel-surface" role="dialog" aria-labelledby="zapret-title">
      <AsciiAnimation mode="camera" />
      <header className="console-header">
        <h1 id="zapret-title">Zapret</h1>
        <div className="zapret-header-actions">
          <div className="zapret-help">
            <button type="button" aria-label={t("Как подключить", "How to connect")} aria-describedby="zapret-help">[?]</button>
            <div className="zapret-tooltip" id="zapret-help" role="tooltip">
              {t(
                "Выбери папку своей сборки Flowseal 2.x, где лежат general.bat и bin. Выбери профиль, нажми «Включить» и подтверди запрос Windows.",
                "Choose your Flowseal 2.x folder containing general.bat and bin. Pick a profile, select Enable, and confirm the Windows prompt.",
              )}
            </div>
          </div>
          <button type="button" aria-label={t("Закрыть", "Close")} onClick={onClose}>[×]</button>
        </div>
      </header>
      {supported ? (
        <>
          <div className="zapret-row zapret-folder">
            <span className="zapret-path" title={snapshot?.folder ?? undefined}>
              {snapshot?.folder ?? t("Папка не выбрана", "No folder selected")}
            </span>
            <button type="button" onClick={() => void change("zapret_choose_folder")} disabled={busy || running}>
              {t("Выбрать…", "Browse…")}
            </button>
            {snapshot?.folder && (
              <button className="zapret-forget" type="button" aria-label={t("Забыть папку", "Forget folder")}
                onClick={() => void change("zapret_forget_folder")} disabled={busy}>
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2 4h12v1H2zm4-2h4v1H6zM4 6h1v7h6V6h1v8H4zm2 0h1v6H6zm3 0h1v6H9z" fill="currentColor" />
                </svg>
              </button>
            )}
          </div>
          <label className="zapret-row">
            {t("Профиль", "Profile")}
            <span className="settings-color">
              <select value={profile} disabled={busy || running || !profile}
                onChange={(event) => {
                  setSelection(event.currentTarget.value);
                  setError("");
                }}>
                {!profile && <option value="">—</option>}
                {snapshot?.profiles.map((name) => <option key={name} value={name}>{name.replace(/\.bat$/i, "")}</option>)}
              </select>
              <span aria-hidden="true">▾</span>
            </span>
          </label>
          <footer className="zapret-row zapret-footer">
            <span role="status" data-running={phase === "running" || undefined}>{snapshot ? status : "…"}</span>
            <button type="button" disabled={busy || phase === "stopping" || (!running && !profile)}
              onClick={() => void change(running ? "zapret_stop" : "zapret_start")}>
              {running ? t("Выключить", "Disable") : t("Включить", "Enable")}
            </button>
          </footer>
          {problem && <p className="zapret-problem" role="alert">{t(...problem)}</p>}
        </>
      ) : <p className="zapret-problem">{t("Доступно в приложении для Windows.", "Available in the Windows app.")}</p>}
    </section>
  );
}
