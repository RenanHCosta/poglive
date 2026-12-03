import { app, BrowserWindow } from 'electron';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

/**
 * Development-only two-instance test driven by scripts/e2e.mjs. Each role
 * runs in its own Electron process and profile and drives the real UI with
 * Chromium's fake microphone, exercising room, chat, voice and screen share
 * over real WebRTC on loopback. Never active in packaged builds.
 */
export type E2ERole = 'host' | 'guest';

/**
 * What the host shares, from scripts/e2e.mjs --capture. 'synthetic' (default)
 * is a canvas pushed at the exact frame rate and checks poglive's pipeline;
 * 'window' and 'screen' capture an animated stand-in game window on the real
 * display through Windows capture, with Chromium's fake devices turned off.
 */
const E2E_CAPTURE = ((): 'synthetic' | 'window' | 'screen' => {
  const value = process.argv
    .find((arg) => arg.startsWith('--e2e-capture='))
    ?.slice(14);
  return value === 'window' || value === 'screen' ? value : 'synthetic';
})();
const GAME_TITLE = 'Poglive E2E Game';

/** Frame rate of the shared stream, from scripts/e2e.mjs --fps. */
const E2E_FRAME_RATE =
  process.argv.find((arg) => arg.startsWith('--e2e-fps=')) === '--e2e-fps=30'
    ? 30
    : 60;

export function e2eOptions(): { role: E2ERole; directory: string } | null {
  if (app.isPackaged) return null;
  const role = process.argv.find((arg) => arg.startsWith('--e2e='))?.slice(6);
  const directory = process.argv
    .find((arg) => arg.startsWith('--e2e-dir='))
    ?.slice(10);
  if ((role !== 'host' && role !== 'guest') || !directory) return null;
  return { role, directory: resolve(directory) };
}

export function prepareE2E(options: {
  role: E2ERole;
  directory: string;
}): void {
  app.setPath('userData', resolve(options.directory, options.role));
  // Clips land in the test directory, never in the user's Videos folder.
  app.setPath('videos', resolve(options.directory, options.role, 'videos'));
  // Synthetic beeping microphone; no device prompt.
  // Fake devices replace screen capture, and the fake UI grants the whole
  // screen without asking poglive's picker. Real capture runs without both,
  // with a synthetic microphone and camera in the page instead.
  if (E2E_CAPTURE === 'synthetic') {
    app.commandLine.appendSwitch('use-fake-device-for-media-stream');
    app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
  }
}

