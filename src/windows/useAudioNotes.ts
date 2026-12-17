import { useEffect, useRef, useState, type RefObject } from "react";
import { invoke } from "@tauri-apps/api/core";

type Note = { id: number; text: string; x: number };
const SYMBOLS = ["♪", "♫", "♩"];

export function useAudioNotes(
  enabled: boolean,
  meow: RefObject<HTMLAudioElement | null>,
  lastMeowAt: RefObject<number>,
  playingInApp: boolean,
) {
  const [notes, setNotes] = useState<Note[]>([]);
  const nextId = useRef(0);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let timer: number | undefined;
    let previousSample = false;
    let lastAudible = -Infinity;
    let lastNote = -Infinity;

    // WebView2 can play the meow from a child process with a different audio session.
    const meowAudible = () =>
      (meow.current && !meow.current.paused && !meow.current.ended) ||
      performance.now() - lastMeowAt.current < 750;

    const sample = async () => {
      try {
        if (playingInApp) {
          lastAudible = performance.now();
        } else if (!meowAudible()) {
          const audible = await invoke<boolean>("external_audio_playing");
          if (disposed) return;
          if (!meowAudible()) {
            if (audible && previousSample) lastAudible = performance.now();
            previousSample = audible;
          }
        } else {
          previousSample = false;
        }
      } catch {
        previousSample = false;
      }
      if (disposed) return;

      const now = performance.now();
      if (now - lastAudible < 1300 && now - lastNote >= 760) {
        lastNote = now;
        const note = {
          id: nextId.current++,
          text: SYMBOLS[Math.floor(Math.random() * SYMBOLS.length)],
          x: 30 + Math.random() * 40,
        };
        setNotes((current) => [...current.slice(-4), note]);
      }
      timer = window.setTimeout(sample, 400);
    };

    void sample();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [enabled, meow, lastMeowAt, playingInApp]);

  return { notes, removeNote: (id: number) => setNotes((current) => current.filter((note) => note.id !== id)) };
}
