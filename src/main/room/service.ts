import { networkInterfaces } from 'node:os';
import type { IdentityStore } from './identity';
import { RoomHost } from './host';
import { RoomClient } from './client';
import { decodeInvite } from './invite';
import { DiscoveryScanner } from '../networking/discovery';
import type { DiscoveredRoom } from '../../shared/schemas/discovery';
import type { Signal, SignalBatch } from '../../shared/protocols/signaling';
import type {
  LocalState,
  RoomCommand,
  RoomState,
  VoiceState,
} from '../../shared/schemas/room';
import type {
  ChatHistory,
  ChatMessage,
  Reaction,
  RoomEvent,
} from '../../shared/schemas/chat';
import type { RoomEvents } from './events';

// Signals wait here between renderer polls (every 250 ms). Joining voice in
// a larger room makes every peer renegotiate at once, so the queue is sized
// for the whole room, not for one link.
const SIGNAL_QUEUE_LENGTH = 4096;
const SIGNAL_QUEUE_BYTES = 16 * 1024 * 1024;
/** Matches signalBatchSchema's limit for one IPC poll. */
const SIGNAL_BATCH = 128;

type LifecycleCommand = Exclude<
  RoomCommand,
  {
    type:
      | 'COPY_INVITE'
      | 'UPDATE_VOICE'
      | 'SEND_CHAT'
      | 'TYPING'
      | 'EDIT_CHAT'
      | 'DELETE_CHAT'
      | 'REACT'
      | 'SET_PREVIEW'
      | 'KICK';
  }
>;

