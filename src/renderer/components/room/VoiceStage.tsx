import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Participant } from '../../../shared/schemas/room';
import type { PeerConnectionView } from '../../services/PeerMesh';
import type { RoomSession } from '../../services/RoomSession';
import { settingsStore } from '../../services/settings';
import { useStore } from '../../services/store';
import { effectiveMuted } from '../../services/voice/VoiceController';
import { Avatar } from '../common/Avatar';
import { Equalizer } from '../common/Equalizer';
import { SELF_CLIP } from '../../services/clips/ClipManager';
import { Icon } from '../Icon';
import { LocalPreview, StreamPlayer, type OutsidePlayer } from './StreamPlayer';
import { ReactionBar, ReactionLayer } from './Reactions';
import { Watchers, watchersOf } from './Watchers';

const IDLE_MS = 2500;

type TileKey = `stream:${string}` | `voice:${string}` | 'self-stream';

export function VoiceStage({
  participants,
  selfId,
  session,
  onShare,
}: {
  participants: Participant[];
  selfId: string;
  session: RoomSession;
  onShare: () => void;
}) {
  const voice = useStore(session.voice.view);
  const mesh = useStore(session.mesh);
  const share = useStore(session.share.state);
  const camera = useStore(session.camera.state);
  const speaking = useStore(session.voice.speaking);
  const clips = useStore(session.clips.view);
  const previews = useStore(session.previews);
  const settings = useStore(settingsStore);
  const outputDeviceId =
    settings.status === 'READY' ? settings.settings.audio.outputDeviceId : null;
  const [focusChoice, setFocus] = useState<TileKey | null>(null);
  const [stacked, setStacked] = useState(false);
  const [outside, setOutside] = useState<ReadonlyMap<string, OutsidePlayer>>(
    () => new Map(),
  );
  const onOutsideChange = useCallback(
    (peerId: string, mode: OutsidePlayer | null) => {
      setOutside((current) => {
        if (current.get(peerId) === (mode ?? undefined)) return current;
        const next = new Map(current);
        if (mode) next.set(peerId, mode);
        else next.delete(peerId);
        return next;
      });
    },
    [],
  );
  const [stripHidden, setStripHidden] = useState(false);
  const [idle, setIdle] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const connected = voice.status !== 'DISCONNECTED';
  const cameraLabel =
    camera.status === 'ON'
      ? 'Desativar câmera'
      : camera.status === 'STARTING'
        ? 'Cancelar ativação da câmera'
        : 'Ativar câmera';
  const links = new Map(mesh.peers.map((peer) => [peer.peerId, peer]));
  const inVoice = participants.filter(
    (peer) => peer.voice.connected || (peer.peerId === selfId && connected),
  );
  const streams = mesh.peers.filter(
    (peer) => peer.streamId && peer.status === 'CONNECTED',
  );
  // Viewers of the local stream: what they announce, plus links that are
  // already receiving it before that announcement arrives.
  const announced = watchersOf(participants, selfId, null);
  const viewers = [
    ...announced,
    ...mesh.peers.filter(
      (peer) =>
        peer.watchingLocal &&
        peer.status === 'CONNECTED' &&
        !announced.some((item) => item.peerId === peer.peerId),
    ),
  ];
  const selfPeer = participants.find((peer) => peer.peerId === selfId) ?? null;
  const keys: TileKey[] = [
    ...(share.status === 'LIVE' ? (['self-stream'] as const) : []),
    ...streams.map((peer) => `stream:${peer.peerId}` as const),
    ...inVoice.map((peer) => `voice:${peer.peerId}` as const),
  ];
  const watched = streams.filter(
    (peer) => peer.media && peer.watchState === 'WATCHING',
  );
  const inlineStreams: TileKey[] = [
    ...watched
      .filter((peer) => !outside.has(peer.peerId))
      .map((peer) => `stream:${peer.peerId}` as const),
    ...(share.status === 'LIVE' ? (['self-stream'] as const) : []),
  ];
  const canStack = inlineStreams.length >= 2;
  const split = stacked && canStack;
  const splitKeys = inlineStreams.slice(0, 2);
  const focusedOutside =
    focusChoice?.startsWith('stream:') && outside.has(focusChoice.slice(7));
  const focus = split
    ? null
    : outside.size > 0 && inlineStreams.length === 1
      ? inlineStreams[0]
      : focusChoice && keys.includes(focusChoice) && !focusedOutside
        ? focusChoice
        : null;
  // The clip shortcut targets the focused stream.
  const clipTarget =
    focus === 'self-stream'
      ? SELF_CLIP
      : focus?.startsWith('stream:')
        ? focus.slice(7)
        : null;
  useEffect(() => {
    session.clips.setTarget(clipTarget);
  }, [session, clipTarget]);
  const clipFor = (key: string) =>
    clips.available.has(key)
      ? { saving: clips.saving, save: () => void session.clips.save(key) }
      : null;
  const renderTile = (key: TileKey) => {
    const stackedTile = split && splitKeys.includes(key) ? ' stacked-tile' : '';
    if (key === 'self-stream' && share.status === 'LIVE')
      return (
        <div
          key={key}
          className={`tile stream-tile self${focus === key ? ' focused' : ''}${stackedTile}`}
          onClick={
            split ? undefined : () => setFocus(focus === key ? null : key)
          }
        >
          <LocalPreview stream={share.stream} />
          <ReactionLayer session={session} targetPeerId={selfId} />
          <div className="stream-top">
            <span className="live-badge">
              <i aria-hidden="true" />
              AO VIVO
            </span>
            <span className="stream-quality">{share.settings}</span>
          </div>
          <div className="stream-bottom">
            <span className="tile-name">
              Sua transmissão · {share.source.name}
            </span>
            <span className="stream-bottom-actions">
              {clipFor(SELF_CLIP) && (
                <button
                  type="button"
                  className="stream-button clip"
                  aria-label="Salvar clipe"
                  data-tooltip="Salvar clipe da sua transmissão"
                  disabled={clips.saving}
                  onClick={(event) => {
                    event.stopPropagation();
                    void session.clips.save(SELF_CLIP);
                  }}
                >
                  <Icon name="clip" size={18} />
                </button>
              )}
              <Watchers watchers={viewers} selfId={selfId} />
            </span>
          </div>
        </div>
      );
    if (key.startsWith('stream:')) {
      const peer = links.get(key.slice(7));
      if (!peer) return null;
      return (
        <StreamTile
          key={key}
          peer={peer}
          focused={focus === key}
          stackedTile={!!stackedTile}
          outside={outside.get(peer.peerId)}
          onOutsideChange={onOutsideChange}
          outputDeviceId={outputDeviceId}
          inVoice={connected}
          clip={clipFor(peer.peerId)}
          session={session}
          preview={previews.get(peer.peerId) ?? null}
          watchers={
            <Watchers
              selfId={selfId}
              watchers={watchersOf(
                participants,
                peer.peerId,
                peer.watchState === 'WATCHING' ? selfPeer : null,
              )}
            />
          }
          onFocus={() => {
            if (
              !split &&
              !outside.has(peer.peerId) &&
              !document.fullscreenElement
            )
              setFocus(focus === key ? null : key);
          }}
          onWatch={() => {
            session.watch(peer.peerId);
            // Opening a stream brings it to the front, like a theatre view.
            setFocus(key);
          }}
          onLeave={() => {
            session.stopWatching(peer.peerId);
            if (focus === key) setFocus(null);
          }}
        />
      );
    }
    const peer = inVoice.find((item) => `voice:${item.peerId}` === key);
    if (!peer) return null;
    const self = peer.peerId === selfId;
    const muted = self ? effectiveMuted(voice) : peer.voice.muted;
    const deafened = self ? voice.deafened : peer.voice.deafened;
    const link = links.get(peer.peerId);
    const cameraStream = self
      ? camera.status === 'ON'
        ? camera.stream
        : null
      : connected && link?.status === 'CONNECTED'
        ? link.camera
        : null;
    return (
      <div
        key={key}
        className={`tile voice-tile${speaking.has(peer.peerId) ? ' speaking' : ''}${focus === key ? ' focused' : ''}`}
        onClick={() => setFocus(focus === key ? null : key)}
      >
        {cameraStream ? (
          <CameraVideo
            stream={cameraStream}
            name={peer.displayName}
            self={self}
          />
        ) : (
          <Avatar
            peerId={peer.peerId}
            name={peer.displayName}
            size={focus === key ? 112 : 80}
          />
        )}
        <div className="tile-footer">
          <span className="tile-name">
            <Equalizer active={speaking.has(peer.peerId)} />
            {peer.displayName}
            {self && ' (você)'}
          </span>
          {(muted || deafened) && (
            <span className="tile-state">
              <Icon name={deafened ? 'headphonesOff' : 'micOff'} size={16} />
            </span>
          )}
        </div>
        {!self && link && link.status !== 'CONNECTED' && (
          <span
            className="tile-warning"
            title="Sem conexão direta com esta pessoa"
          >
            <Icon name="alert" size={16} />
            {link.status === 'ERROR' ? 'Sem conexão' : 'Conectando…'}
          </span>
        )}
      </div>
    );
  };
  const otherCount = keys.length - 1;
  const showStrip = !!focus && !stripHidden && otherCount > 0;
  // While a stream is in focus, controls fade out after the mouse rests so
  // nothing covers the picture.
  const watchingFocus =
    !!focus && focus !== 'self-stream' && focus.startsWith('stream:');
  const wake = () => {
    setIdle(false);
    clearTimeout(idleTimer.current);
    if (watchingFocus)
      idleTimer.current = setTimeout(() => setIdle(true), IDLE_MS);
  };
  useEffect(() => () => clearTimeout(idleTimer.current), []);
  return (
    <div
      className={`stage${watchingFocus && idle ? ' idle' : ''}`}
      onMouseMove={wake}
      onMouseLeave={() => {
        if (watchingFocus) setIdle(true);
      }}
    >
      {keys.length === 0 ? (
        <div className="stage-empty">
          <span className="stage-empty-icon">
            <Icon name="speaker" size={44} />
          </span>
          <h2>Silêncio na frequência</h2>
          <p>
            Ninguém está na voz ainda. Entre para abrir o canal; transmissões de
            quem estiver na sala também aparecem aqui.
          </p>
        </div>
      ) : (
        <div
          className={
            focus
              ? `stage-focus${showStrip ? '' : ' strip-hidden'}`
              : 'stage-layout'
          }
        >
          {focus && otherCount > 0 && (
            <button
              type="button"
              className="strip-toggle"
              aria-expanded={!stripHidden}
              onClick={() => setStripHidden(!stripHidden)}
            >
              <Icon
                name={stripHidden ? 'chevronUp' : 'chevronDown'}
                size={16}
              />
              {stripHidden
                ? `Mostrar participantes (${otherCount})`
                : 'Ocultar participantes'}
            </button>
          )}
          {/* Keep the same players mounted as tiles move between layouts. */}
          <div
            className={
              split
                ? 'stage-stacked'
                : focus
                  ? showStrip
                    ? 'stage-strip'
                    : 'stage-strip-hidden'
                  : `stage-grid count-${Math.min(keys.length, 9)}`
            }
          >
            {keys.map(renderTile)}
          </div>
        </div>
      )}
      {connected && voice.error && (
        <div className="stage-notice" role="status">
          <Icon name="alert" size={16} />
          <span>{voice.error}</span>
          {voice.micUnavailable && (
            <button
              type="button"
              className="button small"
              onClick={() => void session.voice.retryMicrophone()}
            >
              Tentar de novo
            </button>
          )}
        </div>
      )}
      {share.status === 'LIVE' && share.warning && (
        <div className="stage-notice" role="status">
          <Icon name="alert" size={16} />
          <span>{share.warning}</span>
        </div>
      )}
      {connected && camera.status === 'ERROR' && (
        <div className="stage-notice" role="status">
          <Icon name="alert" size={16} />
          <span>{camera.message}</span>
        </div>
      )}
      <div className="stage-controls">
        {canStack && (
          <button
            type="button"
            className={`control-button${split ? ' active' : ''}`}
            aria-label="Empilhar duas lives"
            aria-pressed={split}
            data-tooltip={
              split ? 'Voltar à visualização da sala' : 'Empilhar duas lives'
            }
            onClick={() => setStacked(!split)}
          >
            <Icon name="stack" size={24} />
          </button>
        )}
        {connected ? (
          <>
            <button
              type="button"
              className={`control-button${effectiveMuted(voice) ? ' danger' : ''}`}
              aria-pressed={effectiveMuted(voice)}
              aria-label={
                effectiveMuted(voice) ? 'Ativar microfone' : 'Silenciar'
              }
              data-tooltip={
                effectiveMuted(voice) ? 'Ativar microfone' : 'Silenciar'
              }
              onClick={() => session.voice.toggleMute()}
            >
              <Icon name={effectiveMuted(voice) ? 'micOff' : 'mic'} size={24} />
            </button>
            <button
              type="button"
              className={`control-button${voice.deafened ? ' danger' : ''}`}
              aria-pressed={voice.deafened}
              aria-label={
                voice.deafened
                  ? 'Ativar áudio da chamada'
                  : 'Desativar áudio da chamada'
              }
              data-tooltip={
                voice.deafened
                  ? 'Ativar áudio da chamada'
                  : 'Desativar áudio da chamada'
              }
              onClick={() => session.voice.toggleDeafen()}
            >
              <Icon
                name={voice.deafened ? 'headphonesOff' : 'headphones'}
                size={24}
              />
            </button>
            <button
              type="button"
              className={`control-button${camera.status === 'ON' ? ' active' : ''}`}
              aria-pressed={camera.status === 'ON'}
              aria-label={cameraLabel}
              data-tooltip={cameraLabel}
              disabled={voice.status !== 'CONNECTED'}
              onClick={() => session.toggleCamera()}
            >
              <Icon
                name={camera.status === 'ON' ? 'camera' : 'cameraOff'}
                size={24}
              />
            </button>
            <ShareButton live={share.status === 'LIVE'} onShare={onShare} />
            <button
              type="button"
              className="control-button hangup"
              aria-label="Sair da voz"
              data-tooltip="Sair da voz"
              onClick={() => session.voice.leave()}
            >
              <Icon name="hangup" size={26} />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="button success large"
              disabled={voice.status !== 'DISCONNECTED'}
              onClick={() => void session.voice.join()}
            >
              <Icon name="speaker" size={20} />
              Entrar na voz
            </button>
            <ShareButton live={share.status === 'LIVE'} onShare={onShare} />
          </>
        )}
      </div>
    </div>
  );
}

