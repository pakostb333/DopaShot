import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { SPRITE_PACKS } from "./nicoSprites";
import "./lowPolyPortrait.css";

const portraits = SPRITE_PACKS.lowpoly.portraits;
export type PortraitTap = (clientX: number, clientY: number, hatOnly?: boolean) => "hat" | "wink" | "squint" | null;
type Props = {
  face: string;
  reaction?: "startled" | "squint";
  label: string;
  petting?: string | null;
  music?: boolean;
  sleepReaction?: number;
  resting?: boolean;
  dizzy?: boolean;
  dragging?: boolean;
  dragSample?: RefObject<{ velocity: { x: number; y: number } } | null>;
  tapRef?: RefObject<PortraitTap | null>;
};
export type PortraitState = {
  pose: keyof typeof portraits | "squint";
  dizzy: boolean;
  angry: boolean;
  petting: string | null;
  music: boolean;
  sleepReaction: number;
  resting: boolean;
  dragging: boolean;
  dragSample?: Props["dragSample"];
  x: number;
  y: number;
  nearby: boolean;
  movedAt: number;
  shyUntil: number;
  shySide: number;
  attentionUntil: number;
  attentionSide: number;
  winkUntil: [number, number];
  dragX: number;
  dragY: number;
  dragAt: number;
  pickHat?: (x: number, y: number) => boolean;
  pickEye?: (x: number, y: number) => number;
};

function followPointer(canvas: HTMLCanvasElement, state: PortraitState, tapRef: RefObject<PortraitTap | null>) {
  let stopped = false;
  let timer: number;
  let lastX = Infinity, lastY = Infinity;
  let faceStart = 0, distance = 0;
  let side = 0;
  let lastEye: { index: number; time: number } | undefined;
  let taps: number[] = [];
  let previousDrag: { x: number; y: number; at: number } | undefined;

  function notice(x: number) {
    const now = performance.now();
    const direction = Math.sign(x);
    if (side !== direction || Math.abs(x) < .07) taps = [];
    if (Math.abs(x) < .07) return;
    side = direction;
    taps = taps.filter(at => now - at <= 2000);
    taps.push(now);
    if (taps.length === 3) {
      state.attentionSide = side;
      state.attentionUntil = now + 1900;
      taps = [];
    }
  }

  tapRef.current = (clientX, clientY, hatOnly) => {
    const rect = canvas.getBoundingClientRect();
    const x = (clientX - rect.left) / rect.width - .5;
    const y = (clientY - rect.top) / rect.height - .5;
    if (hatOnly) return state.pickHat?.(2 * x, -2 * y) ? "hat" : null;
    notice(x);
    const eye = state.pickEye?.(2 * x, -2 * y) ?? -1;
    if (eye < 0) return null;
    const now = performance.now();
    if (lastEye && lastEye.index !== eye && now - lastEye.time <= 5000) {
      lastEye = undefined;
      state.winkUntil.fill(0);
      taps = [];
      return "squint";
    }
    lastEye = { index: eye, time: now };
    state.winkUntil[eye] = now + (state.winkUntil[eye] > now - 400 ? 630 : 360);
    return "wink";
  };

  function look(x: number, y: number) {
    if (!state.resting) return;
    const step = Math.hypot(x - lastX, y - lastY);
    if (step < .012) return;
    const now = performance.now();
    if (Math.abs(x) > .27 || y < -.2 || y > .115 || now - state.movedAt > 320 ||
        !Number.isFinite(step) || now < state.shyUntil + 1000) {
      faceStart = now;
      distance = 0;
    } else {
      distance += step;
      if (now - faceStart > 1800 && distance > 1.6) {
        state.shySide = x < 0 ? -1 : 1;
        state.shyUntil = now + 1150;
        distance = 0;
      }
    }
    lastX = x;
    lastY = y;
    state.nearby = Math.hypot(x, y) < 1.15;
    state.movedAt = now;
    state.x = Math.tanh(x);
    state.y = Math.tanh(-.03 - y);
  }

  function pointer(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width) return;
    if (event.type === "pointerdown" && event.button === 2) {
      previousDrag = { x: event.screenX, y: event.screenY, at: performance.now() };
      state.dragX = state.dragY = 0;
      return;
    }
    if (state.dragging && (event.buttons & 2)) {
      const now = performance.now();
      if (previousDrag) {
        const elapsed = Math.max(12, now - previousDrag.at);
        state.dragX = Math.tanh((event.screenX - previousDrag.x) / elapsed);
        state.dragY = Math.tanh((event.screenY - previousDrag.y) / elapsed);
        state.dragAt = now;
      }
      previousDrag = { x: event.screenX, y: event.screenY, at: now };
      return;
    }
    previousDrag = undefined;
    const x = (event.clientX - rect.left) / rect.width - .5;
    const y = (event.clientY - rect.top) / rect.height - .5;
    look(x, y);
    if (!isTauri() && event.type === "pointerdown" && event.button === 0 && state.resting &&
        Math.abs(x) > .5 && Math.abs(x) <= 2.5 && Math.abs(y) <= 1.5) notice(x);
  }

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  let wasDown = false;
  async function poll() {
    let delay = 180;
    if (state.resting && !reduced.matches) {
      const rect = canvas.getBoundingClientRect();
      const scale = devicePixelRatio;
      try {
        const [x, y, down] = await invoke<[number, number, boolean]>("pet_pointer", {
          center: [(rect.left + rect.width / 2) * scale, (rect.top + rect.height / 2) * scale],
          size: rect.width * scale,
        });
        if (stopped) return;
        look(x, y);
        if (state.resting && down && !wasDown) notice(x);
        wasDown = down;
        if (Math.abs(x) <= 2.5 && Math.abs(y) <= 1.5) delay = 32;
      } catch {
        delay = 1000;
      }
    } else {
      taps = [];
      wasDown = false;
    }
    if (!stopped) timer = window.setTimeout(poll, delay);
  }
  window.addEventListener("pointermove", pointer);
  window.addEventListener("pointerdown", pointer);
  if (isTauri()) void poll();
  return () => {
    stopped = true;
    window.clearTimeout(timer);
    tapRef.current = null;
    window.removeEventListener("pointermove", pointer);
    window.removeEventListener("pointerdown", pointer);
  };
}

