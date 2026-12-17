import { useText } from "./language";
import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import "./ChatPanel.css";

export default function ChatDock() {
  const t = useText();
  const [unavailable, setUnavailable] = useState(false);

  const open = async (connection: boolean) => {
    setUnavailable(false);
    try {
      await invoke("open_chat", { connection });
    } catch {
      setUnavailable(true);
    }
  };

  return (
    <div className="chat-dock" role="group" aria-label={t("Консоль Нико", "Niko console")}>
      <button type="button" className="chat-dock-line" aria-label={t("Развернуть консоль", "Open console")} title={t("Развернуть консоль", "Open console")}
        onClick={() => void open(false)}>
        <span aria-hidden="true">&gt;_</span>
        {unavailable && <span role="status">{t("Недоступна", "Unavailable")}</span>}
      </button>
      <button type="button" className="chat-dock-key" aria-label={t("Настроить API-ключ", "API settings")} title={t("Настроить API-ключ", "API settings")}
        onClick={() => void open(true)}>
        <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
          <path fill="currentColor" d="M5 2h4v1h2v2h1v4h-1v1h-2v1H7v2H5v2H2v-3l4-4H4V6H3V4h1V3h1zm2 2v3h3V4z" />
        </svg>
      </button>
    </div>
  );
}
