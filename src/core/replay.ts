import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import type { BlinkerMode, CarId, WeatherMode } from '../types';
import type { PhysicsState } from '../vehicle/physics';

export type ExportFps = 30 | 60 | 90 | 120;
export type ExportResolution = '540p' | '720p' | '1080p';
export type ExportCamera = 'cinematic' | 'chase' | 'hood' | 'orbit';

export interface ReplayWheelSample {
  compression: number;
  steerAngle: number;
  spinAngle: number;
  slipRatio: number;
}

export interface ReplayFrame {
  t: number; // seconds from start of capture
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  roll: number;
  heaveOffset: number;
  speedMs: number;
  speedKmh: number;
  forwardSpeedMs: number;
  lateralSpeedMs: number;
  rpm: number;
  maxRpm: number;
  gear: number;
  latG: number;
  longG: number;
  steerAngle: number;
  driftAngleDeg: number;
  driftDistanceM: number;
  isDrifting: boolean;
  inPuddle: boolean;
  surfaceWetness: number;
  currentS: number;
  roadHeading: number;
  shiftPulse: number;
  surfaceTag: 'road' | 'shoulder' | 'offroad';
  braking: boolean;
  reverse: boolean;
  lightsOn: boolean;
  highBeams: boolean;
  blinker: BlinkerMode;
  blinkerOn: boolean;
  carId: CarId;
  weather: WeatherMode;
  wheels: [ReplayWheelSample, ReplayWheelSample, ReplayWheelSample, ReplayWheelSample];
}

export interface ExportOptions {
  fps: ExportFps;
  resolution: ExportResolution;
  camera: ExportCamera;
  includeHud: boolean;
  onProgress?: (pct: number, label: string) => void;
  signal?: AbortSignal;
}

export interface CodecProbeResult {
  webCodecsMp4: boolean;
  mediaRecorderMp4Mime: string | null;
  mediaRecorderWebmMime: string | null;
  supportedFps: ExportFps[];
  reason?: string;
}

const MAX_REPLAY_SEC = 180; // Bounded ~3 min ring buffer (~10,800 samples at 60 Hz ≈ 2 MB RAM)
const MAX_SAMPLES = MAX_REPLAY_SEC * 60;

export class ReplayBuffer {
  private frames: ReplayFrame[] = [];
  private recording = false;
  private startTime = 0;
  private lastSampleT = -1;

  public isRecording(): boolean {
    return this.recording;
  }

  public getDurationSec(): number {
    if (this.frames.length < 2) return 0;
    return this.frames[this.frames.length - 1].t - this.frames[0].t;
  }

  public getSampleCount(): number {
    return this.frames.length;
  }

  public getFrames(): readonly ReplayFrame[] {
    return this.frames;
  }

  public start(): void {
    this.frames = [];
    this.recording = true;
    this.startTime = -1;
    this.lastSampleT = -1;
  }

  public stop(): number {
    this.recording = false;
    return this.getDurationSec();
  }

  public clear(): void {
    this.frames = [];
    this.recording = false;
  }

