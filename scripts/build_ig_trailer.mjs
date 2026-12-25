import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Vertical 9:16 Instagram / Reels trailer generator for Rain Rally Night Ride.
 * Captures real native 9:16 (720x1280) gameplay plates from ?showcase=1 on the local GPU,
 * composites razor-sharp 1080x1920 @ 30 fps kinetic motorsport motion graphics (HTML/SVG/CSS
 * strictly inside Instagram's universal safe area: top 140px, bottom 340px, right 120px clear),
 * applies the unified motorsport-night grade + restrained halation/grain,
 * and exports a silent (no uncleared music) upload-ready H.264 MP4 (~22s, 1080x1920, 30 fps).
 *
 * Output:
 *   deliverables/instagram-trailer-1080x1920.mp4   (final Instagram Reels upload)
 *   scripts/build_ig_trailer.mjs                   (reproducible source project)
 *
 * Flags:
 *   --skip-plates   Reuse existing /tmp/ig_plates frames (re-render overlays/grade only)
 *   --url <url>     Dev/preview URL (default: http://127.0.0.1:5173/?showcase=1)
 */

const args = process.argv.slice(2);
const SKIP_PLATES = args.includes('--skip-plates');
const urlIdx = args.indexOf('--url');
const BASE_URL = urlIdx >= 0 && args[urlIdx + 1] ? args[urlIdx + 1] : 'http://127.0.0.1:5173/?showcase=1';

const PLATES_DIR = '/tmp/ig_plates';
const OVERLAY_DIR = '/tmp/ig_overlays';
const SEG_DIR = '/tmp/ig_segs';
const OUT_DIR = path.resolve('deliverables');
const OUT_MP4 = path.join(OUT_DIR, 'instagram-trailer-1080x1920.mp4');
const OUT_POSTER = path.join(OUT_DIR, 'instagram-trailer-cover.jpg');
const CHECK_DIR = '/tmp/ig_check';

fs.mkdirSync(OUT_DIR, { recursive: true });
fs.rmSync(OVERLAY_DIR, { recursive: true, force: true });
fs.mkdirSync(OVERLAY_DIR, { recursive: true });
fs.rmSync(SEG_DIR, { recursive: true, force: true });
fs.mkdirSync(SEG_DIR, { recursive: true });
fs.rmSync(CHECK_DIR, { recursive: true, force: true });
fs.mkdirSync(CHECK_DIR, { recursive: true });

// 6 punchy vertical beats (~22.0s total @ 30 fps output; native 20 fps capture conformed smoothly to 30 fps)
// Uneven cut pacing keeps retention high: fast 2.4s hook -> varied 3.4-4.2s beats -> crisp end lockup!
const BEATS = [
  {
    id: '01_hook_corvette_rain',
    car: 'corvette',
    weather: 'rain',
    shot: 'low-front-34',
    outSec: 2.6,
    capFrames: 48,
    sStart: 36,
    sSpan: 44,
    speedMs: (p) => 16 + p * 8,
    braking: false,
    shake: (p) => {
      const env = Math.exp(-p * 3.8);
      return { x: Math.sin(p * 26) * 0.012 * env, y: Math.cos(p * 19) * 0.008 * env, roll: Math.sin(p * 17) * 0.002 * env };
    },
    lensShot: false,
    kicker: '+4°',
    headline: ['NIGHT.', 'RAIN.', 'FLAT OUT.'],
    sub: 'CORVETTE C7 · WET STAGE',
    badge: 'RAIN',
    speedRange: [58, 86],
    gearRange: [2, 3],
    routeProgress: [0.00, 0.14],
    isHook: true,
    isEnd: false,
  },
  {
    id: '02_audi_snow_drone',
    car: 'audi-a3-rally',
    weather: 'snow',
    shot: 'drone',
    outSec: 3.8,
    capFrames: 64,
    sStart: 42,
    sSpan: 55,
    speedMs: () => 21,
    braking: false,
    shake: null,
    lensShot: false,
    kicker: 'GARAGE · 02',
    headline: ['FOUR CARS', 'FOUR WEATHERS'],
    sub: 'AUDI A3 PEGASUS 3 · AWD',
    badge: 'SNOW',
    speedRange: [74, 92],
    gearRange: [3, 3],
    routeProgress: [0.14, 0.36],
    isHook: false,
    isEnd: false,
  },
  {
    id: '03_camaro_clear_flyby',
    car: 'camaro-z28',
    weather: 'clear',
    shot: 'roadside-apex',
    outSec: 3.6,
    capFrames: 60,
    sStart: 56,
    sSpan: 48,
    speedMs: () => 23,
    braking: false,
    shake: (p) => {
      const d = (p - 0.56) / 0.16;
      const env = Math.exp(-d * d);
      return { x: Math.sin(p * 34) * 0.022 * env, y: Math.cos(p * 27) * 0.016 * env, roll: Math.sin(p * 22) * 0.004 * env };
    },
    lensShot: true,
    kicker: 'GARAGE · 03',
    headline: ['CLEAR NIGHT', 'PURE GRIP'],
    sub: '1970 CAMARO Z28 · RWD',
    badge: 'CLEAR',
    speedRange: [82, 108],
    gearRange: [3, 4],
    routeProgress: [0.36, 0.56],
    isHook: false,
    isEnd: false,
  },
  {
    id: '04_hatch_fog_crane',
    car: 'rally-hatch',
    weather: 'foggy',
    shot: 'crane-overhead',
    outSec: 3.6,
    capFrames: 60,
    sStart: 46,
    sSpan: 48,
    speedMs: () => 18,
    braking: false,
    shake: null,
    lensShot: false,
    kicker: 'TWO MODES',
    headline: ['ENDLESS RALLY', '2500 M SPRINT'],
    sub: 'RALLY HATCH · FOGGY FOREST',
    badge: 'FOG',
    speedRange: [64, 79],
    gearRange: [2, 3],
    routeProgress: [0.56, 0.74],
    isHook: false,
    isEnd: false,
  },
  {
    id: '05_corvette_brake_pass',
    car: 'corvette',
    weather: 'rain',
    shot: 'long-lens-brake',
    outSec: 4.0,
    capFrames: 66,
    sStart: 40,
    sSpan: 42,
    speedMs: (p) => 26 - p * 14,
    braking: true,
    shake: (p) => {
      const d = (p - 0.50) / 0.15;
      const env = Math.exp(-d * d);
      return { x: Math.sin(p * 30) * 0.018 * env, y: Math.cos(p * 24) * 0.012 * env, roll: Math.sin(p * 19) * 0.003 * env };
    },
    lensShot: true,
    kicker: 'HARD BRAKING',
    headline: ['WET TARMAC', 'DYNAMIC LIGHT'],
    sub: 'CORVETTE C7 · NIGHT RAIN',
    badge: 'BRAKE',
    speedRange: [112, 48],
    gearRange: [4, 2],
    routeProgress: [0.74, 0.90],
    isHook: false,
    isEnd: false,
  },
  {
    id: '06_endcard_rear',
    car: 'corvette',
    weather: 'rain',
    shot: 'low-rear-34',
    outSec: 4.4,
    capFrames: 68,
    sStart: 50,
    sSpan: 44,
    speedMs: (p) => 16 + p * 6,
    braking: false,
    shake: null,
    lensShot: false,
    kicker: '+4°',
    headline: ['RAIN RALLY', 'NIGHT RIDE'],
    sub: 'PLAY IN BROWSER · DESKTOP & MOBILE',
    badge: '',
    speedRange: [60, 88],
    gearRange: [2, 3],
    routeProgress: [0.90, 1.00],
    isHook: false,
    isEnd: true,
  },
];

const OUT_FPS = 30;
const XFADE_SEC = 0.24;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function connectCdp(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let seq = 1;
    const pending = new Map();
    ws.addEventListener('open', () => resolve({
      send(method, params = {}) {
        const id = seq++;
        return new Promise((res, rej) => {
          pending.set(id, { res, rej });
          ws.send(JSON.stringify({ id, method, params }));
        });
      },
      close() { ws.close(); },
    }));
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message));
        else res(m.result);
      }
    });
    ws.addEventListener('error', reject);
  });
}

