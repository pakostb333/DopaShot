import { localizeError, useText, type Text } from "./language";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import AsciiAnimation from "./AsciiAnimation";
import "./CameraPanel.css";

type PhotoMetadata = {
  name: string;
  width: number;
  height: number;
  format: string;
  bytes: number;
  date: string | null;
  camera: string | null;
  hasGps: boolean | null;
  animated: boolean;
  shooting: {
    iso: number | null;
    exposureSeconds: number | null;
    aperture: number | null;
    focalLengthMm: number | null;
    flashFired: boolean | null;
    lens: string | null;
    orientation: number | null;
    software: string | null;
  };
};

type Reading = { kind: "loading" } | { kind: "ready"; photo: PhotoMetadata } | { kind: "error"; message: string };
type Saving = { kind: "idle" | "saving" } | { kind: "saved"; path: string } | { kind: "error"; message: string };

const orientationLabels: [string, string][] = [
  ["", ""], ["Обычная", "Normal"], ["Отражение по горизонтали", "Flip horizontally"], ["180°", "180°"],
  ["Отражение по вертикали", "Flip vertically"], ["Отражение по главной диагонали", "Transpose"],
  ["90° вправо", "90° right"], ["Отражение по побочной диагонали", "Transverse"], ["90° влево", "90° left"],
];

function fileSize(bytes: number, t: Text, decimal: Intl.NumberFormat) {
  if (bytes >= 1_000_000) return `${decimal.format(bytes / 1_000_000)} ${t("МБ", "MB")}`;
  if (bytes >= 1000) return `${decimal.format(bytes / 1000)} ${t("КБ", "KB")}`;
  return `${bytes} ${t("Б", "B")}`;
}

function exposureLabel(exposure: number, seconds: Intl.NumberFormat) {
  const reciprocal = 1 / exposure;
  const denominator = Math.round(reciprocal);
  return exposure < 1 && Math.abs(reciprocal - denominator) < .005
    ? `1/${denominator}`
    : seconds.format(exposure);
}

function photoDetails(shooting: PhotoMetadata["shooting"], t: Text, decimal: Intl.NumberFormat): [string, string | null][] {
  const seconds = new Intl.NumberFormat(t("ru", "en"), { maximumSignificantDigits: 4 });
  const orientation = shooting.orientation === null ? undefined : orientationLabels[shooting.orientation];
  return [
    ["ISO", shooting.iso === null ? null : String(shooting.iso)],
    [t("Выдержка", "Shutter"), shooting.exposureSeconds === null ? null : `${exposureLabel(shooting.exposureSeconds, seconds)} ${t("с", "s")}`],
    [t("Диафрагма", "Aperture"), shooting.aperture === null ? null : `f/${decimal.format(shooting.aperture)}`],
    [t("Фокусное", "Focal length"), shooting.focalLengthMm === null ? null : `${decimal.format(shooting.focalLengthMm)} ${t("мм", "mm")}`],
    [t("Вспышка", "Flash"), shooting.flashFired === null ? null : shooting.flashFired ? t("Сработала", "Fired") : t("Не сработала", "Did not fire")],
    [t("Объектив", "Lens"), shooting.lens],
    [t("Ориентация", "Orientation"), orientation ? t(...orientation) : null],
    [t("Программа", "Software"), shooting.software],
  ];
}