  public push(
    nowSec: number,
    state: PhysicsState,
    braking: boolean,
    reverse: boolean,
    lightsOn: boolean,
    highBeams: boolean,
    blinker: BlinkerMode,
    blinkerOn: boolean,
    carId: CarId,
    weather: WeatherMode
  ): void {
    if (!this.recording) return;
    if (this.startTime < 0) this.startTime = nowSec;
    const t = nowSec - this.startTime;
    // Sample cleanly up to 60 Hz (lightweight structs, zero GPU capture during driving!)
    if (this.lastSampleT >= 0 && t - this.lastSampleT < 1 / 62) return;
    this.lastSampleT = t;

    const w = state.wheels;
    const sample: ReplayFrame = {
      t,
      x: state.x,
      y: state.y,
      z: state.z,
      heading: state.heading,
      pitch: state.pitch,
      roll: state.roll,
      heaveOffset: state.heaveOffset,
      speedMs: state.speedMs,
      speedKmh: state.speedKmh,
      forwardSpeedMs: state.forwardSpeedMs,
      lateralSpeedMs: state.lateralSpeedMs,
      rpm: state.rpm,
      maxRpm: state.maxRpm,
      gear: state.gear,
      latG: state.latG,
      longG: state.longG,
      steerAngle: state.steerAngle,
      driftAngleDeg: state.driftAngleDeg,
      driftDistanceM: state.driftDistanceM,
      isDrifting: state.isDrifting,
      inPuddle: state.inPuddle,
      surfaceWetness: state.surfaceWetness,
      currentS: state.currentS,
      roadHeading: state.roadHeading,
      shiftPulse: state.shiftPulse,
      surfaceTag: state.surfaceTag,
      braking,
      reverse,
      lightsOn,
      highBeams,
      blinker,
      blinkerOn,
      carId,
      weather,
      wheels: [
        { compression: w[0]?.compression ?? 0, steerAngle: w[0]?.steerAngle ?? 0, spinAngle: w[0]?.spinAngle ?? 0, slipRatio: w[0]?.slipRatio ?? 0 },
        { compression: w[1]?.compression ?? 0, steerAngle: w[1]?.steerAngle ?? 0, spinAngle: w[1]?.spinAngle ?? 0, slipRatio: w[1]?.slipRatio ?? 0 },
        { compression: w[2]?.compression ?? 0, steerAngle: w[2]?.steerAngle ?? 0, spinAngle: w[2]?.spinAngle ?? 0, slipRatio: w[2]?.slipRatio ?? 0 },
        { compression: w[3]?.compression ?? 0, steerAngle: w[3]?.steerAngle ?? 0, spinAngle: w[3]?.spinAngle ?? 0, slipRatio: w[3]?.slipRatio ?? 0 },
      ],
    };

    if (this.frames.length >= MAX_SAMPLES) this.frames.shift();
    this.frames.push(sample);
  }
}

export function getExportDimensions(res: ExportResolution): { width: number; height: number; bitrate: number } {
  if (res === '540p') return { width: 960, height: 540, bitrate: 3_500_000 };
  if (res === '1080p') return { width: 1920, height: 1080, bitrate: 10_000_000 };
  return { width: 1280, height: 720, bitrate: 6_000_000 };
}

