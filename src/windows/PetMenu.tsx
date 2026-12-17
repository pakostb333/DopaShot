import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useText } from "./language";
import { useSurfaceExit } from "./panelMotion";
import { UI_COLORS, useNicoSettings } from "./nicoSettings";
import { isSpritePackName, readSpritePack, SPRITE_PACKS, SPRITE_PACK_NAMES, type SpritePackName } from "./nicoSprites";

const icons = {
  player: "M7 3h7v4h-2V5H9v7H8v1H4v-1H3v-3h4z",
  performance: "M2 3h2v9h10v2H2zM5 8h2v3H5zM8 5h2v6H8zM11 2h2v9h-2z",
  downloads: "M7 2h2v5h3l-4 4-4-4h3zM2 10h2v3h8v-3h2v5H2z",
  zapret: "M9 1 3 9h4l-1 6 7-9H9z",
  settings: "M2 4h3V2h2v2h7v2H7v2H5V6H2zM2 10h7V8h2v2h3v2h-3v2H9v-2H2z",
  camera: "M1 5h4l1-2h4l1 2h4v9H1zm6 2v1H6v3h1v1h3v-1h1V8h-1V7zm0 2h3v2H7z",
  confirming: "M2 2h7v2H4v8h5v2H2zM10 5h2v2h2v2h-2v2h-2V9H6V7h4z",
};

export type MenuPanel = Exclude<keyof typeof icons, "camera">;
export type MenuAction = MenuPanel | SpritePackName | null;

export function MenuIcon({ name }: { name: keyof typeof icons }) {
  return (
    <svg className="pet-menu-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={icons[name]} fill="currentColor" />
    </svg>
  );
}

type Props = {
  spritePack: SpritePackName;
  onSelectSprite: (pack: SpritePackName) => void;
  onSelectPanel: (panel: MenuPanel) => void;
};

export function PetMenu({ spritePack, onSelectSprite, onSelectPanel }: Props) {
  const t = useText();
  const [spritesOpen, setSpritesOpen] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const { leave } = useSurfaceExit(spritesOpen);
  const showSprites = (open: boolean) => {
    void leave(surface.current, () => setSpritesOpen(open), { duration: 110 });
  };

  if (spritesOpen) {
    return (
      <div ref={surface} className="pet-menu" key="sprites" role="group" aria-label={t("Набор спрайтов", "Sprite pack")}>
        {SPRITE_PACK_NAMES.map((pack) => (
          <button type="button" className="sprite-pack-option" key={pack}
            aria-pressed={spritePack === pack} autoFocus={spritePack === pack}
            onClick={() => onSelectSprite(pack)}>
            <img src={SPRITE_PACKS[pack].portraits.idle} alt="" draggable={false} />
            <span translate="no">{SPRITE_PACKS[pack].label}</span>
          </button>
        ))}
        <button type="button" className="pet-menu-wide" onClick={() => showSprites(false)}>{t("Назад", "Back")}</button>
      </div>
    );
  }

  return (
    <div ref={surface} className="pet-menu pet-menu-main" key="main" role="group" aria-label={t("Меню Нико", "Niko menu")}>
      <button type="button" autoFocus onClick={() => onSelectPanel("player")}>
        <MenuIcon name="player" /> {t("Плеер", "Player")}
      </button>
      <button type="button" onClick={() => showSprites(true)}>
        <img className="pet-menu-icon" src={SPRITE_PACKS[spritePack].portraits.idle} alt="" draggable={false} />
        {t("Спрайты", "Sprites")}
      </button>
      <button type="button" onClick={() => onSelectPanel("performance")}>
        <MenuIcon name="performance" /> {t("Нагрузка", "Stats")}
      </button>
      <button type="button" onClick={() => onSelectPanel("downloads")}>
        <MenuIcon name="downloads" /> {t("Загрузки", "Downloads")}
      </button>
      <button type="button" onClick={() => onSelectPanel("zapret")}>
        <MenuIcon name="zapret" /> Zapret
      </button>
      <button type="button" onClick={() => onSelectPanel("settings")}>
        <MenuIcon name="settings" /> {t("Настройки", "Settings")}
      </button>
      <div className="pet-menu-exit">
        <button type="button" onClick={() => onSelectPanel("confirming")}>
          <MenuIcon name="confirming" /> {t("Выход", "Quit")}
        </button>
      </div>
    </div>
  );
}

export default function PetMenuWindow() {
  const { color } = useNicoSettings();
  const [spritePack, setSpritePack] = useState(readSpritePack);
  const [visible, setVisible] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const { leave } = useSurfaceExit(visible);

  const send = useCallback(async (action: MenuAction) => {
    try {
      if (isSpritePackName(action)) {
        await invoke("finish_pet_menu", { action });
        setSpritePack(action);
        return;
      }
      await leave(anchor.current, async () => {
        await invoke("finish_pet_menu", { action });
        setVisible(false);
      });
    } catch (error) {
      console.error("Nico menu:", error);
    }
  }, [leave]);

  useEffect(() => {
    let active = true;
    let receivedEvent = false;
    const menuWindow = getCurrentWindow();
    const subscription = menuWindow.onFocusChanged(({ payload }) => {
      receivedEvent = true;
      if (!active) return;
      if (payload) setVisible(true);
      else void send(null);
    });
    // The window already exists while hidden; mount the menu only when it opens.
    void subscription.then(async () => {
      if (!active || receivedEvent) return;
      const [focused, isVisible] = await Promise.all([menuWindow.isFocused(), menuWindow.isVisible()]);
      if (!active || receivedEvent || !isVisible) return;
      if (focused) setVisible(true);
      else void send(null);
    }).catch(console.error);
    return () => {
      active = false;
      void subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [send]);

  return (
    <main className="stage" data-ui-color={color}
      style={{ "--ui-accent": UI_COLORS[color].swatch } as CSSProperties}
      onContextMenu={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        if (event.target instanceof Element && !event.target.closest(".pet-menu")) void send(null);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") void send(null);
      }}>
      {visible && (
        <div ref={anchor} className="pet-menu-anchor">
          <PetMenu spritePack={spritePack}
            onSelectSprite={(pack) => void send(pack)} onSelectPanel={(panel) => void send(panel)} />
        </div>
      )}
    </main>
  );
}
