import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import AsciiAnimation from "./AsciiAnimation";
import { useText } from "./language";
import "./ConsolePanel.css";
import "./DownloadsPanel.css";

const categories = ["duplicate", "installer", "image", "document", "archive"] as const;
type Category = typeof categories[number];
type Suggestion = {
  id: number;
  name: string;
  target: string;
  category: Category;
  original: string | null;
};
type Preview = { revision: number; items: Suggestion[] };
type Outcome = { moved: number; skipped: string[] };

export default function DownloadsPanel({ onClose }: { onClose: () => void }) {
  const t = useText();
  const native = isTauri();
  const active = useRef(false);
  const [preview, setPreview] = useState<Preview>();
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [busy, setBusy] = useState<"scan" | "move" | null>(native ? "scan" : null);
  const [error, setError] = useState<"scan" | "move">();
  const [outcome, setOutcome] = useState<Outcome>();

  const refresh = useCallback(async () => {
    setBusy("scan");
    setError(undefined);
    setPreview(undefined);
    setSelected(new Set());
    try {
      const next = await invoke<Preview>("scan_downloads");
      if (active.current) setPreview(next);
    } catch {
      if (active.current) setError("scan");
    } finally {
      if (active.current) setBusy(null);
    }
  }, []);

  useEffect(() => {
    active.current = true;
    const timer = native ? window.setTimeout(() => void refresh(), 0) : undefined;
    return () => {
      active.current = false;
      window.clearTimeout(timer);
    };
  }, [native, refresh]);

  const move = async () => {
    if (!preview || !selected.size || busy) return;
    setBusy("move");
    setOutcome(undefined);
    try {
      const result = await invoke<Outcome>("organize_downloads", {
        revision: preview.revision,
        ids: [...selected],
      });
      if (!active.current) return;
      setOutcome(result);
      await refresh();
    } catch {
      if (!active.current) return;
      setPreview(undefined);
      setSelected(new Set());
      setError("move");
      setBusy(null);
    }
  };

  const toggle = (ids: number[], checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const labels: Record<Category, string> = {
    duplicate: t("Дубликаты", "Duplicates"),
    installer: t("Старые установщики", "Old installers"),
    image: t("Изображения", "Images"),
    document: t("Документы", "Documents"),
    archive: t("Архивы", "Archives"),
  };
  const status = !native ? t("Только в приложении Windows", "Windows app only")
    : busy === "scan" ? t("Сканирую…", "Scanning…")
    : busy === "move" ? t("Перемещаю…", "Moving…")
    : error === "scan" ? t("Не удалось прочитать папку", "Couldn't read Downloads")
    : error === "move" ? t("Не удалось переместить. Обнови список.", "Couldn't move files. Refresh the list.")
    : preview?.items.length === 0 ? t("Нечего разбирать", "Nothing to sort")
    : undefined;

  return (
    <section className="downloads-panel console-panel panel-surface" role="dialog" aria-labelledby="downloads-title">
      <AsciiAnimation mode="camera" />
      <header className="console-header">
        <h1 id="downloads-title">{t("Загрузки", "Downloads")}</h1>
        <button type="button" aria-label={t("Закрыть", "Close")} title={t("Закрыть", "Close")}
          onClick={onClose} autoFocus>[×]</button>
      </header>
      <div className="downloads-body">
        {status && <p className="downloads-status" role="status">{status}</p>}
        <fieldset className="downloads-groups" disabled={busy !== null} aria-busy={busy !== null}>
          <legend className="downloads-sr-only">{t("Файлы для перемещения", "Files to move")}</legend>
          {categories.map((category) => {
            const items = preview?.items.filter((item) => item.category === category);
            if (!items?.length) return null;
            const ids = items.map(({ id }) => id);
            const count = ids.filter((id) => selected.has(id)).length;
            const folder = items[0].target.split("/")[0];
            return (
              <section className="downloads-group" key={category} aria-label={labels[category]}>
                <label className="downloads-group-title"
                  title={category === "installer" ? t("Возраст от 90 дней", "At least 90 days old") : undefined}>
                  <input type="checkbox" checked={count === ids.length}
                    ref={(input) => { if (input) input.indeterminate = count > 0 && count < ids.length; }}
                    onChange={(event) => toggle(ids, event.currentTarget.checked)} />
                  <span>{labels[category]} ({ids.length})</span>
                  <span className="downloads-target">→ {folder}/</span>
                </label>
                {items.map((item) => {
                  const targetName = item.target.slice(folder.length + 1);
                  return (
                    <label className="downloads-file" key={item.id} title={`${item.name} → ${item.target}`}>
                      <input type="checkbox" checked={selected.has(item.id)}
                        onChange={(event) => toggle([item.id], event.currentTarget.checked)} />
                      <span>
                        <span className="downloads-filename">{item.name}</span>
                        {targetName !== item.name && <small className="downloads-filename">→ {targetName}</small>}
                        {item.original !== null && <small className="downloads-filename"
                          title={item.original}>{t("Копия:", "Copy of:")} {item.original}</small>}
                      </span>
                    </label>
                  );
                })}
              </section>
            );
          })}
        </fieldset>
      </div>
      {outcome && <div className="downloads-result">
        <span role="status">{t("Перемещено:", "Moved:")} {outcome.moved}</span>
        {outcome.skipped.length > 0 && <details>
          <summary>{t("Пропущено:", "Skipped:")} {outcome.skipped.length}</summary>
          <ul>{outcome.skipped.map((name, index) => <li key={index}>{name}</li>)}</ul>
        </details>}
      </div>}
      <footer className="downloads-footer">
        <button type="button" disabled={!native || busy !== null} onClick={() => {
          setOutcome(undefined);
          void refresh();
        }}>[ {t("Обновить", "Refresh")} ]</button>
        <button type="button" disabled={!selected.size || busy !== null}
          onClick={() => void move()}>[ {t("Переместить", "Move")}{selected.size ? ` (${selected.size})` : ""} ]</button>
      </footer>
    </section>
  );
}