function CameraVideo({
  stream,
  name,
  self,
}: {
  stream: MediaStream;
  name: string;
  self: boolean;
}) {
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
      className={`camera-video${self ? ' self' : ''}`}
      aria-label={self ? 'Sua câmera' : `Câmera de ${name}`}
      autoPlay
      playsInline
      muted
    />
  );
}

function ShareButton({
  live,
  onShare,
}: {
  live: boolean;
  onShare: () => void;
}) {
  return (
    <button
      type="button"
      className={`control-button${live ? ' active' : ''}`}
      aria-label={live ? 'Parar transmissão' : 'Transmitir tela'}
      data-tooltip={live ? 'Parar transmissão' : 'Transmitir tela'}
      onClick={onShare}
    >
      <Icon name={live ? 'screenOff' : 'screenShare'} size={24} />
    </button>
  );
}

function StreamTile({
  peer,
  focused,
  stackedTile,
  outside,
  onOutsideChange,
  outputDeviceId,
  inVoice,
  onFocus,
  onWatch,
  onLeave,
  clip,
  session,
  preview,
  watchers,
}: {
  session: RoomSession;
  preview: string | null;
  watchers: ReactNode;
  clip: { saving: boolean; save: () => void } | null;
  inVoice: boolean;
  peer: PeerConnectionView;
  focused: boolean;
  stackedTile: boolean;
  outside: OutsidePlayer | undefined;
  onOutsideChange: (peerId: string, mode: OutsidePlayer | null) => void;
  outputDeviceId: string | null;
  onFocus: () => void;
  onWatch: () => void;
  onLeave: () => void;
}) {
  if (
    peer.media &&
    (peer.watchState === 'WATCHING' || peer.watchState === 'CONNECTING')
  )
    return (
      <div
        className={`tile stream-tile${focused ? ' focused' : ''}${stackedTile ? ' stacked-tile' : ''}`}
      >
        <StreamPlayer
          peerId={peer.peerId}
          stream={peer.media}
          name={peer.displayName}
          quality={peer.quality}
          outputDeviceId={outputDeviceId}
          focused={focused}
          onFocus={onFocus}
          onLeave={onLeave}
          outside={outside}
          onOutsideChange={onOutsideChange}
          clip={clip}
          watchers={watchers}
        />
        <ReactionLayer session={session} targetPeerId={peer.peerId} />
        {peer.watchState === 'WATCHING' && (
          <ReactionBar onReact={(emoji) => session.react(peer.peerId, emoji)} />
        )}
      </div>
    );
  return (
    <div
      className={`tile stream-tile preview${preview ? ' has-thumbnail' : ''}${focused ? ' focused' : ''}`}
    >
      {preview ? (
        <img className="stream-thumbnail" src={preview} alt="" />
      ) : (
        <Avatar peerId={peer.peerId} name={peer.displayName} size={64} />
      )}
      <div className="stream-top">
        <span className="live-badge">
          <i aria-hidden="true" />
          AO VIVO
        </span>
        {watchers}
      </div>
      <div className="stream-invite">
        <span>{peer.displayName} está transmitindo</span>
        {peer.watchState === 'ERROR' && (
          <span className="stream-error">
            Não foi possível receber o vídeo.
          </span>
        )}
        <button
          type="button"
          className="button primary"
          disabled={peer.watchState === 'CONNECTING'}
          onClick={(event) => {
            event.stopPropagation();
            onWatch();
          }}
        >
          <Icon name="eye" size={18} />
          {peer.watchState === 'CONNECTING'
            ? 'Conectando…'
            : peer.watchState === 'ERROR'
              ? 'Tentar novamente'
              : inVoice
                ? 'Assistir transmissão'
                : 'Entrar na voz e assistir'}
        </button>
      </div>
    </div>
  );
}
