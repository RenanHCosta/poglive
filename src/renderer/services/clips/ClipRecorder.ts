import { clipMimeType } from './codecProbe';
import { WebmClipBuffer } from './webm';

const TIMESLICE_MS = 500;
// Extra media kept beyond the clip length so a keyframe before the window is
// always available.
const RETAIN_MARGIN_MS = 8000;
const VIDEO_BITS_PER_SECOND = 6_000_000;
// Clips are for replays; the live player keeps the stream's full rate.
const CLIP_FRAME_RATE = 30;

type RecorderOptions = MediaRecorderOptions & {
  // Chromium extension: forces regular keyframes so cuts stay close.
  videoKeyFrameIntervalDuration?: number;
};

/**
 * Keeps the last moments of a stream in memory, re-encoded once locally, so
 * a viewer can save a clip of something that already happened.
 */
export class ClipRecorder {
  private readonly buffer: WebmClipBuffer;
  private recorder: MediaRecorder | null = null;
  private chain = Promise.resolve();
  private stopped = false;
  /** Releases the canvas copies of the video tracks. */
  private copies: (() => void)[] = [];

  constructor(
    private readonly stream: MediaStream,
    durationMs: number,
  ) {
    this.buffer = new WebmClipBuffer(durationMs + RETAIN_MARGIN_MS);
  }

  static supported(): boolean {
    return typeof MediaRecorder !== 'undefined';
  }

  /** Starts once the codec for this machine is known (see codecProbe). */
  start(): void {
    void clipMimeType().then((mimeType) => {
      if (mimeType) void this.begin(mimeType);
    });
  }

  private async begin(mimeType: string): Promise<void> {
    if (this.stopped) return;
    const tracks = this.stream
      .getTracks()
      .filter((track) => track.readyState === 'live');
    if (!tracks.some((track) => track.kind === 'video')) return;
    const live = await Promise.all(tracks.map((track) => this.lighter(track)));
    if (this.stopped) {
      this.releaseCopies();
      return;
    }
    const options: RecorderOptions = {
      mimeType,
      videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
      audioBitsPerSecond: 128_000,
      videoKeyFrameIntervalDuration: 2000,
    };
    let recorder: MediaRecorder;
    try {
      recorder = new MediaRecorder(new MediaStream(live), options);
    } catch {
      // The preferred encoder can be unavailable on some GPUs/drivers.
      recorder = new MediaRecorder(new MediaStream(live), {
        ...options,
        mimeType: 'video/webm;codecs=vp8,opus',
      });
    }
    recorder.ondataavailable = ({ data }) => {
      if (!data.size || this.stopped) return;
      // Chunks must be parsed in order; arrayBuffer() is asynchronous.
      this.chain = this.chain.then(async () => {
        if (!this.stopped)
          this.buffer.push(new Uint8Array(await data.arrayBuffer()));
      });
    };
    recorder.onerror = () => this.stop();
    recorder.start(TIMESLICE_MS);
    this.recorder = recorder;
  }

  get bufferedMs(): number {
    return this.buffer.bufferedMs();
  }

  get failed(): boolean {
    return this.buffer.failed;
  }

  /** Waits for in-flight chunks, then cuts the last `durationMs`. */
  async clip(durationMs: number): Promise<Uint8Array | null> {
    if (this.recorder?.state === 'recording') this.recorder.requestData();
    // requestData delivers asynchronously; give it a moment to land.
    await new Promise((resolve) => setTimeout(resolve, 120));
    await this.chain;
    return this.buffer.clip(durationMs);
  }

  /**
   * The recorder reads a canvas copy of the video, never the track itself:
   * MediaRecorder holds every frame it is given while it encodes, and frames
   * of a watched stream belong to the GPU decoder's small picture pool. Held
   * there, they made WebRTC skip frames of the live player to catch up.
   * Copying into a canvas is one GPU blit; the decoder gets its frame back
   * at once. Audio is used as is.
   */
  private async lighter(track: MediaStreamTrack): Promise<MediaStreamTrack> {
    if (track.kind !== 'video') return track;
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([track]);
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', { alpha: false });
    const copy = canvas.captureStream(CLIP_FRAME_RATE).getVideoTracks()[0];
    if (!context || !copy) {
      video.srcObject = null;
      return track;
    }
    const draw = () => {
      const { videoWidth: width, videoHeight: height } = video;
      if (!width || !height) return;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.drawImage(video, 0, 0, width, height);
    };
    // Timers keep running behind a game: the window is never throttled.
    const timer = setInterval(draw, 1000 / CLIP_FRAME_RATE);
    this.copies.push(() => {
      clearInterval(timer);
      copy.stop();
      video.pause();
      video.srcObject = null;
    });
    await video.play().catch(() => {});
    return copy;
  }

  private releaseCopies(): void {
    for (const release of this.copies) release();
    this.copies = [];
  }

  stop(): void {
    this.stopped = true;
    if (this.recorder && this.recorder.state !== 'inactive')
      this.recorder.stop();
    this.recorder = null;
    this.releaseCopies();
  }
}