async function launchChromium(port, userDir, winSize, extra = []) {
  const chr = spawn('chromium', [
    '--headless=new',
    '--ignore-gpu-blocklist',
    `--window-size=${winSize}`,
    `--remote-debugging-port=${port}`,
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userDir}`,
    ...extra,
    'about:blank',
  ], { stdio: 'ignore' });
  let page = null;
  for (let i = 0; i < 40; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      page = list.find((t) => t.type === 'page');
      if (page) break;
    } catch {}
    await sleep(250);
  }
  if (!page) { chr.kill('SIGTERM'); throw new Error('Chromium DevTools timed out'); }
  const cdp = await connectCdp(page.webSocketDebuggerUrl);
  return { chr, cdp };
}

async function capturePlates() {
  fs.rmSync(PLATES_DIR, { recursive: true, force: true });
  fs.mkdirSync(PLATES_DIR, { recursive: true });
  const { chr, cdp } = await launchChromium(9245, '/tmp/chr-ig-plates', '720,1280', [
    '--enable-webgl', '--enable-gpu-rasterization', '--use-gl=angle', '--use-angle=gl-egl',
  ]);
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 720, height: 1280, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: BASE_URL });

    let ready = false;
    for (let i = 0; i < 60; i++) {
      const r = await cdp.send('Runtime.evaluate', {
        expression: 'Boolean(window.__plus4 && window.__plus4.showcaseSet && document.querySelector(".main-menu")?.style.display === "flex")',
        returnByValue: true,
      });
      if (r.result?.value === true) { ready = true; break; }
      await sleep(400);
    }
    if (!ready) throw new Error('Timed out waiting for __plus4.showcaseSet');

    const gpu = await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        const m = document.querySelector(".main-menu"); if (m) m.style.visibility = "hidden";
        const l = document.querySelector(".loading-screen"); if (l) l.style.display = "none";
        const c = document.getElementById("game-canvas");
        const gl = c.getContext("webgl2") || c.getContext("webgl");
        const dbg = gl && gl.getExtension("WEBGL_debug_renderer_info");
        return { renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "unknown", cw: c.width, ch: c.height };
      })()`,
      returnByValue: true,
    });
    console.log('IG 9:16 Capture GPU:', JSON.stringify(gpu.result?.value));

    const t0 = Date.now();
    for (const b of BEATS) {
      const dir = path.join(PLATES_DIR, b.id);
      fs.mkdirSync(dir, { recursive: true });
      console.log(`Rendering plate ${b.id} (${b.car} / ${b.weather} / ${b.shot}, ${b.capFrames} frames)...`);
      await cdp.send('Runtime.evaluate', {
        expression: `window.__plus4.showcaseSet(${JSON.stringify(b.car)}, ${JSON.stringify(b.weather)}, ${JSON.stringify(b.shot)}, 0.0, ${b.speedMs(0).toFixed(2)}, null, ${b.braking}, ${b.sStart}, ${b.sSpan})`,
        awaitPromise: true,
      });
      for (let i = 0; i < b.capFrames; i++) {
        const p = i / Math.max(1, b.capFrames - 1);
        const spd = b.speedMs(p);
        const shk = b.shake ? b.shake(p) : null;
        const r = await cdp.send('Runtime.evaluate', {
          expression: `(async () => {
            await window.__plus4.showcaseSet(
              ${JSON.stringify(b.car)},
              ${JSON.stringify(b.weather)},
              ${JSON.stringify(b.shot)},
              ${p.toFixed(5)},
              ${spd.toFixed(3)},
              ${shk ? JSON.stringify(shk) : 'null'},
              ${b.braking},
              ${b.sStart},
              ${b.sSpan}
            );
            return document.getElementById("game-canvas").toDataURL("image/jpeg", 0.93);
          })()`,
          awaitPromise: true,
          returnByValue: true,
        });
        fs.writeFileSync(path.join(dir, `p_${String(i).padStart(4, '0')}.jpg`), Buffer.from(r.result.value.split(',')[1], 'base64'));
      }
      console.log(`  elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
  } finally {
    cdp.close();
    chr.kill('SIGTERM');
  }
}

// Render crisp transparent 1080x1920 @ 30 fps kinetic motorsport motion-graphic overlays via HTML/SVG Canvas
// Safe zone enforced: x ∈ [86, 946], y ∈ [155, 1560] (keeps IG top 140px, bottom 340px, right 120px clear!)
async function renderOverlays() {
  const { chr, cdp } = await launchChromium(9246, '/tmp/chr-ig-ovl', '1080,1920', []);
  try {
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1080, height: 1920, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: 'about:blank' });
    await cdp.send('Runtime.evaluate', {
      expression: `(() => {
        document.body.style.margin = '0';
        document.body.style.background = 'transparent';
        const c = document.createElement('canvas');
        c.id = 'ovl'; c.width = 1080; c.height = 1920;
        document.body.appendChild(c);
      })()`,
    });

    for (const b of BEATS) {
      const dir = path.join(OVERLAY_DIR, b.id);
      fs.mkdirSync(dir, { recursive: true });
      const n = Math.round(b.outSec * OUT_FPS);
      console.log(`Rendering overlay ${b.id} (${n} frames @ 1080x1920)...`);

      for (let i = 0; i < n; i++) {
        const t = i / OUT_FPS;
        const p = i / Math.max(1, n - 1);
        const r = await cdp.send('Runtime.evaluate', {
          returnByValue: true,
          expression: `(() => {
            const c = document.getElementById('ovl');
            const ctx = c.getContext('2d');
            const W = 1080, H = 1920;
            ctx.clearRect(0, 0, W, H);

            const b = ${JSON.stringify({
              kicker: b.kicker,
              headline: b.headline,
              sub: b.sub,
              badge: b.badge,
              speedRange: b.speedRange,
              gearRange: b.gearRange,
              routeProgress: b.routeProgress,
              isHook: b.isHook,
              isEnd: b.isEnd,
              outSec: b.outSec,
            })};
            const t = ${t.toFixed(4)};
            const p = ${p.toFixed(4)};

            const easeOut = (x) => 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3);
            const clamp01 = (x) => Math.max(0, Math.min(1, x));

            // Hook starts immediately visible on frame 0 (no fade from black!)
            const enter = b.isHook ? 1.0 : easeOut(t / 0.36);
            const exit = b.isEnd ? 1.0 : easeOut((b.outSec - t) / 0.28);
            const alpha = Math.min(enter, exit);

            // Subtle dark editorial scrim bands strictly behind text so car center stays clean!
            const topGrad = ctx.createLinearGradient(0, 0, 0, 660);
            topGrad.addColorStop(0, 'rgba(8,10,14,' + (b.isEnd ? '0.68' : '0.62') + ')');
            topGrad.addColorStop(0.55, 'rgba(8,10,14,0.28)');
            topGrad.addColorStop(1, 'rgba(8,10,14,0)');
            ctx.fillStyle = topGrad;
            ctx.fillRect(0, 0, W, 660);

            const botGrad = ctx.createLinearGradient(0, 1280, 0, H);
            botGrad.addColorStop(0, 'rgba(8,10,14,0)');
            botGrad.addColorStop(0.45, 'rgba(8,10,14,0.52)');
            botGrad.addColorStop(1, 'rgba(8,10,14,0.82)');
            ctx.fillStyle = botGrad;
            ctx.fillRect(0, 1280, W, H - 1280);

            // Safe-zone coordinates (top >= 155, left >= 88, right <= 952, bottom <= 1565)
            const L = 88;
            const R = 950;

            if (b.isEnd) {
              // Centered editorial end card inside IG safe box
              ctx.save();
              ctx.globalAlpha = easeOut(t / 0.45);
              const cy = 790;
              ctx.textAlign = 'center';
              ctx.fillStyle = '#d87a38';
              ctx.font = '700 32px ui-monospace, JetBrains Mono, monospace';
              ctx.fillText('+4°', W * 0.48, cy - 110);

              ctx.fillStyle = '#f2f0ec';
              ctx.font = '700 102px Inter, -apple-system, sans-serif';
              ctx.fillText(b.headline[0], W * 0.48, cy + 8);
              ctx.fillText(b.headline[1], W * 0.48, cy + 106);

              // Animated amber rule expanding from center
              const rw = 160 * easeOut((t - 0.12) / 0.45);
              ctx.fillStyle = '#d87a38';
              ctx.fillRect(W * 0.48 - rw * 0.5, cy + 148, rw, 5);

              ctx.fillStyle = 'rgba(242,240,236,0.86)';
              ctx.font = '600 24px ui-monospace, JetBrains Mono, monospace';
              ctx.fillText(b.sub, W * 0.48, cy + 206);
              ctx.restore();
            } else {
              // Top-left kinetic motorsport lockup inside safe zone
              ctx.save();
              ctx.globalAlpha = alpha;
              const yOff = (1 - enter) * 28;

              ctx.fillStyle = '#d87a38';
              ctx.font = '700 24px ui-monospace, JetBrains Mono, monospace';
              ctx.fillText(b.kicker, L, 212 + yOff * 0.5);

              // Corner badge pill (single amber hairline)
              if (b.badge) {
                ctx.font = '700 20px ui-monospace, JetBrains Mono, monospace';
                const bw = ctx.measureText(b.badge).width + 32;
                ctx.strokeStyle = 'rgba(216,122,56,0.85)';
                ctx.lineWidth = 2;
                ctx.fillStyle = 'rgba(12,14,17,0.72)';
                ctx.fillRect(R - bw, 182, bw, 40);
                ctx.strokeRect(R - bw, 182, bw, 40);
                ctx.fillStyle = '#f2f0ec';
                ctx.fillText(b.badge, R - bw + 16, 209);
              }

              // Staggered kinetic headline lines
              ctx.fillStyle = '#f2f0ec';
              const lineSize = b.isHook ? 96 : 82;
              ctx.font = '700 ' + lineSize + 'px Inter, -apple-system, sans-serif';
              b.headline.forEach((ln, idx) => {
                const le = b.isHook ? 1.0 : easeOut((t - idx * 0.08) / 0.34);
                ctx.save();
                ctx.globalAlpha = Math.min(le, exit);
                ctx.fillText(ln, L, 298 + idx * (lineSize * 1.04) + (1 - le) * 34);
                ctx.restore();
              });

              // Amber rule wipes horizontally across
              const lineY = 298 + b.headline.length * (lineSize * 1.04) - (lineSize * 0.62);
              const ruleW = 128 * (b.isHook ? 1.0 : easeOut((t - 0.14) / 0.35));
              ctx.fillStyle = '#d87a38';
              ctx.fillRect(L, lineY, ruleW, 5);

              // Sub caption
              ctx.fillStyle = 'rgba(242,240,236,0.82)';
              ctx.font = '500 22px ui-monospace, JetBrains Mono, monospace';
              ctx.fillText(b.sub, L, lineY + 46);
              ctx.restore();
            }

            // Bottom safe-zone motorsport route-line & speed/gear telemetry bar (y = 1445..1545)
            const rp = b.routeProgress[0] + (b.routeProgress[1] - b.routeProgress[0]) * p;
            const spd = Math.round(b.speedRange[0] + (b.speedRange[1] - b.speedRange[0]) * p);
            const gear = p < 0.5 ? b.gearRange[0] : b.gearRange[1];

            // Curved rally stage route accent line
            const pts = [
              [L, 1466], [L + 110, 1448], [L + 210, 1474], [L + 315, 1442],
              [L + 430, 1460], [L + 545, 1445], [L + 650, 1466], [R - 140, 1450]
            ];
            const pathLen = pts.length - 1;
            ctx.strokeStyle = 'rgba(242,240,236,0.22)';
            ctx.lineWidth = 3;
            ctx.beginPath();
            pts.forEach(([x, y], idx) => idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y));
            ctx.stroke();

            // Active amber progress segment along route
            const segF = rp * pathLen;
            const segI = Math.min(pathLen - 1, Math.floor(segF));
            const frac = segF - segI;
            ctx.strokeStyle = '#d87a38';
            ctx.lineWidth = 4;
            ctx.beginPath();
            ctx.moveTo(pts[0][0], pts[0][1]);
            for (let k = 1; k <= segI; k++) ctx.lineTo(pts[k][0], pts[k][1]);
            const mx = pts[segI][0] + (pts[segI + 1][0] - pts[segI][0]) * frac;
            const my = pts[segI][1] + (pts[segI + 1][1] - pts[segI][1]) * frac;
            ctx.lineTo(mx, my);
            ctx.stroke();
            ctx.fillStyle = '#f2f0ec';
            ctx.beginPath();
            ctx.arc(mx, my, 6, 0, Math.PI * 2);
            ctx.fill();

            // Live speed & gear readout
            ctx.textAlign = 'right';
            ctx.fillStyle = '#f2f0ec';
            ctx.font = '600 50px ui-monospace, JetBrains Mono, monospace';
            ctx.fillText(String(spd), R, 1478);
            ctx.font = '500 18px ui-monospace, JetBrains Mono, monospace';
            ctx.fillStyle = 'rgba(242,240,236,0.68)';
            ctx.fillText('KM/H · G' + gear, R, 1506);

            // Subtle hairline footer label inside safe zone
            ctx.textAlign = 'left';
            ctx.font = '500 18px ui-monospace, JetBrains Mono, monospace';
            ctx.fillStyle = 'rgba(242,240,236,0.58)';
            ctx.fillText('RAIN RALLY NIGHT RIDE', L, 1528);

            // Ultra-light top progress hairline
            ctx.fillStyle = 'rgba(242,240,236,0.16)';
            ctx.fillRect(L, 155, R - L, 2);
            ctx.fillStyle = '#d87a38';
            ctx.fillRect(L, 155, (R - L) * clamp01(rp), 2);

            return c.toDataURL('image/png');
          })()`,
        });
        fs.writeFileSync(path.join(dir, `o_${String(i).padStart(4, '0')}.png`), Buffer.from(r.result.value.split(',')[1], 'base64'));
      }
    }
  } finally {
    cdp.close();
    chr.kill('SIGTERM');
  }
}

function runFf(ffArgs) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-y', ...ffArgs], { stdio: 'inherit' });
}

function composeFinalMp4() {
  const segClips = [];
  for (const b of BEATS) {
    const capFps = (b.capFrames / b.outSec).toFixed(4);
    const plateIn = path.join(PLATES_DIR, b.id, 'p_%04d.jpg');
    const ovlIn = path.join(OVERLAY_DIR, b.id, 'o_%04d.png');
    const outSeg = path.join(SEG_DIR, `${b.id}.mp4`);

    // Grade ONLY the real game plate (never tints or smears typography!), then composite razor-sharp 1080x1920 overlay!
    const plateChain = [
      `scale=1080:1920:flags=lanczos`,
      `fps=${OUT_FPS}`,
      b.lensShot ? 'format=gbrp,lenscorrection=cx=0.5:cy=0.5:k1=-0.015:k2=-0.003,rgbashift=rh=1:bh=-1:edge=smear,format=rgb24' : 'format=rgb24',
      "curves=master='0/0.032 0.14/0.148 0.50/0.518 0.85/0.86 1/0.95'",
      'colorbalance=rs=-0.012:gs=0.00:bs=0.020:rm=0.00:gm=0.00:bm=0.00:rh=0.014:gh=0.008:bh=-0.006',
      'format=yuv420p',
      'eq=contrast=1.04:brightness=0.006:saturation=1.05',
      'tmix=frames=2:weights=0.84 0.16',
    ].join(',');

    const fc = [
      `[0:v]${plateChain},split=2[pbase][phi]`,
      `[phi]lutyuv=y='if(gt(val,222),(val-222)*5.0,0)':u=128:v=128,gblur=sigma=12:steps=2[halo]`,
      `[pbase][halo]blend=c0_mode=screen:c0_opacity=0.14:c1_expr=A:c2_expr=A,noise=c0s=2.2:c0f=t+u:c1s=0:c2s=0,format=yuva420p[graded]`,
      `[1:v]fps=${OUT_FPS},format=rgba[ovl]`,
      `[graded][ovl]overlay=0:0:shortest=1,format=yuv420p[out]`,
    ].join(';');

    runFf([
      '-framerate', capFps, '-i', plateIn,
      '-framerate', String(OUT_FPS), '-i', ovlIn,
      '-filter_complex', fc,
      '-map', '[out]',
      '-t', b.outSec.toFixed(3),
      '-c:v', 'libx264', '-crf', '16', '-preset', 'fast',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      outSeg,
    ]);
    segClips.push({ path: outSeg, dur: b.outSec });
  }

  // Stitch beats with crisp, gentle 0.24s dissolves (no flashy wipes or black flash on frame 0!)
  const inputs = [];
  for (const s of segClips) inputs.push('-i', s.path);
  const fc = [];
  let cur = '[0:v]';
  let off = segClips[0].dur - XFADE_SEC;
  for (let i = 1; i < segClips.length; i++) {
    const nxt = `[s${i}]`;
    fc.push(`${cur}[${i}:v]xfade=transition=fade:duration=${XFADE_SEC.toFixed(2)}:offset=${off.toFixed(3)}${nxt}`);
    cur = nxt;
    off += segClips[i].dur - XFADE_SEC;
  }
  const totalDur = segClips.reduce((sum, x) => sum + x.dur, 0) - XFADE_SEC * (segClips.length - 1);
  fc.push(`${cur}fade=t=out:st=${(totalDur - 0.35).toFixed(3)}:d=0.35,format=yuv420p[final]`);

  runFf([
    ...inputs,
    '-filter_complex', fc.join(';'),
    '-map', '[final]',
    '-r', String(OUT_FPS),
    '-c:v', 'libx264', '-profile:v', 'high', '-level', '4.0',
    '-b:v', '8M', '-maxrate', '10M', '-bufsize', '16M', '-preset', 'medium',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-movflags', '+faststart',
    OUT_MP4,
  ]);

  // Export crisp cover image & QC verification stills
  runFf(['-ss', '0.2', '-i', OUT_MP4, '-frames:v', '1', '-update', '1', '-q:v', '2', OUT_POSTER]);
  for (const [name, ts] of [
    ['01_hook', '0.3'],
    ['02_audi_snow', '4.2'],
    ['03_camaro_clear', '7.6'],
    ['04_hatch_fog', '11.2'],
    ['05_brake', '14.8'],
    ['06_endcard', '19.6'],
  ]) {
    runFf(['-ss', ts, '-i', OUT_MP4, '-frames:v', '1', '-update', '1', '-q:v', '2', path.join(CHECK_DIR, `${name}.jpg`)]);
  }
  console.log('Instagram 9:16 trailer exported to:', OUT_MP4);
}

if (!SKIP_PLATES) {
  await capturePlates();
}
await renderOverlays();
composeFinalMp4();
