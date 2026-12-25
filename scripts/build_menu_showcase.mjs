import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Reproducible offline pipeline for the Rain Rally Night Ride menu showcase film.
 * Renders real ungraded 1280x720 frames on the local GPU via ?showcase=1,
 * applies motivated low-frequency camera shake strictly inside showcase renders,
 * preserves a clean ungraded source master under archive/showcase-source/,
 * then applies deliberate motorsport-night color grading + restrained finishing effects
 * (highlight-only halation, light motion blur on fast shots, luma-only grain, subtle
 * micro-CA/lens on roadside telephoto passes, soft cross-dissolves + seamless loop).
 *
 * Flags:
 *   --grade-only   Skip WebGL capture and re-grade from existing /tmp/showcase_v2_raw frames
 *   --url <url>    Dev/preview URL (default: http://127.0.0.1:5173/?showcase=1)
 */

const args = process.argv.slice(2);
const GRADE_ONLY = args.includes('--grade-only');
const onlyIdx = args.indexOf('--only-shot');
const ONLY_SHOT = onlyIdx >= 0 && args[onlyIdx + 1] ? args[onlyIdx + 1] : null;
const urlIdx = args.indexOf('--url');
const BASE_URL = urlIdx >= 0 && args[urlIdx + 1] ? args[urlIdx + 1] : 'http://127.0.0.1:5173/?showcase=1';

const RAW_DIR = '/tmp/showcase_v2_raw';
const OUT_VIDEO_DIR = path.resolve('public/video');
const UNGRADED_MASTER_DIR = path.resolve('archive/showcase-source');
const TMP_SEG_DIR = '/tmp/showcase_v2_segs';
fs.mkdirSync(OUT_VIDEO_DIR, { recursive: true });
fs.mkdirSync(UNGRADED_MASTER_DIR, { recursive: true });
fs.rmSync(TMP_SEG_DIR, { recursive: true, force: true });
fs.mkdirSync(TMP_SEG_DIR, { recursive: true });

// 5-shot coherent motorsport short (~11.0s @ 24 fps after 0.35s dissolves)
const SHOTS = [
  {
    id: '01_corvette_rain',
    car: 'corvette',
    weather: 'rain',
    shot: 'low-front-34',
    frames: 68, // 2.83s
    sStart: 36,
    sSpan: 48,
    speedMs: (p) => 17 + p * 5,
    braking: false,
    // Very subtle low-freq engine/road tremor on launch, fades quickly
    shake: (p) => {
      const env = Math.exp(-p * 3.8);
      return {
        x: Math.sin(p * 26) * 0.012 * env,
        y: Math.cos(p * 19) * 0.008 * env,
        roll: Math.sin(p * 17) * 0.0022 * env,
      };
    },
    lensShot: false,
    fastBlur: false,
  },
  {
    id: '02_audi_snow_drone',
    car: 'audi-a3-rally',
    weather: 'snow',
    shot: 'drone',
    frames: 66, // 2.75s
    sStart: 42,
    sSpan: 55,
    speedMs: () => 20,
    braking: false,
    shake: null,
    lensShot: false,
    fastBlur: true,
  },
  {
    id: '03_camaro_clear_flyby',
    car: 'camaro-z28',
    weather: 'clear',
    shot: 'roadside-apex',
    frames: 60, // 2.50s
    sStart: 56,
    sSpan: 48,
    speedMs: () => 22,
    braking: false,
    // Motivated fly-by buffet peaking cleanly as Camaro passes closest to tripod (p ≈ 0.56)
    shake: (p) => {
      const d = (p - 0.56) / 0.16;
      const env = Math.exp(-d * d);
      return {
        x: Math.sin(p * 34) * 0.022 * env,
        y: Math.cos(p * 27) * 0.016 * env,
        roll: Math.sin(p * 22) * 0.0045 * env,
      };
    },
    lensShot: true,
    fastBlur: true,
  },
  {
    id: '04_hatch_fog_crane',
    car: 'rally-hatch',
    weather: 'foggy',
    shot: 'crane-overhead',
    frames: 60, // 2.50s
    sStart: 46,
    sSpan: 48,
    speedMs: () => 17,
    braking: false,
    shake: null,
    lensShot: false,
    fastBlur: false,
  },
  {
    id: '05_corvette_rain_brake',
    car: 'corvette',
    weather: 'rain',
    shot: 'long-lens-brake',
    frames: 62, // 2.58s
    sStart: 40,
    sSpan: 42,
    // Decelerate firmly into the telephoto corner pass with brake lights & nose dive
    speedMs: (p) => 25 - p * 12,
    braking: true,
    // Brief damped shake right at close hard-braking pass
    shake: (p) => {
      const d = (p - 0.50) / 0.15;
      const env = Math.exp(-d * d);
      return {
        x: Math.sin(p * 30) * 0.018 * env,
        y: Math.cos(p * 24) * 0.012 * env,
        roll: Math.sin(p * 19) * 0.0032 * env,
      };
    },
    lensShot: true,
    fastBlur: true,
  },
];

const FPS = 24;
const XFADE_SEC = 0.35;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function captureUngradedFrames() {
  if (!ONLY_SHOT) fs.rmSync(RAW_DIR, { recursive: true, force: true });
  fs.mkdirSync(RAW_DIR, { recursive: true });

  const PORT = 9241;
  const chrome = spawn('chromium', [
    '--headless=new',
    '--ignore-gpu-blocklist',
    '--enable-webgl',
    '--enable-gpu-rasterization',
    '--use-gl=angle',
    '--use-angle=gl-egl',
    '--window-size=1280,720',
    `--remote-debugging-port=${PORT}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--user-data-dir=/tmp/chr-showcase-v2',
    'about:blank',
  ], { stdio: 'ignore' });

  try {
    let page = null;
    for (let i = 0; i < 40; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
        page = list.find((t) => t.type === 'page');
        if (page) break;
      } catch {}
      await sleep(250);
    }
    if (!page) throw new Error('Chromium DevTools endpoint timed out');

    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res);
      ws.addEventListener('error', rej);
    });
    let seq = 1;
    const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && pending.has(m.id)) {
        const { res, rej } = pending.get(m.id);
        pending.delete(m.id);
        if (m.error) rej(new Error(m.error.message));
        else res(m.result);
      }
    });
    const send = (method, params = {}) => new Promise((res, rej) => {
      const id = seq++;
      pending.set(id, { res, rej });
      ws.send(JSON.stringify({ id, method, params }));
    });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
    await send('Page.navigate', { url: BASE_URL });

    let ready = false;
    for (let i = 0; i < 60; i++) {
      const r = await send('Runtime.evaluate', {
        expression: 'Boolean(window.__plus4 && window.__plus4.showcaseSet && document.querySelector(".main-menu")?.style.display === "flex")',
        returnByValue: true,
      });
      if (r.result?.value === true) { ready = true; break; }
      await sleep(400);
    }
    if (!ready) throw new Error('Timed out waiting for __plus4.showcaseSet');

    const info = await send('Runtime.evaluate', {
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
    console.log('Capture GPU:', JSON.stringify(info.result?.value));

    const t0 = Date.now();
    for (const s of SHOTS) {
      if (ONLY_SHOT && s.id !== ONLY_SHOT) continue;
      const segDir = path.join(RAW_DIR, s.id);
      fs.rmSync(segDir, { recursive: true, force: true });
      fs.mkdirSync(segDir, { recursive: true });
      console.log(`Rendering ${s.id} (${s.car} / ${s.weather} / ${s.shot}, ${s.frames} frames)...`);
      // Warm up model + shader compile
      await send('Runtime.evaluate', {
        expression: `window.__plus4.showcaseSet(${JSON.stringify(s.car)}, ${JSON.stringify(s.weather)}, ${JSON.stringify(s.shot)}, 0.0, ${s.speedMs(0).toFixed(2)}, null, ${s.braking}, ${s.sStart}, ${s.sSpan})`,
        awaitPromise: true,
      });
      for (let i = 0; i < s.frames; i++) {
        const p = i / Math.max(1, s.frames - 1);
        const spd = s.speedMs(p);
        const shk = s.shake ? s.shake(p) : null;
        const r = await send('Runtime.evaluate', {
          expression: `(async () => {
            await window.__plus4.showcaseSet(
              ${JSON.stringify(s.car)},
              ${JSON.stringify(s.weather)},
              ${JSON.stringify(s.shot)},
              ${p.toFixed(5)},
              ${spd.toFixed(3)},
              ${shk ? JSON.stringify(shk) : 'null'},
              ${s.braking},
              ${s.sStart},
              ${s.sSpan}
            );
            return document.getElementById("game-canvas").toDataURL("image/png");
          })()`,
          awaitPromise: true,
          returnByValue: true,
        });
        fs.writeFileSync(path.join(segDir, `f_${String(i).padStart(4, '0')}.png`), Buffer.from(r.result.value.split(',')[1], 'base64'));
      }
      console.log(`  done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    }
    ws.close();
  } finally {
    chrome.kill('SIGTERM');
  }
}

function runFfmpeg(ffArgs) {
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-y', ...ffArgs], { stdio: 'inherit' });
}

function buildUngradedAndGraded() {
  // 1) Render clean ungraded segment clips & concat with matching dissolves for revision archive
  const ungradedSegs = [];
  const gradedSegs = [];

  for (const s of SHOTS) {
    const segIn = path.join(RAW_DIR, s.id, 'f_%04d.png');
    const uOut = path.join(TMP_SEG_DIR, `${s.id}_ungraded.mp4`);
    const gOut = path.join(TMP_SEG_DIR, `${s.id}_graded.mp4`);

    runFfmpeg([
      '-framerate', String(FPS), '-i', segIn,
      '-vf', 'scale=1280:720:flags=lanczos,format=yuv420p',
      '-c:v', 'libx264', '-crf', '18', '-preset', 'fast',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      uOut,
    ]);
    ungradedSegs.push({ path: uOut, dur: s.frames / FPS });

    // Deliberate motorsport-night finishing graph (shot-dependent):
    // - Subtle cinema toe lift (readable dark forest/asphalt) + smooth highlight rolloff (no clipped lamps)
    // - Gentle cool shadow / neutral accurate midtone / subtle warm specular balance (true car paints)
    // - Restrained highlight-only halation (luminance > 205/255 only — real lamps & headlights!)
    // - Subtle 180-deg shutter motion feel ONLY on fast drone/fly-by/braking passes
    // - Tiny 1px micro-CA + light barrel lens kiss ONLY on telephoto/roadside shots
    // - Ultra-fine luma-only temporal grain (breaks gradient banding without noisy dark chroma!)
    const preChain = ['scale=1280:720:flags=lanczos'];
    if (s.lensShot) {
      preChain.push('format=gbrp');
      preChain.push('lenscorrection=cx=0.5:cy=0.5:k1=-0.015:k2=-0.003');
      preChain.push('rgbashift=rh=1:bh=-1:edge=smear');
      // Convert back to common RGB domain right after lens optics so all 5 shots grade identically!
      preChain.push('format=rgb24');
    } else {
      preChain.push('format=rgb24');
    }
    preChain.push(
      "curves=master='0/0.032 0.14/0.148 0.50/0.518 0.85/0.86 1/0.95'",
      'colorbalance=rs=-0.012:gs=0.00:bs=0.020:rm=0.00:gm=0.00:bm=0.00:rh=0.014:gh=0.008:bh=-0.006',
      'format=yuv420p',
      'eq=contrast=1.04:brightness=0.006:saturation=1.04'
    );
    if (s.fastBlur) {
      preChain.push('tmix=frames=2:weights=0.82 0.18');
    }

    const filterComplex = [
      `[0:v]${preChain.join(',')},split=2[base][hiSrc]`,
      `[hiSrc]lutyuv=y='if(gt(val,222),(val-222)*5.0,0)':u=128:v=128,gblur=sigma=10:steps=2[halo]`,
      `[base][halo]blend=c0_mode=screen:c0_opacity=0.14:c1_expr=A:c2_expr=A,noise=c0s=2.4:c0f=t+u:c1s=0:c2s=0,format=yuv420p[out]`,
    ].join(';');

    runFfmpeg([
      '-framerate', String(FPS), '-i', segIn,
      '-filter_complex', filterComplex,
      '-map', '[out]',
      '-c:v', 'libx264', '-crf', '16', '-preset', 'fast',
      '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
      gOut,
    ]);
    gradedSegs.push({ path: gOut, dur: s.frames / FPS });
  }

  const stitchWithDissolves = (segs, outFile, codecArgs) => {
    const inputs = [];
    for (const seg of segs) inputs.push('-i', seg.path);
    const fc = [];
    let cur = '[0:v]';
    let offset = segs[0].dur - XFADE_SEC;
    for (let i = 1; i < segs.length; i++) {
      const next = `[v${i}]`;
      fc.push(`${cur}[${i}:v]xfade=transition=fade:duration=${XFADE_SEC.toFixed(2)}:offset=${offset.toFixed(3)}${next}`);
      cur = next;
      offset += segs[i].dur - XFADE_SEC;
    }
    const totalDur = segs.reduce((sum, x) => sum + x.dur, 0) - XFADE_SEC * (segs.length - 1);
    // Gentle head/tail fade for a clean seamless loop in the menu
    fc.push(`${cur}fade=t=in:st=0:d=0.28,fade=t=out:st=${(totalDur - 0.35).toFixed(3)}:d=0.35,format=yuv420p[final]`);

    runFfmpeg([
      ...inputs,
      '-filter_complex', fc.join(';'),
      '-map', '[final]',
      '-r', String(FPS),
      ...codecArgs,
      outFile,
    ]);
  };

  // Save compact ungraded reference master (for revising grades without re-capturing or re-degrading!)
  const ungradedMaster = path.join(UNGRADED_MASTER_DIR, 'menu-showcase-ungraded.mp4');
  stitchWithDissolves(ungradedSegs, ungradedMaster, [
    '-c:v', 'libx264', '-profile:v', 'main', '-level', '3.1',
    '-crf', '22', '-maxrate', '2600k', '-bufsize', '5200k', '-preset', 'medium',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-movflags', '+faststart',
  ]);

  // Export graded delivery MP4 (H.264 Main L3.1, BT.709, faststart)
  const outMp4 = path.join(OUT_VIDEO_DIR, 'menu-showcase.mp4');
  stitchWithDissolves(gradedSegs, outMp4, [
    '-c:v', 'libx264', '-profile:v', 'main', '-level', '3.1',
    '-crf', '26', '-maxrate', '2000k', '-bufsize', '4000k', '-preset', 'medium',
    '-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709',
    '-movflags', '+faststart',
  ]);

  // Export graded delivery WebM (VP9, compact ~2.0 MB for Chromium/Firefox)
  const outWebm = path.join(OUT_VIDEO_DIR, 'menu-showcase.webm');
  stitchWithDissolves(gradedSegs, outWebm, [
    '-c:v', 'libvpx-vp9', '-b:v', '1550k', '-maxrate', '1950k', '-bufsize', '3100k',
    '-crf', '36', '-deadline', 'realtime', '-cpu-used', '4', '-row-mt', '1',
  ]);

  // Generate matching graded poster frame (from Corvette rain hero shot @ 1.0s)
  runFfmpeg([
    '-ss', '1.0', '-i', outMp4,
    '-frames:v', '1', '-update', '1', '-q:v', '3',
    path.join(OUT_VIDEO_DIR, 'menu-poster.jpg'),
  ]);

  // Export before/after comparison stills from graded vs ungraded master
  const cmpDir = '/tmp/showcase_compare';
  fs.rmSync(cmpDir, { recursive: true, force: true });
  fs.mkdirSync(cmpDir, { recursive: true });
  for (const [label, ts] of [
    ['01_corvette_rain', '1.0'],
    ['02_audi_snow', '3.8'],
    ['03_camaro_clear', '6.2'],
    ['04_hatch_fog', '8.5'],
    ['05_corvette_brake', '10.4'],
  ]) {
    runFfmpeg(['-ss', ts, '-i', ungradedMaster, '-frames:v', '1', '-update', '1', '-q:v', '2', path.join(cmpDir, `${label}_ungraded.jpg`)]);
    runFfmpeg(['-ss', ts, '-i', outMp4, '-frames:v', '1', '-update', '1', '-q:v', '2', path.join(cmpDir, `${label}_graded.jpg`)]);
  }
  console.log('Done! Outputs written to:', outMp4, outWebm, ungradedMaster);
}

if (!GRADE_ONLY) {
  await captureUngradedFrames();
}
buildUngradedAndGraded();
