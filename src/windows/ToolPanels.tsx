import { useText } from "./language";
import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { emitTo } from "@tauri-apps/api/event";
import { getCurrentWindow, type Window as TauriWindow } from "@tauri-apps/api/window";
import MusicPlayer from "./MusicPlayer";
import PerformancePanel from "./PerformancePanel";
import SettingsPanel from "./SettingsPanel";
import DownloadsPanel from "./DownloadsPanel";
import ZapretPanel from "./ZapretPanel";
import PocketPanel from "./PocketPanel";
import WalkAlbum from "./WalkAlbum";
import CameraPanel from "./CameraPanel";
import AsciiAnimation from "./AsciiAnimation";
import DeveloperPanel, { type PreviewEmotion } from "./DeveloperPanel";
import { UI_COLORS, useNicoSettings } from "./nicoSettings";
import { useSurfaceExit } from "./panelMotion";
import type { CSSProperties } from "react";

export type PanelKind = "player" | "performance" | "settings" | "downloads" | "zapret" | "pocket" | "album" | "camera" | "startup" | "developer";
type PanelRequest = { kind: PanelKind; petX: number; petY: number; source?: string };

type Props = {
  request: PanelRequest | null;
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  onPreviewEmotion: (emotion: PreviewEmotion | null) => void;
  onDismiss: () => void | Promise<void>;
  nativeWindow?: TauriWindow;
};

export function PanelContent({ request, playing, onPlayingChange, onPreviewEmotion, onDismiss, nativeWindow }: Props) {
  const t = useText();
  const host = useRef<HTMLDivElement>(null);
  const { leave } = useSurfaceExit(request?.source ?? request?.kind);

  const dismiss = async (kind: "hide" | "close", after?: () => void) => {
    const surface = host.current?.querySelector<HTMLElement>(".panel-surface");
    if (!request || !surface) return;
    try {
      await leave(surface, async () => {
        after?.();
        await onDismiss();
      }, kind === "hide" ? {
        duration: 300,
        target: async (element) => {
          let { petX, petY } = request;
          if (nativeWindow) {
            try {
              const [origin, scale] = await Promise.all([nativeWindow.innerPosition(), nativeWindow.scaleFactor()]);
              petX = (petX - origin.x) / scale;
              petY = (petY - origin.y) / scale;
            } catch {
              return { transform: "translateY(8px) scale(.96)" };
            }
          }
          const x = petX - (element.offsetLeft + element.offsetWidth / 2);
          const y = petY - (element.offsetTop + element.offsetHeight / 2);
          return { transform: `translate(${x}px, ${y}px) scale(.06)` };
        },
      } : { duration: request.kind === "startup" ? 180 : 205 });
    } catch (error) {
      console.error("Nico tool panel:", error);
    }
  };

  return (
    <div ref={host} className="tool-content"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !request || request.kind === "startup") return;
        event.stopPropagation();
        void dismiss(request.kind === "player" ? "hide" : "close");
      }}>
      <MusicPlayer visible={request?.kind === "player"} playing={playing} onPlayingChange={onPlayingChange}
        onHide={() => dismiss("hide")} onClose={(clearTracks) => dismiss("close", clearTracks)} />
      {request?.kind === "performance" && <PerformancePanel onClose={() => dismiss("close")} />}
      {request?.kind === "settings" && <SettingsPanel onClose={() => dismiss("close")} />}
      {request?.kind === "downloads" && <DownloadsPanel onClose={() => dismiss("close")} />}
      {request?.kind === "zapret" && <ZapretPanel onClose={() => dismiss("close")} />}
      {request?.kind === "pocket" && <PocketPanel onClose={() => dismiss("close")} />}
      {request?.kind === "album" && <WalkAlbum onClose={() => dismiss("close")} />}
      {request?.kind === "developer" && (
        <DeveloperPanel native={!!nativeWindow} onPreview={onPreviewEmotion} onClose={() => dismiss("close")} />
      )}
      {request?.kind === "camera" && request.source && (
        <CameraPanel key={request.source} source={request.source} onClose={() => dismiss("close")} />
      )}
      {request?.kind === "startup" && (
        <section className="camera-panel startup-splash panel-surface" aria-label={t("Заставка Нико", "Niko splash screen")}>
          <AsciiAnimation mode="startup" onFinish={() => dismiss("close")} />
        </section>
      )}
    </div>
  );
}

export default function ToolPanels() {
  const { color } = useNicoSettings();
  const [toolsWindow] = useState(getCurrentWindow);
  const [request, setRequest] = useState<PanelRequest | null>(null);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    let active = true;
    let updated = false;
    const subscription = toolsWindow.listen<PanelRequest | null>("nico-tool-panel", ({ payload }) => {
      updated = true;
      if (active) setRequest(payload);
    });
    void subscription.then(async () => {
      if (!active) return;
      const current = await invoke<PanelRequest | null>("tool_panel_state");
      if (active && !updated) setRequest(current);
    }).catch((error: unknown) => console.error("Nico tool panel:", error));
    return () => {
      active = false;
      void subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [toolsWindow]);

  return <main className="stage" data-ui-color={color}
    style={{ "--ui-accent": UI_COLORS[color].swatch } as CSSProperties}
    onMouseDown={(event) => {
      const { target } = event;
      if (event.button !== 0 || !(target instanceof Element)) return;
      if (!target.closest(".console-header, .camera-inspector")) return;
      if (target.closest("button, input, select, textarea, a, .camera-console, [inert]")) return;
      event.preventDefault();
      void toolsWindow.startDragging().catch((error: unknown) => console.error("Nico tool panel:", error));
    }}
    onContextMenu={(event) => event.preventDefault()}>
    <PanelContent request={request} playing={playing} nativeWindow={toolsWindow}
      onPreviewEmotion={(emotion) => void emitTo("main", "nico-preview-emotion", emotion).catch(console.error)}
      onPlayingChange={(active) => {
        setPlaying(active);
        void emitTo("main", "nico-player-playing", active).catch(console.error);
      }}
      onDismiss={() => invoke<void>("close_tool_panel")} />
  </main>;
}
