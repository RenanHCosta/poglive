import { useEffect, useRef, useState } from 'react';
import { STREAM_WINDOW_NAME } from '../../../shared/contracts';
import type { ReactNode } from 'react';
import type { RemoteVideoQuality } from '../../../shared/protocols/media';
import { Icon } from '../Icon';
import { Slider } from '../common/Slider';

type SinkVideo = HTMLVideoElement & {
  setSinkId?: (sinkId: string) => Promise<void>;
};

export type OutsidePlayer = 'pip' | 'window';

/** How long a playing stream may go without a frame on screen. */
const STALL_MS = 1500;

export function qualityLabel(quality: RemoteVideoQuality | null): string {
  if (quality?.frameHeight)
    return `${quality.frameHeight}p${quality.framesPerSecond === null ? '' : ` · ${Math.round(quality.framesPerSecond)} FPS`}${quality.codec ? ` · ${quality.codec}` : ''}`;
  return quality?.tier ?? 'Medindo…';
}

function reasonLabel(quality: RemoteVideoQuality | null): string | null {
  switch (quality?.reason) {
    case 'NETWORK':
      return 'Qualidade reduzida pela rede';
    case 'CPU':
      return 'Qualidade reduzida pelo computador de quem transmite';
    case 'RECEIVER':
      return 'Qualidade reduzida pela reprodução';
    case 'STABLE':
      return quality.reduced ? 'Recuperando a qualidade' : null;
    default:
      return null;
  }
}

