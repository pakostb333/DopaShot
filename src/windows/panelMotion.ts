import { useCallback, useLayoutEffect, useRef } from "react";
import { playButtonSound } from "./buttonSound";

export function reducesMotion() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const presses = new WeakMap<Element, Animation>();
const pressControl = "button, summary, select, input:is([type='checkbox'], [type='radio'])";

export function respondToControl(event: Event) {
  if (!(event.target instanceof Element)) return;
  const control = event.target.closest<HTMLElement>(pressControl);
  if (!control || control.closest("[inert], [aria-disabled='true']") || control.matches(":disabled")) return;
  if (control.matches("select") !== (event.type === "change")) return;
  if (event.isTrusted && control.matches("button")) void playButtonSound();
  if (reducesMotion() || !control.animate) return;

  presses.get(control)?.cancel();
  const press = control.animate([{ scale: ".955" }, { scale: "1.025", offset: .58 }, { scale: "1" }], {
    duration: 210, easing: "cubic-bezier(.2,.7,.25,1)",
  });
  presses.set(control, press);
}

type SurfaceExit = {
  target?: Keyframe | ((element: HTMLElement) => Keyframe | Promise<Keyframe>);
  duration?: number;
};

type PendingExit = { element: HTMLElement; animation?: Animation };

export function useSurfaceExit(identity?: unknown) {
  const pending = useRef<PendingExit | null>(null);

  const cancelExit = useCallback(() => {
    const exit = pending.current;
    pending.current = null;
    if (!exit) return;
    exit.animation?.cancel();
    exit.element.inert = false;
  }, []);

  useLayoutEffect(() => cancelExit, [cancelExit, identity]);

  const leave = useCallback(async (element: HTMLElement | null, onExit: () => void | Promise<void>, {
    target = { transform: "translateY(5px) scale(.97)" }, duration = 155,
  }: SurfaceExit = {}) => {
    if (pending.current) return;
    if (!element) {
      await onExit();
      return;
    }

    const exit: PendingExit = { element };
    pending.current = exit;
    const focused = document.activeElement;
    element.inert = true;
    try {
      if (duration && element.animate && !reducesMotion()) {
        const end = typeof target === "function" ? await target(element) : target;
        if (pending.current !== exit || !element.isConnected) return;
        const { opacity, transform, filter } = getComputedStyle(element);
        const animation = element.animate([{ opacity, transform, filter }, { opacity: 0, ...end }], {
          duration, easing: "cubic-bezier(.4,0,.65,1)", fill: "forwards",
        });
        exit.animation = animation;
        let timeout = 0;
        await Promise.race([
          animation.finished.catch(() => {}),
          new Promise<void>((resolve) => { timeout = window.setTimeout(resolve, duration + 80); }),
        ]);
        window.clearTimeout(timeout);
      }
      if (pending.current === exit && element.isConnected) await onExit();
      // Keep the last frame until the owner removes the surface or opens it again.
    } catch (error) {
      if (pending.current === exit) {
        cancelExit();
        if (focused instanceof HTMLElement && element.contains(focused)) focused.focus({ preventScroll: true });
      }
      throw error;
    }
  }, [cancelExit]);

  return { leave, cancelExit };
}
