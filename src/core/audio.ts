import type { AudioSettings, WeatherMode } from '../types';

export interface StereoTrack {
  name: string;
  url: string;
  file?: File;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private exhaustGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private tireGain: GainNode | null = null;
  private slipGain: GainNode | null = null;

  private engOsc1: OscillatorNode | null = null;
  private engOsc2: OscillatorNode | null = null;
  private exhOsc: OscillatorNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private exhFilter: BiquadFilterNode | null = null;
  private tireFilter: BiquadFilterNode | null = null;
  private slipFilter: BiquadFilterNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;

  private initialized = false;
  private settings: AudioSettings;
  private lastGear = 1;
  private lastWiperSide = 0;

  // USB Stereo player state
  private audioEl: HTMLAudioElement;
  public playlist: StereoTrack[] = [];
  public currentTrackIndex = -1;
  public onStereoChange: (() => void) | null = null;
  private onEnded = (): void => this.nextTrack();
  private onTimeUpdate = (): void => this.onStereoChange?.();
  private onPlayState = (): void => this.onStereoChange?.();

  constructor(settings: AudioSettings) {
    this.settings = { ...settings };
    this.audioEl = new Audio();
    this.audioEl.preload = 'auto';
    this.audioEl.volume = settings.muted ? 0 : settings.stereoVolume * settings.master;
    this.audioEl.addEventListener('ended', this.onEnded);
    this.audioEl.addEventListener('timeupdate', this.onTimeUpdate);
    this.audioEl.addEventListener('play', this.onPlayState);
    this.audioEl.addEventListener('pause', this.onPlayState);
  }

