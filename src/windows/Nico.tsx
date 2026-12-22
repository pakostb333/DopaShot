import { LowPolyPortrait, type PortraitTap } from "./LowPolyPortrait";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useAudioNotes } from "./useAudioNotes";
import { localizeError, useText, type Text } from "./language";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  CURSOR_RUN_MS, CURSOR_TELEPORT_IN_MS, CURSOR_TELEPORT_OUT_MS, PREVIEW_ENTRANCE_MS,
  useNicoMovement, type NicoMode,
} from "./useNicoMovement";
import { useMusicPlaying } from "./useMusicPlaying";
import { useSystemIndicators } from "./useSystemIndicators";
import { FORMATS, supportsPhotoMetadata, usePetDrop } from "./usePetDrop";
import { PanelContent, type PanelKind } from "./ToolPanels";
import { isPreviewEmotion, type PreviewEmotion } from "./DeveloperPanel";
import { PocketIcon } from "./PocketPanel";
import { reducesMotion, useSurfaceExit } from "./panelMotion";
import { isSpritePackName, readSpritePack, SPRITE_PACKS, SPRITE_PACK_STORAGE_KEY, type SpritePackName } from "./nicoSprites";
import { MenuIcon, PetMenu, type MenuAction, type MenuLayout } from "./PetMenu";
import { UI_COLORS, useNicoSettings } from "./nicoSettings";
import { useNicoWalk } from "./useNicoWalk";
import { TICKLE_HOP_MS, usePointerReaction, useSleepReaction, useSpringReaction } from "./useNicoReactions";
import ChatDock from "./ChatDock";
import type { CSSProperties } from "react";

const GREETING_MS = 4000;
const TURN_MS = 180;
const PORTRAIT_MS = 320;
const MENU_HOLD_MS = 2000;
const STARTUP_TIMEOUT_MS = 10000;
const ANGER_STREAK_MS = 30000;
const ANGER_MS = 3000;
const SQUINT_MS = 4000;
const CURSOR_RUN_QUIET_MS = 200;
type StartupPhase = "splash" | "staging" | "walking" | "greeting" | "portrait" | "done";
type Panel = Exclude<PanelKind, "startup"> | "closed" | "menu" | "confirming" | "quitting";

const NEXT_MODE: Record<NicoMode, NicoMode> = {
  idle: "roam",
  roam: "taskbar",
  taskbar: "vacuum",
  vacuum: "idle",
};

function greetingForHour(hour: number, t: Text) {
  if (hour < 5 || hour >= 23) return t("Доброй ночи", "Good night");
  if (hour < 12) return t("Доброе утро", "Good morning");
  if (hour < 18) return t("Добрый день", "Good afternoon");
  return t("Добрый вечер", "Good evening");
}

function bounce(body: HTMLDivElement | null) {
  if (!body || reducesMotion()) return;
  body.getAnimations().forEach((animation) => animation.cancel());
  return body.animate(
    [
      { transform: "none" },
      { transform: "scale(1.1, 0.88)", offset: 0.2 },
      { transform: "translateY(-15px)", offset: 0.55 },
      { transform: "scale(1.08, 0.92)", offset: 0.85 },
      { transform: "none" },
    ],
    { duration: 380, easing: "ease-out" },
  );
}

function EmotionBubble({ sprite, lowPoly }: { sprite: string | undefined; lowPoly: boolean }) {
  const [lastSprite, setLastSprite] = useState(sprite);
  // Keep the last frame visible until the exit animation finishes.
  if (sprite && sprite !== lastSprite) setLastSprite(sprite);
  if (!lastSprite) return null;

  return (
    <div className="emotion-bubble" data-leaving={!sprite || undefined} aria-hidden="true"
      onAnimationEnd={(event) => {
        if (!sprite && event.target === event.currentTarget) setLastSprite(undefined);
      }}>
      {lowPoly ? <LowPolyPortrait face={lastSprite} label="" /> : <img src={lastSprite} alt="" draggable={false} />}
    </div>
  );
}

