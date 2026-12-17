import type { Text } from "./language";

const STORAGE_KEY = "nico.walk-finds";

export const WALK_FINDS = {
  signature: { icon: "≡", label: (t: Text) => t("Записка", "Note"), note: "sh4wz1" },
  dopamine: { icon: "≡", label: (t: Text) => t("Записка", "Note"), note: "ドーパミンを追い求めて" },
  star: { icon: "✦", label: (t: Text) => t("Бумажная звезда", "Paper star") },
  key: { icon: "⚿", label: (t: Text) => t("Ржавый ключ", "Rusty key") },
  musicBox: { icon: "♫", label: (t: Text) => t("Музыкальная шкатулка", "Music box") },
};

type FindId = keyof typeof WALK_FINDS;
const findIds = Object.keys(WALK_FINDS) as FindId[];
let unsavedFinds: FindId[] | undefined;

export function readWalkFinds(): FindId[] {
  if (unsavedFinds) return unsavedFinds;
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (Array.isArray(saved)) {
      return [...new Set(saved.filter((id): id is FindId => findIds.includes(id)))];
    }
  } catch {
    // Keep finds from this session if storage is unavailable.
  }
  return [];
}

export function collectWalkFind() {
  const found = readWalkFinds();
  const available = findIds.filter((id) =>
    !found.includes(id) && (id !== "musicBox" || found.includes("key")),
  );
  if (!available.length) return false;
  const next = available[Math.floor(Math.random() * available.length)];
  const updated = [...found, next];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
    unsavedFinds = undefined;
  } catch {
    unsavedFinds = updated;
  }
  return true;
}