export function estimateExportSizeMb(durationSec: number, res: ExportResolution, fps: ExportFps): number {
  const { bitrate } = getExportDimensions(res);
  const fpsFactor = fps === 30 ? 1.0 : fps === 60 ? 1.45 : fps === 90 ? 1.85 : 2.2;
  return +((durationSec * bitrate * fpsFactor) / 8 / (1024 * 1024)).toFixed(1);
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

export function sampleReplayAt(frames: readonly ReplayFrame[], t: number, stateOut: PhysicsState): ReplayFrame {
  if (frames.length === 0) throw new Error('Replay buffer is empty');
  if (frames.length === 1 || t <= frames[0].t) {
    applyReplayToState(frames[0], stateOut);
    return frames[0];
  }
  const last = frames[frames.length - 1];
  if (t >= last.t) {
    applyReplayToState(last, stateOut);
    return last;
  }
  // Binary search bracket
  let lo = 0, hi = frames.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].t <= t) lo = mid;
    else hi = mid;
  }
  const a = frames[lo];
  const b = frames[hi];
  const alpha = Math.max(0, Math.min(1, (t - a.t) / Math.max(0.0001, b.t - a.t)));
  const L = (x: number, y: number) => x + (y - x) * alpha;

  stateOut.x = L(a.x, b.x);
  stateOut.y = L(a.y, b.y);
  stateOut.z = L(a.z, b.z);
  stateOut.heading = lerpAngle(a.heading, b.heading, alpha);
  stateOut.pitch = L(a.pitch, b.pitch);
  stateOut.roll = L(a.roll, b.roll);
  stateOut.heaveOffset = L(a.heaveOffset, b.heaveOffset);
  stateOut.speedMs = L(a.speedMs, b.speedMs);
  stateOut.speedKmh = L(a.speedKmh, b.speedKmh);
  stateOut.forwardSpeedMs = L(a.forwardSpeedMs, b.forwardSpeedMs);
  stateOut.lateralSpeedMs = L(a.lateralSpeedMs, b.lateralSpeedMs);
  stateOut.rpm = Math.round(L(a.rpm, b.rpm));
  stateOut.maxRpm = a.maxRpm;
  stateOut.gear = alpha < 0.5 ? a.gear : b.gear;
  stateOut.latG = L(a.latG, b.latG);
  stateOut.longG = L(a.longG, b.longG);
  stateOut.steerAngle = L(a.steerAngle, b.steerAngle);
  stateOut.driftAngleDeg = L(a.driftAngleDeg, b.driftAngleDeg);
  stateOut.driftDistanceM = L(a.driftDistanceM, b.driftDistanceM);
  stateOut.isDrifting = a.isDrifting || b.isDrifting;
  stateOut.inPuddle = alpha < 0.5 ? a.inPuddle : b.inPuddle;
  stateOut.surfaceWetness = L(a.surfaceWetness, b.surfaceWetness);
  stateOut.currentS = L(a.currentS, b.currentS);
  stateOut.roadHeading = lerpAngle(a.roadHeading, b.roadHeading, alpha);
  stateOut.shiftPulse = L(a.shiftPulse, b.shiftPulse);
  stateOut.surfaceTag = alpha < 0.5 ? a.surfaceTag : b.surfaceTag;

  for (let i = 0; i < 4; i++) {
    const wa = a.wheels[i];
    const wb = b.wheels[i];
    const dst = stateOut.wheels[i];
    if (!dst) continue;
    dst.compression = L(wa.compression, wb.compression);
    dst.steerAngle = L(wa.steerAngle, wb.steerAngle);
    dst.spinAngle = L(wa.spinAngle, wb.spinAngle);
    dst.slipRatio = L(wa.slipRatio, wb.slipRatio);
    dst.grounded = true;
  }
  return alpha < 0.5 ? a : b;
}

function applyReplayToState(f: ReplayFrame, stateOut: PhysicsState): void {
  stateOut.x = f.x;
  stateOut.y = f.y;
  stateOut.z = f.z;
  stateOut.heading = f.heading;
  stateOut.pitch = f.pitch;
  stateOut.roll = f.roll;
  stateOut.heaveOffset = f.heaveOffset;
  stateOut.speedMs = f.speedMs;
  stateOut.speedKmh = f.speedKmh;
  stateOut.forwardSpeedMs = f.forwardSpeedMs;
  stateOut.lateralSpeedMs = f.lateralSpeedMs;
  stateOut.rpm = f.rpm;
  stateOut.maxRpm = f.maxRpm;
  stateOut.gear = f.gear;
  stateOut.latG = f.latG;
  stateOut.longG = f.longG;
  stateOut.steerAngle = f.steerAngle;
  stateOut.driftAngleDeg = f.driftAngleDeg;
  stateOut.driftDistanceM = f.driftDistanceM;
  stateOut.isDrifting = f.isDrifting;
  stateOut.inPuddle = f.inPuddle;
  stateOut.surfaceWetness = f.surfaceWetness;
  stateOut.currentS = f.currentS;
  stateOut.roadHeading = f.roadHeading;
  stateOut.shiftPulse = f.shiftPulse;
  stateOut.surfaceTag = f.surfaceTag;
  for (let i = 0; i < 4; i++) {
    const src = f.wheels[i];
    const dst = stateOut.wheels[i];
    if (!dst) continue;
    dst.compression = src.compression;
    dst.steerAngle = src.steerAngle;
    dst.spinAngle = src.spinAngle;
    dst.slipRatio = src.slipRatio;
    dst.grounded = true;
  }
}