export default function Nico() {
  const t = useText();
  const { size, volume, color, displayName, chatEnabled, walksEnabled } = useNicoSettings();
  const [startup, setStartup] = useState<StartupPhase>("splash");
  const [greeting, setGreeting] = useState<string | null>(null);
  const [normalMode, setMode] = useState<NicoMode>("idle");
  const [cursorRun, setCursorRun] = useState<{ from: { x: number; y: number }; onEnd: () => void } | null>(null);
  const [centerRequest, setCenterRequest] = useState(0);
  const [impact, setImpact] = useState<"falling" | "dizzy" | null>(null);
  const hatPress = useRef<{ x: number; y: number; time: number } | null>(null);
  const lastHatTap = useRef(-Infinity);
  const landOnTaskbar = useCallback(() => setImpact("dizzy"), []);
  useEffect(() => {
    if (impact !== "dizzy") return;
    const timer = window.setTimeout(() => setImpact(null), 3600);
    return () => window.clearTimeout(timer);
  }, [impact]);
  const [dragPointer, setDragPointer] = useState<number | null>(null);
  const [pose, setPose] = useState<"idle" | "speak" | "startled" | "yawn" | "squint">("idle");
  const [angerWarning, setAngerWarning] = useState<1 | 2 | null>(null);
  const [spritePack, setSpritePack] = useState(readSpritePack);
  const baseHeight = 89.6 * (size / 100);
  const [holding, setHolding] = useState(false);
  const [panel, setPanel] = useState<Panel>("closed");
  const [previewEmotion, setPreviewEmotion] = useState<PreviewEmotion | null>(null);
  const [pocketCount, setPocketCount] = useState(0);
  const [previewMenu, setPreviewMenu] = useState<MenuLayout>();
  const [photoSource, setPhotoSource] = useState<string>();
  const [cameraRevealed, setCameraRevealed] = useState(false);
  const [exitHover, setExitHover] = useState<"yes" | "no" | null>(null);
  const [playerPlaying, setPlayerPlaying] = useState(false);
  const press = useRef<{ pointerId: number; timer: number } | null>(null);
  const panelCloseSubscription = useRef<Promise<() => void> | null>(null);
  const poseTimer = useRef<number | undefined>(undefined);
  const pendingCursorRun = useRef<number | undefined>(undefined);
  const quitInProgress = useRef(false);
  const clickTimes = useRef<number[]>([]);
  const angerTimes = useRef<number[]>([]);
  const spriteHitbox = useRef<HTMLDivElement>(null);
  const portraitTap = useRef<PortraitTap | null>(null);
  const spriteBody = useRef<HTMLDivElement>(null);
  const meow = useRef<HTMLAudioElement>(null);
  const secondMeow = useRef<HTMLAudioElement>(null);
  const soundingMeow = useRef<HTMLAudioElement>(null);
  const lastMeowAt = useRef(-Infinity);
  const mode = cursorRun ? "roam" : normalMode;
  const riding = mode === "vacuum";
  const travelling = mode !== "idle";
  const dragging = dragPointer !== null;
  const intro = startup === "splash";
  const entering = startup === "staging" || startup === "walking";
  const arrivalBody = startup === "walking" || startup === "greeting";
  const ready = startup === "done";
  const panelActive = !ready || panel !== "closed";
  const menuOpen = panel === "menu";
  const quitting = panel === "quitting";
  const exitActive = panel === "confirming" || quitting;
  const sprites = SPRITE_PACKS[spritePack];
  const { portraits } = sprites;
  const native = isTauri();
  const pocketAvailable = native && navigator.userAgent.includes("Windows");
  const { conversion, convert, dismiss, stashImage, fileOverWindow, fileOverSprite } =
    usePetDrop(spriteHitbox, !panelActive, pocketAvailable);
  const choosingFormat = conversion.kind === "choosing";
  const choosingDropAction = choosingFormat || conversion.kind === "unreadable";
  const menuSurface = useRef<HTMLDivElement>(null);
  const confirmSurface = useRef<HTMLDivElement>(null);
  const formatSurface = useRef<HTMLDivElement>(null);
  const { leave: leavePanel } = useSurfaceExit(panel);
  const { leave: leaveFormat } = useSurfaceExit(conversion);
  const cameraAvailable = choosingFormat && supportsPhotoMetadata(conversion.format);
  const converterActive = conversion.kind !== "idle";
  const converting = conversion.kind === "checking" || conversion.kind === "converting";
  const showPocket = pocketAvailable && pocketCount > 0 && !panelActive && !choosingDropAction
    && !converting && !fileOverWindow && conversion.kind !== "stashing";
  const indicators = useSystemIndicators();
  const { sleeping: dozing, sleepReaction, pokeSleep } = useSleepReaction(indicators.sleeping);
  const testedEmotion = panel === "developer" ? previewEmotion : null;
  const sleeping = ready && !exitActive && !testedEmotion && dozing;
  const paused = holding || panelActive || fileOverWindow || choosingDropAction || converting || sleeping;
  const expandedPanel = intro ? "startup"
    : panel === "closed" || menuOpen || panel === "confirming" || panel === "quitting" ? null : panel;
  const hasChatDock = native && ready && chatEnabled;
  const chatInset = hasChatDock ? 25 : 0;
  const bounceOnLanding = useCallback(() => bounce(spriteBody.current), []);
  const stopCursorRun = useCallback(() => {
    window.clearTimeout(pendingCursorRun.current);
    pendingCursorRun.current = undefined;
    setCursorRun(null);
  }, []);
  const { onWalkEnd, cancelWalk, unreadFind, markAlbumRead } = useNicoWalk(
    walksEnabled && !impact && !travelling && !paused && !dragging && !converterActive,
    indicators.idleForWalk, pocketAvailable,
  );
  const takingWalk = onWalkEnd !== undefined;
  const mainPortrait = mode === "idle" && !takingWalk && !quitting && (ready || startup === "portrait");
  const petHeight = spritePack === "lowpoly" && mainPortrait ? baseHeight * 2 : baseHeight;
  const livePortrait = spritePack === "lowpoly" && mainPortrait;
  const ignoringClicks = livePortrait && (!!impact || pose === "startled" || pose === "squint");
  const canInteract = !ignoringClicks && !travelling && !paused && !dragging && !converterActive && !takingWalk;
  const { petting, sparks, hop, movePointer, resetGesture, stopHop } = usePointerReaction(
    canInteract && pose !== "startled",
  );
  const finishFarewell = useCallback(() => {
    if (!native) return;
    void invoke("quit_app").catch((error: unknown) => {
      console.error("Nico exit:", error);
      quitInProgress.current = false;
      setExitHover(null);
      setCenterRequest((request) => request + 1);
      setPanel("confirming");
    });
  }, [native]);
  const { direction, moving, surprised, finishDrag, dragSample, settlePosition, away, walkSide, cursorTeleport, farewell } =
    useNicoMovement(
      mode, dragging, paused, centerRequest, expandedPanel !== null, petHeight,
      entering, setStartup, chatInset, bounceOnLanding, onWalkEnd, cursorRun, hop, spriteHitbox,
      quitting ? finishFarewell : undefined, impact === "falling" ? landOnTaskbar : undefined,
    );
  const { springActive, windSpring, resetSpring } = useSpringReaction(
    canInteract && !surprised && !hop && pose === "idle", spriteBody,
  );
  const systemMusicPlaying = useMusicPlaying(ready);
  const musicPlaying = playerPlaying || systemMusicPlaying;
  const themedMusicParticles = spritePack !== "pixel";
  const hideAudioParticles = playerPlaying && !themedMusicParticles;
  const { notes, removeNote } = useAudioNotes(
    ready && !sleeping && !hideAudioParticles && (!travelling || musicPlaying),
    soundingMeow, lastMeowAt, playerPlaying && themedMusicParticles,
  );

  const endSplash = useCallback(() => {
    setStartup((current) => current === "splash" ? "staging" : current);
  }, []);

  useEffect(() => () => {
    window.clearTimeout(poseTimer.current);
    window.clearTimeout(pendingCursorRun.current);
    window.clearTimeout(press.current?.timer);
  }, []);

  useEffect(() => {
    if (!cursorRun && pose !== "startled") return;
    if (panelActive || dragging || (cursorRun && paused)) {
      stopCursorRun();
      return;
    }
    const cancelOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") stopCursorRun();
    };
    window.addEventListener("blur", stopCursorRun);
    window.addEventListener("keydown", cancelOnEscape);
    return () => {
      window.removeEventListener("blur", stopCursorRun);
      window.removeEventListener("keydown", cancelOnEscape);
    };
  }, [cursorRun, dragging, panelActive, paused, pose, stopCursorRun]);

  useEffect(() => {
    if (meow.current) meow.current.volume = volume / 100;
    if (secondMeow.current) secondMeow.current.volume = volume / 100;
  }, [volume]);

  useEffect(() => {
    if (!cameraAvailable) {
      setCameraRevealed(false);
      return;
    }
    const reveal = (event: KeyboardEvent | PointerEvent) => {
      if (event.shiftKey) setCameraRevealed(true);
    };
    window.addEventListener("keydown", reveal);
    window.addEventListener("pointermove", reveal);
    return () => {
      window.removeEventListener("keydown", reveal);
      window.removeEventListener("pointermove", reveal);
    };
  }, [cameraAvailable]);

  useEffect(() => {
    for (const { portraits, walk, vacuum } of Object.values(SPRITE_PACKS)) {
      for (const src of [...Object.values(portraits), walk, vacuum]) {
        new Image().src = src;
      }
    }
  }, []);

  useEffect(() => {
    if (!native || !expandedPanel) return;
    let active = true;
    // The pet must still become available if the startup webview fails to render.
    const timeout = expandedPanel === "startup" ? window.setTimeout(() => {
      void invoke("close_tool_panel").catch(console.error);
      endSplash();
    }, STARTUP_TIMEOUT_MS) : undefined;
    void settlePosition().then(async () => {
      if (expandedPanel === "startup") await panelCloseSubscription.current;
      if (!active) return;
      const box = spriteHitbox.current?.getBoundingClientRect();
      await invoke("open_tool_panel", {
        kind: expandedPanel, petX: box ? box.left + box.width / 2 : 70,
        petY: box ? box.top + box.height / 2 : 117,
        source: expandedPanel === "camera" ? photoSource : null,
      });
    }).catch((error: unknown) => {
      if (!active) return;
      console.error("Nico tool panel:", error);
      if (expandedPanel === "startup") endSplash();
      setPanel("closed");
    });
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [endSplash, expandedPanel, native, photoSource, settlePosition]);

  const cancelPress = useCallback((pointerId?: number) => {
    const pending = press.current;
    if (!pending || (pointerId !== undefined && pending.pointerId !== pointerId)) return false;
    window.clearTimeout(pending.timer);
    press.current = null;
    setHolding(false);
    return true;
  }, []);

  const beginFarewell = useCallback(() => {
    if (quitInProgress.current) return;
    quitInProgress.current = true;
    cancelPress();
    cancelWalk();
    stopCursorRun();
    stopHop();
    setDragPointer(null);
    setMode("idle");
    setStartup("done");
    setGreeting(null);
    setPanel("quitting");
  }, [cancelPress, cancelWalk, stopCursorRun, stopHop]);

  const selectSpritePack = useCallback((pack: SpritePackName) => {
    setImpact(null);
    setSpritePack(pack);
    try {
      localStorage.setItem(SPRITE_PACK_STORAGE_KEY, pack);
    } catch {
      // The selected pack still works for the current session.
    }
  }, []);

  useEffect(() => {
    if (!native || !menuOpen) return;
    let active = true;
    void settlePosition().then(async () => {
      if (!active) return;
      const box = spriteHitbox.current?.getBoundingClientRect();
      if (!box) throw new Error("Missing pet menu anchor");
      const { left, top, right, bottom } = box;
      await invoke("open_pet_menu", { anchor: { left, top, right, bottom } });
    }).catch((error: unknown) => {
      if (!active) return;
      console.error("Nico menu:", error);
      setPanel("closed");
    });
    return () => { active = false; };
  }, [menuOpen, native, petHeight, settlePosition]);

  useLayoutEffect(() => {
    if (native || !menuOpen) return;
    const place = () => {
      const box = spriteHitbox.current?.getBoundingClientRect();
      if (!box) return;
      setPreviewMenu({
        x: box.left + box.width / 2, y: box.top + box.height / 2, size: box.height,
        width: window.innerWidth, height: window.innerHeight,
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [menuOpen, native, petHeight]);

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let receivedCount = false;
    const nico = getCurrentWindow();
    const panelClosed = nico.listen("nico-tool-panel-closed", () => {
      if (!active) return;
      endSplash();
      setPreviewEmotion(null);
      setPanel((current) => current === "quitting" ? current : "closed");
    });
    panelCloseSubscription.current = panelClosed;
    const pocketSubscription = nico.listen<number>("nico-pocket-count", ({ payload }) => {
      receivedCount = true;
      if (active) setPocketCount(payload);
    });
    void pocketSubscription.then(async () => {
      if (!active || receivedCount) return;
      const count = await invoke<number>("pocket_count");
      if (active && !receivedCount) setPocketCount(count);
    }).catch(console.error);
    const subscriptions = [panelClosed, pocketSubscription, nico.listen("nico-center", () => {
      if (!active || quitInProgress.current) return;
      cancelPress();
      cancelWalk();
      stopCursorRun();
      resetGesture();
      resetSpring();
      stopHop();
      angerTimes.current = [];
      setDragPointer(null);
      setImpact(null);
      setMode("idle");
      setStartup("done");
      setGreeting(null);
      setPanel((current) => current === "confirming" || current === "quitting" ? current : "closed");
      setCenterRequest((request) => request + 1);
    }), nico.listen("nico-farewell", () => {
      if (active) beginFarewell();
    }), nico.listen<boolean>("nico-player-playing", ({ payload }) => {
      if (active) setPlayerPlaying(payload);
    }), nico.listen<unknown>("nico-preview-emotion", ({ payload }) => {
      if (active && (payload === null || isPreviewEmotion(payload))) setPreviewEmotion(payload);
    }), nico.listen<MenuAction>("nico-pet-menu-action", ({ payload }) => {
      if (!active) return;
      if (isSpritePackName(payload)) selectSpritePack(payload);
      else setPanel((current) => current === "menu" ? payload ?? "closed" : current);
    })];
    for (const subscription of subscriptions) {
      void subscription.catch((error: unknown) => console.error("Nico window event:", error));
    }
    return () => {
      active = false;
      panelCloseSubscription.current = null;
      for (const subscription of subscriptions) {
        void subscription.then((unlisten) => unlisten()).catch(() => {});
      }
    };
  }, [beginFarewell, cancelPress, cancelWalk, endSplash, resetGesture, resetSpring, selectSpritePack, stopCursorRun, stopHop]);

  useEffect(() => {
    if (startup !== "greeting") return;
    let active = true;
    let timer: number | undefined;
    const customName = displayName.trim();
    const greetingName = native && !customName
      ? invoke<string | null>("account_name").catch(() => null)
      : Promise.resolve(customName);
    void greetingName.then((resolvedName) => {
      if (!active) return;
      const salutation = greetingForHour(new Date().getHours(), t);
      const name = resolvedName?.trim();
      timer = window.setTimeout(() => {
        setGreeting(name ? `${salutation}, ${name}!` : `${salutation}!`);
        timer = window.setTimeout(() => {
          setGreeting(null);
          setStartup("portrait");
        }, GREETING_MS);
      }, TURN_MS);
    });

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [displayName, native, startup, t]);

  useEffect(() => {
    if (startup !== "portrait") return;
    const timer = window.setTimeout(() => setStartup("done"), reducesMotion() ? 0 : PORTRAIT_MS);
    return () => window.clearTimeout(timer);
  }, [startup]);

  useEffect(() => {
    if (!greeting) return;
    const animation = bounce(spriteBody.current);
    return () => animation?.cancel();
  }, [greeting]);

  useEffect(() => {
    if (spritePack === "lowpoly" || travelling || takingWalk || paused || dragging || surprised || springActive || pose !== "idle") return;
    const timer = window.setTimeout(() => {
      setPose("yawn");
      poseTimer.current = window.setTimeout(() => setPose("idle"), 1000 + Math.random() * 1000);
    }, 12000 + Math.random() * 14000);
    return () => window.clearTimeout(timer);
  }, [spritePack, travelling, takingWalk, pose, paused, dragging, surprised, springActive]);

  const meowOnClick = () => {
    const sound = Math.random() < 0.5 ? meow.current : secondMeow.current;
    if (sound && volume > 0) {
      if (soundingMeow.current !== sound) soundingMeow.current?.pause();
      soundingMeow.current = sound;
      lastMeowAt.current = performance.now();
      sound.currentTime = 0;
      void sound.play().catch(() => {});
    }
    if (!livePortrait) bounce(spriteBody.current);
  };

  const queueCursorRun = (from: { x: number; y: number }) => {
    window.clearTimeout(pendingCursorRun.current);
    pendingCursorRun.current = window.setTimeout(() => {
      // Rapid follow-up taps belong to the same click burst, not an abort.
      if (press.current) return;
      pendingCursorRun.current = undefined;
      window.clearTimeout(poseTimer.current);
      setPose("idle");
      setCursorRun({ from, onEnd: stopCursorRun });
    }, livePortrait ? ANGER_MS : CURSOR_RUN_QUIET_MS);
  };

  const shortClick = ({ clientX, clientY }: React.PointerEvent<HTMLDivElement>) => {
    if (sleeping) {
      pokeSleep();
      return;
    }
    if (riding) {
      meowOnClick();
      return;
    }
    if (pendingCursorRun.current !== undefined) {
      queueCursorRun({ x: clientX, y: clientY });
      return;
    }
    if (pose === "startled") return;

    const now = performance.now();
    const eyeReaction = livePortrait && portraitTap.current?.(clientX, clientY);
    window.clearTimeout(poseTimer.current);
    if (eyeReaction === "squint") {
      clickTimes.current = [];
      setPose("squint");
      poseTimer.current = window.setTimeout(() => setPose("idle"), SQUINT_MS);
      return;
    }

    clickTimes.current = [...clickTimes.current.filter((time) => now - time <= 1000), now];
    const startled = clickTimes.current.length >= 6;
    if (startled) clickTimes.current = [];
    else if (eyeReaction === "wink") {
      setPose("idle");
      return;
    } else meowOnClick();

    if (startled) {
      angerTimes.current = [...angerTimes.current.filter((time) => now - time <= ANGER_STREAK_MS), now];
      const count = angerTimes.current.length;
      if (count === 3) {
        angerTimes.current = [];
        setAngerWarning(null);
        if (!native || pocketAvailable) queueCursorRun({ x: clientX, y: clientY });
      } else {
        setAngerWarning(count === 1 ? 1 : 2);
      }
    }
    setPose(startled ? "startled" : "speak");
    poseTimer.current = window.setTimeout(() => setPose("idle"), startled ? ANGER_MS : 600);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (ignoringClicks || dragging || panelActive || press.current) return;
    if (event.button !== 2) lastHatTap.current = -Infinity;
    if (springActive) resetSpring();
    const { button, currentTarget, pointerId } = event;
    if (button === 0) {
      if (converting || fileOverWindow) return;
      currentTarget.setPointerCapture(pointerId);
      setHolding(true);
      press.current = {
        pointerId,
        timer: window.setTimeout(() => {
          cancelPress(pointerId);
          stopCursorRun();
          clickTimes.current = [];
          angerTimes.current = [];
          dismiss();
          setPanel("menu");
        }, MENU_HOLD_MS),
      };
    } else if (button === 1 || button === 2) {
      event.preventDefault();
      stopCursorRun();
      window.clearTimeout(poseTimer.current);
      clickTimes.current = [];
      angerTimes.current = [];
      setPose("idle");
      if (button === 1) {
        setMode((current) => NEXT_MODE[current]);
      } else {
        currentTarget.setPointerCapture(pointerId);
        hatPress.current = livePortrait && !paused && !converterActive && !hop
          && portraitTap.current?.(event.clientX, event.clientY, true) === "hat"
          ? { x: event.screenX, y: event.screenY, time: performance.now() } : null;
        setDragPointer(pointerId);
      }
    }
  };

  const releaseDrag = (event: React.PointerEvent<HTMLDivElement>, launch: boolean) => {
    if (event.pointerId !== dragPointer) return;
    const start = hatPress.current;
    hatPress.current = null;
    const now = performance.now();
    const tap = launch && start && now - start.time < 300
      && Math.hypot(event.screenX - start.x, event.screenY - start.y) <= 5;
    const doubleTap = tap && now - lastHatTap.current <= 450;
    lastHatTap.current = tap && !doubleTap ? now : -Infinity;
    finishDrag(launch && !tap);
    if (doubleTap) setImpact("falling");
    setDragPointer(null);
  };

  const cancelPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    if (cancelPress(event.pointerId)) stopCursorRun();
    releaseDrag(event, false);
  };

  const closePanel = () => {
    if (native && menuOpen) void invoke("finish_pet_menu", { action: null }).catch(console.error);
    endSplash();
    setExitHover(null);
    setPreviewEmotion(null);
    setPanel("closed");
  };

  const exitSprite = exitHover === "yes" ? portraits.exitYes : exitHover === "no" ? portraits.exitNo : portraits.idle;
  const emotion = surprised ? portraits.surprised
    : pose === "idle" || pose === "squint" || (spritePack === "lowpoly" && pose === "yawn") ? undefined : portraits[pose];
  const pettingPose = testedEmotion ? (testedEmotion === "petting" ? "right" : null)
    : !exitActive && !emotion ? petting : null;
  const sprite = testedEmotion ? portraits[testedEmotion]
    : exitActive ? exitSprite : emotion ?? (pettingPose ? portraits.petting : portraits.idle);
  const bubble = quitting ? portraits.quitting : cursorRun ? portraits.startled : emotion;
  const showBubble = quitting || (travelling && !riding && !sleeping && !panelActive && !converterActive && !cursorTeleport);
  // Keep the privacy contour legible; heat still has motion, and music still has notes.
  const glow = indicators.onAir ? "on-air" : !travelling && fileOverSprite ? "drop"
    : indicators.hot ? "heat" : musicPlaying ? "music" : undefined;
  const conversionMessage = conversion.kind === "saved" ? t("Сохранено рядом с оригиналом", "Saved beside the original")
    : conversion.kind === "error" || conversion.kind === "unreadable" ? localizeError(conversion.message, t)
    : conversion.kind === "stashing" ? t("Кладу в карман…", "Adding to pocket…")
    : conversion.kind === "stashed" ? [
      conversion.added ? `${t("В кармане", "In pocket")}: +${conversion.added}` : t("Уже в кармане", "Already in pocket"),
      conversion.skipped ? `${t("Пропущено", "Skipped")}: ${conversion.skipped}` : "",
    ].filter(Boolean).join(" · ")
    : conversion.kind === "converting" ? `${t("Конвертация:", "Converting:")} ${conversion.format.toUpperCase()}…`
    : conversion.kind === "checking" ? t("Читаю файл…", "Reading file…") : "";

  return (
    <main
      className="stage"
      style={{
        "--pet-height": `${petHeight}px`, "--base-pet-height": `${baseHeight}px`,
        "--ui-accent": UI_COLORS[color].swatch,
        "--chat-inset": `${chatInset}px`,
        "--preview-entrance-time": `${PREVIEW_ENTRANCE_MS}ms`, "--portrait-time": `${PORTRAIT_MS}ms`,
        "--cursor-run-time": `${CURSOR_RUN_MS}ms`,
        "--cursor-teleport-out-time": `${CURSOR_TELEPORT_OUT_MS}ms`,
        "--cursor-teleport-in-time": `${CURSOR_TELEPORT_IN_MS}ms`,
        "--tickle-hop-time": `${TICKLE_HOP_MS}ms`,
      } as CSSProperties}
      data-ui-color={color}
      data-mode={mode}
      data-sprite-pack={spritePack}
      data-sleeping={sleeping || undefined}
      data-sleep-reaction={sleeping && sleepReaction || undefined}
      data-preview-tickle-hop={!native ? hop?.direction : undefined}
      data-console-active={converterActive || panel !== "closed" || undefined}
      data-startup={intro || startup === "staging" || undefined}
      data-preview-entrance={!native && startup === "walking" || undefined}
      data-walk={takingWalk ? walkSide : undefined}
      data-away={away || undefined}
      data-preview-walk={!native && takingWalk || undefined}
      data-cursor-run={!!cursorRun || undefined}
      data-preview-cursor-run={!native && !!cursorRun && cursorTeleport !== "in" || undefined}
      data-cursor-teleport={cursorTeleport ?? undefined}
      data-preview-panel={!native && expandedPanel !== null && expandedPanel !== "developer" || undefined}
      data-farewell={quitting ? farewell ?? "teleporting" : undefined}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        if (takingWalk) cancelWalk();
        if (expandedPanel) return;
        if (panel === "confirming") void leavePanel(confirmSurface.current, closePanel);
        else if (menuOpen) void leavePanel(menuSurface.current, closePanel);
        else if (choosingDropAction) void leaveFormat(formatSurface.current, dismiss);
      }}
      onPointerDownCapture={(event) => {
        if (cursorRun) {
          if (!cursorTeleport) stopCursorRun();
          event.stopPropagation();
          return;
        }
        if (takingWalk) cancelWalk();
        if (!(event.target instanceof Element)) return;
        if (menuOpen && !event.target.closest(".pet-menu")) {
          if (!native) void leavePanel(menuSurface.current, closePanel);
          event.stopPropagation();
        } else if (choosingDropAction && !event.target.closest(".format-picker")) {
          void leaveFormat(formatSurface.current, dismiss);
          if (event.button === 0) event.stopPropagation();
        }
      }}
    >
      <audio ref={meow} src="/meow.mp3" preload="auto" />
      <audio ref={secondMeow} src="/oneshot-meow-1.mp3" preload="auto" />
      {!native && (
        <PanelContent request={expandedPanel && {
          kind: expandedPanel, petX: window.innerWidth / 2, petY: window.innerHeight - 6 - petHeight / 2, source: photoSource,
        }} playing={playerPlaying} onPlayingChange={setPlayerPlaying}
          onPreviewEmotion={setPreviewEmotion} onDismiss={closePanel} />
      )}
      {sleeping && (
        <div className="sleep-trail" aria-hidden="true" key={sleepReaction === 1 ? "dropped" : "sleep"}>
          <i /><i /><i />
        </div>
      )}
      {greeting && <p className="greeting" role="status">[{greeting}]</p>}
      {!quitting && notes.map(({ id, text, x }) => (
        <span key={id} className="note" style={{ left: `${x}%`, visibility: takingWalk || hideAudioParticles || (travelling && !musicPlaying) ? "hidden" : undefined }}
          onAnimationEnd={() => removeNote(id)} aria-hidden="true">
          {(spritePack === "pixel" || spritePack === "lowpoly") && text}
          {spritePack === "illustrated" && "♥"}
        </span>
      ))}

      {!quitting && choosingDropAction && (
        <div ref={formatSurface} className="console-popover format-picker" role="group" aria-label={t("Действия с изображением", "Image actions")}>
          {conversion.kind === "choosing" && FORMATS.filter((format) => format !== conversion.format).map((format, index) => (
            <button type="button" className="console-option format-option" key={format}
              autoFocus={index === 0} onClick={() => void leaveFormat(formatSurface.current, () => convert(format))}>
              [ {format.toUpperCase()} ]
            </button>
          ))}
          {pocketAvailable && (
            <button type="button" className="console-option image-pocket"
              aria-label={t("В карман", "Add to pocket")} title={t("В карман", "Add to pocket")}
              autoFocus={conversion.kind === "unreadable"} onClick={() => void leaveFormat(formatSurface.current, stashImage)}>
              <PocketIcon />
            </button>
          )}
          {conversion.kind === "choosing" && cameraAvailable && cameraRevealed && (
            <button type="button" className="console-option photo-camera"
              aria-label={t("Метаданные фото", "Photo metadata")} title={t("Метаданные фото", "Photo metadata")}
              onClick={() => void leaveFormat(formatSurface.current, () => {
                setPhotoSource(conversion.source);
                dismiss();
                setPanel("camera");
              })}>
              <MenuIcon name="camera" />
            </button>
          )}
        </div>
      )}
      {!native && menuOpen && previewMenu && (
        <div ref={menuSurface} className="pet-menu-anchor">
          <PetMenu layout={previewMenu} spritePack={spritePack} onSelectSprite={selectSpritePack}
            onSelectPanel={(next) => void leavePanel(menuSurface.current, () => setPanel(next))} />
        </div>
      )}
      {playerPlaying && !panelActive && !converterActive && !takingWalk && !cursorRun && (
        <button type="button" className="player-shortcut" aria-label={t("Открыть плеер", "Open player")} title={t("Открыть плеер", "Open player")}
          onClick={() => setPanel("player")}><span aria-hidden="true">♪</span></button>
      )}
      {showPocket && !takingWalk && !cursorRun && (
        <button type="button" className="pocket-shortcut"
          aria-label={`${t("Карман", "Pocket")}: ${pocketCount}`}
          title={`${t("Карман", "Pocket")}: ${pocketCount}`}
          onClick={() => { dismiss(); setPanel("pocket"); }}>
          <PocketIcon /> <span>{pocketCount}</span>
        </button>
      )}
      {walksEnabled && !panelActive && !converterActive && !takingWalk && !cursorRun && (
        <button type="button" className="album-shortcut" data-unread={unreadFind || undefined}
          aria-label={unreadFind ? t("Альбом: новая находка", "Album: new find") : t("Альбом", "Album")}
          title={t("Альбом", "Album")}
          onClick={() => { markAlbumRead(); setPanel("album"); }}>✦</button>
      )}
      {panel === "confirming" && (
        <div ref={confirmSurface} className="console-popover" role="group" aria-labelledby="exit-question">
          <p className="exit-question" id="exit-question">{t("[выйти???]", "[quit?]")}</p>
          <button type="button" className="console-option exit-yes"
            onPointerEnter={() => setExitHover("yes")} onPointerLeave={() => setExitHover(null)}
            onClick={() => void leavePanel(confirmSurface.current, beginFarewell)}>{t("[да]", "[yes]")}</button>
          <button type="button" className="console-option exit-no" autoFocus
            onPointerEnter={() => setExitHover("no")} onPointerLeave={() => setExitHover(null)}
            onClick={() => void leavePanel(confirmSurface.current, closePanel)}>{t("[нет]", "[no]")}</button>
        </div>
      )}
      {!quitting && <p className="conversion-status" role="status" data-pocket-badge={showPocket || undefined}
        title={conversion.kind === "saved" ? conversion.path : undefined}>
        {conversionMessage}
        {conversion.kind === "saved" && <span>{conversion.path.split(/[\\/]/).pop()}</span>}
      </p>}

      <div
        ref={spriteHitbox}
        className={`sprite-hitbox${dragging ? " dragging" : ""}`}
        aria-hidden={away || (quitting && farewell !== "walking") || undefined}
        data-low-power={(indicators.lowBattery && glow !== undefined) || undefined}
        onPointerDown={onPointerDown}
        onPointerUp={(event) => {
          if (event.button === 0 && cancelPress(event.pointerId)) shortClick(event);
          if (event.button === 2) releaseDrag(event, true);
        }}
        onPointerCancel={cancelPointer}
        onLostPointerCapture={cancelPointer}
        onWheel={(event) => {
          if (event.ctrlKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
          if (windSpring(event.deltaY, event.deltaMode) && !springActive) resetGesture();
        }}
        onPointerMove={(event) => {
          if (event.pointerType === "mouse" && event.buttons === 0 && !springActive) {
            const { left, top, width, height } = event.currentTarget.getBoundingClientRect();
            movePointer((event.clientX - left) / width, (event.clientY - top) / height);
          }
          if (press.current?.pointerId === event.pointerId) {
            const { left, right, top, bottom } = event.currentTarget.getBoundingClientRect();
            if (!(event.buttons & 1) || event.clientX < left || event.clientX >= right
              || event.clientY < top || event.clientY >= bottom) {
              if (cancelPress(event.pointerId)) stopCursorRun();
            }
          }
          const start = hatPress.current;
          if (start && Math.hypot(event.screenX - start.x, event.screenY - start.y) > 5) hatPress.current = null;
          if (!(event.buttons & 2)) releaseDrag(event, true);
        }}
        onPointerLeave={resetGesture}
        onAuxClick={(event) => event.preventDefault()}
      >
        {showBubble && (
          <EmotionBubble sprite={bubble} lowPoly={spritePack === "lowpoly"} />
        )}
        {pose === "startled" && angerWarning && !sleeping && !panelActive && !converterActive && (
          <span className="anger-warning" data-level={angerWarning} aria-hidden="true">
            <i />
            {angerWarning === 2 && <><i /><i /></>}
          </span>
        )}
        {sparks > 0 && (
          <span className="tickle-sparks" aria-hidden="true" key={sparks}>
            <i />
            {sparks === 2 && <><i /><i /></>}
          </span>
        )}
        {indicators.downloading && (
          <div className="download-sparks" aria-hidden="true">
            {Array.from({ length: 8 }, (_, index) => <i key={index} />)}
          </div>
        )}
        <div className={`charge-rim${!livePortrait && !sleeping && !travelling && !exitActive && !surprised && pose === "startled" ? " shake" : ""}`}
          data-flash={indicators.chargeFlash || undefined}>
          {impact === "dizzy" && <div className="dizzy-orbit" aria-hidden="true">
            {[0, 1, 2, 3].map(i => <svg key={i} viewBox="0 0 24 24" style={{ animationDelay: `-${i * .4}s` }}>
              <path d="M12 1L15 8L23 9L17 14L19 22L12 18L5 22L7 14L1 9L9 8Z" />
            </svg>)}
          </div>}
          <div className="sprite-body" ref={spriteBody}>
            <div className="sprite-light" data-glow={glow}
              data-tremble={(indicators.hot && !sleeping && ready && !ignoringClicks) || undefined}>
              {quitting ? (
                <div className="directional-sprite walk-sprite down moving" role="img"
                  aria-label={t("Нико грустно уходит", "Niko sadly walks away")}
                  style={{ backgroundImage: `url("${sprites.walk}")` }} />
              ) : spritePack === "lowpoly"
                && (testedEmotion || sleeping || (ready && (!travelling && !takingWalk || exitActive || cursorTeleport === "in"))) ? (
                <LowPolyPortrait face={sleeping ? portraits.sleep : sprite} tapRef={portraitTap}
                  dizzy={impact === "dizzy"}
                  reaction={(pose === "startled" || pose === "squint") && !sleeping && !testedEmotion ? pose : undefined}
                  dragging={dragging} dragSample={dragSample}
                  petting={sleeping ? null : pettingPose} music={!testedEmotion && musicPlaying}
                  sleepReaction={testedEmotion ? 0 : sleepReaction}
                  resting={!ignoringClicks && !sleeping && !exitActive && !dragging && !panelActive && !travelling}
                  label={sleeping ? t("Нико спит", "Niko sleeping") : t("Нико", "Niko")} />
              ) : sleeping ? (
                <div className="sleep-portrait">
                  <img className="nico" src={portraits.sleep} draggable={false} alt={t("Нико спит", "Niko sleeping")} />
                  {sleepReaction === 2 && <img className="nico sleep-peek" src={portraits.idle} alt="" draggable={false} />}
                  {sleepReaction === 3 && <img className="nico sleep-cover" src={portraits.sleep} alt="" draggable={false} />}
                </div>
              ) : startup === "portrait" ? (
                <div className="arrival-portrait" role="img" aria-label={t("Нико", "Niko")}>
                  <div className="directional-sprite walk-sprite" aria-hidden="true"
                    style={{ backgroundImage: `url("${sprites.walk}")` }} />
                  {spritePack === "lowpoly" ? <LowPolyPortrait face={portraits.idle} label="" /> : <img className="nico" src={portraits.idle} alt="" draggable={false} />}
                </div>
              ) : arrivalBody ? (
                <div className={`directional-sprite walk-sprite${startup === "walking" ? " right moving" : " down"}`}
                  style={{ backgroundImage: `url("${sprites.walk}")` }} role="img" aria-label={t("Нико", "Niko")} />
              ) : (travelling || takingWalk) && !testedEmotion && !exitActive && cursorTeleport !== "in" ? (
                <div className={`directional-sprite ${riding ? "vacuum-sprite" : "walk-sprite"} ${direction}${moving ? " moving" : ""}`}
                  style={{ backgroundImage: `url("${riding ? sprites.vacuum : sprites.walk}")` }}
                  role="img" aria-label={riding ? t("Нико на пылесосе", "Niko on a vacuum") : t("Нико", "Niko")} />
              ) : (
                <img className="nico nico-portrait" data-petting={pettingPose ?? undefined}
                  src={sprite} draggable={false} alt={t("Нико", "Niko")} />
              )}
            </div>
          </div>
        </div>
      </div>
      {hasChatDock && !panelActive && !converterActive && !takingWalk && !cursorRun && <ChatDock />}
    </main>
  );
}
