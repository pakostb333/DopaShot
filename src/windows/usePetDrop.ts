import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

export const FORMATS = ["png", "jpg", "webp", "bmp", "ico", "gif"] as const;
type Format = (typeof FORMATS)[number];
export const supportsPhotoMetadata = (format: Format) => format === "jpg" || format === "png" || format === "webp";
const IMAGE_EXTENSION = /\.(png|jpe?g|webp|bmp|ico|gif)$/i;

type DropState =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "choosing"; source: string; format: Format }
  | { kind: "unreadable"; source: string; message: string }
  | { kind: "converting"; format: Format }
  | { kind: "saved"; path: string }
  | { kind: "stashing" }
  | { kind: "stashed"; added: number; skipped: number }
  | { kind: "error"; message: string };

function messageFrom(error: unknown, fallback: string) {
  return typeof error === "string" ? error : fallback;
}

export function usePetDrop(hitbox: RefObject<HTMLDivElement | null>, enabled: boolean, pocketAvailable: boolean) {
  const [conversion, setConversion] = useState<DropState>({ kind: "idle" });
  const [fileOverWindow, setFileOverWindow] = useState(false);
  const [fileOverSprite, setFileOverSprite] = useState(false);
  const request = useRef(0);
  const converting = useRef(false);

  const stash = useCallback(async (paths: string[], current: number) => {
    setConversion({ kind: "stashing" });
    try {
      const result = await invoke<{ added: number; skipped: number }>("add_to_pocket", { paths });
      if (current === request.current) setConversion({ kind: "stashed", ...result });
    } catch (error) {
      if (current === request.current) {
        setConversion({ kind: "error", message: messageFrom(error, "Карман недоступен.") });
      }
    }
  }, []);

  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let active = true;
    let canDrop = false;

    const nico = getCurrentWindow();
    const subscription = nico.onDragDropEvent(({ payload }) => {
      if (!active) return;
      if (payload.type === "leave") {
        canDrop = false;
        setFileOverWindow(false);
        setFileOverSprite(false);
        return;
      }

      const { x, y } = payload.position.toLogical(window.devicePixelRatio);
      const rect = hitbox.current?.getBoundingClientRect();
      const overSprite = !!rect && x >= rect.left && x < rect.right
        && y >= rect.top && y < rect.bottom;
      if (payload.type === "enter") {
        const image = payload.paths.length === 1 && IMAGE_EXTENSION.test(payload.paths[0]);
        canDrop = !converting.current && (image || pocketAvailable && payload.paths.length > 0);
        setFileOverWindow(canDrop);
      }
      if (payload.type !== "drop") {
        setFileOverSprite(canDrop && overSprite);
        return;
      }

      canDrop = false;
      setFileOverWindow(false);
      setFileOverSprite(false);
      if (converting.current) return;
      const current = ++request.current;
      if (!overSprite) {
        setConversion({ kind: "idle" });
        return;
      }
      const [source] = payload.paths;
      if (payload.paths.length !== 1 || !IMAGE_EXTENSION.test(source)) {
        if (pocketAvailable) void stash(payload.paths, current);
        else setConversion({
          kind: "error",
          message: payload.paths.length === 1 ? "Формат не поддерживается." : "Перетащите одно изображение.",
        });
        return;
      }

      setConversion({ kind: "checking" });
      void invoke<Format>("inspect_dropped_image", { source }).then((format) => {
        if (!active || current !== request.current) return;
        setConversion({ kind: "choosing", source, format });
        // A drop from Explorer need not activate the window, but Shift is a keyboard action.
        if (supportsPhotoMetadata(format)) void nico.setFocus().catch(() => {});
      }).catch((error: unknown) => {
        if (active && current === request.current) {
          const message = messageFrom(error, "Не удалось открыть файл.");
          setConversion(pocketAvailable ? { kind: "unreadable", source, message } : { kind: "error", message });
        }
      });
    });
    void subscription.catch((error: unknown) => {
      if (active) console.error("Nico file drop:", error);
    });

    return () => {
      active = false;
      request.current++;
      void subscription.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [enabled, hitbox, pocketAvailable, stash]);

  useEffect(() => {
    if (conversion.kind !== "saved" && conversion.kind !== "error" && conversion.kind !== "stashed") return;
    const timer = window.setTimeout(() => setConversion({ kind: "idle" }), 4500);
    return () => window.clearTimeout(timer);
  }, [conversion]);

  function dismiss() {
    request.current++;
    setConversion({ kind: "idle" });
  }

  function stashImage() {
    if (!pocketAvailable || (conversion.kind !== "choosing" && conversion.kind !== "unreadable")) return;
    void stash([conversion.source], ++request.current);
  }

  async function convert(target: Format) {
    if (conversion.kind !== "choosing" || converting.current) return;
    converting.current = true;
    const current = ++request.current;
    setConversion({ kind: "converting", format: target });
    try {
      const path = await invoke<string>("convert_dropped_image", { source: conversion.source, target });
      if (current === request.current) setConversion({ kind: "saved", path });
    } catch (error) {
      if (current === request.current) {
        setConversion({ kind: "error", message: messageFrom(error, "Не удалось сохранить файл.") });
      }
    } finally {
      converting.current = false;
    }
  }

  return { conversion, convert, dismiss, stashImage, fileOverWindow, fileOverSprite };
}