export function localAddresses(): LocalState['addresses'] {
  const addresses: LocalState['addresses'] = [];
  for (const [name, entries] of Object.entries(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (
        entry.family === 'IPv4' &&
        !entry.internal &&
        !addresses.some((a) => a.address === entry.address)
      ) {
        addresses.push({
          address: entry.address,
          label: `${name.slice(0, 140)} · ${entry.address}`,
        });
      }
    }
  }
  return [
    ...addresses.slice(0, 63),
    { address: '127.0.0.1', label: 'Somente este computador · 127.0.0.1' },
  ];
}
export class RoomService {
  private host: RoomHost | null = null;
  private client: RoomClient | null = null;
  private state: RoomState = { status: 'IDLE' };
  private busy = false;
  private inbox: Signal[] = [];
  private inboxBytes = 0;
  private readonly listeners = new Set<(event: RoomEvent) => void>();
  constructor(
    private readonly identityStore: IdentityStore,
    private readonly scanner = new DiscoveryScanner(),
  ) {}
  subscribe(listener: (event: RoomEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: RoomEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {
        // A broken observer must not interrupt room handling.
      }
    }
  }
  private roomEvents(owner: () => boolean): RoomEvents {
    return {
      onChange: () => {
        if (owner()) this.emit({ type: 'STATE' });
      },
      onChat: (message) => {
        const roomId = this.activeRoomId();
        if (owner() && roomId)
          this.emit({ type: 'CHAT_MESSAGE', roomId, message });
      },
      onTyping: (peerId) => {
        const roomId = this.activeRoomId();
        if (owner() && roomId) this.emit({ type: 'TYPING', roomId, peerId });
      },
      onChatUpdated: (message) => {
        const roomId = this.activeRoomId();
        if (owner() && roomId)
          this.emit({ type: 'CHAT_UPDATED', roomId, message });
      },
      onChatDeleted: (id) => {
        const roomId = this.activeRoomId();
        if (owner() && roomId) this.emit({ type: 'CHAT_DELETED', roomId, id });
      },
      onReaction: (fromPeerId, targetPeerId, emoji) => {
        const roomId = this.activeRoomId();
        if (owner() && roomId)
          this.emit({
            type: 'REACTION',
            roomId,
            fromPeerId,
            targetPeerId,
            emoji,
          });
      },
      onPreview: (peerId, image) => {
        const roomId = this.activeRoomId();
        if (owner() && roomId)
          this.emit({ type: 'PREVIEW', roomId, peerId, image });
      },
      onHistory: () => {
        const roomId = this.activeRoomId();
        if (owner() && roomId) this.emit({ type: 'CHAT_HISTORY', roomId });
      },
      onChatRejected: (id, reason) => {
        const roomId = this.activeRoomId();
        if (owner() && roomId)
          this.emit({ type: 'CHAT_REJECTED', roomId, id, reason });
      },
    };
  }
  private activeRoomId(): string | null {
    const room = this.snapshot().room;
    return room.status === 'HOSTING' || room.status === 'JOINED'
      ? room.room.roomId
      : null;
  }
  snapshot(): LocalState {
    let room = this.state;
    if (this.host?.invite)
      room = {
        status: 'HOSTING',
        room: this.host.snapshot(),
        invite: this.host.invite,
      };
    else if (this.client?.room && this.state.status !== 'DISCONNECTED')
      room = { status: 'JOINED', room: this.client.room };
    return {
      identity: this.identityStore.get(),
      room,
      addresses: localAddresses(),
    };
  }
  async execute(command: LifecycleCommand): Promise<void> {
    if (this.busy) throw new Error('Aguarde a operação atual.');
    this.busy = true;
    try {
      await this.run(command);
    } finally {
      this.busy = false;
      this.emit({ type: 'STATE' });
    }
  }
  private async run(command: LifecycleCommand): Promise<void> {
    if (command.type === 'LEAVE_ROOM') {
      await this.close();
      return;
    }
    if (this.host || this.client)
      throw new Error(
        'Saia da sala antes de alterar o perfil ou entrar em outra.',
      );
    if (command.type === 'SAVE_IDENTITY') {
      await this.identityStore.save(command.displayName);
      return;
    }
    const identity = this.identityStore.get();
    this.inbox = [];
    this.inboxBytes = 0;
    if (!identity)
      throw new Error('Defina seu nome antes de entrar em uma sala.');
    if (command.type === 'CREATE_ROOM') {
      if (!localAddresses().some((a) => a.address === command.address))
        throw new Error('Selecione um endereço local disponível.');
      const host: RoomHost = new RoomHost(
        identity,
        command.name,
        () => {
          if (this.host === host) {
            this.host = null;
            this.state = {
              status: 'DISCONNECTED',
              message: 'O host encontrou um erro de rede. Crie uma nova sala.',
            };
            void host.close();
            this.emit({ type: 'STATE' });
          }
        },
        (signal) => this.receiveSignal(signal),
        this.roomEvents(() => this.host === host),
        command.public ?? false,
      );
      this.host = host;
      try {
        await host.listen(command.address);
      } catch {
        await host.close();
        this.host = null;
        throw new Error(
          'Não foi possível criar a sala. Confira a interface de rede.',
        );
      }
    } else {
      const invite = decodeInvite(command.invite);
      const client: RoomClient = new RoomClient(
        this.roomEvents(() => this.client === client),
      );
      this.client = client;
      this.state = { status: 'CONNECTING' };
      try {
        await client.join(
          invite,
          identity,
          () => {
            if (this.client !== client) return;
            this.client = null;
            this.state = {
              status: 'DISCONNECTED',
              message: client.kicked
                ? 'Você foi removido da sala pelo anfitrião.'
                : 'A conexão com o host foi encerrada ou expirou. Entre novamente com um convite válido.',
            };
            console.info('[Room] Disconnected');
            this.emit({ type: 'STATE' });
          },
          (signal) => this.receiveSignal(signal),
        );
      } catch (error: unknown) {
        client.close();
        this.client = null;
        this.state = { status: 'IDLE' };
        throw error;
      }
    }
  }
  /** Public rooms on the local networks; empty while in a room. */
  async discoveredRooms(): Promise<DiscoveredRoom[]> {
    if (this.host || this.client) {
      this.scanner.close();
      return [];
    }
    return this.scanner.scan();
  }
  async close(): Promise<void> {
    this.inbox = [];
    this.inboxBytes = 0;
    const host = this.host;
    this.host = null;
    this.client?.close();
    this.client = null;
    this.state = { status: 'IDLE' };
    await host?.close();
  }
  /** Presence is idempotent and bypasses the lifecycle lock. */
  updateVoice(voice: VoiceState): void {
    if (!this.host && !this.client?.room)
      throw new Error('Entre em uma sala para usar a voz.');
    if (this.host) this.host.updateVoice(voice);
    else this.client?.updateVoice(voice);
  }
  sendTyping(): void {
    if (this.host) this.host.sendTyping();
    else if (this.client?.room) this.client.sendTyping();
  }
  sendChat(
    id: string,
    text: string,
    replyTo: string | null = null,
    attachment: ChatMessage['attachment'] = null,
  ): void {
    if (this.host) this.host.sendChat(id, text, replyTo, attachment);
    else if (this.client?.room)
      this.client.sendChat(id, text, replyTo, attachment);
    else throw new Error('Entre em uma sala para enviar mensagens.');
  }
  editChat(id: string, text: string): void {
    if (this.host) this.host.editChat(id, text);
    else if (this.client?.room) this.client.editChat(id, text);
    else throw new Error('Entre em uma sala para editar mensagens.');
  }
  deleteChat(id: string): void {
    if (this.host) this.host.deleteChat(id);
    else if (this.client?.room) this.client.deleteChat(id);
    else throw new Error('Entre em uma sala para apagar mensagens.');
  }
  react(targetPeerId: string, emoji: Reaction): void {
    if (this.host) this.host.react(targetPeerId, emoji);
    else if (this.client?.room) this.client.react(targetPeerId, emoji);
  }
  setPreview(image: string | null): void {
    if (this.host) this.host.setPreview(image);
    else if (this.client?.room) this.client.setPreview(image);
  }
  kick(peerId: string): void {
    if (!this.host)
      throw new Error('Somente o anfitrião pode remover pessoas.');
    if (!this.host.kick(peerId))
      throw new Error('Essa pessoa não está na sala.');
  }
  chatHistory(): ChatHistory {
    const roomId = this.activeRoomId();
    const messages: ChatMessage[] = !roomId
      ? []
      : this.host
        ? this.host.chatHistory()
        : (this.client?.chatHistory() ?? []);
    return { roomId, messages };
  }
  /**
   * Queues a signal for the renderer's next poll. A full queue drops the
   * signal instead of throwing: the throw used to close the room connection
   * (a member was disconnected when many peers renegotiated as they joined
   * voice). A lost signal only fails that one link, which retries on its own.
   */
  private receiveSignal(signal: Signal): void {
    const size = Buffer.byteLength(JSON.stringify(signal));
    if (
      this.inbox.length >= SIGNAL_QUEUE_LENGTH ||
      this.inboxBytes + size > SIGNAL_QUEUE_BYTES
    ) {
      console.warn('[Room] Signal queue full; signal dropped');
      return;
    }
    this.inbox.push(signal);
    this.inboxBytes += size;
  }
  pollSignals(roomId: string): SignalBatch {
    const state = this.snapshot().room;
    if (
      (state.status !== 'HOSTING' && state.status !== 'JOINED') ||
      state.room.roomId !== roomId
    )
      return { room: null, signals: [] };
    // One IPC batch carries at most SIGNAL_BATCH; the rest waits a poll.
    const batch = this.inbox.splice(0, SIGNAL_BATCH);
    this.inboxBytes = this.inbox.reduce(
      (total, signal) => total + Buffer.byteLength(JSON.stringify(signal)),
      0,
    );
    const signals = batch.filter((signal) => signal.roomId === roomId);
    return { room: state.room, signals };
  }
  sendSignal(signal: Signal): void {
    const state = this.snapshot();
    if (
      (state.room.status !== 'HOSTING' && state.room.status !== 'JOINED') ||
      state.room.room.roomId !== signal.roomId ||
      state.identity?.peerId !== signal.fromPeerId
    )
      throw new Error('Sessão de signaling inválida.');
    if (this.host) this.host.sendSignal(signal);
    else this.client?.sendSignal(signal);
  }
}
