import { useText, type Text } from "./language";
import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import AsciiAnimation from "./AsciiAnimation";
import "./ConsolePanel.css";
import "./PerformancePanel.css";

type Sample = {
  cpuPercent: number | null;
  memory: { percent: number; usedBytes: number; totalBytes: number } | null;
  gpuPercent: number | null;
  network: { receiveBytesPerSecond: number; sendBytesPerSecond: number } | null;
};

const STEPS = 30; // One minute at one sample every two seconds.
const PLOT_WIDTH = 260;
const PLOT_HEIGHT = 64;
const formats = {
  ru: new Intl.NumberFormat("ru", { maximumFractionDigits: 1 }),
  en: new Intl.NumberFormat("en", { maximumFractionDigits: 1 }),
};

function rate(bytes: number | null | undefined, t: Text, number: Intl.NumberFormat) {
  if (bytes == null) return "—";
  const bits = bytes * 8;
  if (bits >= 1e9) return `${number.format(bits / 1e9)} ${t("Гбит/с", "Gbps")}`;
  if (bits >= 1e6) return `${number.format(bits / 1e6)} ${t("Мбит/с", "Mbps")}`;
  return `${number.format(bits / 1e3)} ${t("Кбит/с", "Kbps")}`;
}

function ActivityChart({ series, ceiling = 100 }: {
  series: (number | null)[][];
  ceiling?: number;
}) {
  return (
    <div className="activity-chart">
      <svg viewBox={`0 0 ${PLOT_WIDTH} ${PLOT_HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
        <path className="activity-grid" d="M0 16h260M0 32h260M0 48h260" />
        {series.map((values, index) => {
          let previous = false;
          const path = values.map((value, i) => {
            const connect = previous;
            previous = value !== null;
            if (value === null) return "";
            const x = Math.round(PLOT_WIDTH * (i + STEPS + 1 - values.length) / STEPS);
            const y = Math.round(3 + (PLOT_HEIGHT - 6) * (1 - value / ceiling));
            // A short mark makes an isolated sample visible without connecting over gaps.
            return connect ? `L${x} ${y}` : `M${x - 1} ${y}h1`;
          }).join(" ");
          return (
            <path key={index} className="activity-series" data-send={index === 1 || undefined} d={path} />
          );
        })}
      </svg>
    </div>
  );
}

export default function PerformancePanel({ onClose }: { onClose: () => void }) {
  const t = useText();
  const number = t("ru", "en") === "ru" ? formats.ru : formats.en;
  const percentage = (value: number | null | undefined) => value == null ? "—" : `${number.format(value)}%`;
  const gib = (bytes: number) => number.format(bytes / 2 ** 30);
  const [history, setHistory] = useState<Sample[]>([]);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!isTauri()) {
      setUnavailable(true);
      return;
    }
    let active = true;
    let timer: number | undefined;
    async function read() {
      try {
        const samples = await invoke<Sample[]>("system_performance");
        if (active) {
          setHistory(samples);
          setUnavailable(false);
        }
      } catch {
        if (active) setUnavailable(true);
      } finally {
        if (active) timer = window.setTimeout(read, 2000);
      }
    }
    void read();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  const latest = unavailable ? undefined : history[history.length - 1];
  const shown = unavailable ? [] : history;
  const receive = shown.map((sample) => sample.network?.receiveBytesPerSecond ?? null);
  const send = shown.map((sample) => sample.network?.sendBytesPerSecond ?? null);
  const networkCeiling = Math.max(1000, ...receive.map((v) => v ?? 0), ...send.map((v) => v ?? 0));

  return (
    <section className="performance-panel console-panel panel-surface" role="dialog" aria-labelledby="performance-title">
      <AsciiAnimation mode="camera" />
      <header className="console-header">
        <h1 id="performance-title">{t("Производительность", "Performance")}</h1>
        <button type="button" aria-label={t("Закрыть производительность", "Close performance")}
          title={t("Закрыть", "Close")} onClick={onClose} autoFocus>[×]</button>
      </header>
      <p className="performance-period" role={unavailable || !latest ? "status" : undefined}>
        {unavailable ? t("Данные недоступны", "No data") : !latest ? t("Собираю данные…", "Collecting…") : t("Последняя минута", "Last minute")}
      </p>
      <div className="performance-grid">
        <section className="performance-metric" aria-label={t("Процессор", "CPU")}>
          <div className="performance-reading">
            <h2>{t("Процессор", "CPU")}</h2><strong>{percentage(latest?.cpuPercent)}</strong>
          </div>
          <ActivityChart series={[shown.map((sample) => sample.cpuPercent)]} />
        </section>
        <section className="performance-metric" aria-label={t("Оперативная память", "RAM")}>
          <div className="performance-reading">
            <h2>{t("Память", "Memory")}</h2><strong>{percentage(latest?.memory?.percent)}</strong>
          </div>
          <ActivityChart series={[shown.map((sample) => sample.memory?.percent ?? null)]} />
          {latest?.memory && <p>{gib(latest.memory.usedBytes)} / {gib(latest.memory.totalBytes)} {t("ГиБ", "GiB")}</p>}
        </section>
        <section className="performance-metric" aria-label={t("Видеокарта", "GPU")}>
          <div className="performance-reading">
            <h2 title={t("Самый загруженный движок GPU", "Busiest GPU engine")}>{t("Видеокарта", "GPU")}</h2><strong>{percentage(latest?.gpuPercent)}</strong>
          </div>
          <ActivityChart series={[shown.map((sample) => sample.gpuPercent)]} />
        </section>
        <section className="performance-metric" aria-label={t("Сеть", "Network")}>
          <h2 title={t("Максимальная скорость по интерфейсам", "Peak interface speed")}>{t("Сеть", "Network")}</h2>
          <ActivityChart series={[receive, send]} ceiling={networkCeiling} />
          <div className="performance-network">
            <span>{t("Приём", "Receive")} <strong>{rate(latest?.network?.receiveBytesPerSecond, t, number)}</strong></span>
            <span>{t("Отправка", "Send")} <strong>{rate(latest?.network?.sendBytesPerSecond, t, number)}</strong></span>
          </div>
        </section>
      </div>
    </section>
  );
}
