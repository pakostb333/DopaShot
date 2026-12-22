import { useRef, useState, type CSSProperties } from "react";
import { useText } from "./language";
import type { Portrait } from "./nicoSprites";
import "./ConsolePanel.css";

const emotions = {
  idle: ["Спокойствие", "Neutral"],
  speak: ["Разговор", "Speaking"],
  startled: ["Испуг", "Startled"],
  surprised: ["Удивление", "Surprise"],
  sleep: ["Сон", "Sleeping"],
  petting: ["Поглаживание", "Petting"],
  exitYes: ["Беспокойство", "Worried"],
  exitNo: ["Довольство", "Content"],
  quitting: ["Грусть", "Sadness"],
} satisfies Record<Exclude<Portrait, "yawn">, [string, string]>;

export type PreviewEmotion = keyof typeof emotions;

export function isPreviewEmotion(value: unknown): value is PreviewEmotion {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(emotions, value);
}

type Props = {
  native: boolean;
  onPreview: (emotion: PreviewEmotion | null) => void;
  onClose: () => void;
};

export default function DeveloperPanel({ native, onPreview, onClose }: Props) {
  const t = useText();
  const [selected, setSelected] = useState<PreviewEmotion | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number }>();
  const surface = useRef<HTMLElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);

  const select = (emotion: PreviewEmotion | null) => {
    setSelected(emotion);
    onPreview(emotion);
  };

  return (
    <section ref={surface} className="developer-panel console-panel panel-surface"
      data-preview={!native || undefined} role="dialog" aria-labelledby="developer-title"
      style={position && { "--dev-x": `${position.x}px`, "--dev-y": `${position.y}px` } as CSSProperties}>
      <header className="console-header" tabIndex={-1}
        onPointerDown={(event) => {
          if (native || event.button !== 0 || !event.isPrimary || !surface.current
            || (event.target instanceof Element && event.target.closest("button"))) return;
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          const { left, top } = surface.current.getBoundingClientRect();
          drag.current = { id: event.pointerId, x: event.clientX - left, y: event.clientY - top };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const offset = drag.current;
          if (offset?.id !== event.pointerId || !surface.current) return;
          const { offsetWidth, offsetHeight } = surface.current;
          setPosition({
            x: Math.max(0, Math.min(window.innerWidth - offsetWidth, event.clientX - offset.x)),
            y: Math.max(0, Math.min(window.innerHeight - offsetHeight, event.clientY - offset.y)),
          });
        }}
        onLostPointerCapture={() => { drag.current = null; }}>
        <h1 id="developer-title">{t("Консоль разраба", "Dev console")}</h1>
        <button type="button" aria-label={t("Закрыть", "Close")} onClick={onClose} autoFocus>[×]</button>
      </header>
      <ul className="developer-emotions" aria-label={t("Эмоции Нико", "Niko’s emotions")}>
        {Object.keys(emotions).filter(isPreviewEmotion).map((emotion) => (
          <li key={emotion}>
            <button type="button" aria-pressed={selected === emotion} onClick={() => select(emotion)}>
              {t(...emotions[emotion])}
            </button>
          </li>
        ))}
      </ul>
      <button className="developer-reset" type="button" onClick={() => select(null)}>
        {t("Сбросить эмоцию", "Reset emotion")}
      </button>
    </section>
  );
}
