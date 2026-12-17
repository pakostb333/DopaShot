import {
  DEFAULT_SETTINGS, PET_SIZE_MAX, PET_SIZE_MIN, UI_COLORS,
  updateNicoSettings, useNicoSettings, type NicoSettings,
} from "./nicoSettings";
import AsciiAnimation from "./AsciiAnimation";
import { useText } from "./language";
import "./ConsolePanel.css";
import "./SettingsPanel.css";

export default function SettingsPanel({ onClose }: { onClose: () => void }) {
  const { size, volume, color, displayName, language, chatEnabled, chatPersona, walksEnabled } = useNicoSettings();
  const t = useText();
  return (
    <section className="settings-panel console-panel panel-surface" role="dialog" aria-labelledby="settings-title">
      <AsciiAnimation mode="camera" />
      <header className="console-header">
        <h1 id="settings-title">{t("Настройки", "Settings")}</h1>
        <button className="settings-close" type="button" aria-label={t("Закрыть настройки", "Close settings")}
          title={t("Закрыть настройки", "Close settings")} onClick={onClose}>[×]</button>
      </header>
      <div className="settings-controls">
        <label className="settings-row">
          {t("Размер", "Size")}
          <span className="settings-slider">
            <input type="range" min={PET_SIZE_MIN} max={PET_SIZE_MAX} step={5} value={size} autoFocus
              aria-label={t("Размер Нико", "Niko size")} aria-valuetext={`${size}%`}
              onChange={(event) => updateNicoSettings({ size: event.currentTarget.valueAsNumber })} />
            <span className="settings-value" aria-hidden="true">{size}%</span>
          </span>
        </label>
        <label className="settings-row">
          {t("Звук", "Sound")}
          <span className="settings-slider">
            <input type="range" min={0} max={100} step={5} value={volume}
              aria-label={t("Звук эффектов", "Effects volume")} aria-valuetext={`${volume}%`}
              onChange={(event) => updateNicoSettings({ volume: event.currentTarget.valueAsNumber })} />
            <span className="settings-value" aria-hidden="true">{volume}%</span>
          </span>
        </label>
        <label className="settings-row">
          {t("Цвет", "Color")}
          <span className="settings-color">
            <select aria-label={t("Цвет интерфейса", "UI color")} value={color}
              onChange={(event) => updateNicoSettings({ color: event.currentTarget.value as NicoSettings["color"] })}>
              {Object.entries(UI_COLORS).map(([id, { label }]) => (
                <option key={id} value={id}>{t(label[0], label[1])}</option>
              ))}
            </select>
            <span aria-hidden="true">▾</span>
          </span>
        </label>
        <label className="settings-row">
          {t("Имя", "Name")}
          <span className="settings-name-line">
            <span aria-hidden="true">&gt;</span>
            <input type="text" aria-label={t("Имя при запуске", "Greeting name")} value={displayName} placeholder={t("Имя Windows", "Windows name")}
              autoComplete="off" spellCheck={false}
              onChange={(event) => updateNicoSettings({ displayName: event.currentTarget.value })} />
          </span>
        </label>
      </div>
      <label className="settings-row">
        {t("Язык", "Language")}
        <span className="settings-color">
          <select value={language}
            onChange={(event) => updateNicoSettings({ language: event.currentTarget.value === "en" ? "en" : "ru" })}>
            <option value="ru" lang="ru">Русский</option>
            <option value="en" lang="en">English</option>
          </select>
          <span aria-hidden="true">▾</span>
        </span>
      </label>
      <fieldset className="settings-chat">
        <legend>{t("Консоль", "Console")}</legend>
        <label>
          <input type="checkbox" checked={chatEnabled}
            onChange={(event) => updateNicoSettings({ chatEnabled: event.currentTarget.checked })} />
          {t("Показывать под Нико", "Show under Niko")}
        </label>
        <label>
          <input type="checkbox" checked={chatPersona}
            onChange={(event) => updateNicoSettings({ chatPersona: event.currentTarget.checked })} />
          {t("Образ Нико", "Niko persona")}
        </label>
      </fieldset>
      <label className="settings-walks">
        <input type="checkbox" checked={walksEnabled}
          onChange={(event) => updateNicoSettings({ walksEnabled: event.currentTarget.checked })} />
        {t("Прогулки Нико", "Niko's walks")}
      </label>
      <footer className="settings-footer">
        <button type="button" aria-label={t("Сбросить настройки", "Reset settings")}
          title={t("Сбросить настройки", "Reset settings")} onClick={() => updateNicoSettings(DEFAULT_SETTINGS)}>{t("[сброс]", "[reset]")}</button>
      </footer>
    </section>
  );
}
