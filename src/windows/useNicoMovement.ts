import { useCallback, useEffect, useRef, useState } from "react";
import { availableMonitors, currentMonitor, cursorPosition, getCurrentWindow, PhysicalPosition, PhysicalSize, type Monitor } from "@tauri-apps/api/window";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { reducesMotion } from "./panelMotion";
import { TICKLE_HOP_MS, type TickleHop } from "./useNicoReactions";
import type { RefObject } from "react";

export type NicoMode = "idle" | "roam" | "taskbar" | "vacuum";
export const PREVIEW_ENTRANCE_MS = 1400;
export const CURSOR_RUN_MS = 2400;
export const CURSOR_TELEPORT_OUT_MS = 180;
export const CURSOR_TELEPORT_IN_MS = 240;
const WALK_AWAY_MS = 90_000;
const EDGE_TRANSITION_MS = 350;
const FAREWELL_SPEED = 240;

type Direction = "left" | "right" | "up" | "down";
type Axis = "x" | "y";
type Point = { x: number; y: number };
type DragSample = { cursor: Point; velocity: Point; time: number };
type DesktopBounds = { position: Point; min: Point; max: Point; scale: number; height: number };

const DRAG_SMOOTHING = 0.016;
const VELOCITY_SMOOTHING = 0.045;
const THROW_DECAY = 1.65;
const MIN_THROW_SPEED = 100;
const MAX_THROW_SPEED = 2600;
const BOUNCE_RESTITUTION = 0.76;
const TASKBAR_GRAVITY = 3000;
const TASKBAR_FRICTION = 5;
const SHAKE_SPEED = 480;
const SHAKE_TURN_MS = 220;
const SURPRISE_MS = 650;
const VACUUM_SPEED = 205.8;
const VACUUM_STOP_RADIUS = 70;

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function workAreaBounds(monitor: Monitor, width: number, height: number) {
  const { position: min, size: area } = monitor.workArea;
  const max = {
    x: Math.max(min.x, min.x + area.width - width),
    y: Math.max(min.y, min.y + area.height - height),
  };
  return { min, max };
}

// The original 140 × 168 window fits the standard sprite up to 120% (108 px).
// Preserve the bottom center when the sprite needs more room.
async function resizePetWindow(extra: number) {
  const nico = getCurrentWindow();
  const [monitor, position, size] = await Promise.all([
    currentMonitor(), nico.outerPosition(), nico.outerSize(),
  ]);
  if (!monitor) return;
  const width = Math.round((140 + extra) * monitor.scaleFactor);
  const height = Math.round((168 + extra) * monitor.scaleFactor);
  if (width === size.width && height === size.height) return;
  const { min, max } = workAreaBounds(monitor, width, height);
  const x = clamp(position.x + Math.round((size.width - width) / 2), min.x, max.x);
  const y = clamp(position.y + size.height - height, min.y, max.y);
  await nico.setSize(new PhysicalSize(width, height));
  await nico.setPosition(new PhysicalPosition(x, y));
}

function bounceAxis(position: number, velocity: number, min: number, max: number) {
  if (min === max) return { position: min, velocity: 0 };
  if (position < min) {
    return { position: min, velocity: Math.abs(velocity) * BOUNCE_RESTITUTION };
  }
  if (position > max) {
    return { position: max, velocity: -Math.abs(velocity) * BOUNCE_RESTITUTION };
  }
  return { position, velocity };
}

function oppositeQuarter(current: number, min: number, max: number) {
  const span = max - min;
  const start = current < min + span / 2 ? max - span / 4 : min;
  return Math.round(start + Math.random() * span / 4);
}

function measureVelocity(sample: DragSample, cursor: Point, elapsed: number): Point {
  const blend = 1 - Math.exp(-elapsed / VELOCITY_SMOOTHING);
  return {
    x: sample.velocity.x + ((cursor.x - sample.cursor.x) / elapsed - sample.velocity.x) * blend,
    y: sample.velocity.y + ((cursor.y - sample.cursor.y) / elapsed - sample.velocity.y) * blend,
  };
}