  public unlock(): void {
    if (this.initialized) {
      if (this.ctx?.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.settings.muted ? 0 : this.settings.master;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Noise buffer (3 seconds loop)
      const noiseLen = ctx.sampleRate * 3;
      const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
      const data = noiseBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < noiseLen; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + white * 0.28) * 1.4));
      }

      // Engine harmonic drone (classic V8/flat-plane wedge sports car warmth)
      const engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 340;
      engFilter.Q.value = 1.6;
      const engGain = ctx.createGain();
      engGain.gain.value = 0.04;
      engFilter.connect(engGain).connect(master);

      const engOsc1 = ctx.createOscillator();
      engOsc1.type = 'sawtooth';
      engOsc1.frequency.value = 55;
      const engOsc2 = ctx.createOscillator();
      engOsc2.type = 'triangle';
      engOsc2.frequency.value = 110;
      engOsc1.connect(engFilter);
      engOsc2.connect(engFilter);
      engOsc1.start();
      engOsc2.start();

      // Exhaust rumble / growl
      const exhFilter = ctx.createBiquadFilter();
      exhFilter.type = 'bandpass';
      exhFilter.frequency.value = 180;
      exhFilter.Q.value = 1.4;
      const exhGain = ctx.createGain();
      exhGain.gain.value = 0.06;
      exhFilter.connect(exhGain).connect(master);

      const exhOsc = ctx.createOscillator();
      exhOsc.type = 'sawtooth';
      exhOsc.frequency.value = 38;
      exhOsc.connect(exhFilter);
      exhOsc.start();

      // Ambient steady rain on windshield & roof
      const rainSrc = ctx.createBufferSource();
      rainSrc.buffer = noiseBuf;
      rainSrc.loop = true;
      const rainFilter = ctx.createBiquadFilter();
      rainFilter.type = 'bandpass';
      rainFilter.frequency.value = 1650;
      rainFilter.Q.value = 0.55;
      const rainGain = ctx.createGain();
      rainGain.gain.value = 0.14;
      rainSrc.connect(rainFilter).connect(rainGain).connect(master);
      rainSrc.start();

      // Wet tire spray & tarmac roll noise
      const tireSrc = ctx.createBufferSource();
      tireSrc.buffer = noiseBuf;
      tireSrc.loop = true;
      const tireFilter = ctx.createBiquadFilter();
      tireFilter.type = 'bandpass';
      tireFilter.frequency.value = 620;
      tireFilter.Q.value = 0.7;
      const tireGain = ctx.createGain();
      tireGain.gain.value = 0;
      tireSrc.connect(tireFilter).connect(tireGain).connect(master);
      tireSrc.start();

      // Tire scrub / wet slip hiss
      const slipSrc = ctx.createBufferSource();
      slipSrc.buffer = noiseBuf;
      slipSrc.loop = true;
      const slipFilter = ctx.createBiquadFilter();
      slipFilter.type = 'highpass';
      slipFilter.frequency.value = 1400;
      slipFilter.Q.value = 1.8;
      const slipGain = ctx.createGain();
      slipGain.gain.value = 0;
      slipSrc.connect(slipFilter).connect(slipGain).connect(master);
      slipSrc.start();

      this.engOsc1 = engOsc1;
      this.engOsc2 = engOsc2;
      this.exhOsc = exhOsc;
      this.engFilter = engFilter;
      this.exhFilter = exhFilter;
      this.tireFilter = tireFilter;
      this.slipFilter = slipFilter;
      this.rainFilter = rainFilter;
      this.engineGain = engGain;
      this.exhaustGain = exhGain;
      this.rainGain = rainGain;
      this.tireGain = tireGain;
      this.slipGain = slipGain;

      this.initialized = true;
    } catch {
      // ignore autoplay block
    }
  }

  public applySettings(settings: AudioSettings): void {
    this.settings = { ...settings };
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        settings.muted ? 0 : settings.master,
        this.ctx.currentTime,
        0.04
      );
    }
    this.audioEl.volume = settings.muted ? 0 : Math.min(1, settings.stereoVolume * settings.master);
  }

  public update(params: {
    rpm: number;
    maxRpm: number;
    speedKmh: number;
    throttle: number;
    gear: number;
    isDrifting: boolean;
    driftAngleDeg: number;
    inPuddle: boolean;
    inCockpit: boolean;
    wiperPhase: number;
    wipersOn: boolean;
    weather?: WeatherMode;
    paused: boolean;
  }): void {
    if (!this.initialized || !this.ctx) return;
    const t = this.ctx.currentTime;
    const activeMix = params.paused ? 0.16 : 1.0;

    // Slight interior low-pass muffling when inside the cockpit
    const cockpitMuffle = params.inCockpit ? 0.72 : 1.0;
    const rpmN = Math.max(0.11, Math.min(1.05, params.rpm / Math.max(1000, params.maxRpm)));

    const baseHz = 36 + rpmN * 185;
    this.engOsc1?.frequency.setTargetAtTime(baseHz, t, 0.04);
    this.engOsc2?.frequency.setTargetAtTime(baseHz * 1.995, t, 0.04);
    this.exhOsc?.frequency.setTargetAtTime(baseHz * 0.502, t, 0.04);

    this.engFilter?.frequency.setTargetAtTime((240 + rpmN * 1400 * (0.65 + params.throttle * 0.55)) * cockpitMuffle, t, 0.06);
    this.exhFilter?.frequency.setTargetAtTime((120 + rpmN * 780) * cockpitMuffle, t, 0.06);

    const engVol = (0.045 + rpmN * 0.085 + params.throttle * 0.055) * this.settings.engine * activeMix;
    const exhVol = (0.065 + rpmN * 0.11 + params.throttle * 0.08) * this.settings.exhaust * activeMix;
    this.engineGain?.gain.setTargetAtTime(engVol, t, 0.05);
    this.exhaustGain?.gain.setTargetAtTime(exhVol, t, 0.05);

    // Weather-responsive rain / fog / snow / clear ambience + tire roll sound
    const wx = params.weather ?? 'rain';
    const speedN = Math.min(1, params.speedKmh / 160);
    const rainMul = wx === 'rain' ? 1.0 : wx === 'foggy' ? 0.24 : wx === 'snow' ? 0.36 : 0.08;
    const rainVol = (params.inCockpit ? 0.13 : 0.20) * rainMul * this.settings.tyresAndRain * activeMix;
    this.rainGain?.gain.setTargetAtTime(rainVol, t, 0.16);
    const rainHz = wx === 'snow' ? (params.inCockpit ? 620 : 940) : wx === 'foggy' ? 780 : (params.inCockpit ? 1150 : 2100);
    this.rainFilter?.frequency.setTargetAtTime(rainHz, t, 0.18);

    const tireMul = wx === 'snow' ? 0.72 : wx === 'clear' ? 0.65 : 1.0;
    const tireVol = (speedN * (params.inPuddle ? 0.34 : 0.18) * tireMul) * this.settings.tyresAndRain * activeMix;
    this.tireGain?.gain.setTargetAtTime(tireVol, t, 0.08);
    this.tireFilter?.frequency.setTargetAtTime((wx === 'snow' ? 320 : 420) + speedN * 980 + (params.inPuddle ? 520 : 0), t, 0.08);

    const slipN = params.isDrifting ? Math.min(1, params.driftAngleDeg / 35) : 0;
    this.slipGain?.gain.setTargetAtTime(slipN * speedN * 0.16 * this.settings.tyresAndRain * activeMix, t, 0.05);
    this.slipFilter?.frequency.setTargetAtTime(1200 + slipN * 850, t, 0.05);

    // Subtle shift pop / exhaust crackle
    if (params.gear !== this.lastGear && params.gear > 0 && !params.paused) {
      this.playShiftPop(params.gear > this.lastGear);
      this.lastGear = params.gear;
    }

    // Subtle wiper thump on direction reversal
    if (params.wipersOn && !params.paused && (wx === 'rain' || wx === 'snow')) {
      const side = Math.sin(params.wiperPhase) >= 0 ? 1 : -1;
      if (side !== this.lastWiperSide && this.lastWiperSide !== 0) {
        this.playWiperTick();
      }
      this.lastWiperSide = side;
    }
  }

  private playShiftPop(upshift: boolean): void {
    if (!this.ctx || !this.masterGain || this.settings.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(upshift ? 110 : 145, t);
    osc.frequency.exponentialRampToValueAtTime(48, t + 0.09);
    g.gain.setValueAtTime(0.11 * this.settings.exhaust, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
    osc.connect(g).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.12);
  }

  private playWiperTick(): void {
    if (!this.ctx || !this.masterGain || this.settings.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(95, t);
    osc.frequency.exponentialRampToValueAtTime(44, t + 0.045);
    g.gain.setValueAtTime(0.032 * this.settings.tyresAndRain, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.055);
    osc.connect(g).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.06);
  }

  public playBlinkerTick(high: boolean): void {
    if (!this.ctx || !this.masterGain || this.settings.muted) return;
    const t = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(high ? 920 : 690, t);
    osc.frequency.exponentialRampToValueAtTime(high ? 340 : 260, t + 0.025);
    g.gain.setValueAtTime(0.065 * this.settings.master, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.032);
    osc.connect(g).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.036);
  }

  public playImpact(strength01: number): void {
    if (!this.ctx || !this.masterGain || this.settings.muted) return;
    const t = this.ctx.currentTime;
    const s = Math.max(0.15, Math.min(1, strength01));
    const osc = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(92, t);
    osc.frequency.exponentialRampToValueAtTime(28, t + 0.24);
    g.gain.setValueAtTime(0.28 * s, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
    osc.connect(g).connect(this.masterGain);
    osc.start(t);
    osc.stop(t + 0.29);
  }

  // ===== USB Stereo Methods =====
  public addFiles(files: FileList | File[]): void {
    const arr = Array.from(files);
    for (const f of arr) {
      if (!f.type.startsWith('audio/') && !/\.(mp3|wav|ogg|m4a|flac|aac)$/i.test(f.name)) continue;
      this.playlist.push({
        name: f.name.replace(/\.[^.]+$/, ''),
        url: URL.createObjectURL(f),
        file: f,
      });
    }
    if (this.currentTrackIndex === -1 && this.playlist.length > 0) {
      this.loadTrack(0, true);
    } else {
      this.onStereoChange?.();
    }
  }

  public loadTrack(index: number, autoplay = true): void {
    if (this.playlist.length === 0) return;
    const wrapped = ((index % this.playlist.length) + this.playlist.length) % this.playlist.length;
    this.currentTrackIndex = wrapped;
    this.audioEl.src = this.playlist[wrapped].url;
    if (autoplay) {
      this.audioEl.play().catch(() => {});
    }
    this.onStereoChange?.();
  }

  public togglePlayPause(): void {
    if (this.playlist.length === 0) return;
    if (this.currentTrackIndex === -1) {
      this.loadTrack(0, true);
      return;
    }
    if (this.audioEl.paused) this.audioEl.play().catch(() => {});
    else this.audioEl.pause();
  }

  public nextTrack(): void {
    if (this.playlist.length === 0) return;
    this.loadTrack(this.currentTrackIndex + 1, true);
  }

  public prevTrack(): void {
    if (this.playlist.length === 0) return;
    this.loadTrack(this.currentTrackIndex - 1, true);
  }

  public seekStereo(ratio: number): void {
    if (!Number.isFinite(this.audioEl.duration) || this.audioEl.duration <= 0) return;
    this.audioEl.currentTime = Math.max(0, Math.min(1, ratio)) * this.audioEl.duration;
    this.onStereoChange?.();
  }

  public getStereoState() {
    const track = this.currentTrackIndex >= 0 ? this.playlist[this.currentTrackIndex] : null;
    return {
      hasTracks: this.playlist.length > 0,
      trackName: track ? track.name : '--FRONT USB--',
      trackIndex: this.currentTrackIndex,
      trackCount: this.playlist.length,
      playing: !this.audioEl.paused && !!track,
      currentTime: this.audioEl.currentTime || 0,
      duration: Number.isFinite(this.audioEl.duration) ? this.audioEl.duration : 0,
    };
  }

  public dispose(): void {
    this.audioEl.pause();
    this.audioEl.removeEventListener('ended', this.onEnded);
    this.audioEl.removeEventListener('timeupdate', this.onTimeUpdate);
    this.audioEl.removeEventListener('play', this.onPlayState);
    this.audioEl.removeEventListener('pause', this.onPlayState);
    this.audioEl.removeAttribute('src');
    this.audioEl.load();
    this.onStereoChange = null;
    for (const tr of this.playlist) {
      URL.revokeObjectURL(tr.url);
    }
    this.playlist = [];
    this.currentTrackIndex = -1;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
  }
}
