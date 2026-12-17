import { useSyncExternalStore } from "react";

export const UI_COLORS = {
  amber: { label: ["Янтарь", "Amber"], swatch: "#ffcf74" },
  lilac: { label: ["Сирень", "Lilac"], swatch: "#d8bcff" },
  mint: { label: ["Мята", "Mint"], swatch: "#a9ebd0" },
  rose: { label: ["Роза", "Rose"], swatch: "#ffb9cf" },
};

export const CHAT_PROVIDERS = {
  openai: { label: "OpenAI" },
  anthropic: { label: "Anthropic (Claude)" },
  gemini: { label: "Google Gemini" },
  deepseek: { label: "DeepSeek" },
  openrouter: { label: "OpenRouter" },
};
export type ChatProvider = keyof typeof CHAT_PROVIDERS;
export type Language = "ru" | "en";

export type NicoSettings = {
  language: Language;
  size: number;
  volume: number;
  color: keyof typeof UI_COLORS;
  displayName: string;
  chatEnabled: boolean;
  chatPersona: boolean;
  chatModel: string;
  chatProvider: ChatProvider;
  walksEnabled: boolean;
};
export const PET_SIZE_MIN = 70;
export const PET_SIZE_MAX = 120;
export const DEFAULT_SETTINGS: NicoSettings = {
  language: "en",
  size: 100, volume: 100, color: "amber", displayName: "",
  chatEnabled: false, chatPersona: false, chatProvider: "openai", chatModel: "",
  walksEnabled: false,
};
const STORAGE_KEY = "nico.settings";

function bounded(value: unknown, min: number, max: number, fallback: number) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, Math.round(value / 5) * 5))
    : fallback;
}

function parseSettings(raw: string | null): NicoSettings {
  try {
    const saved: Partial<NicoSettings> | null = raw ? JSON.parse(raw) : null;
    const color = saved?.color;
    const provider = saved?.chatProvider;
    return {
      language: saved?.language === "ru" || saved?.language === "en"
        ? saved.language
        : DEFAULT_SETTINGS.language,
      size: bounded(saved?.size, PET_SIZE_MIN, PET_SIZE_MAX, DEFAULT_SETTINGS.size),
      volume: bounded(saved?.volume, 0, 100, DEFAULT_SETTINGS.volume),
      color: color && Object.prototype.hasOwnProperty.call(UI_COLORS, color) ? color : DEFAULT_SETTINGS.color,
      displayName: typeof saved?.displayName === "string" ? saved.displayName : DEFAULT_SETTINGS.displayName,
      chatEnabled: saved?.chatEnabled === true,
      chatPersona: saved?.chatPersona === true,
      chatProvider: provider && Object.prototype.hasOwnProperty.call(CHAT_PROVIDERS, provider) ? provider : "openai",
      chatModel: typeof saved?.chatModel === "string" ? saved.chatModel : DEFAULT_SETTINGS.chatModel,
      walksEnabled: saved?.walksEnabled === true,
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function loadSettings() {
  try {
    return parseSettings(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_SETTINGS;
  }
}

let settings = loadSettings();
const listeners = new Set<() => void>();

function publish(next: NicoSettings) {
  settings = next;
  for (const listener of listeners) listener();
}

window.addEventListener("storage", (event) => {
  if (event.key === STORAGE_KEY || event.key === null) publish(loadSettings());
});

export function updateNicoSettings(changes: Partial<NicoSettings>) {
  const next = { ...settings, ...changes };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Keep the new settings active even if storage is unavailable.
  }
  publish(next);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getNicoSettings() {
  return settings;
}

export function useNicoSettings() {
  return useSyncExternalStore(subscribe, getNicoSettings);
}