/** Remote screen with its own volume, fullscreen and picture-in-picture. */
export function StreamPlayer({
  peerId,
  stream,
  name,
  quality,
  outputDeviceId,
  focused,
  onFocus,
  onLeave,
  outside,
  onOutsideChange,
  clip = null,
  watchers = null,
}: {
  clip?: { saving: boolean; save: () => void } | null;
  peerId: string;
  /** Who else is watching, shown next to the quality. */
  watchers?: ReactNode;
  stream: MediaStream;
  name: string;
  quality: RemoteVideoQuality | null;
  outputDeviceId: string | null;
  focused: boolean;
  onFocus: () => void;
  onLeave: () => void;
  outside: OutsidePlayer | undefined;
  onOutsideChange: (peerId: string, mode: OutsidePlayer | null) => void;
}) {
  const video = useRef<SinkVideo>(null);
  const container = useRef<HTMLDivElement>(null);
  const separate = useRef<{ window: Window; video: HTMLVideoElement } | null>(
    null,
  );
  const [playback, setPlayback] = useState<'LOADING' | 'PLAYING' | 'ERROR'>(
    'LOADING',
  );
  const [volume, setVolume] = useState(100);
  const [windowFailed, setWindowFailed] = useState(false);
  const audioTrack = stream.getAudioTracks()[0];
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let active = true;
    let playback = stream;
    let context: AudioContext | undefined;
    let keepAlive: HTMLAudioElement | undefined;
    let playbackTrack: MediaStreamTrack | undefined;
    // Render live audio through its own track so Chromium's native WebRTC
    // audio renderer cannot share its playout with the muted call elements.
    if (audioTrack) {
      const audio = new MediaStream([audioTrack]);
      try {
        context = new AudioContext({ latencyHint: 'interactive' });
        const destination = context.createMediaStreamDestination();
        context.createMediaStreamSource(audio).connect(destination);
        playbackTrack = destination.stream.getAudioTracks()[0];
        if (!playbackTrack)
          throw new Error('Stream playback track unavailable');
        keepAlive = new Audio();
        keepAlive.muted = true;
        keepAlive.srcObject = audio;
        playback = new MediaStream([...stream.getVideoTracks(), playbackTrack]);
        void Promise.all([keepAlive.play(), context.resume()]).catch(() => {
          if (active) element.srcObject = stream;
        });
      } catch {
        playback = stream;
      }
    }
    element.srcObject = playback;
    const timeout = setTimeout(() => {
      if (active) setPlayback('ERROR');
    }, 15000);
    element.onplaying = () => {
      clearTimeout(timeout);
      setPlayback('PLAYING');
    };
    void element.play().catch(() => {
      if (active) setPlayback('ERROR');
    });
    return () => {
      active = false;
      clearTimeout(timeout);
      element.onplaying = null;
      element.srcObject = null;
      if (keepAlive) {
        keepAlive.pause();
        keepAlive.srcObject = null;
      }
      playbackTrack?.stop();
      void context?.close().catch(() => {});
    };
  }, [stream, audioTrack]);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    const enter = () => onOutsideChange(peerId, 'pip');
    const leave = () => onOutsideChange(peerId, null);
    element.addEventListener('enterpictureinpicture', enter);
    element.addEventListener('leavepictureinpicture', leave);
    return () => {
      element.removeEventListener('enterpictureinpicture', enter);
      element.removeEventListener('leavepictureinpicture', leave);
      if (document.pictureInPictureElement === element)
        void document.exitPictureInPicture().catch(() => {});
      separate.current?.window.close();
      separate.current = null;
      leave();
    };
  }, [peerId, onOutsideChange]);
  useEffect(() => {
    if (separate.current) separate.current.video.srcObject = stream;
  }, [stream]);
  // Chromium can stop putting a live video's frames on screen until something
  // else on the page repaints: viewers saw a blank stream that only came back
  // when the mouse hovered it. While frames keep arriving but none has been
  // presented for a while, touch the element so the compositor shows it again.
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    let lastPresented = performance.now();
    let handle = 0;
    let restore = 0;
    const presented = () => {
      lastPresented = performance.now();
      handle = element.requestVideoFrameCallback(presented);
    };
    handle = element.requestVideoFrameCallback(presented);
    const check = setInterval(() => {
      const track = stream.getVideoTracks()[0];
      if (
        !track ||
        track.readyState !== 'live' ||
        track.muted ||
        element.paused ||
        !element.checkVisibility({
          opacityProperty: true,
          visibilityProperty: true,
        }) ||
        performance.now() - lastPresented < STALL_MS
      )
        return;
      lastPresented = performance.now();
      element.style.opacity = '0.999';
      cancelAnimationFrame(restore);
      // Undo it a frame later, once the change has been painted.
      restore = requestAnimationFrame(() => {
        restore = requestAnimationFrame(() => {
          element.style.opacity = '';
        });
      });
    }, 1000);
    return () => {
      clearInterval(check);
      cancelAnimationFrame(restore);
      element.cancelVideoFrameCallback(handle);
      element.style.opacity = '';
    };
  }, [stream]);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.volume = Math.min(1, volume / 100);
    element.muted = volume === 0;
  }, [volume]);
  useEffect(() => {
    void video.current?.setSinkId?.(outputDeviceId ?? '').catch(() => {});
  }, [outputDeviceId]);

  const toggleWindow = () => {
    setWindowFailed(false);
    if (separate.current) {
      const popup = separate.current.window;
      separate.current = null;
      popup.close();
      onOutsideChange(peerId, null);
      return;
    }
    const popup = window.open(
      'about:blank',
      `${STREAM_WINDOW_NAME}-${crypto.randomUUID()}`,
      'popup',
    );
    if (!popup) {
      setWindowFailed(true);
      return;
    }
    const doc = popup.document;
    doc.title = `${name} ao vivo · Poglive`;
    doc.documentElement.lang = 'pt-BR';
    Object.assign(doc.body.style, { margin: '0', background: '#000' });
    const mirror = doc.createElement('video');
    // Keep audio and output-device selection on the room player.
    mirror.muted = true;
    mirror.autoplay = true;
    mirror.playsInline = true;
    mirror.setAttribute('aria-label', `Tela de ${name}`);
    Object.assign(mirror.style, {
      display: 'block',
      width: '100vw',
      height: '100vh',
      objectFit: 'contain',
    });
    doc.body.append(mirror);
    mirror.srcObject = stream;
    separate.current = { window: popup, video: mirror };
    popup.addEventListener('pagehide', () => {
      if (separate.current?.window !== popup) return;
      separate.current = null;
      onOutsideChange(peerId, null);
    });
    onOutsideChange(peerId, 'window');
    if (document.fullscreenElement === container.current)
      void document.exitFullscreen().catch(() => {});
  };
  const toggleFullscreen = () => {
    const task = document.fullscreenElement
      ? document.exitFullscreen()
      : container.current?.requestFullscreen();
    void task?.catch(() => {});
  };
  const reason = reasonLabel(quality);
  const detached = outside === 'window';
  return (
    <div
      className={`stream-player${focused ? ' focused' : ''}${detached ? ' detached' : ''}`}
      ref={container}
    >
      <video
        ref={video}
        autoPlay
        playsInline
        aria-label={`Tela de ${name}`}
        onClick={onFocus}
        onDoubleClick={outside ? undefined : toggleFullscreen}
      />
      {detached ? (
        <div className="stream-overlay-message">
          <button type="button" className="button small" onClick={toggleWindow}>
            Voltar para a sala
          </button>
        </div>
      ) : windowFailed ? (
        <div className="stream-overlay-message" role="status">
          Não foi possível abrir a janela da transmissão.
        </div>
      ) : (
        playback !== 'PLAYING' && (
          <div className="stream-overlay-message" role="status">
            {playback === 'LOADING'
              ? 'Carregando transmissão…'
              : 'A transmissão não iniciou. Saia e tente assistir novamente.'}
          </div>
        )
      )}
      <div className="stream-top">
        <span className="live-badge">
          <i aria-hidden="true" />
          AO VIVO
        </span>
        <span className="stream-quality" title={reason ?? undefined}>
          {qualityLabel(quality)}
          {reason && <Icon name="alert" size={12} />}
        </span>
        {watchers}
      </div>
      <div className="stream-bottom">
        <span className="tile-name">{name}</span>
        <div className="stream-controls">
          {audioTrack && (
            <label className="stream-volume" title="Volume da transmissão">
              <Icon name={volume === 0 ? 'speakerOff' : 'speaker'} size={18} />
              <Slider
                min={0}
                max={100}
                value={volume}
                label="Volume da transmissão"
                onChange={(value) => setVolume(value)}
              />
            </label>
          )}
          <button
            type="button"
            className="stream-button"
            aria-label={
              outside === 'pip' ? 'Fechar mini player' : 'Mini player'
            }
            data-tooltip={
              outside === 'pip' ? 'Fechar mini player' : 'Mini player'
            }
            disabled={
              detached ||
              (outside !== 'pip' &&
                (playback !== 'PLAYING' || !document.pictureInPictureEnabled))
            }
            onClick={() => {
              const element = video.current;
              if (!element) return;
              const task =
                document.pictureInPictureElement === element
                  ? document.exitPictureInPicture()
                  : element.requestPictureInPicture();
              void task.catch(() => {});
            }}
          >
            <Icon name="pip" size={18} />
          </button>
          {!detached && (
            <button
              type="button"
              className="stream-button"
              aria-label="Abrir em outra janela"
              data-tooltip="Abrir em outra janela"
              disabled={outside === 'pip' || playback !== 'PLAYING'}
              onClick={toggleWindow}
            >
              <Icon name="external" size={18} />
            </button>
          )}
          {clip && (
            <button
              type="button"
              className="stream-button clip"
              aria-label="Salvar clipe"
              data-tooltip="Salvar clipe dos últimos segundos"
              disabled={clip.saving}
              onClick={(event) => {
                event.stopPropagation();
                clip.save();
              }}
            >
              <Icon name="clip" size={18} />
            </button>
          )}
          <button
            type="button"
            className="stream-button"
            aria-label="Tela cheia"
            data-tooltip="Tela cheia"
            disabled={!!outside}
            onClick={toggleFullscreen}
          >
            <Icon name="expand" size={18} />
          </button>
          <button
            type="button"
            className="stream-button danger"
            aria-label="Parar de assistir"
            data-tooltip="Parar de assistir"
            onClick={() => {
              if (document.pictureInPictureElement === video.current)
                void document.exitPictureInPicture().catch(() => {});
              onLeave();
            }}
          >
            <Icon name="close" size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function LocalPreview({ stream }: { stream: MediaStream }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const element = video.current;
    if (!element) return;
    element.srcObject = stream;
    return () => {
      element.srcObject = null;
    };
  }, [stream]);
  return (
    <video
      ref={video}
      autoPlay
      muted
      playsInline
      aria-label="Prévia da sua transmissão"
    />
  );
}
