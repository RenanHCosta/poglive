import { z } from 'zod';
import type { LocalState, RoomCommand, CommandResult } from './schemas/room';
import type {
  CaptureSourcesResult,
  CaptureOptions,
  ProcessAudioTarget,
} from './schemas/capture';
import type { Signal, SignalBatch } from './protocols/signaling';
import type { UpdateState } from './schemas/update';
import type { ChatHistory, RoomEvent } from './schemas/chat';
import type { DiscoveredRoom } from './schemas/discovery';
import type {
  Settings,
  SettingsResult,
  ShortcutAction,
} from './schemas/settings';

export const STREAM_WINDOW_NAME = 'poglive-live';

export const IPC = {
  getAppInfo: 'app:get-info',
  getState: 'room:get-state',
  command: 'room:command',
  roomEvent: 'room:event',
  chatHistory: 'room:chat-history',
  discoveryScan: 'room:discovery-scan',
  captureSources: 'capture:sources',
  captureSelect: 'capture:select',
  captureCancel: 'capture:cancel',
  processAudioStart: 'capture:process-audio-start',
  processAudioStop: 'capture:process-audio-stop',
  processAudioData: 'capture:process-audio-data',
  processAudioEnded: 'capture:process-audio-ended',
  signalSend: 'signal:send',
  signalPoll: 'signal:poll',
  windowMinimize: 'window:minimize',
  windowToggleMaximize: 'window:toggle-maximize',
  windowClose: 'window:close',
  updateGetState: 'update:get-state',
  updateCheck: 'update:check',
  updateInstall: 'update:install',
  updateState: 'update:state',
  settingsGet: 'settings:get',
  settingsUpdate: 'settings:update',
  shortcut: 'settings:shortcut',
  openExternal: 'app:open-external',
  clipSave: 'clip:save',
  clipReveal: 'clip:reveal',
  clipOpenFolder: 'clip:open-folder',
} as const;
export const appInfoSchema = z
  .object({
    name: z.literal('Poglive'),
    version: z.string().min(1).max(40),
    platform: z.string().min(1).max(20),
    arch: z.string().min(1).max(20),
  })
  .strict();
export type AppInfo = z.infer<typeof appInfoSchema>;
export interface DesktopBridge {
  getAppInfo: () => Promise<AppInfo>;
  getState: () => Promise<LocalState>;
  command: (command: RoomCommand) => Promise<CommandResult>;
  onRoomEvent: (listener: (event: RoomEvent) => void) => () => void;
  getChatHistory: () => Promise<ChatHistory>;
  scanRooms: () => Promise<DiscoveredRoom[]>;
  captureSources: () => Promise<CaptureSourcesResult>;
  captureSelect: (
    id: string,
    options: CaptureOptions,
  ) => Promise<CommandResult>;
  captureCancel: () => Promise<void>;
  processAudioStart: (target: ProcessAudioTarget) => Promise<CommandResult>;
  processAudioStop: () => Promise<void>;
  onProcessAudioData: (listener: (data: Uint8Array) => void) => () => void;
  onProcessAudioEnded: (listener: (reason: string) => void) => () => void;
  sendSignal: (signal: Signal) => Promise<CommandResult>;
  pollSignals: (roomId: string) => Promise<SignalBatch>;
  windowMinimize: () => Promise<void>;
  windowToggleMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  getUpdateState: () => Promise<UpdateState>;
  checkForUpdate: () => Promise<CommandResult>;
  installUpdate: () => Promise<CommandResult>;
  onUpdateState: (listener: (state: UpdateState) => void) => () => void;
  getSettings: () => Promise<SettingsResult>;
  updateSettings: (settings: Settings) => Promise<SettingsResult>;
  onShortcut: (listener: (action: ShortcutAction) => void) => () => void;
  openExternal: (url: string) => Promise<CommandResult>;
  saveClip: (bytes: Uint8Array, label: string) => Promise<ClipResult>;
  revealClip: (fileName: string) => Promise<CommandResult>;
  openClipFolder: () => Promise<CommandResult>;
}

export type ClipResult =
  { status: 'OK'; fileName: string } | { status: 'ERROR'; message: string };
export const clipResultSchema = z.discriminatedUnion('status', [
  z
    .object({ status: z.literal('OK'), fileName: z.string().min(1).max(120) })
    .strict(),
  z
    .object({ status: z.literal('ERROR'), message: z.string().max(200) })
    .strict(),
]);
export const clipFileNameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[^\\/:*?"<>|]+\.webm$/u);
export const clipLabelSchema = z.string().min(1).max(64);

export type StreamState =
  | { status: 'IDLE' }
  | { status: 'SELECTING_SOURCE' }
  | { status: 'STREAMING'; streamId: string }
  | { status: 'WATCHING'; streamId: string; peerId: string }
  | { status: 'ERROR'; message: string };

export type PeerState =
  | { status: 'DISCOVERING' }
  | { status: 'CONNECTED'; peerId: string; displayName: string }
  | { status: 'DISCONNECTED'; reason: 'NOT_STARTED' | 'TIMEOUT' | 'LEFT' };
