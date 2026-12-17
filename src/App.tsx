import Nico from "./windows/Nico";
import ToolPanels from "./windows/ToolPanels";
import ChatPanel from "./windows/ChatPanel";
import PetMenuWindow from "./windows/PetMenu";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useEffect } from "react";
import { useNicoSettings } from "./windows/nicoSettings";
import { respondToControl } from "./windows/panelMotion";
import "./App.css";

export default function App() {
  const { language } = useNicoSettings();
  const label = isTauri() ? getCurrentWindow().label : null;
  useEffect(() => {
    document.addEventListener("click", respondToControl, true);
    document.addEventListener("change", respondToControl, true);
    return () => {
      document.removeEventListener("click", respondToControl, true);
      document.removeEventListener("change", respondToControl, true);
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = language;
    if (label === "main") {
      void invoke("set_ui_language", { english: language === "en" }).catch(console.error);
    }
  }, [label, language]);
  if (label === "tools") return <ToolPanels />;
  if (label === "chat") return <ChatPanel />;
  if (label === "menu") return <PetMenuWindow />;
  return <Nico />;
}
