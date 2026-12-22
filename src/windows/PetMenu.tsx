import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useText } from "./language";
import { menuOrbit, type MenuLayout } from "./menuOrbit";
export type { MenuLayout } from "./menuOrbit";
import { reducesMotion, useSurfaceExit } from "./panelMotion";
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
  developer: "M1 3h14v10H1zm2 2v6h10V5zm1 1h2l2 2-2 2H4l2-2zm4 3h4v1H8z",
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
  layout: MenuLayout;
  spritePack: SpritePackName;
  onSelectSprite: (pack: SpritePackName) => void;
  onSelectPanel: (panel: MenuPanel) => void;
};

export function PetMenu({ layout, spritePack, onSelectSprite, onSelectPanel }: Props) {
  const t = useText();
  const [spritesOpen, setSpritesOpen] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const { leave } = useSurfaceExit(spritesOpen);
  useLayoutEffect(() => {
    surface.current?.focus({ preventScroll: true });
  }, [spritesOpen]);

  const showSprites = (open: boolean) => {
    void leave(surface.current, () => setSpritesOpen(open), { duration: 145 });
  };
  const labels = {
    player: t("Плеер", "Player"), sprites: t("Спрайты", "Sprites"),
    performance: t("Нагрузка", "Stats"), downloads: t("Загрузки", "Downloads"),
    zapret: "Zapret", settings: t("Настройки", "Settings"),
    confirming: t("Выход", "Quit"), developer: t("Консоль разраба", "Dev console"),
  };
  const actions = Object.keys(labels) as (keyof typeof labels)[];
  const main = menuOrbit(layout, actions.length);
  const packs = [...SPRITE_PACK_NAMES, "back"] as const;
  const orbit = spritesOpen ? menuOrbit(layout, packs.length) : main;
  const origin = spritesOpen ? main[actions.indexOf("sprites")] : layout;
  const items = spritesOpen ? packs : actions;

  return (
    <div ref={surface} className={spritesOpen ? "pet-menu" : "pet-menu pet-menu-main"}
      key={spritesOpen ? "sprites" : "main"} role="group" tabIndex={-1}
      aria-label={spritesOpen ? t("Набор спрайтов", "Sprite pack") : t("Меню Нико", "Niko menu")}>
      {items.map((item, i) => {
        const { x, y } = orbit[i];
        const pack = isSpritePackName(item);
        const label = pack ? SPRITE_PACKS[item].label : item === "back" ? t("Назад", "Back") : labels[item];
        const image = pack ? item : item === "sprites" ? spritePack : null;
        const hintX = Math.max(78, Math.min(layout.width - 78, x));
        const roomBelow = y + 67 <= layout.height;
        const showBelow = y < 67 || (y > layout.y && roomBelow);
        const select = (button: HTMLButtonElement) => {
          if (!reducesMotion()) {
            button.querySelector(".menu-bubble")?.animate([
              { transform: "scale(1.08)" }, { transform: "scale(.78)" }, { transform: "scale(1)" },
            ], { duration: 185 });
          }
          if (item === "sprites" || item === "back") showSprites(item === "sprites");
          else if (isSpritePackName(item)) onSelectSprite(item);
          else onSelectPanel(item);
        };
        return (
          <div className="menu-slot" key={item} style={{
            left: x, top: y, "--from-x": `${origin.x - x}px`, "--from-y": `${origin.y - y}px`,
            "--delay": `${i * 24}ms`, "--period": `${2.6 + i % 4 * .37}s`, "--phase": `${-i * .73}s`,
          } as CSSProperties}>
            <button type="button" className={pack ? "sprite-pack-option" : undefined}
              data-action={item} aria-label={label} aria-pressed={pack ? spritePack === item : undefined}
              onClick={event => select(event.currentTarget)}>
              <span className="menu-bubble">
                {image ? <img data-sprite-pack={image} src={SPRITE_PACKS[image].portraits.idle} alt="" draggable={false} />
                  : item === "back" ? <span className="menu-back">←</span>
                  : item !== "sprites" && !pack && <MenuIcon name={item} />}
              </span>
              <span className="menu-hint" aria-hidden="true"
                style={{ left: 23 + hintX - x, top: showBelow ? 56 : -34 }}>{label}</span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

export default function PetMenuWindow() {
  const { color } = useNicoSettings();
  const [spritePack, setSpritePack] = useState(readSpritePack);
  const [layout, setLayout] = useState<MenuLayout>();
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
        setLayout(undefined);
      });
    } catch (error) {
      console.error("Nico menu:", error);
    }
  }, [leave]);

  useEffect(() => {
    let active = true;
    let receivedEvent = false;
    const menuWindow = getCurrentWindow();
    const layoutEvents = menuWindow.listen<MenuLayout>("nico-pet-menu-layout", ({ payload }) => {
      if (active) setLayout(payload);
    });
    let revision = 0;
    async function show() {
      const current = ++revision;
      const bounds = await invoke<MenuLayout | null>("pet_menu_layout");
      if (active && current === revision && bounds) {
        setLayout(bounds);
        setSpritePack(readSpritePack());
        setVisible(true);
      }
    }
    const subscription = menuWindow.onFocusChanged(({ payload }) => {
      receivedEvent = true;
      if (!active) return;
      if (payload) void show().catch(console.error);
      else {
        revision++;
        void send(null);
      }
    });
    // The window already exists while hidden; mount the menu only when it opens.
    void subscription.then(async () => {
      if (!active || receivedEvent) return;
      const [focused, isVisible] = await Promise.all([menuWindow.isFocused(), menuWindow.isVisible()]);
      if (!active || receivedEvent || !isVisible) return;
      if (focused) await show();
      else void send(null);
    }).catch(console.error);
    return () => {
      active = false;
      void layoutEvents.then(unlisten => unlisten()).catch(console.error);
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
      {visible && layout && (
        <div ref={anchor} className="pet-menu-anchor">
          <PetMenu layout={layout} spritePack={spritePack}
            onSelectSprite={(pack) => void send(pack)} onSelectPanel={(panel) => void send(panel)} />
        </div>
      )}
    </main>
  );
}