async function until<T>(
  window: BrowserWindow,
  label: string,
  expression: string,
  timeout = 45000,
): Promise<T> {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value: unknown = await window.webContents.executeJavaScript(
      expression,
      true,
    );
    if (value) return value as T;
    if (Date.now() > deadline) throw new Error(`Timed out: ${label}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}

function click(selector: string, text?: string): string {
  return `(() => {
    const items = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const target = ${text === undefined ? 'items[0]' : `items.find((item) => item.textContent.includes(${JSON.stringify(text)}))`};
    if (!target || target.disabled) return false;
    target.click();
    return true;
  })()`;
}

async function expectAudible(
  window: BrowserWindow,
  audible: boolean,
): Promise<void> {
  const deadline = Date.now() + 5000;
  let matchingSince = Date.now();
  for (;;) {
    const now = Date.now();
    if (window.webContents.isCurrentlyAudible() !== audible)
      matchingSince = now;
    else if (now - matchingSince >= 700) return;
    if (now > deadline)
      throw new Error(
        `Expected stream playback to be ${audible ? 'audible' : 'silent'}`,
      );
    await new Promise((done) => setTimeout(done, 100));
  }
}

export async function runE2E(
  window: BrowserWindow,
  options: { role: E2ERole; directory: string },
): Promise<void> {
  const { role, directory } = options;
  const steps: string[] = [];
  const step = (name: string) => {
    steps.push(name);
    console.info(`[E2E:${role}] ${name}`);
  };
  const result = resolve(directory, `${role}.result.json`);
  let game: BrowserWindow | null = null;
  // Hidden windows stop painting, so captures would show stale frames. Keep
  // the window visible but off-screen and unfocused.
  window.setPosition(-4000 - (role === 'host' ? 0 : 1400), 0);
  window.showInactive();
  window.webContents.on('console-message', (event) => {
    console.info(`[E2E:${role}:renderer] ${event.message}`);
  });
  try {
    await mkdir(directory, { recursive: true });
    const name = role === 'host' ? 'Anfitriã E2E' : 'Convidado E2E';
    await until(window, 'bridge', 'typeof window.pogLive === "object"');
    await window.webContents.executeJavaScript(
      `window.pogLive.command({ type: 'SAVE_IDENTITY', displayName: ${JSON.stringify(name)} })`,
    );
    step('identity');
    // Expose the app's peer connections so the stream's WebRTC stats can be
    // checked; installed before any room exists.
    await window.webContents.executeJavaScript(
      `(() => { window.__e2ePeers = []; const Native = RTCPeerConnection; window.RTCPeerConnection = class extends Native { constructor(...args) { super(...args); window.__e2ePeers.push(this); } }; })()`,
    );
    if (E2E_CAPTURE !== 'synthetic')
      // Stand-ins for Chromium's fake devices: a microphone that beeps once
      // per second and a 24 FPS camera.
      await window.webContents.executeJavaScript(`
        (() => {
          const devices = navigator.mediaDevices;
          devices.getUserMedia = async (constraints) => {
            const stream = new MediaStream();
            if (constraints.audio) {
              const context = new AudioContext();
              const tone = context.createOscillator();
              const gain = context.createGain();
              const output = context.createMediaStreamDestination();
              gain.gain.value = 0;
              tone.connect(gain).connect(output);
              tone.start();
              for (let second = 0; second < 600; second++) {
                gain.gain.setValueAtTime(0.3, context.currentTime + second);
                gain.gain.setValueAtTime(0, context.currentTime + second + 0.3);
              }
              await context.resume();
              stream.addTrack(output.stream.getAudioTracks()[0]);
            }
            if (constraints.video) {
              const canvas = document.createElement('canvas');
              canvas.width = 640;
              canvas.height = 480;
              const paint = canvas.getContext('2d');
              let tick = 0;
              setInterval(() => {
                paint.fillStyle = 'hsl(' + ((tick++ * 11) % 360) + ', 60%, 40%)';
                paint.fillRect(0, 0, 640, 480);
              }, 42);
              stream.addTrack(canvas.captureStream(24).getVideoTracks()[0]);
            }
            return stream;
          };
        })()
      `);
    if (role === 'host') {
      await window.webContents.executeJavaScript(
        `window.pogLive.command({ type: 'CREATE_ROOM', name: 'Sala E2E', address: '127.0.0.1' })`,
      );
      const invite = await until<string>(
        window,
        'invite',
        `window.pogLive.getState().then((state) => state.room.status === 'HOSTING' ? state.room.invite : '')`,
      );
      step('room created');
      await until(
        window,
        'host joins voice',
        click('.stage-controls .button.success', 'Entrar na voz'),
      );
      await until(
        window,
        'enable camera',
        click('[aria-label="Ativar câmera"]'),
      );
      await until(
        window,
        'local camera',
        `document.querySelector('.camera-video.self')?.videoWidth > 0`,
      );
      await writeFile(resolve(directory, 'invite.txt'), invite);
    } else {
      const invite = await (async () => {
        const deadline = Date.now() + 30000;
        for (;;) {
          try {
            return (
              await readFile(resolve(directory, 'invite.txt'), 'utf8')
            ).trim();
          } catch {
            if (Date.now() > deadline) throw new Error('Invite not written');
            await new Promise((done) => setTimeout(done, 200));
          }
        }
      })();
      const joined: unknown = await window.webContents.executeJavaScript(
        `window.pogLive.command({ type: 'JOIN_ROOM', invite: ${JSON.stringify(invite)} })`,
      );
      if ((joined as { status?: string }).status !== 'OK')
        throw new Error(`Join failed: ${JSON.stringify(joined)}`);
      step('joined room');
      await until(
        window,
        'guest joins voice',
        click('.stage-controls .button.success', 'Entrar na voz'),
      );
    }
    await until(
      window,
      'voice connected',
      `!!document.querySelector('[aria-label="Sair da voz"]')`,
    );
    step('voice connected');
    const other = role === 'host' ? 'Convidado E2E' : 'Anfitriã E2E';
    await until(
      window,
      'peer in voice',
      `[...document.querySelectorAll('.voice-tile .tile-name')].some((item) => item.textContent.includes(${JSON.stringify(other)}))`,
    );
    step('peer visible in voice');
    // The fake microphone beeps once per second: the remote tile must light up.
    await until(
      window,
      'remote speaking',
      `[...document.querySelectorAll('.voice-tile.speaking .tile-name')].some((item) => item.textContent.includes(${JSON.stringify(other)}))`,
    );
    step('remote voice detected');
    // Text chat in both directions.
    await window.webContents.executeJavaScript(
      `window.pogLive.command({ type: 'SEND_CHAT', id: crypto.randomUUID(), text: 'oi de ${role}', replyTo: null, attachment: null })`,
    );
    const otherRole = role === 'host' ? 'guest' : 'host';
    await until(
      window,
      'chat received',
      `(async () => (await window.pogLive.getChatHistory()).messages.some((message) => message.text === 'oi de ${otherRole}'))()`,
    );
    step('chat delivered');
    if (role === 'host') {
      await until(
        window,
        'mute streamer microphone',
        click('.stage-controls [aria-label="Silenciar"]'),
      );
      // Feed a continuous tone through the screen capture without relying on
      // WASAPI or a separate Windows app on the test machine.
      await window.webContents.executeJavaScript(`
        (() => {
          const devices = navigator.mediaDevices;
          const capture = devices.getDisplayMedia.bind(devices);
          devices.getDisplayMedia = async (options) => {
            const stream = await capture(options);
            // Chromium's fake screen ticks on a throttled timer (about 52
            // FPS), so it cannot show whether a 60 FPS share holds 60. A
            // canvas animated every vsync, captured at the requested rate,
            // stands in for a game.
            if (${JSON.stringify(E2E_CAPTURE)} !== 'synthetic') {
              const context = new AudioContext();
              const tone = context.createOscillator();
              const output = context.createMediaStreamDestination();
              const gain = context.createGain();
              gain.gain.value = 0.12;
              tone.connect(gain).connect(output);
              tone.start();
              await context.resume();
              stream.addTrack(output.stream.getAudioTracks()[0]);
              return stream;
            }
            const rate = options?.video?.frameRate?.max ?? 30;
            const canvas = document.createElement('canvas');
            canvas.width = 1920;
            canvas.height = 1080;
            const paint = canvas.getContext('2d');
            const video = canvas.captureStream(0).getVideoTracks()[0];
            // Frames are pushed on a fixed schedule checked every vsync.
            // captureStream(rate) would skip any frame landing a hair under
            // 1/rate after the previous one, and deliver less than the rate.
            const period = 1000 / rate;
            let due = performance.now();
            let tick = 0;
            const draw = (now) => {
              if (now >= due) {
                due = Math.max(due + period, now - period);
                tick++;
                paint.fillStyle = 'hsl(' + ((tick * 7) % 360) + ', 70%, 45%)';
                paint.fillRect(0, 0, 1920, 1080);
                paint.fillStyle = '#fff';
                paint.fillRect((tick * 13) % 1800, 500, 120, 120);
                video.requestFrame();
              }
              requestAnimationFrame(draw);
            };
            requestAnimationFrame(draw);
            for (const track of stream.getVideoTracks()) {
              stream.removeTrack(track);
              track.stop();
            }
            stream.addTrack(video);
            const context = new AudioContext();
            const tone = context.createOscillator();
            const gain = context.createGain();
            const output = context.createMediaStreamDestination();
            gain.gain.value = 0.12;
            tone.connect(gain).connect(output);
            tone.start();
            await context.resume();
            stream.addTrack(output.stream.getAudioTracks()[0]);
            return stream;
          };
        })()
      `);
      if (E2E_CAPTURE !== 'synthetic') {
        // A stand-in game: a 1080p window on the real display repainting
        // every vsync, like a borderless full-screen game.
        const full = true;
        game = new BrowserWindow({
          width: full ? 1920 : 1280,
          height: full ? 1080 : 720,
          x: 0,
          y: 0,
          title: GAME_TITLE,
          show: false,
          // Its own session: the app's CSP would block the inline script.
          webPreferences: {
            backgroundThrottling: false,
            partition: 'e2e-game',
          },
        });
        await game.loadURL(
          'data:text/html,' +
            encodeURIComponent(
              `<title>${GAME_TITLE}</title><body style="margin:0;overflow:hidden"><canvas id="c" width="1920" height="1080"></canvas><script>const p = c.getContext('2d'); let i = 0; (function f() { i++; p.fillStyle = 'hsl(' + (i * 7 % 360) + ', 70%, 45%)'; p.fillRect(0, 0, 1920, 1080); p.fillStyle = '#fff'; p.fillRect(i * 9 % 1160, 300, 120, 120); requestAnimationFrame(f); })();</script>`,
            ),
        );
        game.showInactive();
      }
      await until(
        window,
        'share button',
        click('[aria-label="Transmitir tela"]'),
      );
      await until(
        window,
        'sources',
        click(
          '.segmented button',
          E2E_CAPTURE === 'window' ? 'Aplicativos' : 'Telas',
        ),
      );
      await until(
        window,
        'pick source',
        E2E_CAPTURE === 'window'
          ? click('.source-grid .source', GAME_TITLE)
          : click('.source-grid .source'),
      );
      await until(
        window,
        'start share',
        click('.modal-footer .button.primary', 'Transmitir'),
      );
      await until(
        window,
        'live',
        `!!document.querySelector('.stream-tile.self video')`,
      );
      step('screen share live');
      await until(
        window,
        'viewer',
        `document.querySelector('.stream-tile.self .viewer-total')?.textContent.trim() === '1'`,
      );
      step('guest watching');
      // The streamer sees who is watching, by name, from room presence.
      await until(
        window,
        'viewer named',
        `document.querySelector('.stream-tile.self .viewer-count')?.getAttribute('aria-label') === 'Assistindo: Convidado E2E'`,
      );
      step('viewer named');
      // Chromium captures a whole monitor at about 54 FPS: a 60 FPS screen
      // share must tell the streamer; a window share holds 60 and must not.
      const warned = `[...document.querySelectorAll('.stage-notice')].some((item) => item.textContent.includes('entregando'))`;
      if (E2E_CAPTURE === 'screen' && E2E_FRAME_RATE === 60) {
        await until(window, 'low capture warning', warned, 20000);
        step('low capture warning shown');
      }
      await until(
        window,
        'clip notice',
        `[...document.querySelectorAll('.toast')].some((toast) => toast.textContent.includes('salvou um clipe da sua transmissão'))`,
        60000,
      );
      step('notified of clip');
      // By now the window share has run for well over the warning's window.
      if (
        E2E_CAPTURE === 'window' &&
        (await window.webContents.executeJavaScript(warned, true))
      )
        throw new Error('Window capture reported a low frame rate');
      // The clip was posted in chat: fetch it peer to peer and play it.
      await until(window, 'open chat', click('[aria-label="Mostrar chat"]'));
      await until(
        window,
        'clip in chat',
        click('.clip-card .button.primary', 'Assistir clipe'),
        30000,
      );
      await until(
        window,
        'clip downloaded',
        `(() => { const video = document.querySelector('.clip-card-video'); return !!video && video.readyState >= 1 && video.duration > 1; })()`,
        30000,
      );
      step('shared clip downloaded from chat');
      await until(window, 'close chat', click('[aria-label="Mostrar chat"]'));
      await until(
        window,
        'reaction',
        `!!document.querySelector('.stream-tile.self .reaction-float')`,
        30000,
      );
      step('reaction received');
      await until(
        window,
        'disable camera',
        click('[aria-label="Desativar câmera"]'),
      );
    } else {
      // The streamer's thumbnail shows up before anyone starts watching.
      await until(
        window,
        'thumbnail',
        `!!document.querySelector('.stream-tile.preview .stream-thumbnail')`,
      );
      step('stream thumbnail visible');
      await expectAudible(window, false);
      await until(
        window,
        'mute before watching',
        click('.stage-controls [aria-label="Silenciar"]'),
      );
      await until(window, 'watch', click('.stream-invite .button.primary'));
      await until(
        window,
        'video playing',
        `(() => { const video = document.querySelector('.stream-player video'); return !!video && video.readyState >= 2 && video.videoWidth > 0; })()`,
      );
      step('stream video playing');
      await until(
        window,
        'self listed as viewer',
        `document.querySelector('.stream-player .viewer-count')?.getAttribute('aria-label') === 'Assistindo: você'`,
      );
      step('self listed as viewer');
      await until(
        window,
        'remote camera and stream',
        `(() => {
        const camera = document.querySelector('.camera-video[aria-label="Câmera de Anfitriã E2E"]');
        return camera?.videoWidth > 0 && !!document.querySelector('.stream-player video');
      })()`,
      );
      step('camera and screen playing together');
      await expectAudible(window, true);
      await until(
        window,
        'mute call output while watching',
        click('.stage-controls [aria-label="Desativar áudio da chamada"]'),
      );
      await expectAudible(window, true);
      await until(
        window,
        'restore call output',
        click('.stage-controls [aria-label="Ativar áudio da chamada"]'),
      );
      await until(
        window,
        'unmute while watching',
        click('.stage-controls [aria-label="Ativar microfone"]'),
      );
      await expectAudible(window, true);
      await until(
        window,
        'mute while watching',
        click('.stage-controls [aria-label="Silenciar"]'),
      );
      await expectAudible(window, true);
      await until(
        window,
        'restore microphone',
        click('.stage-controls [aria-label="Ativar microfone"]'),
      );
      step('stream audio independent of microphone and call mute');
      // Screen video goes out as H.264 so senders can use the GPU encoder.
      await until(
        window,
        'h264',
        `!!document.querySelector('.stream-player .stream-quality')?.textContent.includes('H264')`,
        20000,
      );
      step('stream negotiated H.264');
      // The share must play steadily at its chosen rate: at least 95% of it
      // shown, every frame received decoded, and no freezes, while the clip
      // buffer records it.
      const sample = () =>
        window.webContents.executeJavaScript(
          `(async () => {
            const mid = '0';
            let inbound = null;
            for (const pc of window.__e2ePeers)
              (await pc.getStats()).forEach((report) => {
                if (report.type === 'inbound-rtp' && report.kind === 'video' && report.mid === mid && report.framesDecoded > 0) inbound = report;
              });
            const video = document.querySelector('.stream-player video');
            return {
              shown: video?.getVideoPlaybackQuality().totalVideoFrames ?? 0,
              received: inbound?.framesReceived ?? 0,
              decoded: inbound?.framesDecoded ?? 0,
              dropped: inbound?.framesDropped ?? 0,
              freezes: inbound?.freezeCount ?? 0,
            };
          })()`,
          true,
        ) as Promise<
          Record<
            'shown' | 'received' | 'decoded' | 'dropped' | 'freezes',
            number
          >
        >;
      await new Promise((done) => setTimeout(done, 3000));
      const before = await sample();
      const startTime = Date.now();
      await new Promise((done) => setTimeout(done, 6000));
      const after = await sample();
      const seconds = (Date.now() - startTime) / 1000;
      const fps = (after.shown - before.shown) / seconds;
      const received = after.received - before.received;
      const dropped = after.dropped - before.dropped;
      const freezes = after.freezes - before.freezes;
      console.info(
        `[E2E] Stream ${fps.toFixed(1)} FPS shown, ${(received / seconds).toFixed(1)} received, ${dropped} dropped, ${freezes} freezes`,
      );
      // A whole screen captures below 60 by Chromium's design (see the
      // host's warning step); there only the playback itself is judged.
      const floor =
        E2E_CAPTURE === 'screen' ? received / seconds : E2E_FRAME_RATE;
      if (fps < floor * 0.95 || dropped > received * 0.02 || freezes > 0)
        throw new Error(
          `Unsteady stream: ${fps.toFixed(1)} FPS, ${dropped} dropped, ${freezes} freezes`,
        );
      step(`stream steady at ${Math.round(fps)} FPS`);
      // Let a few seconds buffer, then clip what was just watched.
      await until(
        window,
        'clip button',
        `!!document.querySelector('.stream-player .stream-button.clip')`,
      );
      await new Promise((done) => setTimeout(done, 4500));
      await until(
        window,
        'save clip',
        click('.stream-player .stream-button.clip'),
      );
      await until(
        window,
        'clip saved',
        `[...document.querySelectorAll('.toast')].some((toast) => toast.textContent.includes('Clipe salvo'))`,
      );
      const clipsFolder = resolve(directory, role, 'videos', 'Poglive');
      const files = (await readdir(clipsFolder)).filter((file) =>
        file.endsWith('.webm'),
      );
      if (files.length !== 1)
        throw new Error(`Expected one clip, found ${files.length}`);
      const clipBytes = await readFile(resolve(clipsFolder, files[0]!));
      // The clip must decode on its own in a fresh media element.
      const played: unknown = await window.webContents.executeJavaScript(`
        (async () => {
          const bytes = Uint8Array.from(atob(${JSON.stringify(clipBytes.toString('base64'))}), (c) => c.charCodeAt(0));
          const video = document.createElement('video');
          video.muted = true;
          video.src = URL.createObjectURL(new Blob([bytes], { type: 'video/webm' }));
          await new Promise((ok, fail) => { video.onloadeddata = ok; video.onerror = () => fail(new Error('decode')); });
          await video.play();
          // Play the whole clip: two instances share one machine here, so the
          // frame rate is not representative, but every frame must decode.
          await new Promise((done) => { video.onended = done; setTimeout(done, 12000); });
          const quality = video.getVideoPlaybackQuality();
          return video.videoWidth > 0 && video.duration >= 2 && quality.totalVideoFrames > 10 && quality.corruptedVideoFrames === 0;
        })()
      `);
      if (played !== true) throw new Error('Clip does not play');
      step('clip saved and playable');
      await until(window, 'react', click('.reaction-bar button'));
      step('reacted');
      await until(
        window,
        'camera stopped while screen stays live',
        `
        !document.querySelector('.camera-video') && !!document.querySelector('.stream-player video')
      `,
      );
    }
    // Mute must reach the other side through host presence.
    if (role === 'guest') {
      await until(
        window,
        'mute',
        click('.stage-controls [aria-label="Silenciar"]'),
      );
      step('muted');
    } else {
      await until(
        window,
        'remote muted',
        `[...document.querySelectorAll('.voice-tile')].some((tile) => tile.textContent.includes('Convidado E2E') && tile.querySelector('.tile-state'))`,
      );
      step('remote mute visible');
    }
    await new Promise((done) => setTimeout(done, 400));
    const shot = await window.webContents.capturePage();
    await writeFile(resolve(directory, `${role}.png`), shot.toPNG());
    if (role === 'guest') {
      await until(
        window,
        'open separate player',
        click('[aria-label="Abrir em outra janela"]'),
      );
      const player = BrowserWindow.getAllWindows().find(
        (candidate) => candidate !== window,
      );
      if (!player) throw new Error('Separate player window was not created');
      await until(
        player,
        'separate player video',
        `(() => { const video = document.querySelector('video'); return !!video && video.muted && video.videoWidth > 0 && !video.paused; })()`,
      );
      await expectAudible(window, true);
      player.close();
      await until(
        window,
        'video returned to room after native window close',
        `!!document.querySelector('.stage-focus .stream-player:not(.detached)')`,
      );
      step('separate player opened, streamed, and returned to the room');
      // Opening the stream focused it; the participant strip can be hidden.
      await until(window, 'hide strip', click('.strip-toggle', 'Ocultar'));
      await until(
        window,
        'strip hidden',
        `!document.querySelector('.stage-strip') && !!document.querySelector('.stage-focus.strip-hidden .stream-player')`,
      );
      step('participant strip hidden');
      await new Promise((done) => setTimeout(done, 300));
      const focused = await window.webContents.capturePage();
      await writeFile(resolve(directory, 'guest-focus.png'), focused.toPNG());
      // Leaving voice closes streams being watched.
      await until(window, 'leave voice', click('[aria-label="Sair da voz"]'));
      await until(
        window,
        'stream closed',
        `!document.querySelector('.stream-player')`,
      );
      step('left voice, stream closed');
    } else {
      await until(
        window,
        'viewer left',
        `document.querySelector('.stream-tile.self .viewer-total')?.textContent.trim() === '0'`,
      );
      step('viewer count back to 0');
    }
    // Let the other side finish before the room closes.
    await new Promise((done) =>
      setTimeout(done, role === 'host' ? 4000 : 1000),
    );
    game?.destroy();
    await writeFile(result, JSON.stringify({ ok: true, steps }));
  } catch (error: unknown) {
    game?.destroy();
    const shot = await window.webContents.capturePage().catch(() => null);
    if (shot)
      await writeFile(resolve(directory, `${role}-failure.png`), shot.toPNG());
    await writeFile(
      result,
      JSON.stringify({
        ok: false,
        steps,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
  app.quit();
}
