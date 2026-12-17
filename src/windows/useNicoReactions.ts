import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { reducesMotion } from "./panelMotion";

const DOZE_MS = 2600;

export function useSleepReaction(nativeSleep: boolean) {
  const [dozing, setDozing] = useState(false);
  const [sleepReaction, setSleepReaction] = useState(0);
  const wakeTimer = useRef<number | undefined>(undefined);
  const reactionTimer = useRef<number | undefined>(undefined);

  const scheduleWake = useCallback(() => {
    window.clearTimeout(wakeTimer.current);
    wakeTimer.current = window.setTimeout(() => setDozing(false), DOZE_MS);
  }, []);

  useEffect(() => {
    if (nativeSleep) {
      window.clearTimeout(wakeTimer.current);
      setDozing(true);
    } else {
      // The Windows idle sensor wakes immediately on mouse input. Keep the
      // sleep pose briefly so the clicks that woke it can play the scene.
      scheduleWake();
    }
    return () => window.clearTimeout(wakeTimer.current);
  }, [nativeSleep, scheduleWake]);

  const sleeping = nativeSleep || dozing;
  useEffect(() => {
    if (!sleeping) setSleepReaction(0);
    return () => window.clearTimeout(reactionTimer.current);
  }, [sleeping]);

  const pokeSleep = () => {
    if (sleepReaction === 3) return;
    const next = sleepReaction + 1;
    setSleepReaction(next);
    if (!nativeSleep) scheduleWake();
    window.clearTimeout(reactionTimer.current);
    reactionTimer.current = window.setTimeout(() => setSleepReaction(0), next === 3 ? 1050 : DOZE_MS);
  };

  return { sleeping, sleepReaction, pokeSleep };
}

export type TickleHop = { direction: "left" | "right"; onEnd: () => void };
export const TICKLE_HOP_MS = 420;

const SPRING_RELEASE_MS = 170;
const SPRING_FULL_CHARGE = 480;

export function useSpringReaction(canSpring: boolean, bodyRef: RefObject<HTMLDivElement | null>) {
  const [springActive, setSpringActive] = useState(false);
  const charge = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const animation = useRef<Animation | undefined>(undefined);

  const resetSpring = useCallback(() => {
    window.clearTimeout(timer.current);
    animation.current?.cancel();
    animation.current = undefined;
    charge.current = 0;
    setSpringActive(false);
  }, []);

  useEffect(() => {
    if (!canSpring) resetSpring();
  }, [canSpring, resetSpring]);
  useEffect(() => resetSpring, [resetSpring]);

  const windSpring = (deltaY: number, deltaMode: number) => {
    const body = bodyRef.current;
    if (!canSpring || !body || !deltaY || reducesMotion()) return false;

    const units = deltaMode === WheelEvent.DOM_DELTA_LINE ? 16
      : deltaMode === WheelEvent.DOM_DELTA_PAGE ? window.innerHeight : 1;
    const amount = Math.min(1, charge.current + Math.abs(deltaY * units) / SPRING_FULL_CHARGE);
    if (amount !== charge.current) {
      charge.current = amount;
      const from = getComputedStyle(body).transform;
      animation.current?.cancel();
      animation.current = body.animate([
        { transform: from },
        { transform: `scale(${1 + amount * 0.13}, ${1 - amount * 0.26})` },
      ], { duration: 85, easing: "ease-out", fill: "forwards" });
    }

    setSpringActive(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const from = getComputedStyle(body).transform;
      animation.current?.cancel();
      const bodyHeight = body.offsetHeight;
      const headroom = Math.max(0, body.getBoundingClientRect().top - 4);
      const height = Math.min(headroom, bodyHeight * (0.08 + amount * 0.30));
      charge.current = 0;

      const jump = body.animate([
        { transform: from, easing: "ease-out" },
        { transform: `translateY(${-height}px)`, offset: 0.43, easing: "ease-in" },
        { transform: `scale(${1 + amount * 0.09}, ${1 - amount * 0.12})`, offset: 0.82, easing: "ease-out" },
        { transform: "none" },
      ], { duration: 300 + amount * 150 });
      animation.current = jump;
      jump.onfinish = () => {
        if (animation.current === jump) resetSpring();
      };
    }, SPRING_RELEASE_MS);
    return true;
  };

  return { springActive, windSpring, resetSpring };
}

const GESTURE_STEP = 0.14; // Fraction of the sprite, regardless of its displayed size.
const AXIS_DOMINANCE = 1.25;
const PETTING_LINGER_MS = 950;
const SPARKS_LINGER_MS = 900;

type PointerGesture = {
  x: number;
  y: number;
  axis: "x" | "y" | null;
  direction: number;
  turns: number;
  tickleLevel: number;
};

type PointerReaction =
  | { kind: "petting"; direction: TickleHop["direction"] }
  | { kind: "tickle"; sparks: number };

export function usePointerReaction(canReact: boolean) {
  const [reaction, setReaction] = useState<PointerReaction | null>(null);
  const [hop, setHop] = useState<TickleHop | null>(null);
  const gesture = useRef<PointerGesture | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const stopHop = useCallback(() => setHop(null), []);
  const clearReaction = useCallback(() => {
    window.clearTimeout(timer.current);
    setReaction(null);
  }, []);
  const resetGesture = useCallback(() => {
    gesture.current = null;
    clearReaction();
  }, [clearReaction]);

  useEffect(() => {
    if (!canReact) {
      resetGesture();
      stopHop();
    }
  }, [canReact, resetGesture, stopHop]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const showReaction = (next: PointerReaction, duration: number) => {
    window.clearTimeout(timer.current);
    setReaction(next);
    // Let the pose or sparks fade without discarding progress on a slow gesture.
    timer.current = window.setTimeout(clearReaction, duration);
  };

  const movePointer = (x: number, y: number) => {
    if (!canReact || hop) return;
    const sample = gesture.current ??= { x, y, axis: null, direction: 0, turns: 0, tickleLevel: 0 };
    const dx = x - sample.x;
    const dy = y - sample.y;
    const horizontal = Math.abs(dx);
    const vertical = Math.abs(dy);
    if (Math.max(horizontal, vertical) < GESTURE_STEP) return;

    sample.x = x;
    sample.y = y;
    const axis = horizontal > vertical * AXIS_DOMINANCE ? "x"
      : vertical > horizontal * AXIS_DOMINANCE ? "y" : null;
    if (axis !== sample.axis) {
      sample.axis = axis;
      sample.direction = 0;
      sample.turns = 0;
      sample.tickleLevel = 0;
      clearReaction();
    }
    if (!axis) return;

    const direction = Math.sign(axis === "x" ? dx : dy);
    if (sample.direction === -direction) sample.turns++;
    sample.direction = direction;
    if (axis === "x") {
      if (sample.turns > 0) {
        showReaction({ kind: "petting", direction: x < 0.5 ? "left" : "right" }, PETTING_LINGER_MS);
      }
      return;
    }

    if (sample.turns < 3) return;
    sample.turns = 0;
    sample.tickleLevel++;
    if (sample.tickleLevel < 3) {
      showReaction({ kind: "tickle", sparks: sample.tickleLevel }, SPARKS_LINGER_MS);
    } else {
      resetGesture();
      setHop({ direction: x < 0.5 ? "right" : "left", onEnd: stopHop });
    }
  };

  return {
    petting: canReact && reaction?.kind === "petting" ? reaction.direction : null,
    sparks: canReact && reaction?.kind === "tickle" ? reaction.sparks : 0,
    hop: canReact ? hop : null,
    movePointer, resetGesture, stopHop,
  };
}
