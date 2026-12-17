import { getNicoSettings } from "./nicoSettings";

let audio: AudioContext | undefined;
let soundEndsAt = 0;

export async function playButtonSound() {
  try {
    if (getNicoSettings().volume === 0) return;
    const context = audio ??= new AudioContext();
    if (context.state !== "running") await context.resume();

    const volume = getNicoSettings().volume / 100;
    const start = context.currentTime;
    if (!volume || start < soundEndsAt) return;
    const end = start + 0.045;
    const tone = context.createOscillator();
    const envelope = context.createGain();

    tone.type = "triangle";
    tone.frequency.setValueAtTime(860, start);
    tone.frequency.exponentialRampToValueAtTime(390, end);
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(0.055 * volume, start + 0.003);
    envelope.gain.exponentialRampToValueAtTime(0.0001 * volume, end);
    tone.connect(envelope).connect(context.destination);
    tone.onended = () => {
      tone.disconnect();
      envelope.disconnect();
    };
    tone.start(start);
    tone.stop(end);
    soundEndsAt = end;
  } catch {
    // Audio may be unavailable; the button still works.
  }
}