export function useNicoMovement(
  mode: NicoMode, dragging: boolean, paused: boolean, centerRequest: number, toolsOpen: boolean, petHeight: number,
  entering: boolean, onEntrance: (phase: "walking" | "greeting") => void, chatInset: number,
  onTaskbarLanding: () => Animation | undefined,
  onWalkEnd?: (completed: boolean) => void,
  cursorRun?: { from: Point; onEnd: () => void } | null,
  tickleHop?: TickleHop | null,
  farewellSprite?: RefObject<HTMLDivElement | null>,
  onFarewellEnd?: () => void,
  onHatLanding?: () => void,
) {
  const [direction, setDirection] = useState<Direction>("down");
  const [moving, setMoving] = useState(false);
  const [shaken, setShaken] = useState(false);
  const [flinging, setFlinging] = useState(false);
  const [away, setAway] = useState(false);
  const [walkSide, setWalkSide] = useState<"left" | "right">("left");
  const [cursorTeleport, setCursorTeleport] = useState<"out" | "in" | null>(null);
  const [farewell, setFarewell] = useState<"walking" | "gone" | null>(null);
  const surpriseTimer = useRef<number | undefined>(undefined);
  const positionWrite = useRef(Promise.resolve());
  const dragSample = useRef<DragSample | null>(null);
  const launchVelocity = useRef<Promise<Point> | null>(null);
  const lastCenterRequest = useRef(centerRequest);
  const settlePosition = useCallback(() => positionWrite.current, []);

  useEffect(() => () => window.clearTimeout(surpriseTimer.current), []);

  const extra = Math.max(0, Math.ceil(petHeight) - 108);
  // Cursor runs and farewells use coordinates measured before the sprite changes.
  const keepWindowBounds = !!cursorRun || !!onFarewellEnd;
  useEffect(() => {
    if (!isTauri() || keepWindowBounds) return;
    positionWrite.current = positionWrite.current
      .then(() => resizePetWindow(extra))
      .catch((error: unknown) => console.error("Nico resize:", error));
  }, [extra, keepWindowBounds]);

  const finishDrag = useCallback((launch: boolean) => {
    const sample = dragSample.current;
    if (!sample) return;
    dragSample.current = null;
    const elapsed = (performance.now() - sample.time) / 1000;
    if (launch && elapsed < 0.1) {
      // Include a last flick that happened between the final animation frame and mouse-up.
      launchVelocity.current = cursorPosition()
        .then((point) => measureVelocity(sample, point, Math.max(0.008, elapsed)))
        .catch(() => sample.velocity);
    }
  }, []);

  useEffect(() => {
    if (!onFarewellEnd) {
      setFarewell(null);
      return;
    }

    const sprite = farewellSprite?.current;
    if (!sprite || reducesMotion()) {
      setFarewell("gone");
      onFarewellEnd();
      return;
    }

    let disposed = false;
    let frame = 0;
    let preview: Animation | undefined;
    const finish = () => {
      if (disposed) return;
      setFarewell("gone");
      onFarewellEnd();
    };
    const failed = (error: unknown) => {
      if (disposed) return;
      console.error("Nico farewell:", error);
      finish();
    };

    const box = sprite.getBoundingClientRect();
    const bubble = sprite.querySelector<HTMLElement>(".emotion-bubble");
    // Include the portrait above the walking sprite when clearing the bottom edge.
    const visibleTop = Math.max(0, box.top + Math.min(0, (bubble?.offsetTop ?? 0) - 4));

    if (!isTauri()) {
      const start = window.innerHeight / 2 - (box.top + box.height / 2);
      const end = window.innerHeight - visibleTop;
      preview = sprite.animate([{ translate: `0 ${start}px` }, { translate: `0 ${end}px` }], {
        duration: (end - start) / FAREWELL_SPEED * 1000, fill: "both",
      });
      preview.onfinish = finish;
      setFarewell("walking");
    } else {
      const nico = getCurrentWindow();
      const walkOff = async () => {
        await positionWrite.current;
        if (disposed) return;
        const [monitor, size] = await Promise.all([currentMonitor(), nico.outerSize()]);
        if (disposed) return;
        if (!monitor) return finish();

        const scale = monitor.scaleFactor;
        const screenBottom = monitor.position.y + monitor.size.height;
        const x = monitor.position.x + (monitor.size.width - size.width) / 2;
        const start = monitor.position.y + monitor.size.height / 2 - (box.top + box.height / 2) * scale;
        const end = screenBottom - visibleTop * scale;
        const move = (y: number) => {
          const write = nico.setPosition(new PhysicalPosition(Math.round(x), Math.round(y)));
          positionWrite.current = write.catch(() => {});
          return write;
        };
        await move(start);
        if (disposed) return;
        setFarewell("walking");
        const started = performance.now();
        const tick = async (now: number) => {
          if (disposed) return;
          const y = Math.min(end, start + (now - started) * FAREWELL_SPEED * scale / 1000);
          await move(y);
          if (disposed) return;

          // Clip at this monitor's edge even if another monitor is below it.
          const clip = box.bottom - (screenBottom - y) / scale;
          if (clip > 0) sprite.style.clipPath = `inset(-100px -20px ${clip}px)`;
          if (y < end) frame = requestAnimationFrame((time) => void tick(time).catch(failed));
          else finish();
        };
        frame = requestAnimationFrame((time) => void tick(time).catch(failed));
      };
      void walkOff().catch(failed);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      preview?.cancel();
      sprite.style.removeProperty("clip-path");
    };
  }, [farewellSprite, onFarewellEnd]);

  useEffect(() => {
    const launch = launchVelocity.current;
    launchVelocity.current = null;
    if (toolsOpen || onFarewellEnd) return;
    let disposed = false;
    let timer: number | undefined;

    function teleportHome(restore: () => void | Promise<void>, onEnd: () => void) {
      const reduced = reducesMotion();
      setMoving(false);
      setCursorTeleport("out");
      timer = window.setTimeout(async () => {
        try {
          await restore();
          if (disposed) return;
          setCursorTeleport("in");
          timer = window.setTimeout(onEnd, reduced ? 0 : CURSOR_TELEPORT_IN_MS);
        } catch (error) {
          if (disposed) return;
          console.error("Nico teleport:", error);
          onEnd();
        }
      }, reduced ? 0 : CURSOR_TELEPORT_OUT_MS);
    }

    if (!isTauri()) {
      if (onHatLanding) {
        timer = window.setTimeout(onHatLanding, 200);
        return () => window.clearTimeout(timer);
      }
      if (tickleHop) {
        timer = window.setTimeout(tickleHop.onEnd, TICKLE_HOP_MS);
        return () => window.clearTimeout(timer);
      }
      if (cursorRun) {
        setMoving(true);
        setDirection("left");
        timer = window.setTimeout(() => teleportHome(() => {}, cursorRun.onEnd), CURSOR_RUN_MS);
        return () => {
          disposed = true;
          window.clearTimeout(timer);
          setMoving(false);
          setCursorTeleport(null);
        };
      }
      if (onWalkEnd) {
        setWalkSide("left");
        setDirection("left");
        setMoving(true);
        setAway(true);
        let timer = window.setTimeout(() => {
          setDirection("right");
          setAway(false);
          timer = window.setTimeout(() => onWalkEnd(true), EDGE_TRANSITION_MS);
        }, WALK_AWAY_MS);
        return () => {
          window.clearTimeout(timer);
          setAway(false);
          setMoving(false);
        };
      }
      if (!entering) return;
      if (reducesMotion()) {
        onEntrance("greeting");
        return;
      }
      onEntrance("walking");
      const entranceTimer = window.setTimeout(() => onEntrance("greeting"), PREVIEW_ENTRANCE_MS);
      return () => window.clearTimeout(entranceTimer);
    }
    if (centerRequest !== lastCenterRequest.current) {
      lastCenterRequest.current = centerRequest;
      window.clearTimeout(surpriseTimer.current);
      setShaken(false);
      // Wait for the last move so it cannot overwrite the tray's restore.
      positionWrite.current = positionWrite.current
        .then(() => getCurrentWindow().center())
        .catch((error: unknown) => console.error("Nico center:", error));
      return;
    }
    if (!entering && !dragging && !onHatLanding && (paused || (mode === "idle" && !launch && !onWalkEnd && !tickleHop))) return;

    const nico = getCurrentWindow();
    let frame = 0;
    let lastWritten: Point | undefined;
    let landingAnimation: Animation | undefined;

    function reportError(error: unknown) {
      if (!disposed) console.error("Nico movement:", error);
    }

    async function moveTo(position: Point) {
      const next = new PhysicalPosition(Math.round(position.x), Math.round(position.y));
      if (next.x === lastWritten?.x && next.y === lastWritten.y) return;
      const write = nico.setPosition(next);
      positionWrite.current = write.catch(() => {});
      await write;
      lastWritten = next;
    }

    // One position update at a time; synchronize with repaint instead of adding
    // a fixed delay after each native call.
    function animate(step: (elapsed: number, now: number) => Promise<boolean>, done: () => void, failed = done) {
      let previous = performance.now();

      async function tick(now: number) {
        if (disposed) return;
        const elapsed = clamp((now - previous) / 1000, 0.001, 0.05);
        previous = now;
        try {
          const keepGoing = await step(elapsed, now);
          if (disposed) return;
          if (keepGoing) frame = requestAnimationFrame(tick);
          else done();
        } catch (error) {
          reportError(error);
          if (!disposed) failed();
        }
      }

      frame = requestAnimationFrame(tick);
    }

    async function drag() {
      const startCursor = cursorPosition();
      await positionWrite.current;
      const [cursor, origin] = await Promise.all([startCursor, nico.outerPosition()]);
      if (disposed) return;
      const sample: DragSample = { cursor, velocity: { x: 0, y: 0 }, time: performance.now() };
      dragSample.current = sample;
      let current: Point = origin;
      let lastStroke: { dx: number; dy: number; length: number; time: number } | undefined;
      lastWritten = origin;

      animate(async (elapsed, now) => {
        const point = await cursorPosition();
        if (disposed || dragSample.current !== sample) return false;

        const dx = point.x - sample.cursor.x;
        const dy = point.y - sample.cursor.y;
        const length = Math.hypot(dx, dy);
        const strokeTime = Math.max(1, now - sample.time);
        if (mode !== "vacuum" && length >= Math.max(4, SHAKE_SPEED * strokeTime / 1000) * window.devicePixelRatio) {
          // Use raw cursor directions; smoothed velocity hides quick reversals.
          if (lastStroke && now - lastStroke.time <= SHAKE_TURN_MS
            && dx * lastStroke.dx + dy * lastStroke.dy < -0.25 * length * lastStroke.length) {
            setShaken(true);
            window.clearTimeout(surpriseTimer.current);
            surpriseTimer.current = window.setTimeout(() => setShaken(false), SURPRISE_MS);
          }
          lastStroke = { dx, dy, length, time: now };
        }

        sample.velocity = measureVelocity(sample, point, elapsed);
        sample.time = now;
        sample.cursor = point;

        const blend = 1 - Math.exp(-elapsed / DRAG_SMOOTHING);
        current = {
          x: current.x + (origin.x + point.x - cursor.x - current.x) * blend,
          y: current.y + (origin.y + point.y - cursor.y - current.y) * blend,
        };
        await moveTo(current);
        return true;
      }, () => {});
    }

    async function desktopBounds(): Promise<DesktopBounds | undefined> {
      await positionWrite.current;
      if (disposed) return;
      const [position, monitor, size] = await Promise.all([
        nico.outerPosition(), currentMonitor(), nico.outerSize(),
      ]);
      if (disposed || !monitor) return;
      lastWritten = position;
      return { position, ...workAreaBounds(monitor, size.width, size.height), scale: monitor.scaleFactor, height: size.height };
    }

    async function walkIn() {
      const bounds = await desktopBounds();
      if (disposed) return;
      if (!bounds) {
        onEntrance("greeting");
        return;
      }

      const { min, max, scale, height } = bounds;
      const centerX = (min.x + max.x) / 2;
      const spriteCenterFromBottom = (6 + petHeight / 2) * scale;
      const y = clamp((min.y + max.y - height) / 2 + spriteCenterFromBottom, min.y, max.y);
      if (reducesMotion() || centerX === min.x) {
        await moveTo({ x: centerX, y });
        if (!disposed) onEntrance("greeting");
        return;
      }

      // Move the hidden window into place before revealing the walking sprite.
      await moveTo({ x: min.x, y });
      if (disposed) return;
      onEntrance("walking");
      const started = performance.now();
      const duration = clamp((centerX - min.x) / (320 * scale) * 1000, 900, 4000);
      animate(async (_elapsed, now) => {
        const progress = Math.min(1, (now - started) / duration);
        await moveTo({ x: min.x + (centerX - min.x) * progress, y });
        return progress < 1;
      }, () => onEntrance("greeting"));
    }

    async function takeWalk(finish: (completed: boolean) => void) {
      const bounds = await desktopBounds();
      if (disposed) return;
      if (!bounds) return finish(false);

      const { position, min, max, scale } = bounds;
      let x = clamp(position.x, min.x, max.x);
      const home = x;
      const y = clamp(position.y, min.y, max.y);
      const side = home - min.x <= max.x - home ? "left" : "right";
      const reduced = reducesMotion();
      const edge = reduced ? home : side === "left" ? min.x : max.x;
      const leg = (target: number, facing: Direction, done: () => void) => {
        setDirection(facing);
        setMoving(!reduced);
        animate(async (elapsed) => {
          const stride = 240 * scale * elapsed;
          const remaining = target - x;
          x = Math.abs(remaining) <= stride ? target : x + Math.sign(remaining) * stride;
          await moveTo({ x, y });
          return x !== target;
        }, done, () => finish(false));
      };

      setWalkSide(side);
      leg(edge, side, () => {
        setAway(true);
        timer = window.setTimeout(() => {
          const facing = side === "left" ? "right" : "left";
          setDirection(facing);
          setAway(false);
          timer = window.setTimeout(() => leg(home, facing, () => finish(true)), reduced ? 0 : EDGE_TRANSITION_MS);
        }, WALK_AWAY_MS);
      });
    }

    async function runWithCursor({ from, onEnd }: NonNullable<typeof cursorRun>) {
      const bounds = await desktopBounds();
      if (disposed) return;
      if (!bounds) return onEnd();

      const { position, min, max, scale } = bounds;
      const [origin, cursor] = await Promise.all([nico.innerPosition(), cursorPosition()]);
      if (disposed) return;
      const offset = { x: cursor.x - origin.x, y: cursor.y - origin.y };
      const ratio = window.devicePixelRatio;
      // If the pointer has already left the release point, don't take it back.
      if (Math.hypot(offset.x - from.x * ratio, offset.y - from.y * ratio) > 10 * ratio) {
        return onEnd();
      }

      const dx = position.x - min.x < max.x - position.x ? 1 : -1;
      const dy = position.y - min.y < max.y - position.y ? 1 : -1;
      const turnX = clamp(position.x + dx * 280 * scale, min.x, max.x);
      const turnY = clamp(position.y + dy * 160 * scale, min.y, max.y);
      const route: { axis: Axis; target: number }[] = [
        { axis: "x", target: turnX },
        { axis: "y", target: turnY },
        { axis: "x", target: clamp(position.x, min.x, max.x) },
      ];
      const current = { ...position };
      let expected: Point = cursor;
      let leg = 0;
      let completed = false;
      const until = performance.now() + CURSOR_RUN_MS;
      setMoving(true);

      animate(async (elapsed, now) => {
        const step = route[leg];
        if (now >= until || !step) {
          completed = true;
          return false;
        }
        const { axis, target } = step;
        const remaining = target - current[axis];
        const stride = 300 * scale * elapsed;
        const delta = clamp(remaining, -stride, stride);
        current[axis] = Math.abs(remaining) <= stride ? target : current[axis] + delta;
        if (current[axis] === target) leg++;
        if (delta !== 0) setDirection(axis === "x" ? (delta > 0 ? "right" : "left") : (delta > 0 ? "down" : "up"));

        const nextPosition = { x: Math.round(current.x), y: Math.round(current.y) };
        const carry = invoke<Point | null>("carry_pet_cursor", { expected, offset, position: nextPosition });
        // A new movement or tray action must wait for the in-flight cursor step too.
        positionWrite.current = carry.then(() => {}, () => {});
        const next = await carry;
        if (!next) return false;
        expected = next;
        lastWritten = nextPosition;
        return true;
      }, () => {
        // The cursor stays where the run ended; only the pet window returns.
        if (completed) teleportHome(() => moveTo(position), onEnd);
        else onEnd();
      }, onEnd);
    }

    async function hopAside({ direction, onEnd }: TickleHop) {
      const bounds = await desktopBounds();
      if (disposed) return;
      if (!bounds) return onEnd();
      const { position, min, max, scale } = bounds;
      const stride = (direction === "left" ? -1 : 1) * 46 * scale;
      const x = clamp(position.x, min.x, max.x);
      const y = clamp(position.y, min.y, max.y);
      let endX = clamp(x + stride, min.x, max.x);
      if (Math.abs(endX - x) < Math.abs(stride) / 2) endX = clamp(x - stride, min.x, max.x);
      if (reducesMotion()) {
        await moveTo({ x: endX, y });
        if (!disposed) onEnd();
        return;
      }
      const started = performance.now();
      animate(async (_elapsed, now) => {
        const progress = clamp((now - started) / TICKLE_HOP_MS, 0, 1);
        const lift = Math.sin(progress * Math.PI) * 16 * scale;
        await moveTo({ x: x + (endX - x) * progress, y: Math.max(min.y, y - lift) });
        return progress < 1;
      }, onEnd);
    }

    async function fling(velocity: Point) {
      const bounds = await desktopBounds();
      if (!bounds) return resumeRoute();
      const { position, min, max, scale } = bounds;
      const speed = Math.hypot(velocity.x, velocity.y);
      if (speed < MIN_THROW_SPEED * scale) return resumeRoute();
      const speedLimit = Math.min(1, MAX_THROW_SPEED * scale / speed);
      let vx = velocity.x * speedLimit;
      let vy = velocity.y * speedLimit;
      let x = clamp(position.x, min.x, max.x);
      let y = clamp(position.y, min.y, max.y);

      setFlinging(mode !== "vacuum");
      animate(async (elapsed) => {
        const horizontal = bounceAxis(x + vx * elapsed, vx, min.x, max.x);
        const vertical = bounceAxis(y + vy * elapsed, vy, min.y, max.y);
        const decay = Math.exp(-THROW_DECAY * elapsed);
        x = horizontal.position;
        y = vertical.position;
        vx = horizontal.velocity * decay;
        vy = vertical.velocity * decay;
        await moveTo({ x, y });
        return Math.hypot(vx, vy) > 18 * scale;
      }, () => {
        setFlinging(false);
        resumeRoute();
      });
    }

    function fallToTaskbar({ position, min, max, scale }: DesktopBounds, velocity = { x: 0, y: 0 }) {
      const speed = Math.hypot(velocity.x, velocity.y);
      const speedLimit = speed > MAX_THROW_SPEED * scale ? MAX_THROW_SPEED * scale / speed : 1;
      let x = clamp(position.x, min.x, max.x);
      let y = position.y;
      let vx = velocity.x * speedLimit;
      // If released over the taskbar itself, return to its upper edge from below.
      const fromBelow = y > max.y;
      const gravity = (fromBelow ? -1 : 1) * TASKBAR_GRAVITY * scale;
      let vy = (fromBelow ? Math.min(0, velocity.y) : velocity.y) * speedLimit;

      setFlinging(speed >= MIN_THROW_SPEED * scale);
      animate(async (elapsed) => {
        const horizontal = bounceAxis(x + vx * elapsed, vx, min.x, max.x);
        const nextY = y + (vy + gravity * elapsed / 2) * elapsed;
        const landed = fromBelow ? nextY <= max.y : nextY >= max.y;
        const impact = landed && y < max.y;
        const hitCeiling = y >= min.y && nextY < min.y;
        x = horizontal.position;
        y = landed ? max.y : hitCeiling ? min.y : nextY;
        vx = horizontal.velocity * Math.exp(-(landed ? TASKBAR_FRICTION : THROW_DECAY) * elapsed);
        vy = landed || hitCeiling ? 0 : vy + gravity * elapsed;
        await moveTo({ x, y });
        if (impact && !disposed && !onHatLanding) landingAnimation = onTaskbarLanding();
        return !landed || Math.abs(vx) > 18 * scale;
      }, () => {
        setFlinging(false);
        if (onHatLanding) onHatLanding();
        else pause();
      });
    }

    function pause() {
      if (disposed) return;
      setMoving(false);
      timer = window.setTimeout(() => void startRoute(), 650 + Math.random() * 1350);
    }

    function resumeRoute() {
      if (disposed || mode === "idle") return;
      if (mode === "vacuum") void followCursor().catch(reportError);
      else void startRoute();
    }

    async function followCursor() {
      await positionWrite.current;
      if (disposed) return;
      const [position, size, monitors] = await Promise.all([
        nico.outerPosition(), nico.outerSize(), availableMonitors(),
      ]);
      if (disposed || !monitors.length) return;

      const width = size.width / window.devicePixelRatio;
      const height = size.height / window.devicePixelRatio;
      const screens = monitors.map((monitor) => ({
        monitor,
        ...workAreaBounds(monitor, width * monitor.scaleFactor, height * monitor.scaleFactor),
      }));
      let current: Point = position;
      lastWritten = position;

      animate(async (elapsed) => {
        const cursor = await cursorPosition();
        if (disposed) return false;
        const screen = screens.find(({ monitor: { position, size } }) => (
          cursor.x >= position.x && cursor.x < position.x + size.width
          && cursor.y >= position.y && cursor.y < position.y + size.height
        ));
        if (!screen) {
          setMoving(false);
          return true;
        }

        const scale = window.devicePixelRatio;
        const dx = cursor.x - (current.x + width * scale / 2);
        const centerFromBottom = 6 + petHeight / 2 + chatInset;
        const dy = cursor.y - (current.y + (height - centerFromBottom) * scale);
        const distance = Math.hypot(dx, dy);
        // Stop short so the pet doesn't cover the cursor or run away when clicked.
        const approach = distance > VACUUM_STOP_RADIUS * scale ? 1 - VACUUM_STOP_RADIUS * scale / distance : 0;
        const remainingX = clamp(current.x + dx * approach, screen.min.x, screen.max.x) - current.x;
        const remainingY = clamp(current.y + dy * approach, screen.min.y, screen.max.y) - current.y;
        const remaining = Math.hypot(remainingX, remainingY);
        if (remaining <= 1) {
          setMoving(false);
          return true;
        }

        const step = Math.min(1, VACUUM_SPEED * scale * elapsed / remaining);
        setDirection(Math.abs(remainingX) >= Math.abs(remainingY)
          ? (remainingX > 0 ? "right" : "left")
          : (remainingY > 0 ? "down" : "up"));
        setMoving(true);
        current = { x: current.x + remainingX * step, y: current.y + remainingY * step };
        await moveTo(current);
        return true;
      }, () => setMoving(false));
    }

    async function startRoute(velocity?: Point) {
      try {
        const bounds = await desktopBounds();
        if (!bounds) {
          pause();
          return;
        }
        const { position, min, max, scale } = bounds;
        if (mode === "taskbar" && (position.y !== max.y || velocity)) {
          fallToTaskbar(bounds, velocity);
          return;
        }
        let current: Point = {
          x: clamp(position.x, min.x, max.x),
          y: clamp(position.y, min.y, max.y),
        };
        await moveTo(current);
        if (disposed) return;

        const width = max.x - min.x;
        const height = max.y - min.y;
        const across: Axis = mode === "taskbar" || Math.random() * (width + height) < width ? "x" : "y";
        const target = {
          x: across === "x" ? oppositeQuarter(current.x, min.x, max.x)
            : Math.round(min.x + Math.random() * width),
          y: mode === "taskbar" ? max.y
            : across === "y" ? oppositeQuarter(current.y, min.y, max.y)
            : Math.round(min.y + Math.random() * height),
        };
        const axes: Axis[] = mode === "taskbar" ? ["x"] : across === "x" ? ["x", "y"] : ["y", "x"];

        animate(async (elapsed) => {
          const axis = axes.find((axis) => current[axis] !== target[axis]);
          if (!axis) return false;
          const remaining = target[axis] - current[axis];
          const stride = 150 * scale * elapsed;
          current[axis] = Math.abs(remaining) <= stride
            ? target[axis]
            : current[axis] + Math.sign(remaining) * stride;
          setDirection(axis === "x" ? (remaining > 0 ? "right" : "left") : (remaining > 0 ? "down" : "up"));
          setMoving(true);
          await moveTo(current);
          return true;
        }, pause);
      } catch (error) {
        reportError(error);
        pause();
      }
    }

    if (entering) void walkIn().catch((error: unknown) => {
      reportError(error);
      if (!disposed) onEntrance("greeting");
    });
    else if (onHatLanding) void desktopBounds().then(bounds => {
      if (disposed) return;
      if (bounds) fallToTaskbar(bounds);
      else onHatLanding();
    }).catch(error => {
      reportError(error);
      if (!disposed) onHatLanding();
    });
    else if (dragging) void drag().catch(reportError);
    else if (cursorRun) void runWithCursor(cursorRun).catch((error: unknown) => {
      reportError(error);
      if (!disposed) cursorRun.onEnd();
    });
    else if (tickleHop) void hopAside(tickleHop).catch((error: unknown) => {
      reportError(error);
      if (!disposed) tickleHop.onEnd();
    });
    else if (launch) void launch.then((velocity) => (
      mode === "taskbar" ? startRoute(velocity) : fling(velocity)
    )).catch((error: unknown) => {
      reportError(error);
      resumeRoute();
    });
    else if (onWalkEnd) void takeWalk(onWalkEnd).catch((error: unknown) => {
      reportError(error);
      if (!disposed) onWalkEnd(false);
    });
    else resumeRoute();

    return () => {
      disposed = true;
      if (dragging) dragSample.current = null;
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      landingAnimation?.cancel();
      setMoving(false);
      setFlinging(false);
      if (onWalkEnd) setAway(false);
      if (cursorRun) setCursorTeleport(null);
    };
  }, [dragging, mode, paused, centerRequest, toolsOpen, petHeight, entering, onEntrance, chatInset, onTaskbarLanding, onWalkEnd, cursorRun, tickleHop, onFarewellEnd, onHatLanding]);

  return {
    direction,
    moving: (mode !== "idle" || !!onWalkEnd) && !dragging && !paused && moving,
    away: !!onWalkEnd && away,
    walkSide,
    cursorTeleport: cursorRun ? cursorTeleport : null,
    farewell,
    surprised: shaken || flinging,
    settlePosition,
    dragSample,
    finishDrag,
  };
}
