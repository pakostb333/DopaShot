import { localizeError, useText } from "./language";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import AsciiAnimation from "./AsciiAnimation";
import { useSurfaceExit } from "./panelMotion";
import { CHAT_PROVIDERS, UI_COLORS, updateNicoSettings, useNicoSettings, type ChatProvider } from "./nicoSettings";
import "./ConsolePanel.css";
import "./ChatPanel.css";

type Message = { role: "user" | "assistant"; content: string };
const MAX_INPUT = 6000;

function messageFor(error: unknown) {
  return typeof error === "string" ? error : "Консоль недоступна. Попробуй ещё раз.";
}

export default function ChatPanel() {
  const t = useText();
  const { color, chatEnabled, chatPersona, chatModel, chatProvider } = useNicoSettings();
  const [chatWindow] = useState(getCurrentWindow);
  const [visible, setVisible] = useState(false);
  const [connection, setConnection] = useState(false);
  const [selectedProvider, setSelectedProvider] = useState(chatProvider);
  const [keyStatus, setKeyStatus] = useState<{ provider: ChatProvider; exists: boolean } | null>(null);
  const provider = connection ? selectedProvider : chatProvider;
  const hasKey = keyStatus?.provider === provider ? keyStatus.exists : null;
  const [saving, setSaving] = useState(false);
  const [modelDraft, setModelDraft] = useState<string | null>(null);
  const model = modelDraft ?? (hasKey && provider === chatProvider ? chatModel : "");
  const canSend = hasKey && Boolean(chatModel);
  const [draft, setDraft] = useState("");
  const [history, setHistory] = useState<Message[]>([]);
  const [pendingText, setPendingText] = useState("");
  const [error, setError] = useState("");
  const keyField = useRef<HTMLInputElement>(null);
  const messageField = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const errorMessage = useRef<HTMLParagraphElement>(null);
  const active = useRef<string | null>(null);
  const viewRevision = useRef(0);
  const surface = useRef<HTMLElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const { leave, cancelExit } = useSurfaceExit(visible);
  const { leave: leaveView, cancelExit: cancelViewExit } = useSurfaceExit(connection);

  const stop = useCallback(async () => {
    const id = active.current;
    if (!id) return;
    await invoke("chat_stop", { id });
  }, []);

  const clearChat = useCallback(() => {
    void stop().catch(() => {});
    active.current = null;
    setPendingText("");
    setHistory([]);
    setDraft("");
    setError("");
  }, [stop]);

  useEffect(() => {
    if (!chatEnabled) return;
    let active = true;
    void invoke<boolean>("chat_has_key", { provider }).then((exists) => {
      if (active) setKeyStatus({ provider, exists });
    }).catch((failure: unknown) => {
      if (!active) return;
      setKeyStatus({ provider, exists: false });
      setError(messageFor(failure));
    });
    return () => { active = false; };
  }, [chatEnabled, provider]);

  const showConnection = useCallback((show: boolean) => {
    viewRevision.current++;
    cancelExit();
    cancelViewExit();
    if (keyField.current) keyField.current.value = "";
    setConnection(show);
    setVisible(true);
  }, [cancelExit, cancelViewExit]);

  const switchChatView = async (show: boolean) => {
    if (show === connection) return;
    setError("");
    try {
      await leaveView(view.current, () => invoke("set_chat_connection", { connection: show }), {
        target: { transform: "translateY(3px)" }, duration: 100,
      });
    } catch (failure) {
      setError(messageFor(failure));
    }
  };

  useEffect(() => {
    setModelDraft(null);
    setSelectedProvider(chatProvider);
  }, [chatModel, chatProvider, connection, visible]);

  useEffect(() => {
    let activeListener = true;
    let received = false;
    const apply = (show: boolean) => {
      if (!chatEnabled || !activeListener) return;
      showConnection(show);
    };
    const subscription = chatWindow.listen<boolean>("nico-chat-open", ({ payload }) => {
      received = true;
      apply(payload);
    });
    void subscription.then(async () => {
      if (!chatEnabled || !activeListener || received) return;
      const [show, isVisible] = await Promise.all([invoke<boolean>("chat_connection"), chatWindow.isVisible()]);
      if (!received && isVisible) apply(show);
    }).catch(() => {
      if (activeListener) setError("Не удалось подключить окно консоли.");
    });
    return () => {
      activeListener = false;
      void subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [chatEnabled, chatWindow, showConnection]);

  const hide = useCallback(() => {
    cancelViewExit();
    if (keyField.current) keyField.current.value = "";
    void leave(surface.current, async () => {
      const revision = viewRevision.current;
      await chatWindow.hide();
      if (revision === viewRevision.current) setVisible(false);
    }, { duration: 185 }).catch(() => setError("Не удалось свернуть консоль."));
  }, [cancelViewExit, chatWindow, leave]);

  useEffect(() => {
    clearChat();
    if (!chatEnabled) hide();
  }, [chatEnabled, chatModel, chatProvider, chatPersona, clearChat, hide]);

  useLayoutEffect(() => {
    if (!visible) return;
    const field = connection ? keyField.current : messageField.current;
    (field && !field.disabled ? field : surface.current)?.focus({ preventScroll: true });
  }, [connection, visible]);

  useEffect(() => {
    const area = transcript.current;
    if (area) area.scrollTop = area.scrollHeight;
  }, [history, pendingText, connection, visible]);

  useEffect(() => {
    if (connection && error) errorMessage.current?.scrollIntoView({ block: "nearest" });
  }, [connection, error]);

  const saveConnection = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (saving || active.current) return;
    const nextModel = model.trim();
    if (!nextModel || !/^[!-~]+$/.test(nextModel)) {
      setError("Укажи идентификатор модели.");
      return;
    }
    const key = keyField.current?.value.trim();
    if (!key && !hasKey) {
      setError("Введи API-ключ выбранного провайдера.");
      return;
    }
    if (keyField.current) keyField.current.value = "";
    setSaving(true);
    setError("");
    try {
      if (key) {
        await invoke("chat_save_key", { provider, key });
        clearChat();
      }
      setKeyStatus({ provider, exists: true });
      updateNicoSettings({ chatModel: nextModel, chatProvider: provider });
      await switchChatView(false);
    } catch (failure) {
      setError(messageFor(failure));
    } finally {
      setSaving(false);
    }
  };

  const removeKey = async () => {
    if (saving || active.current) return;
    if (keyField.current) keyField.current.value = "";
    setSaving(true);
    setError("");
    try {
      await invoke("chat_remove_key", { provider });
      setKeyStatus({ provider, exists: false });
      if (provider === chatProvider) clearChat();
    } catch (failure) {
      setError(messageFor(failure));
    } finally {
      setSaving(false);
    }
  };

  const send = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const content = draft.trim();
    if (!chatEnabled || !canSend || !content || active.current) return;
    const id = crypto.randomUUID();
    const user: Message = { role: "user", content };
    active.current = id;
    setError("");
    setDraft("");
    setPendingText(content);
    try {
      const reply = await invoke<string>("chat_send", {
        id, provider: chatProvider, model: chatModel, history: [...history.slice(-20), user], persona: chatPersona,
      });
      if (active.current === id) {
        const answer: Message = { role: "assistant", content: reply };
        setHistory((previous) => [...previous, user, answer].slice(-100));
      }
    } catch (failure) {
      if (active.current === id) {
        setDraft(content);
        setError(messageFor(failure));
      }
    } finally {
      if (active.current === id) {
        active.current = null;
        setPendingText("");
        if (!connection) requestAnimationFrame(() => messageField.current?.focus());
      }
    }
  };

  if (!visible) return null;

  return (
    <main className="stage" data-ui-color={color} style={{ "--ui-accent": UI_COLORS[color].swatch } as CSSProperties}
      onKeyDown={(event) => {
        if (event.key === "Escape") hide();
      }}>
      <section ref={surface} tabIndex={-1} className="chat-panel console-panel panel-surface" aria-labelledby="chat-title">
        <AsciiAnimation mode="camera" />
        <header className="console-header"
          onMouseDown={(event) => {
            if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest("button")) return;
            event.preventDefault();
            void chatWindow.startDragging().catch(() => {});
          }}>
          <h1 id="chat-title">{connection ? t("Подключение", "Connection") : t("Консоль", "Console")}</h1>
          <div className="chat-actions">
            {!connection && <button type="button" onClick={() => void switchChatView(true)}
              aria-label={t("Настроить API-ключ", "API settings")}>[API]</button>}
            <button type="button" aria-label={t("Свернуть консоль", "Hide console")} title={t("Свернуть", "Hide")} onClick={hide}>[−]</button>
          </div>
        </header>
        <div ref={view} key={connection ? "connection" : "transcript"} className="chat-view ui-view-enter">
          {connection ? (
            <form className="chat-connection" onSubmit={(event) => void saveConnection(event)}>
              <label>
                Провайдер{hasKey ? t(" · ключ сохранён", " · key saved") : ""}
                <select value={selectedProvider} disabled={saving} onChange={(event) => {
                  const next = event.currentTarget.value as ChatProvider;
                  if (keyField.current) keyField.current.value = "";
                  setError("");
                  setKeyStatus(null);
                  setSelectedProvider(next);
                  setModelDraft(null);
                }}>
                  {Object.entries(CHAT_PROVIDERS).map(([id, option]) => (
                    <option key={id} value={id}>{option.label}</option>
                  ))}
                </select>
              </label>
              <label>
                {t("Модель", "Model")}
                <input value={model} onChange={(event) => setModelDraft(event.currentTarget.value)}
                  maxLength={120} required autoComplete="off" spellCheck={false} placeholder={t("Идентификатор модели", "Model ID")} />
              </label>
              <label>
                {hasKey ? t("Новый API-ключ (необязательно)", "New API key (optional)") : t("API-ключ", "API key")}
                <input ref={keyField} type="password" maxLength={512} required={hasKey === false}
                  autoComplete="off" spellCheck={false} />
              </label>
              <p className="chat-hint">{t("Ключ хранится в Windows.", "Windows stores the key.")} {t("Сообщения →", "Messages →")} {CHAT_PROVIDERS[provider].label}. {t("Возможны расходы.", "Charges may apply.")}</p>
              <div className="chat-actions">
                <button type="submit" disabled={saving || Boolean(pendingText) || hasKey === null}>{t("[сохранить]", "[save]")}</button>
                {hasKey && <button type="button" disabled={saving || Boolean(pendingText)}
                  onClick={() => void removeKey()}>{t("[удалить ключ]", "[delete key]")}</button>}
                <button type="button" disabled={saving} onClick={() => void switchChatView(false)}>{t("[назад]", "[back]")}</button>
              </div>
            </form>
          ) : (
            <>
              <div className="chat-transcript" ref={transcript} role="log" aria-label={t("Переписка", "Chat")}>
                {history.length === 0 && !pendingText && (
                  <p className="chat-hint">{hasKey === null ? t("Проверяю подключение…", "Checking…")
                    : canSend ? `${CHAT_PROVIDERS[chatProvider].label} · ${chatModel}${chatPersona ? t(" · образ Нико", " · Niko persona") : ""}`
                    : hasKey ? t("Укажи модель через [API].", "Set a model via [API].")
                    : t("Чтобы начать, добавь ключ через [API].", "Add a key via [API].")}</p>
                )}
                {history.map(({ role, content }, index) => (
                  <p className="chat-message" key={index}><b>{role === "user" ? ">" : chatPersona ? t("Нико:", "Niko:") : t("Модель:", "Model:")}</b> {content}</p>
                ))}
                {pendingText && <p className="chat-message"><b>&gt;</b> {pendingText}</p>}
            </div>
            <form className="chat-compose" onSubmit={(event) => void send(event)}>
              <label className="chat-entry">
                <span aria-hidden="true">&gt;</span>
                <textarea ref={messageField} aria-label={t("Сообщение", "Message")} placeholder={t("Напиши сообщение…", "Write a message…")}
                  rows={2} maxLength={MAX_INPUT} value={draft} disabled={!canSend || Boolean(pendingText)}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }} />
              </label>
              <div className="chat-actions">
                {pendingText ? <button type="button" onClick={() => void stop().catch((failure) => setError(messageFor(failure)))}>
                  [остановить]</button> : <button type="submit" disabled={!canSend || !draft.trim()}>{t("[отправить]", "[send]")}</button>}
                <button type="button" disabled={Boolean(pendingText) || (!history.length && !draft)}
                  onClick={clearChat}>{t("[новый чат]", "[new chat]")}</button>
                {pendingText && <span className="chat-hint" role="status">{t("Жду ответа…", "Waiting…")}</span>}
              </div>
            </form>
          </>
        )}
        </div>
        {error && <p ref={errorMessage} className="chat-error" role="alert">{localizeError(error, t)}</p>}
      </section>
    </main>
  );
}
