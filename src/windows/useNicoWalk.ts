import { useCallback, useEffect, useRef, useState } from "react";
import { collectWalkFind } from "./walkFinds";

const IDLE_MS = 3 * 60 * 1000;

export function useNicoWalk(eligible: boolean, nativeIdle: boolean, useDesktopIdle: boolean) {
  const [previewIdle, setPreviewIdle] = useState(false);
  const [requested, setRequested] = useState(false);
  const [unreadFind, setUnreadFind] = useState(false);
  const tookWalk = useRef(false);
  const idle = useDesktopIdle ? nativeIdle : previewIdle;

  useEffect(() => {
    if (useDesktopIdle) return;
    let timer: number;
    const reset = () => {
      window.clearTimeout(timer);
      setPreviewIdle(false);
      timer = window.setTimeout(() => setPreviewIdle(true), IDLE_MS);
    };
    reset();
    window.addEventListener("pointermove", reset);
    window.addEventListener("pointerdown", reset);
    window.addEventListener("keydown", reset);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("pointermove", reset);
      window.removeEventListener("pointerdown", reset);
      window.removeEventListener("keydown", reset);
    };
  }, [useDesktopIdle]);

  useEffect(() => {
    if (!idle) tookWalk.current = false;
    if (!eligible) {
      setRequested(false);
      return;
    }
    if (idle && !tookWalk.current) {
      tookWalk.current = true;
      setRequested(true);
    }
  }, [eligible, idle]);

  const cancelWalk = useCallback(() => setRequested(false), []);
  const finishWalk = useCallback((completed: boolean) => {
    if (completed && collectWalkFind()) setUnreadFind(true);
    setRequested(false);
  }, []);

  return {
    onWalkEnd: eligible && requested ? finishWalk : undefined,
    cancelWalk, unreadFind, markAlbumRead: () => setUnreadFind(false),
  };
}