export function LowPolyPortrait({ face, label, reaction, petting = null, music = false, sleepReaction = 0, resting = false, dizzy = false, dragging = false, dragSample, tapRef }: Props) {
  const box = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState(false);
  const model = useRef<PortraitState>({ pose: "idle", dizzy, angry: false, petting, music, sleepReaction, resting, dragging, dragSample,
    x: 0, y: 0, nearby: false, movedAt: 0, shyUntil: 0, shySide: 1, attentionUntil: 0, attentionSide: 0,
    winkUntil: [0, 0], dragX: 0, dragY: 0, dragAt: 0 });
  useLayoutEffect(() => {
    const keys = Object.keys(portraits) as (keyof typeof portraits)[];
    const pose = reaction ?? keys.find(key => portraits[key] === face) ?? "idle";
    Object.assign(model.current, { pose, dizzy, angry: reaction === "startled", petting, music, sleepReaction, resting, dragging, dragSample });
  }, [face, dizzy, reaction, petting, music, sleepReaction, resting, dragging, dragSample]);

  useEffect(() => {
    const canvas = box.current!;
    let stopped = false;
    let dispose: (() => void) | undefined;
    async function start() {
      const { mountPortrait } = await import("./liveModel");
      if (stopped) return;
      dispose = await mountPortrait(canvas, model.current);
      if (stopped) dispose?.();
      else setLoaded(true);
    }
    start().catch(error => console.error("Low Poly 3D", error));
    return () => {
      stopped = true;
      dispose?.();
    };
  }, []);

  useEffect(() => {
    if (!loaded || !tapRef) return;
    return followPointer(box.current!, model.current, tapRef);
  }, [loaded, tapRef]);

  return <canvas className="nico live-portrait" ref={box} role="img" aria-label={label}
    style={loaded ? undefined : { backgroundImage: `url("${face}")` }} />;
}
