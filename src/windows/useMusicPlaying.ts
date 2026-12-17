import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";

export function useMusicPlaying(enabled: boolean) {
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let timer: number | undefined;

    const sample = async () => {
      const playing = await invoke<boolean>("music_playing").catch(() => false);
      if (disposed) return;
      setPlaying(playing);
      timer = window.setTimeout(sample, 400);
    };

    void sample();
    return () => {
      disposed = true;
      window.clearTimeout(timer);
    };
  }, [enabled]);

  return enabled && playing;
}
