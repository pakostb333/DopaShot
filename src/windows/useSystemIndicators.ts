import { useEffect, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

type Indicators = {
  sleeping: boolean;
  idleForWalk: boolean;
  onAir: boolean;
  hot: boolean;
  lowBattery: boolean;
  chargeFlash: boolean;
  downloading: boolean;
};

const QUIET: Indicators = {
  sleeping: false, idleForWalk: false, onAir: false, hot: false,
  lowBattery: false, chargeFlash: false, downloading: false,
};

export function useSystemIndicators() {
  const [state, setState] = useState(QUIET);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    let receivedEvent = false;
    const subscription = getCurrentWindow().listen<Indicators>("nico-indicators", ({ payload }) => {
      receivedEvent = true;
      if (active) setState(payload);
    });
    // Subscribe before reading so a change during startup cannot be missed or overwritten.
    void subscription.then(async () => {
      if (!active) return;
      const current = await invoke<Indicators | null>("system_indicators");
      if (active && !receivedEvent && current) setState(current);
    }).catch((error: unknown) => {
      if (active) console.error("Nico system indicators:", error);
    });
    return () => {
      active = false;
      void subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, []);
  return state;
}
