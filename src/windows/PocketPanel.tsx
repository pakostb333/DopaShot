import { useEffect, useRef, useState, type PointerEvent } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { localizeError, useText } from "./language";
import "./ConsolePanel.css";
import "./PocketPanel.css";

type PocketFile = { id: number; name: string; path: string; missing: boolean };
type DragGesture = { pointerId: number; x: number; y: number; ids: number[] };

export function PocketIcon() {
  return (
    <svg className="pet-menu-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path fill="currentColor" d="M2 3h12v8h-1v1h-1v1H4v-1H3v-1H2zm2 2v5h1v1h6v-1h1V5zM5 6h6v1H5z" />
    </svg>
  );
}

export default function PocketPanel({ onClose }: { onClose: () => void }) {
  const t = useText();
  const native = isTauri();
  const [files, setFiles] = useState<PocketFile[]>();
  const [selected, setSelected] = useState<Set<number>>(() => new Set());
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const gesture = useRef<DragGesture | null>(null);
  const operating = useRef(false);

  const report = (failure: unknown) => setError(typeof failure === "string" ? failure : "Карман недоступен.");

  useEffect(() => {
    if (!native) return;
    active.current = true;
    void invoke<PocketFile[]>("pocket_files").then((items) => {
      if (active.current) setFiles(items);
    }).catch((failure: unknown) => {
      if (active.current) report(failure);
    });
    return () => { active.current = false; };
  }, [native]);

  const drag = async (ids: number[]) => {
    operating.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const copied = await invoke<boolean>("drag_pocket_files", { ids });
      if (copied && active.current) onClose();
    } catch (failure) {
      if (!active.current) return;
      report(failure);
      // Refresh missing-file indicators if an original disappeared while the pocket was open.
      const items = await invoke<PocketFile[]>("pocket_files").catch(() => undefined);
      if (active.current && items) setFiles(items);
    } finally {
      operating.current = false;
      if (active.current) setBusy(false);
    }
  };

  const remove = async (id: number) => {
    if (operating.current) return;
    operating.current = true;
    setBusy(true);
    setError(undefined);
    try {
      await invoke("remove_from_pocket", { id });
      if (active.current) {
        setFiles((items) => items?.filter((item) => item.id !== id));
        setSelected((previous) => new Set([...previous].filter((entry) => entry !== id)));
      }
    } catch (failure) {
      if (active.current) report(failure);
    } finally {
      operating.current = false;
      if (active.current) setBusy(false);
    }
  };

  const dragHandle = (ids: number[]) => ({
    onPointerDown(event: PointerEvent<HTMLElement>) {
      if (event.button !== 0 || event.pointerType !== "mouse" || !ids.length || operating.current) return;
      event.preventDefault();
      const { pointerId, clientX: x, clientY: y } = event;
      event.currentTarget.setPointerCapture(pointerId);
      gesture.current = { pointerId, x, y, ids };
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
      const pending = gesture.current;
      if (!pending || pending.pointerId !== event.pointerId) return;
      if (!(event.buttons & 1)) {
        gesture.current = null;
        return;
      }
      if (Math.hypot(event.clientX - pending.x, event.clientY - pending.y) < 5) return;
      gesture.current = null;
      event.currentTarget.releasePointerCapture(event.pointerId);
      void drag(pending.ids);
    },
    onLostPointerCapture(event: PointerEvent<HTMLElement>) {
      if (gesture.current?.pointerId === event.pointerId) gesture.current = null;
    },
  });

  const available = files?.filter((file) => !file.missing) ?? [];
  const marked = available.filter((file) => selected.has(file.id));
  const group = marked.length ? marked : available;
  const groupLabel = marked.length ? t("Перетащить выбранные", "Drag selected") : t("Перетащить все", "Drag all");
  const dragFileLabel = t("Перетащить файл", "Drag file");

  return (
    <section className="pocket-panel console-panel panel-surface" role="dialog" aria-labelledby="pocket-title"
      aria-busy={busy} onKeyDown={(event) => {
        if (event.key === "Escape" && operating.current) event.stopPropagation();
      }}>
      <header className="console-header">
        <h1 id="pocket-title">{t("Карман", "Pocket")}{files?.length ? ` · ${files.length}` : ""}</h1>
        <button type="button" aria-label={t("Закрыть", "Close")} onClick={onClose} autoFocus>[×]</button>
      </header>
      <div className="pocket-body">
        {!native && <p role="status">{t("Только в приложении Windows", "Windows app only")}</p>}
        {native && !files && !error && <p role="status">{t("Загружаю…", "Loading…")}</p>}
        {files?.length === 0 && <p>{t("Перетащи файлы на Нико.", "Drop files on Niko.")}</p>}
        {files && files.length > 0 && (
          <ul className="pocket-list">
            {files.map((file) => (
              <li key={file.id} className="pocket-row" data-missing={file.missing || undefined}>
                <input type="checkbox" checked={selected.has(file.id) && !file.missing}
                  disabled={busy || file.missing}
                  aria-label={`${t("Выбрать", "Select")} ${file.name}`}
                  onChange={(event) => {
                    const checked = event.currentTarget.checked;
                    setSelected((previous) => {
                      const next = new Set(previous);
                      if (checked) next.add(file.id);
                      else next.delete(file.id);
                      return next;
                    });
                  }} />
                <span className="pocket-name" title={file.missing
                  ? t("Файл перемещён или удалён.", "File was moved or deleted.")
                  : `${dragFileLabel}: ${file.path}`}
                  {...dragHandle(file.missing ? [] : [file.id])}>{file.name}</span>
                <button type="button" disabled={busy} onClick={() => void remove(file.id)}
                  aria-label={`${t("Убрать из кармана", "Remove from pocket")}: ${file.name}`}
                  title={t("Убрать из кармана", "Remove from pocket")}>×</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {error && <p className="pocket-error" role="alert">{localizeError(error, t)}</p>}
      {group.length > 0 && (
        <footer className="pocket-footer">
          <span className="pocket-group-drag" {...dragHandle(group.map(({ id }) => id))}>
            ⠿ {groupLabel} ({group.length})
          </span>
        </footer>
      )}
    </section>
  );
}