export async function probeMp4Capabilities(): Promise<CodecProbeResult> {
  const mrMp4Candidates = [
    'video/mp4;codecs=avc1.42E01E',
    'video/mp4;codecs=avc1.4d4028',
    'video/mp4',
  ];
  const mrWebmCandidates = [
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
  ];
  const mrMp4 = typeof MediaRecorder !== 'undefined'
    ? (mrMp4Candidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? null)
    : null;
  const mrWebm = typeof MediaRecorder !== 'undefined'
    ? (mrWebmCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? null)
    : null;

  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    return {
      webCodecsMp4: false,
      mediaRecorderMp4Mime: mrMp4,
      mediaRecorderWebmMime: mrWebm,
      supportedFps: mrMp4 ? [30, 60] : [],
      reason: 'WebCodecs VideoEncoder unavailable in this browser.',
    };
  }

  const supportedFps: ExportFps[] = [];
  for (const fps of [30, 60, 90, 120] as ExportFps[]) {
    const codecs = fps >= 90
      ? ['avc1.640033', 'avc1.640032', 'avc1.64002a', 'avc1.4d402a', 'avc1.4d4028']
      : ['avc1.64002a', 'avc1.4d4028', 'avc1.42001f'];
    let ok = false;
    for (const codec of codecs) {
      try {
        const res = await VideoEncoder.isConfigSupported({
          codec,
          width: 1280,
          height: 720,
          bitrate: 6_000_000,
          framerate: fps,
        });
        if (res.supported) { ok = true; break; }
      } catch {
        // continue checking next codec profile
      }
    }
    if (ok) supportedFps.push(fps);
  }

  return {
    webCodecsMp4: supportedFps.length > 0,
    mediaRecorderMp4Mime: mrMp4,
    mediaRecorderWebmMime: mrWebm,
    supportedFps,
    reason: supportedFps.length === 0 ? 'No supported H.264 WebCodecs profile reported by this browser/GPU.' : undefined,
  };
}

async function pickSupportedCodec(
  width: number,
  height: number,
  bitrate: number,
  fps: ExportFps
): Promise<{ codec: string; hardwareAcceleration: HardwareAcceleration } | null> {
  // Higher H.264 level for 1080p / 90-120 fps
  const codecs = width >= 1920 || fps >= 90
    ? ['avc1.640033', 'avc1.640032', 'avc1.64002a', 'avc1.4d402a', 'avc1.4d4028']
    : ['avc1.64002a', 'avc1.640028', 'avc1.4d4028', 'avc1.42001f'];
  // Prefer software OpenH264 with realtime latencyMode first: avoids VAAPI/driver B-frame queue deadlocks
  // reproduced on Intel HD 520 / Linux Chromium 159 where no-preference stalls forever at encodeQueueSize=9.
  const prefs: HardwareAcceleration[] = ['prefer-software', 'no-preference'];
  for (const hardwareAcceleration of prefs) {
    for (const codec of codecs) {
      try {
        const check = await VideoEncoder.isConfigSupported({
          codec,
          width,
          height,
          bitrate,
          framerate: fps,
          hardwareAcceleration,
          latencyMode: 'realtime',
        });
        if (check.supported) return { codec, hardwareAcceleration };
      } catch {
        // try fallback profile
      }
    }
  }
  return null;
}

/**
 * Exports a real H.264 MP4 container using WebCodecs VideoEncoder + mp4-muxer
 * with deterministic interpolated timestamps (30 / 60 / 90 / 120 fps) and queue backpressure.
 */
