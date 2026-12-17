import { useEffect, useRef, useState } from "react";
import { reducesMotion } from "./panelMotion";

type Clip = { frames: string[][]; frameMs: number };

export default function AsciiAnimation({ mode, onFinish }: { mode: "startup" | "camera"; onFinish?: () => void }) {
  const startup = mode === "startup";
  const [clip, setClip] = useState<Clip | null>();
  const [step, setStep] = useState(0);
  const [staticFrame] = useState(reducesMotion);
  const lastFrame = Math.max(0, (clip?.frames.length ?? 1) - 1);
  const roundTrip = 2 * lastFrame;
  const finished = clip === null || (clip !== undefined && (staticFrame || (startup && step > roundTrip)));
  // Reflect at both ends without repeating an endpoint on the next step.
  const phase = startup ? Math.min(step, roundTrip) : step % Math.max(1, roundTrip);
  const frame = clip?.frames[staticFrame ? lastFrame : lastFrame - Math.abs(lastFrame - phase)];
  const notified = useRef(false);

  useEffect(() => {
    let active = true;
    void import("./cameraAnimation.json").then(({ default: animation }) => {
      if (active) setClip(animation);
    }).catch(() => {
      if (active) setClip(null);
    });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!clip || finished) return;
    const started = performance.now();
    const timer = window.setInterval(() => {
      setStep(Math.floor((performance.now() - started) / clip.frameMs));
    }, clip.frameMs);
    return () => window.clearInterval(timer);
  }, [clip, finished]);

  useEffect(() => {
    if (!finished || !onFinish || notified.current) return;
    notified.current = true;
    onFinish();
  }, [finished, onFinish]);

  return (
    <div className="camera-animation" aria-hidden="true">
      {frame && <>
        <pre>{frame[0]}</pre>
        <pre className="camera-flower">{frame[1]}</pre>
      </>}
    </div>
  );

}