export default function CameraPanel({ source, onClose }: { source: string; onClose: () => void }) {
  const t = useText();
  const decimal = new Intl.NumberFormat(t("ru", "en"), { maximumFractionDigits: 2 });
  const panel = useRef<HTMLElement>(null);
  const [reading, setReading] = useState<Reading>({ kind: "loading" });
  const [saving, setSaving] = useState<Saving>({ kind: "idle" });
  const [showDetails, setShowDetails] = useState(false);
  const details = reading.kind === "ready" ? photoDetails(reading.photo.shooting, t, decimal).filter(([, value]) => value !== null) : [];

  useEffect(() => {
    panel.current?.focus();
  }, []);

  useEffect(() => {
    let active = true;
    void invoke<PhotoMetadata>("inspect_photo_metadata", { source }).then((photo) => {
      if (active) setReading({ kind: "ready", photo });
    }).catch((error: unknown) => {
      if (active) setReading({ kind: "error", message: typeof error === "string" ? error : "Не удалось прочитать фото." });
    });
    return () => { active = false; };
  }, [source]);

  async function saveCopy() {
    if (saving.kind === "saving") return;
    setSaving({ kind: "saving" });
    try {
      const path = await invoke<string>("save_clean_photo", { source });
      setSaving({ kind: "saved", path });
    } catch (error) {
      setSaving({ kind: "error", message: typeof error === "string" ? error : "Не удалось сохранить копию." });
    }
  }

  return (
    <section ref={panel} tabIndex={-1} className="camera-panel camera-inspector panel-surface"
      role="dialog" aria-label={t("Метаданные фото", "Photo metadata")}>
      <AsciiAnimation mode="camera" />
      <div className="camera-hud">
        <div className="camera-console">
          {reading.kind === "loading" && <p role="status">{t("Читаю фото…", "Reading photo…")}</p>}
          {reading.kind === "error" && <p role="status">{localizeError(reading.message, t)}</p>}
          {reading.kind === "ready" && (
            <>
              <p className="camera-file-summary" title={reading.photo.name}>
                {reading.photo.width} × {reading.photo.height} · {reading.photo.format === "jpg" ? "JPEG" : reading.photo.format.toUpperCase()} · {fileSize(reading.photo.bytes, t, decimal)}
              </p>
              <dl className="camera-details">
                <div><dt>{t("Дата:", "Date:")}</dt><dd>{reading.photo.date ?? "—"}</dd></div>
                <div><dt>{t("Камера:", "Camera:")}</dt><dd>{reading.photo.camera ?? "—"}</dd></div>
                <div><dt>GPS:</dt>
                  <dd>{reading.photo.hasGps === null ? t("EXIF не читается", "EXIF unavailable") : reading.photo.hasGps ? t("Координаты записаны", "Coordinates found") : t("Нет в EXIF", "Not in EXIF")}</dd>
                </div>
              </dl>
              <div className="ui-disclosure" hidden={!showDetails} inert={!showDetails} id="camera-extra-details">
                <dl className="camera-details camera-extra-details">
                  {details.map(([label, value]) => <div key={label}><dt>{label}:</dt><dd>{value}</dd></div>)}
                </dl>
              </div>
            </>
          )}
          {saving.kind === "saving" && <p role="status">{t("Сохраняю…", "Saving…")}</p>}
          {saving.kind === "saved" && <p role="status" title={saving.path}>{t("Сохранено:", "Saved:")} {saving.path.split(/[\\/]/).pop()}</p>}
          {saving.kind === "error" && <p role="status">{localizeError(saving.message, t)}</p>}
        </div>
        <div className="camera-actions">
          {details.length > 0 && (
            <button type="button" aria-label={t("Подробнее о снимке", "Photo details")} title={t("Подробнее о снимке", "Photo details")}
              aria-expanded={showDetails} aria-controls="camera-extra-details"
              onClick={() => setShowDetails((current) => !current)}>
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path fill="currentColor" d="M7 3h2v2H7zm-1 4h3v5h1v2H6v-2h1V9H6z" />
              </svg>
            </button>
          )}
          {reading.kind === "ready" && (
            <button type="button" aria-label={t("Сохранить PNG без метаданных", "Save PNG without metadata")}
              title={reading.photo.animated ? t("Очистка доступна только для статичных фото", "Still images only") : t("Сохранить PNG без метаданных", "Save PNG without metadata")}
              disabled={reading.photo.animated || saving.kind === "saving"} onClick={() => void saveCopy()}>
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <path fill="currentColor" d="M7 2h2v1h1v1h1v1h1v2h-2V6H9v5H7V6H6v1H4V5h1V4h1V3h1zm-4 9h2v2h6v-2h2v4H3z" />
              </svg>
            </button>
          )}
          <button type="button" aria-label={t("Закрыть метаданные", "Close photo metadata")} title={t("Закрыть", "Close")} onClick={onClose}>×</button>
        </div>
      </div>
    </section>
  );
}