export async function exportReplayToMp4(
  canvas: HTMLCanvasElement,
  frames: readonly ReplayFrame[],
  opts: ExportOptions,
  renderAtTime: (tSec: number, dt: number, state: PhysicsState) => void,
  stateScratch: PhysicsState
): Promise<{ blob: Blob; filename: string; mime: string; width: number; height: number; fps: number; durationSec: number; frameCount: number; codec: string }> {
  if (frames.length < 2) {
    throw new Error('Not enough replay data captured yet. Drive a few seconds first.');
  }
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('WebCodecs H.264 MP4 export is not supported in this browser.');
  }

  const { width, height, bitrate } = getExportDimensions(opts.resolution);
  const fpsFactor = opts.fps === 30 ? 1.0 : opts.fps === 60 ? 1.45 : opts.fps === 90 ? 1.85 : 2.2;
  const effBitrate = Math.round(bitrate * fpsFactor);
  const chosen = await pickSupportedCodec(width, height, effBitrate, opts.fps);
  if (!chosen) {
    throw new Error(`Browser does not support H.264 encoding at ${width}×${height} @ ${opts.fps} fps.`);
  }
  const { codec, hardwareAcceleration } = chosen;

  const durationSec = Math.max(0.1, frames[frames.length - 1].t - frames[0].t);
  const tStart = frames[0].t;
  const frameStep = 1 / opts.fps;
  const totalFrames = Math.max(2, Math.floor(durationSec * opts.fps));

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: 'avc', width, height },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
  });

  // Reusable offscreen blit canvas so output matches exact H.264 even dimensions regardless of viewport size
  const blit = document.createElement('canvas');
  blit.width = width;
  blit.height = height;
  const bCtx = blit.getContext('2d', { alpha: false });
  if (!bCtx) throw new Error('Could not allocate offscreen 2D export canvas.');

  let encoderErr: unknown = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => { encoderErr = err; },
  });

  encoder.configure({
    codec,
    width,
    height,
    bitrate: effBitrate,
    framerate: opts.fps,
    hardwareAcceleration,
    latencyMode: 'realtime',
    avc: { format: 'avc' },
  });

  try {
    for (let i = 0; i < totalFrames; i++) {
      if (opts.signal?.aborted) {
        throw new Error('Export cancelled by user.');
      }
      if (encoderErr) throw encoderErr;

      // Bound encoder queue so memory stays tiny even at 1080p / 120 fps; flush if a driver stalls!
      let waits = 0;
      while (encoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 8));
        if (opts.signal?.aborted) throw new Error('Export cancelled by user.');
        if (encoderErr) throw encoderErr;
        if (++waits >= 60) {
          await encoder.flush();
          break;
        }
      }

      const simT = tStart + i * frameStep;
      renderAtTime(simT, frameStep, stateScratch);

      // Draw WebGL frame scaled cleanly with cover aspect fit into exact target dimensions
      const sw = canvas.width;
      const sh = canvas.height;
      const scale = Math.max(width / Math.max(1, sw), height / Math.max(1, sh));
      const dw = sw * scale;
      const dh = sh * scale;
      bCtx.drawImage(canvas, (width - dw) * 0.5, (height - dh) * 0.5, dw, dh);

      const timestampUs = Math.round(i * (1_000_000 / opts.fps));
      const durationUs = Math.round(1_000_000 / opts.fps);
      const vf = new VideoFrame(blit, { timestamp: timestampUs, duration: durationUs });
      encoder.encode(vf, { keyFrame: i % (opts.fps * 2) === 0 });
      vf.close();

      if (i % 4 === 0 || i === totalFrames - 1) {
        opts.onProgress?.((i + 1) / totalFrames, `Encoding frame ${i + 1} / ${totalFrames} (${opts.fps} fps)`);
        // Yield to UI thread so progress bar & Cancel button stay responsive!
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    opts.onProgress?.(0.99, 'Finalizing MP4 container...');
    await encoder.flush();
    if (encoderErr) throw encoderErr;
    muxer.finalize();

    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    const filename = `plus4-replay-${opts.resolution}-${opts.fps}fps-${Date.now()}.mp4`;
    return {
      blob,
      filename,
      mime: 'video/mp4',
      width,
      height,
      fps: opts.fps,
      durationSec,
      frameCount: totalFrames,
      codec,
    };
  } finally {
    try {
      if (encoder.state !== 'closed') encoder.close();
    } catch {
      // ignore close errors
    }
  }
}
