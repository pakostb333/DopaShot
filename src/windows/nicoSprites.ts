export type Portrait = "idle" | "speak" | "startled" | "yawn" | "surprised" | "sleep" | "petting" | "exitYes" | "exitNo" | "quitting";

type SpritePack = {
  label: string;
  portraits: Record<Portrait, string>;
  walk: string;
  vacuum: string;
};

const ILLUSTRATED = "/sprites/illustrated";
const CHARCOAL = "/sprites/charcoal";
const LOW_POLY = "/sprites/lowpoly";
export const LOW_POLY_PETTING = {
  head: `${LOW_POLY}/petting-head.png`,
  body: `${LOW_POLY}/petting-body.png`,
};

export const SPRITE_PACKS = {
  pixel: {
    label: "OneShot",
    portraits: {
      idle: "/Niko.png",
      speak: "/Niko_speak.png",
      startled: "/Niko_wtf2.png",
      yawn: "/Niko_yawn.png",
      surprised: "/Niko_surprised.webp",
      sleep: "/Niko_eyeclosed.png",
      petting: "/Niko_eyeclosed2.png",
      exitYes: "/Niko5.png",
      exitNo: "/Niko6.png",
      quitting: "/Niko_upset_meow.png",
    },
    walk: "/sprites/niko-walk.png",
    vacuum: "/sprites/niko-vacuum.png",
  },
  illustrated: {
    label: "KhaMIMo",
    portraits: {
      idle: `${ILLUSTRATED}/idle.png`,
      speak: `${ILLUSTRATED}/speak.png`,
      startled: `${ILLUSTRATED}/startled.png`,
      yawn: `${ILLUSTRATED}/yawn.png`,
      surprised: `${ILLUSTRATED}/surprised.png`,
      sleep: `${ILLUSTRATED}/sleep.png`,
      petting: `${ILLUSTRATED}/petting.png`,
      exitYes: `${ILLUSTRATED}/worried.png`,
      exitNo: `${ILLUSTRATED}/content.png`,
      quitting: `${ILLUSTRATED}/crying.png`,
    },
    walk: `${ILLUSTRATED}/walk.png`,
    vacuum: `${ILLUSTRATED}/vacuum.png`,
  },
  sh4wz1: {
    label: "sh4wz1",
    portraits: {
      idle: `${CHARCOAL}/Niko.png`,
      speak: `${CHARCOAL}/Niko_speak.png`,
      startled: `${CHARCOAL}/Niko_wtf2.png`,
      yawn: `${CHARCOAL}/Niko_yawn.png`,
      surprised: `${CHARCOAL}/Niko_surprised.png`,
      sleep: `${CHARCOAL}/Niko_eyeclosed.png`,
      petting: `${CHARCOAL}/Niko_eyeclosed2.png`,
      exitYes: `${CHARCOAL}/Niko5.png`,
      exitNo: `${CHARCOAL}/Niko6.png`,
      quitting: `${CHARCOAL}/Niko_upset_meow.png`,
    },
    walk: `${CHARCOAL}/niko-walk.png`,
    vacuum: `${CHARCOAL}/niko-vacuum.png`,
  },
  lowpoly: {
    label: "Low Poly",
    portraits: {
      idle: `${LOW_POLY}/idle.png`,
      speak: `${LOW_POLY}/speak.png`,
      startled: `${LOW_POLY}/startled.png`,
      yawn: `${LOW_POLY}/yawn.png`,
      surprised: `${LOW_POLY}/surprised.png`,
      sleep: `${LOW_POLY}/sleep.png`,
      petting: `${LOW_POLY}/petting.png`,
      exitYes: `${LOW_POLY}/worried.png`,
      exitNo: `${LOW_POLY}/content.png`,
      quitting: `${LOW_POLY}/quitting.png`,
    },
    walk: "/sprites/niko-walk.png",
    vacuum: "/sprites/niko-vacuum.png",
  },
} satisfies Record<string, SpritePack>;

export type SpritePackName = keyof typeof SPRITE_PACKS;
export const SPRITE_PACK_NAMES = ["pixel", "illustrated", "sh4wz1", "lowpoly"] as const satisfies readonly SpritePackName[];
export const SPRITE_PACK_STORAGE_KEY = "nico.spritePack";

export function isSpritePackName(value: unknown): value is SpritePackName {
  return SPRITE_PACK_NAMES.some((name) => name === value);
}

export function readSpritePack(): SpritePackName {
  try {
    const saved = localStorage.getItem(SPRITE_PACK_STORAGE_KEY);
    return isSpritePackName(saved) ? saved : "pixel";
  } catch {
    return "pixel";
  }
}
