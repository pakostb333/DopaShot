import { useState } from "react";
import { useText } from "./language";
import { readWalkFinds, WALK_FINDS } from "./walkFinds";
import "./ConsolePanel.css";
import "./WalkAlbum.css";

export default function WalkAlbum({ onClose }: { onClose: () => void }) {
  const t = useText();
  const finds = readWalkFinds();
  const [attempts, setAttempts] = useState(0);
  const [boxOpen, setBoxOpen] = useState(false);
  const hasBox = finds.includes("musicBox");
  const locked = !hasBox && !finds.includes("key");
  const box = WALK_FINDS.musicBox;
  return (
    <section className="walk-album console-panel panel-surface" role="dialog" aria-labelledby="walk-album-title">
      <header className="console-header">
        <h1 id="walk-album-title">{t("Альбом", "Album")}</h1>
        <button type="button" aria-label={t("Закрыть", "Close")} onClick={onClose} autoFocus>[×]</button>
      </header>
      {!finds.length && <p className="walk-album-empty">{t("Пока пусто", "Nothing yet")}</p>}
      <ul className="walk-finds">
        {finds.filter((id) => id !== "musicBox").map((id) => {
          const find = WALK_FINDS[id];
          return (
            <li key={id}>
              <span className="walk-find-icon" aria-hidden="true">{find.icon}</span>
              <span>
                {find.label(t)}
                {"note" in find && <q lang={id === "dopamine" ? "ja" : undefined}>{find.note}</q>}
              </span>
            </li>
          );
        })}
        <li className="walk-box">
          {locked || hasBox ? (
            <button type="button" aria-pressed={hasBox ? boxOpen : undefined}
              aria-label={locked ? t("Запертая музыкальная шкатулка", "Locked music box") : box.label(t)}
              onClick={() => locked ? setAttempts((count) => count + 1) : setBoxOpen((open) => !open)}>
              <span className="walk-box-label" key={attempts} data-open={boxOpen || undefined}
                data-reaction={attempts ? (attempts - 1) % 3 + 1 : undefined}>
                <span aria-hidden="true">{boxOpen ? box.icon : "▣"}</span>
                <span>{box.label(t)}</span>
              </span>
              {attempts > 0 && attempts % 3 === 0 && <span className="walk-box-lock" key={`lock-${attempts}`} aria-hidden="true" />}
            </button>
          ) : (
            <span className="walk-box-label walk-box-unfound" title={t("Ещё не найдена", "Not found yet")}>
              <span aria-hidden="true">?</span><span>{box.label(t)}</span>
            </span>
          )}
        </li>
      </ul>
    </section>
  );
}
