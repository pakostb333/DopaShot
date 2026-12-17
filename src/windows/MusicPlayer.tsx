import { useText } from "./language";
import { useEffect, useRef, useState } from "react";
import AsciiAnimation from "./AsciiAnimation";
import { useSurfaceExit } from "./panelMotion";
import "./ConsolePanel.css";
import "./MusicPlayer.css";

function formatTime(seconds: number) {
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function trackTitle(file: File) {
  return file.name.replace(/\.[^.]+$/, "") || file.name;
}

type SliderProps = {
  label: string;
  limit: number;
  value: number;
  onChange: (value: number) => void;
};

function PlayerSlider({ label, limit, value, onChange }: SliderProps) {
  const clamped = Math.min(value, limit);
  return (
    <div className="player-slider">
      <span className="player-slider-line" aria-hidden="true">
        <span style={{ width: `${limit ? 100 * clamped / limit : 0}%` }} />
      </span>
      <input type="range" min="0" max={limit || 1} step="any" value={clamped}
        aria-label={label} disabled={!limit}
        onChange={(event) => onChange(event.currentTarget.valueAsNumber)} />
    </div>
  );
}

type Props = {
  visible: boolean;
  playing: boolean;
  onPlayingChange: (playing: boolean) => void;
  onHide: () => void;
  onClose: (clearTrack: () => void) => void;
};

export default function MusicPlayer({ visible, playing, onPlayingChange, onHide, onClose }: Props) {
  const t = useText();
  const audio = useRef<HTMLAudioElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const queueToggle = useRef<HTMLButtonElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const source = useRef<string | null>(null);
  const playAttempt = useRef(0);
  const [queue, setQueue] = useState<File[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [showQueue, setShowQueue] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [volume, setVolume] = useState(1);
  const [lightTheme, setLightTheme] = useState(false);
  const [failed, setFailed] = useState(false);
  const { leave } = useSurfaceExit(visible ? showQueue : null);

  const showQueueView = (show: boolean) => {
    void leave(view.current, () => {
      setShowQueue(show);
      queueToggle.current?.focus({ preventScroll: true });
    }, { target: { transform: "translateY(3px)" }, duration: 110 });
  };

  useEffect(() => () => {
    if (source.current) URL.revokeObjectURL(source.current);
  }, []);

  const play = (media: HTMLAudioElement) => {
    const attempt = ++playAttempt.current;
    setFailed(false);
    void media.play().catch(() => {
      if (attempt === playAttempt.current) setFailed(true);
    });
  };

  const track = queue[currentIndex];

  const openTrack = (file: File, index: number) => {
    const media = audio.current;
    if (!media) return;
    const previous = source.current;
    source.current = URL.createObjectURL(file);
    media.src = source.current;
    if (previous) URL.revokeObjectURL(previous);
    onPlayingChange(false);
    setCurrentIndex(index);
    setPosition(0);
    setDuration(0);
    play(media);
  };

  const selectTrack = (index: number) => {
    const file = queue[index];
    if (file) openTrack(file, index);
  };

  const addTracks = (files: File[]) => {
    if (!files.length) return;
    setQueue((current) => [...current, ...files]);
    if (!track) openTrack(files[0], 0);
  };

  const togglePlayback = () => {
    const media = audio.current;
    if (!media) return;
    if (media.paused) {
      play(media);
    } else {
      playAttempt.current++;
      media.pause();
    }
  };

  const clearTracks = () => {
    playAttempt.current++;
    const media = audio.current;
    if (media) {
      media.pause();
      media.removeAttribute("src");
      media.load();
    }
    if (source.current) URL.revokeObjectURL(source.current);
    source.current = null;
    onPlayingChange(false);
    setQueue([]);
    setCurrentIndex(0);
    setShowQueue(false);
    setPosition(0);
    setDuration(0);
    setFailed(false);
  };

  const playbackLabel = playing ? t("Пауза", "Pause") : t("Воспроизвести", "Play");
  const themeLabel = lightTheme ? t("Включить тёмную тему", "Dark theme") : t("Включить светлую тему", "Light theme");

  return (
    <>
      <audio
        ref={audio}
        onPlaying={(event) => {
          if (!event.currentTarget.paused && source.current) onPlayingChange(true);
        }}
        onPause={(event) => {
          if (event.currentTarget.paused) onPlayingChange(false);
        }}
        onEnded={(event) => {
          if (!event.currentTarget.ended) return;
          if (currentIndex + 1 < queue.length) selectTrack(currentIndex + 1);
          else onPlayingChange(false);
        }}
        onError={(event) => {
          if (event.currentTarget.error && source.current) {
            setFailed(true);
            onPlayingChange(false);
          }
        }}
        onDurationChange={(event) => {
          const next = event.currentTarget.duration;
          setDuration(Number.isFinite(next) ? next : 0);
        }}
        onTimeUpdate={(event) => setPosition(event.currentTarget.currentTime)}
      />
      {visible && (
        <section className="music-player console-panel panel-surface" data-theme={lightTheme ? "light" : "dark"}
          role="dialog" aria-labelledby="player-title">
          <AsciiAnimation mode="camera" />
          <header className="console-header">
            <h1 id="player-title">{t("Плеер", "Player")}</h1>
            <div className="player-tools">
              <button ref={queueToggle} type="button" aria-label={showQueue ? t("К треку", "Back to track") : t("Очередь", "Queue")}
                title={showQueue ? t("К треку", "Back to track") : t("Очередь", "Queue")} aria-expanded={showQueue}
                onClick={() => showQueueView(!showQueue)} autoFocus>
                {showQueue ? "[←]" : "[≡]"}
              </button>
              <button type="button" aria-label={t("Добавить треки", "Add tracks")} title={t("Добавить треки", "Add tracks")}
                onClick={() => picker.current?.click()}>[+]</button>
              <button type="button" aria-label={themeLabel} title={themeLabel}
                onClick={() => setLightTheme((current) => !current)}>[◐]</button>
              <button type="button" aria-label={t("Скрыть плеер", "Hide player")} title={t("Скрыть плеер", "Hide player")}
                onClick={onHide}>[−]</button>
              <button type="button" aria-label={t("Закрыть плеер", "Close player")} title={t("Закрыть плеер", "Close player")}
                onClick={() => onClose(clearTracks)}>[×]</button>
            </div>
          </header>
          <input ref={picker} type="file" accept="audio/*,.mp3,.m4a,.flac,.ogg,.opus,.wav" hidden multiple
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              addTracks(files);
            }} />
          {showQueue ? (
            <div key="queue" ref={view} className="player-queue ui-view-enter">
              <h2>{t("Очередь", "Queue")}</h2>
              {queue.length > 0 ? (
                <ul>
                  {queue.map((file, index) => (
                    <li key={index}>
                      <button type="button" className="player-queue-item"
                        aria-current={index === currentIndex || undefined} title={file.name}
                        onClick={() => {
                          selectTrack(index);
                          showQueueView(false);
                        }}>
                        <span aria-hidden="true">{index === currentIndex ? ">" : ""}</span>
                        <span className="player-queue-title">{trackTitle(file)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <button type="button" className="player-pick" onClick={() => picker.current?.click()}>
                  {t("[выбрать файлы]", "[choose files]")}
                </button>
              )}
            </div>
          ) : (
            <div key="track" ref={view} className="player-feature ui-view-enter">
              {track ? (
                <h2 className="player-track" title={track.name}><span aria-hidden="true">&gt; </span>{trackTitle(track)}</h2>
              ) : (
                <button type="button" className="player-pick" onClick={() => picker.current?.click()}>
                  {t("[выбрать файлы]", "[choose files]")}
                </button>
              )}
            </div>
          )}
          <div className="player-timeline">
            <PlayerSlider label={t("Позиция воспроизведения", "Playback position")} limit={duration} value={position}
              onChange={(next) => {
                if (audio.current) audio.current.currentTime = next;
                setPosition(next);
              }} />
            <div className="player-time" aria-hidden="true">
              <span>{formatTime(position)}</span><span>{formatTime(duration)}</span>
            </div>
          </div>
          <div className="player-transport">
            <button type="button" disabled={currentIndex === 0}
              aria-label={t("Предыдущий трек", "Previous track")} title={t("Предыдущий трек", "Previous track")} onClick={() => selectTrack(currentIndex - 1)}>
              [|&lt;]
            </button>
            <button type="button" disabled={!track}
              aria-label={playbackLabel} title={playbackLabel} onClick={togglePlayback}>
              {playing ? "[Ⅱ]" : "[▶]"}
            </button>
            <button type="button" disabled={currentIndex + 1 >= queue.length}
              aria-label={t("Следующий трек", "Next track")} title={t("Следующий трек", "Next track")} onClick={() => selectTrack(currentIndex + 1)}>
              [&gt;|]
            </button>
          </div>
          <div className="player-volume">
            <span aria-hidden="true">{t("Звук", "Sound")}</span>
            <PlayerSlider label={t("Громкость", "Volume")} limit={1} value={volume} onChange={(next) => {
              if (audio.current) audio.current.volume = next;
              setVolume(next);
            }} />
          </div>
          {failed && <p className="player-error" role="status">{t("Не удалось открыть аудио", "Could not play audio")}</p>}
        </section>
      )}
    </>
  );
}
