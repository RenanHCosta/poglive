import { randomUUID } from 'node:crypto';
import type { TLSSocket } from 'node:tls';
import {
  KNOWN_NETWORK_TYPES,
  networkMessageSchema,
} from '../../shared/protocols/network';
import type { NetworkMessage } from '../../shared/protocols/network';
import { PROTOCOL_VERSION } from '../../shared/schemas/room';

export const MAX_FRAME = 65536;
// Frames per second a member may send to the host. A member's own traffic
// does not grow with the room, so this stays fixed.
export const MEMBER_FRAMES_PER_SECOND = 120;
// The host relays everyone's signaling and presence to each member, which
// grows with the room: a fixed 120 dropped members during voice joins in
// larger rooms. The host is pinned and trusted, so the cap is only a backstop.
export const HOST_FRAMES_PER_SECOND = 4000;
// Unsent bytes allowed before a slow peer is dropped. Room joins burst chat
// history and several SDP offers at once, especially over Radmin.
const MAX_PENDING_WRITE = MAX_FRAME * 64;
export const HEARTBEAT_MS = 4000;
export const DEADLINE_MS = 12000;
// TLS 1.3 only. The client pins the room certificate before sending any payload.
export const TLS_OPTIONS = {
  minVersion: 'TLSv1.3',
  maxVersion: 'TLSv1.3',
} as const;

export class Channel {
  private buffer: Buffer = Buffer.alloc(0);
  private rateStart = Date.now();
  private count = 0;
  private pendingPing: { nonce: string; time: number } | null = null;
  private readonly heartbeat: ReturnType<typeof setInterval>;
  constructor(
    readonly socket: TLSSocket,
    onMessage: (message: NetworkMessage) => void,
    maxFramesPerSecond = MEMBER_FRAMES_PER_SECOND,
  ) {
    socket.setNoDelay(true);
    socket.disableRenegotiation();
    socket.on('error', () => socket.destroy());
    socket.on('data', (data: Buffer) => {
      try {
        this.buffer = Buffer.concat([this.buffer, data]);
        while (this.buffer.length >= 4 && !socket.destroyed) {
          const size = this.buffer.readUInt32BE(0);
          if (size === 0 || size > MAX_FRAME) throw new Error('Frame limit');
          if (this.buffer.length < size + 4) break;
          if (Date.now() - this.rateStart >= 1000) {
            this.rateStart = Date.now();
            this.count = 0;
          }
          if (++this.count > maxFramesPerSecond) throw new Error('Rate limit');
          const raw: unknown = JSON.parse(
            this.buffer.subarray(4, size + 4).toString('utf8'),
          );
          this.buffer = this.buffer.subarray(size + 4);
          // Message types from newer builds are skipped, not fatal, so
          // additive features do not force everyone to update at once.
          if (
            raw &&
            typeof raw === 'object' &&
            'version' in raw &&
            raw.version === PROTOCOL_VERSION &&
            'type' in raw &&
            typeof raw.type === 'string' &&
            !KNOWN_NETWORK_TYPES.has(raw.type)
          )
            continue;
          const message = networkMessageSchema.parse(raw);
          if (message.type === 'PING')
            this.send({
              version: PROTOCOL_VERSION,
              type: 'PONG',
              nonce: message.nonce,
            });
          else if (message.type === 'PONG') {
            if (message.nonce !== this.pendingPing?.nonce)
              throw new Error('Unexpected pong');
            this.pendingPing = null;
          } else onMessage(message);
        }
        if (this.buffer.length > MAX_FRAME + 4) throw new Error('Buffer limit');
      } catch {
        socket.destroy();
      }
    });
    this.heartbeat = setInterval(() => {
      if (this.pendingPing) {
        if (Date.now() - this.pendingPing.time > DEADLINE_MS) socket.destroy();
      } else {
        this.pendingPing = { nonce: randomUUID(), time: Date.now() };
        this.send({
          version: PROTOCOL_VERSION,
          type: 'PING',
          nonce: this.pendingPing.nonce,
        });
      }
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
    socket.once('close', () => clearInterval(this.heartbeat));
  }
  send(message: NetworkMessage): void {
    if (this.socket.destroyed) return;
    const payload = Buffer.from(
      JSON.stringify(networkMessageSchema.parse(message)),
    );
    if (
      payload.length > MAX_FRAME ||
      this.socket.writableLength > MAX_PENDING_WRITE
    ) {
      this.socket.destroy();
      return;
    }
    const header = Buffer.alloc(4);
    header.writeUInt32BE(payload.length);
    this.socket.write(Buffer.concat([header, payload]));
  }
  close(): void {
    this.socket.destroy();
  }
}
