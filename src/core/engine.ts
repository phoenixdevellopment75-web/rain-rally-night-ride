import { CameraController, type CinematicShotKind } from '../camera/cameraController';
import {
  exportReplayToMp4,
  ReplayBuffer,
  sampleReplayAt,
  type ExportOptions,
} from './replay';
import {
  startGlobalRunSession,
  submitGlobalRun,
  type RunSessionToken,
} from '../leaderboardApi';
import { loadSettings, recordLeaderboardRun, saveSettings, upsertPlayer } from '../storage';
import {
  SPRINT_DISTANCE_M,
  type GameMode,
  type GamePhase,
  type StoredSettings,
  type TelemetrySnapshot,
  type WeatherMode,
} from '../types';
import { HudOverlay } from '../ui/hud';
import { MenuSystem } from '../ui/menus';
import { SportsCarModel, type WheelContactPatch } from '../vehicle/carModel';
import { VehiclePhysics, type PhysicsState } from '../vehicle/physics';
import { RainForestEnvironment } from '../world/environment';
import { getTerrainHeightOffset, TrackGenerator } from '../world/track';
import { AudioEngine } from './audio';
import { InputManager } from './input';
import { GameRenderer } from './renderer';

export class GameEngine {
  private canvas: HTMLCanvasElement;
  private uiRoot: HTMLElement;
  private settings: StoredSettings;

  private gameRenderer: GameRenderer;
  private audio: AudioEngine;
  private input: InputManager;
  private carModel: SportsCarModel;
  private physics: VehiclePhysics;
  private cameraCtrl: CameraController;
  private env: RainForestEnvironment;
  private track: TrackGenerator;
  private hud: HudOverlay;
  private menus: MenuSystem;

  private phase: GamePhase = 'loading';
  private mode: GameMode = 'rally';
  private elapsedRunMs = 0;
  private totalTimeSec = 0;
  private lastFrameTime = 0;
  private accumulator = 0;
  private rafId = 0;
  private fpsSmooth = 60;
  private lastRenderStamp = 0;

  private wipersOn = true;
  private lightsOn = true;
  private highBeams = false;
  private blinker: 'off' | 'left' | 'right' | 'hazard' = 'off';
  private blinkerTimer = 0;
  private blinkerOn = false;
  private isNewRecord = false;
  private lastSavedRally = 0;
  private peakSpeedKmh = 0;

  private lastPhysState: PhysicsState;
  private prevPhysState: PhysicsState;
  private renderPhysState: PhysicsState;

  // WebM run recording
  private mediaRecorder: MediaRecorder | null = null;
  private recStream: MediaStream | null = null;
  private recRevokeTimer: number | null = null;
  private recChunks: Blob[] = [];
  private isRecording = false;
  private replay = new ReplayBuffer();
  private exportBusy = false;
  private activeRunToken: RunSessionToken | null = null;
  private onUnlockAudio = (): void => this.audio.unlock();
  private onQuickCamKey = (e: KeyboardEvent): void => {
    if (this.phase === 'playing' && e.key === '1') {
      this.cameraCtrl.setMode('chase');
    }
  };
  private startingMode = false;
  private readonly wheelPatches: WheelContactPatch[] = [
    { x: 0, y: 0, z: 0, side: -1, isFront: true, radius: 0.34, slipRatio: 0 },
    { x: 0, y: 0, z: 0, side: 1, isFront: true, radius: 0.34, slipRatio: 0 },
    { x: 0, y: 0, z: 0, side: -1, isFront: false, radius: 0.35, slipRatio: 0 },
    { x: 0, y: 0, z: 0, side: 1, isFront: false, radius: 0.35, slipRatio: 0 },
  ];
  private perfEnabled = window.location.search.includes('perf=1');
  private perfEl: HTMLDivElement | null = null;
  private perfTick = 0;

  constructor(canvas: HTMLCanvasElement, uiRoot: HTMLElement) {
    this.canvas = canvas;
    this.uiRoot = uiRoot;
    this.settings = loadSettings();
    upsertPlayer({
      name: this.settings.playerName,
      country: this.settings.countryCode,
      carColor: this.settings.tuning.carColor,
      carFinish: this.settings.tuning.carFinish,
      bestRallyMeters: this.settings.bestRallyMeters,
      bestSprintMs: this.settings.bestSprintMs,
    });

    // Auto-enable touch controls on touch devices first visit
    if (window.matchMedia('(pointer: coarse)').matches) {
      this.settings.graphics.showTouchControls = true;
    }

    if (window.location.search.includes('showcase=1')) {
      this.settings.graphics.renderScale = 1.0;
    }
    this.gameRenderer = new GameRenderer(canvas, this.settings.graphics);
    const prof = this.gameRenderer.getProfile();

    this.audio = new AudioEngine(this.settings.audio);
    this.audio.onStereoChange = () => this.menus?.refreshStereoIfOpen();

    this.track = new TrackGenerator('rally');
    this.env = new RainForestEnvironment(
      this.gameRenderer.scene,
      prof.maxLights,
      this.settings.graphics.rainCount,
      this.settings.graphics.foliageDensity,
      this.settings.graphics.roadReflectionScale,
      prof.shadowMapSize,
      prof.shadowsEnabled && this.settings.graphics.nightShadowMode === 'dynamic'
    );

    this.carModel = new SportsCarModel();
    this.gameRenderer.scene.add(this.carModel.root);
    this.gameRenderer.scene.add(this.carModel.headlightRig);

    this.cameraCtrl = new CameraController(this.gameRenderer.camera);
    this.cameraCtrl.setCarId(this.settings.selectedCar);

    this.physics = new VehiclePhysics((strength, label) => {
      this.audio.playImpact(strength);
      this.cameraCtrl.addShake(0.18 + strength * 0.25);
      if (label && this.mode === 'rally' && this.lastPhysState.distanceM > 20) {
        this.maybeSaveRallyBest(this.lastPhysState.distanceM);
      }
    });

    const makeEmptyState = (): PhysicsState => ({
      x: 0, y: 0, z: 0,
      quat: { x: 0, y: 0, z: 0, w: 1 },
      heading: 0, speedMs: 0, speedKmh: 0, forwardSpeedMs: 0, lateralSpeedMs: 0,
      rpm: 820, maxRpm: 6800, gear: 1, heaveOffset: 0, pitch: 0, roll: 0, latG: 0, longG: 0,
      steerAngle: 0, driftAngleDeg: 0, driftDistanceM: 0, isDrifting: false,
      inPuddle: false, surfaceWetness: 0.72, absActive: false, tcsActive: false,
      hitObstacle: false, hitLabel: '', distanceM: 0, currentS: 0, roadHeading: 0,
      shiftPulse: 0, shiftDir: 0, surfaceTag: 'road',
      wheels: [
        { id: 'fl', isFront: true, isLeft: true, compression: 0, steerAngle: 0, spinAngle: 0, grounded: true, slipRatio: 0 },
        { id: 'fr', isFront: true, isLeft: false, compression: 0, steerAngle: 0, spinAngle: 0, grounded: true, slipRatio: 0 },
        { id: 'rl', isFront: false, isLeft: true, compression: 0, steerAngle: 0, spinAngle: 0, grounded: true, slipRatio: 0 },
        { id: 'rr', isFront: false, isLeft: false, compression: 0, steerAngle: 0, spinAngle: 0, grounded: true, slipRatio: 0 },
      ],
    });
    this.lastPhysState = makeEmptyState();
    this.prevPhysState = makeEmptyState();
    this.renderPhysState = makeEmptyState();

    this.input = new InputManager(canvas, {
      onToggleWipers: () => {
        this.wipersOn = !this.wipersOn;
      },
      onToggleLights: () => this.cycleLights(),
      onToggleLeftBlinker: () => this.toggleBlinker('left'),
      onToggleRightBlinker: () => this.toggleBlinker('right'),
      onToggleHazard: () => this.toggleBlinker('hazard'),
      onTogglePostFx: () => this.togglePostFx(),
      onCycleWeather: () => this.cycleWeather(),
      onCycleCamera: () => {
        this.cameraCtrl.cycleMode();
        this.syncVisibilityForCamera();
      },
      onRestart: () => {
        if (this.phase === 'playing' || this.phase === 'paused' || this.phase === 'finished') {
          this.startMode(this.mode);
        }
      },
      onTogglePause: () => {
        const modal = this.menus.getActiveModal();
        if (modal === 'settings' || modal === 'leaderboard' || modal === 'stereo') {
          this.menus.openModal(this.phase === 'paused' ? 'pause' : 'none');
          return;
        }
        if (this.phase === 'playing') this.pause();
        else if (this.phase === 'paused') this.resume();
      },
      onToggleMute: () => {
        this.settings.audio.muted = !this.settings.audio.muted;
        this.applySettings(this.settings);
      },
      onToggleHud: () => {
        this.settings.graphics.showHud = !this.settings.graphics.showHud;
        this.applySettings(this.settings);
      },
      onToggleFullscreen: () => this.toggleFullscreen(),
      onToggleStereo: () => {
        this.audio.unlock();
        this.menus.toggleStereo();
      },
      onStereoPlayPause: () => {
        this.audio.unlock();
        this.audio.togglePlayPause();
      },
      onStereoPrev: () => this.audio.prevTrack(),
      onStereoNext: () => this.audio.nextTrack(),
      onToggleRecord: () => this.menus.openExportModal(),
    });

    this.hud = new HudOverlay({
      onCycleCamera: () => {
        this.cameraCtrl.cycleMode();
        this.syncVisibilityForCamera();
      },
      onToggleMute: () => {
        this.settings.audio.muted = !this.settings.audio.muted;
        this.applySettings(this.settings);
      },
      onToggleFullscreen: () => this.toggleFullscreen(),
      onTogglePause: () => {
        if (this.phase === 'playing') this.pause();
        else if (this.phase === 'paused') this.resume();
      },
      onToggleRecord: () => this.menus.openExportModal(),
      onToggleLights: () => this.cycleLights(),
      onToggleWipers: () => { this.wipersOn = !this.wipersOn; },
      onToggleLeftBlinker: () => this.toggleBlinker('left'),
      onToggleRightBlinker: () => this.toggleBlinker('right'),
      onToggleHazard: () => this.toggleBlinker('hazard'),
      onTogglePostFx: () => this.togglePostFx(),
      onToggleDrivetrain: () => this.toggleDrivetrain(),
      onCycleResPreset: () => this.cycleResPreset(),
      onCycleWeather: () => this.cycleWeather(),
      onOpenTune: () => this.menus.openTuneModal(),
      onTouchChange: (p) => this.input.setTouchControls(p),
    });

    this.menus = new MenuSystem(this.settings, this.audio, {
      onStartMode: (m) => this.startMode(m),
      onResume: () => this.resume(),
      onRestart: () => this.startMode(this.mode),
      onReturnToMenu: () => this.returnToMenu(),
      onSettingsChanged: (s) => this.applySettings(s),
      onToggleRecord: () => this.menus.openExportModal(),
      onToggleFullscreen: () => this.toggleFullscreen(),
      getReplayStats: () => ({
        recording: this.replay.isRecording(),
        durationSec: this.replay.getDurationSec(),
        samples: this.replay.getSampleCount(),
      }),
      onStartReplayCapture: () => {
        this.replay.start();
        this.isRecording = true;
      },
      onStopReplayCapture: () => {
        this.replay.stop();
        this.isRecording = false;
      },
      onExportReplayMp4: (opts) => this.handleExportReplayMp4(opts),
      onFallbackLiveRecord: () => this.toggleRecording(),
    });

    this.uiRoot.appendChild(this.hud.el);
    this.uiRoot.appendChild(this.menus.el);
    if (this.perfEnabled) {
      const pEl = document.createElement('div');
      pEl.className = 'perf-overlay';
      this.uiRoot.appendChild(pEl);
      this.perfEl = pEl;
    }
    this.physics.drivetrain = this.settings.drivetrain;
    this.physics.setVehicleSpec(this.settings.selectedCar);
    this.input.setInputMode(this.settings.inputMode);
    this.hud.setVisible(false);
    this.hud.setShowTouch(this.settings.graphics.showTouchControls);
    this.hud.setTouchConfig(this.settings.touch);
    this.hud.setMuted(this.settings.audio.muted);

    window.addEventListener('resize', this.onResize);
    // Unlock Web Audio on first user interaction anywhere (named handler so dispose() cleans up cleanly)
    window.addEventListener('pointerdown', this.onUnlockAudio, { once: true });
    window.addEventListener('keydown', this.onUnlockAudio, { once: true });
    window.addEventListener('keydown', this.onQuickCamKey);
  }

  private onResize = (): void => {
    this.gameRenderer.resize(window.innerWidth, window.innerHeight);
    this.env.resizeReflection(window.innerWidth, window.innerHeight);
  };

  public async init(): Promise<void> {
    this.menus.setLoadingProgress(0.15);
    // NOTE: Rapier WASM (4.33 MB / 1.67 MB gzip) is deferred until startMode() so the landing menu loads fast!

    await this.env.loadAssets();
    this.menus.setLoadingProgress(0.45);

    const diag = await this.carModel.load((p) => {
      this.menus.setLoadingProgress(0.45 + p * 0.50);
    }, this.settings.selectedCar);
    console.info('[+4°] Loaded vehicle:', diag);
    this.physics.setVehicleSpec(this.settings.selectedCar);

    this.carModel.setLights(this.lightsOn, this.highBeams);
    this.env.setHeadlightLevel(this.lightsOn, this.highBeams);
    this.applyWeather(this.settings.weather);
    this.carModel.applyTuning(this.settings.tuning);
    this.carModel.setDynamicEnvMap(this.gameRenderer.getDynamicProbeTexture());
    this.syncVisibilityForCamera();

    // Seed initial road chunks immediately so menu background is atmospheric!
    this.env.update(0.016, this.track, 0, 0, 0, 0, 0, 0, false, false);
    this.menus.setLoadingProgress(1.0);

    this.phase = 'menu';
    this.menus.hideLoading();
    this.menus.setShowMainMenu(true);
    this.input.setGameplayKeysEnabled(false);

    // Support URL hash shortcuts like #rally or #sprint (just like minus-34.html!)
    const hash = window.location.hash.toLowerCase();
    if (hash.startsWith('#sprint')) void this.startMode('sprint');
    else if (hash.startsWith('#rally')) void this.startMode('rally');

    this.lastFrameTime = performance.now();
    this.rafId = requestAnimationFrame(this.loop);
  }

  private syncVisibilityForCamera(): void {
    // Live build uses exterior cameras only (cockpit module archived in archive/cockpit/)
    this.carModel.setCockpitMode(false);
  }

  public async startMode(mode: GameMode): Promise<void> {
    if (this.startingMode) return;
    this.startingMode = true;
    this.audio.unlock();
    try {
      if (!this.physics.isReady()) {
        await this.physics.init();
      }
    } catch (err) {
      console.warn('[+4°] Deferred physics WASM unavailable, continuing with analytical solver:', err);
    } finally {
      this.startingMode = false;
    }

    this.physics.setVehicleSpec(this.settings.selectedCar);
    this.mode = mode;
    this.elapsedRunMs = 0;
    this.isNewRecord = false;
    this.lastSavedRally = 0;
    this.peakSpeedKmh = 0;
    this.activeRunToken = null;

    this.track = new TrackGenerator(mode);
    void startGlobalRunSession(mode, this.track.seedStr).then((tok) => {
      if (tok && this.track.seedStr === tok.seed && this.mode === tok.mode) this.activeRunToken = tok;
    });

    this.env.reset();
    this.physics.reset();
    this.physics.setWeather(this.settings.weather);
    this.copyPhysState(this.lastPhysState, this.prevPhysState);
    this.copyPhysState(this.lastPhysState, this.renderPhysState);
    this.accumulator = 0;

    // Start in crisp Chase view (live cameras: Chase / Hood / Road / Orbit / Cinematic)
    this.cameraCtrl.setMode('chase');
    this.cameraCtrl.resetChaseSnap();
    this.phase = 'playing';
    this.menus.openModal('none');
    this.menus.setShowMainMenu(false);
    this.hud.setVisible(this.settings.graphics.showHud);
    this.hud.setShowKeybinds(this.settings.graphics.showKeybinds);
    this.hud.setShowTouch(this.settings.graphics.showTouchControls);
    this.hud.setTouchConfig(this.settings.touch);
    this.hud.setPlaying(true);
    this.input.setGameplayKeysEnabled(true);
    this.syncVisibilityForCamera();

    // Update URL hash cleanly
    window.history.replaceState(null, '', mode === 'sprint' ? '#sprint' : `#rally=${this.track.seedStr}`);

    // Pre-build starting chunks
    this.env.update(0.016, this.track, 0, 0, 0, 0, 0, 0, false, false);
  }

  public pause(): void {
    if (this.phase !== 'playing') return;
    this.phase = 'paused';
    this.hud.setPlaying(false);
    this.input.resetTouchControls();
    this.input.setGameplayKeysEnabled(false);
    this.menus.openModal('pause');
    if (this.mode === 'rally' && this.lastPhysState.distanceM > 20) {
      this.maybeSaveRallyBest(this.lastPhysState.distanceM);
    }
  }

  public resume(): void {
    if (this.phase !== 'paused') return;
    this.phase = 'playing';
    this.hud.setPlaying(true);
    this.menus.openModal('none');
    this.input.setGameplayKeysEnabled(true);
    this.syncVisibilityForCamera();
  }

  public returnToMenu(): void {
    if (this.mode === 'rally' && this.lastPhysState.distanceM > 20) {
      this.maybeSaveRallyBest(this.lastPhysState.distanceM);
    }
    this.phase = 'menu';
    this.menus.openModal('none');
    this.menus.setShowMainMenu(true);
    this.physics.drivetrain = this.settings.drivetrain;
    this.physics.setVehicleSpec(this.settings.selectedCar);
    this.input.setInputMode(this.settings.inputMode);
    this.hud.setPlaying(false);
    this.hud.setVisible(false);
    this.input.resetTouchControls();
    this.input.setGameplayKeysEnabled(false);
    this.physics.reset();
    this.syncVisibilityForCamera();
    window.history.replaceState(null, '', window.location.pathname);
  }

  private maybeSaveRallyBest(meters: number): void {
    const rounded = Math.floor(meters);
    if (rounded > this.lastSavedRally + 15) {
      this.lastSavedRally = rounded;
      if (rounded > this.settings.bestRallyMeters) {
        this.settings.bestRallyMeters = rounded;
        this.isNewRecord = true;
        saveSettings(this.settings);
      }
      recordLeaderboardRun(
        'rally',
        rounded,
        this.settings.playerName,
        this.settings.countryCode,
        this.track.seedStr,
        this.settings.tuning.carColor,
        this.peakSpeedKmh,
        rounded
      );
      if (this.activeRunToken && this.elapsedRunMs >= 2000) {
        const tok = this.activeRunToken;
        this.activeRunToken = null;
        void submitGlobalRun({
          token: tok.token,
          playerName: this.settings.playerName,
          countryCode: this.settings.countryCode,
          mode: 'rally',
          seed: this.track.seedStr,
          value: rounded,
          distanceM: rounded,
          elapsedMs: this.elapsedRunMs,
          peakSpeedKmh: this.peakSpeedKmh,
          carColor: this.settings.tuning.carColor,
        });
      }
    }
  }

  private copyPhysState(src: PhysicsState, dst: PhysicsState): void {
    dst.x = src.x; dst.y = src.y; dst.z = src.z;
    dst.quat.x = src.quat.x; dst.quat.y = src.quat.y; dst.quat.z = src.quat.z; dst.quat.w = src.quat.w;
    dst.heading = src.heading; dst.speedMs = src.speedMs; dst.speedKmh = src.speedKmh;
    dst.forwardSpeedMs = src.forwardSpeedMs; dst.lateralSpeedMs = src.lateralSpeedMs;
    dst.rpm = src.rpm; dst.maxRpm = src.maxRpm; dst.gear = src.gear;
    dst.heaveOffset = src.heaveOffset; dst.pitch = src.pitch; dst.roll = src.roll;
    dst.latG = src.latG; dst.longG = src.longG; dst.steerAngle = src.steerAngle;
    dst.driftAngleDeg = src.driftAngleDeg; dst.driftDistanceM = src.driftDistanceM;
    dst.isDrifting = src.isDrifting; dst.inPuddle = src.inPuddle; dst.surfaceWetness = src.surfaceWetness;
    dst.absActive = src.absActive; dst.tcsActive = src.tcsActive;
    dst.hitObstacle = src.hitObstacle; dst.hitLabel = src.hitLabel;
    dst.distanceM = src.distanceM; dst.currentS = src.currentS; dst.roadHeading = src.roadHeading;
    dst.shiftPulse = src.shiftPulse; dst.shiftDir = src.shiftDir; dst.surfaceTag = src.surfaceTag;
    if (src.wheels.length === dst.wheels.length) {
      for (let i = 0; i < src.wheels.length; i++) {
        const sw = src.wheels[i], dw = dst.wheels[i];
        dw.compression = sw.compression; dw.steerAngle = sw.steerAngle;
        dw.spinAngle = sw.spinAngle; dw.slipRatio = sw.slipRatio; dw.grounded = sw.grounded;
      }
    }
  }

  private lerpAngle(a: number, b: number, t: number): number {
    let d = b - a;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    return a + d * t;
  }

  private interpolatePhysState(a: PhysicsState, b: PhysicsState, alpha: number, dst: PhysicsState): PhysicsState {
    this.copyPhysState(b, dst);
    dst.x = a.x + (b.x - a.x) * alpha;
    dst.y = a.y + (b.y - a.y) * alpha;
    dst.z = a.z + (b.z - a.z) * alpha;
    dst.heading = this.lerpAngle(a.heading, b.heading, alpha);
    dst.roadHeading = this.lerpAngle(a.roadHeading, b.roadHeading, alpha);
    dst.pitch = a.pitch + (b.pitch - a.pitch) * alpha;
    dst.roll = a.roll + (b.roll - a.roll) * alpha;
    dst.heaveOffset = a.heaveOffset + (b.heaveOffset - a.heaveOffset) * alpha;
    dst.steerAngle = a.steerAngle + (b.steerAngle - a.steerAngle) * alpha;
    dst.speedKmh = a.speedKmh + (b.speedKmh - a.speedKmh) * alpha;
    dst.speedMs = a.speedMs + (b.speedMs - a.speedMs) * alpha;
    dst.currentS = a.currentS + (b.currentS - a.currentS) * alpha;
    if (a.wheels.length === b.wheels.length && b.wheels.length === dst.wheels.length) {
      for (let i = 0; i < b.wheels.length; i++) {
        dst.wheels[i].compression = a.wheels[i].compression + (b.wheels[i].compression - a.wheels[i].compression) * alpha;
        dst.wheels[i].steerAngle = a.wheels[i].steerAngle + (b.wheels[i].steerAngle - a.wheels[i].steerAngle) * alpha;
        dst.wheels[i].spinAngle = a.wheels[i].spinAngle + (b.wheels[i].spinAngle - a.wheels[i].spinAngle) * alpha;
      }
    }
    return dst;
  }

  private applyWeather(mode: WeatherMode): void {
    this.gameRenderer.setWeather(mode);
    this.env.setWeather(mode);
    this.carModel.setWeather(mode);
    this.carModel.setLights(this.lightsOn, this.highBeams);
    this.env.setHeadlightLevel(this.lightsOn, this.highBeams);
    this.physics.setWeather(mode);
    if (mode !== 'rain') {
      this.lastPhysState.inPuddle = false;
      this.prevPhysState.inPuddle = false;
      this.renderPhysState.inPuddle = false;
    }
  }

  private cycleWeather(): void {
    const order: WeatherMode[] = ['rain', 'foggy', 'snow', 'clear'];
    this.settings.weather = order[(order.indexOf(this.settings.weather) + 1) % order.length];
    this.applySettings(this.settings);
  }

  private applySettings(s: StoredSettings): void {
    this.settings = s;
    saveSettings(s);
    if (s.selectedCar !== this.carModel.getActiveCarId()) {
      this.physics.setVehicleSpec(s.selectedCar);
      this.cameraCtrl.setCarId(s.selectedCar);
      void this.carModel.setCar(s.selectedCar);
    }
    if (s.tuning.rimStyle !== this.carModel.getActiveRimStyle()) {
      void this.carModel.setRimStyle(s.tuning.rimStyle);
    }
    upsertPlayer({
      name: s.playerName,
      country: s.countryCode,
      carColor: s.tuning.carColor,
      carFinish: s.tuning.carFinish,
    });
    this.gameRenderer.applySettings(s.graphics, s.weather);
    const prof = this.gameRenderer.getProfile();
    this.env.setQuality(
      prof.maxLights,
      s.graphics.foliageDensity,
      s.graphics.roadReflectionScale,
      prof.shadowsEnabled,
      s.graphics.nightShadowMode,
      s.graphics.renderDistance,
      s.graphics.rainCount
    );
    this.applyWeather(s.weather);
    this.carModel.applyTuning(s.tuning);
    this.audio.applySettings(s.audio);
    this.physics.drivetrain = s.drivetrain;
    this.input.setInputMode(s.inputMode);
    this.cameraCtrl.setCarId(s.selectedCar);
    this.hud.setMuted(s.audio.muted);
    this.hud.setShowTouch(s.graphics.showTouchControls);
    this.hud.setTouchConfig(s.touch);
    if (this.phase === 'playing') {
      this.hud.setVisible(s.graphics.showHud);
    }
    // Only apply settings change on Garage switch when car changed
    this.menus.updateSettingsRef(s);
  }

  private cycleLights(): void {
    if (!this.lightsOn) { this.lightsOn = true; this.highBeams = false; }
    else if (!this.highBeams) { this.highBeams = true; }
    else { this.lightsOn = false; this.highBeams = false; }
    this.carModel.setLights(this.lightsOn, this.highBeams);
    this.env.setHeadlightLevel(this.lightsOn, this.highBeams);
  }

  private toggleBlinker(target: 'left' | 'right' | 'hazard'): void {
    this.audio.unlock();
    this.blinker = this.blinker === target ? 'off' : target;
    this.blinkerTimer = 0;
    this.blinkerOn = this.blinker !== 'off';
    if (this.blinkerOn) this.audio.playBlinkerTick(true);
  }

  private togglePostFx(): void {
    this.settings.graphics.postFxEnabled = !this.settings.graphics.postFxEnabled;
    this.applySettings(this.settings);
  }

  private toggleDrivetrain(): void {
    this.settings.drivetrain = this.settings.drivetrain === 'rwd' ? 'awd' : 'rwd';
    this.applySettings(this.settings);
  }

  private cycleResPreset(): void {
    const order = ['1080p', '720p', 'low'] as const;
    const g = this.settings.graphics;
    const next = order[(order.indexOf(g.resPreset) + 1) % order.length];
    g.resPreset = next;
    if (next === '1080p') {
      g.preset = 'high'; g.renderScale = 1.0; g.renderDistance = 360; g.roadReflectionScale = 0.42;
      g.nightShadowMode = 'dynamic'; g.foliageDensity = 0.90; g.rainCount = 2200;
      g.bloomEnabled = true; g.lensDistortionEnabled = true; g.aa = '2x';
    } else if (next === '720p') {
      g.preset = 'medium'; g.renderScale = 0.85; g.renderDistance = 300; g.roadReflectionScale = 0.30;
      g.nightShadowMode = 'dynamic'; g.foliageDensity = 0.72; g.rainCount = 1500;
      g.bloomEnabled = true; g.lensDistortionEnabled = false; g.aa = '2x';
    } else {
      g.preset = 'low'; g.renderScale = 0.75; g.renderDistance = 200; g.roadReflectionScale = 0;
      g.nightShadowMode = 'ao'; g.foliageDensity = 0.48; g.rainCount = 800;
      g.bloomEnabled = false; g.lensDistortionEnabled = false; g.aa = 'off';
    }
    this.applySettings(this.settings);
  }

  private toggleFullscreen(): void {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  }

  private async handleExportReplayMp4(opts: ExportOptions): Promise<void> {
    const frames = this.replay.getFrames();
    if (frames.length < 2) throw new Error('Drive a few seconds with Replay Capture enabled first.');
    this.exportBusy = true;
    const prevHudVis = this.settings.graphics.showHud;
    const prevCamMode = this.cameraCtrl.mode;
    const prevCar = this.carModel.getActiveCarId();
    const prevWeather = this.settings.weather;
    const prevModal = this.menus.getActiveModal();

    try {
      this.hud.setVisible(opts.includeHud);
      this.cameraCtrl.setMode(opts.camera);
      const result = await exportReplayToMp4(
        this.canvas,
        frames,
        opts,
        (simT, dt, st) => {
          const rf = sampleReplayAt(frames, simT, st);
          if (rf.weather !== this.settings.weather) this.applyWeather(rf.weather);
          this.carModel.sync(st, rf.braking, rf.reverse, rf.lightsOn, rf.blinker, rf.blinkerOn, dt);
          const pc = this.carModel.getWheelContactPatches(this.wheelPatches);
          this.env.update(
            dt, this.track, st.currentS, st.x, st.y, st.z, st.heading,
            st.speedMs, st.inPuddle, st.isDrifting, st.surfaceTag, rf.braking ? 1 : 0,
            pc >= 4 ? this.wheelPatches : undefined
          );
          const curv = this.track.sampleAtS(st.currentS).curvature;
          this.cameraCtrl.update(
            dt, simT, st,
            { throttle: 0, brake: 0, steer: 0, handbrake: 0, lookDeltaX: 0, lookDeltaY: 0, wheelDelta: 0, zoomHeld: false, isDragging: false },
            false,
            (cx, cz) => {
              const p = this.track.project(cx, cz, st.currentS);
              const absL = Math.abs(p.lateral);
              if (absL <= 4.35) return p.sample.y;
              return p.sample.y + getTerrainHeightOffset(p.sample.s, absL, p.lateral >= 0 ? 1 : -1);
            },
            curv
          );
          this.env.setChunksVisibleNear(st.x, st.z, 120);
          this.gameRenderer.updateEnvironmentProbe(st.x, st.y, st.z, this.carModel.root);
          this.env.renderRoadReflection(this.gameRenderer.renderer, this.gameRenderer.camera, st.y, this.carModel.root);
          this.env.cullChunksForCamera(this.gameRenderer.camera);
          this.gameRenderer.render(st.speedKmh, st.steerAngle, dt, opts.camera === 'chase' ? 5.4 : 0);
        },
        this.renderPhysState
      );

      const url = URL.createObjectURL(result.blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = result.filename;
      a.click();
      if (this.recRevokeTimer !== null) window.clearTimeout(this.recRevokeTimer);
      this.recRevokeTimer = window.setTimeout(() => {
        URL.revokeObjectURL(url);
        this.recRevokeTimer = null;
      }, 6000);
      console.info('[+4°] Exported MP4 replay:', {
        filename: result.filename,
        bytes: result.blob.size,
        width: result.width,
        height: result.height,
        fps: result.fps,
        frames: result.frameCount,
        codec: result.codec,
      });
    } finally {
      this.exportBusy = false;
      this.cameraCtrl.setMode(prevCamMode);
      if (prevCar !== this.carModel.getActiveCarId()) await this.carModel.setCar(prevCar);
      this.applyWeather(prevWeather);
      this.hud.setVisible(this.phase === 'playing' && prevHudVis);
      if (prevModal === 'export') this.menus.openModal('export');
    }
  }

  public async showcaseSet(
    carId: typeof this.settings.selectedCar,
    weather: WeatherMode,
    shot: CinematicShotKind,
    progress01: number,
    speedMs = 18,
    shake?: { x?: number; y?: number; roll?: number },
    brakingOverride?: boolean,
    sStart = 42,
    sSpan = 55
  ): Promise<void> {
    if (this.carModel.getActiveCarId() !== carId) {
      this.settings.selectedCar = carId;
      this.physics.setVehicleSpec(carId);
      this.cameraCtrl.setCarId(carId);
      await this.carModel.setCar(carId);
    }
    this.applyWeather(weather);
    const sp = this.track.sampleAtS(sStart + progress01 * sSpan);
    const st = this.renderPhysState;
    const isBraking = brakingOverride ?? shot === 'long-lens-brake';
    st.x = sp.x; st.y = sp.y; st.z = sp.z; st.heading = sp.heading;
    st.currentS = sp.s; st.roadHeading = sp.heading;
    st.speedMs = speedMs; st.speedKmh = speedMs * 3.6;
    st.pitch = isBraking ? -0.024 : 0.011;
    st.roll = sp.curvature * speedMs * 0.04;
    st.longG = isBraking ? -0.84 : 0.36;
    st.latG = sp.curvature * speedMs * 0.14;
    st.inPuddle = weather === 'rain';
    st.surfaceWetness = weather === 'clear' ? 0.08 : weather === 'foggy' ? 0.46 : weather === 'snow' ? 0.62 : 0.90;
    for (let i = 0; i < 4; i++) {
      st.wheels[i].spinAngle = -(progress01 * 38);
      st.wheels[i].steerAngle = sp.curvature * 14;
      st.wheels[i].compression = isBraking && i < 2 ? 0.036 : 0.01;
    }
    this.carModel.sync(st, isBraking, false, true, 'off', false, 0.0417);
    const pc = this.carModel.getWheelContactPatches(this.wheelPatches);
    this.env.update(0.0417, this.track, st.currentS, st.x, st.y, st.z, st.heading, speedMs, st.inPuddle, false, 'road', isBraking ? 1 : 0, pc >= 4 ? this.wheelPatches : undefined);
    this.cameraCtrl.updateCinematicShot(0.0417, st, sp.curvature, shot, progress01, (cx, cz) => {
      const p = this.track.project(cx, cz, st.currentS);
      return Math.abs(p.lateral) <= 4.35 ? p.sample.y : p.sample.y + getTerrainHeightOffset(p.sample.s, Math.abs(p.lateral), p.lateral >= 0 ? 1 : -1);
    });
    // Motivated, showcase-only low-frequency camera shake (never affects normal gameplay cameras!)
    if (shake && ((shake.x ?? 0) !== 0 || (shake.y ?? 0) !== 0 || (shake.roll ?? 0) !== 0)) {
      this.gameRenderer.camera.position.x += shake.x ?? 0;
      this.gameRenderer.camera.position.y += shake.y ?? 0;
      if (shake.roll) this.gameRenderer.camera.rotateZ(shake.roll);
    }
    this.env.setChunksVisibleNear(st.x, st.z, 132);
    this.gameRenderer.updateEnvironmentProbe(st.x, st.y, st.z, this.carModel.root);
    this.env.renderRoadReflection(this.gameRenderer.renderer, this.gameRenderer.camera, st.y, this.carModel.root);
    this.env.cullChunksForCamera(this.gameRenderer.camera);
    this.gameRenderer.render(st.speedKmh, st.steerAngle, 0.0417, 0);
  }

  private toggleRecording(): void {
    if (this.isRecording && !this.replay.isRecording()) {
      this.mediaRecorder?.stop();
      this.isRecording = false;
      return;
    }
    if (typeof MediaRecorder === 'undefined' || !this.canvas.captureStream) return;
    try {
      // Detect genuine MP4 container support first; NEVER mislabel WebM as .mp4!
      const mp4Mime = ['video/mp4;codecs=avc1.42E01E', 'video/mp4'].find((m) => MediaRecorder.isTypeSupported(m));
      const webmMime = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8'].find((m) => MediaRecorder.isTypeSupported(m));
      const chosenMime = mp4Mime ?? webmMime;
      if (!chosenMime) return;
      const ext = mp4Mime ? 'mp4' : 'webm';
      const stream = this.canvas.captureStream(30);
      this.recStream = stream;
      const mr = new MediaRecorder(stream, { mimeType: chosenMime, videoBitsPerSecond: 4_000_000 });
      this.recChunks = [];
      mr.ondataavailable = (e) => {
        if (e.data.size > 0) this.recChunks.push(e.data);
      };
      mr.onstop = () => {
        const blob = new Blob(this.recChunks, { type: chosenMime });
        this.recChunks = [];
        stream.getTracks().forEach((t) => t.stop());
        if (this.recStream === stream) this.recStream = null;
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `plus4-${this.mode}-${Date.now()}.${ext}`;
        a.click();
        if (this.recRevokeTimer !== null) window.clearTimeout(this.recRevokeTimer);
        this.recRevokeTimer = window.setTimeout(() => {
          URL.revokeObjectURL(url);
          this.recRevokeTimer = null;
        }, 4000);
      };
      mr.start();
      this.mediaRecorder = mr;
      this.isRecording = true;
    } catch {
      this.recStream?.getTracks().forEach((t) => t.stop());
      this.recStream = null;
      this.isRecording = false;
    }
  }

  private loop = (now: number): void => {
    this.rafId = requestAnimationFrame(this.loop);

    // Optional FPS limiter
    const limit = this.settings.graphics.fpsLimit;
    if (limit > 0) {
      const minDelta = 1000 / limit;
      if (now - this.lastRenderStamp < minDelta - 1.5) return;
      this.lastRenderStamp = now;
    }

    const wallDeltaMs = Math.max(1, now - this.lastFrameTime);
    const rawDt = Math.min(0.05, Math.max(0.001, wallDeltaMs / 1000));
    this.lastFrameTime = now;
    // Measure unclamped real FPS / frame time so presets below 20 FPS are reported accurately!
    const instFps = 1000 / Math.min(2000, wallDeltaMs);
    this.fpsSmooth = this.fpsSmooth * 0.90 + instFps * 0.10;
    this.totalTimeSec += rawDt;

    const inputState = this.input.sample();

    const tFrameStart = performance.now();
    let physMs = 0;
    const fixedDt = 1 / 60;
    if (this.phase === 'playing') {
      this.elapsedRunMs += rawDt * 1000;

      // Fixed 60Hz sub-step physics + smooth alpha interpolation; clamp excess catch-up after tab pauses!
      this.accumulator += rawDt;
      let steps = 0;
      const tPhysStart = performance.now();
      while (this.accumulator >= fixedDt && steps < 4) {
        this.copyPhysState(this.lastPhysState, this.prevPhysState);
        const stepOut = this.physics.step(fixedDt, inputState, this.track);
        this.copyPhysState(stepOut, this.lastPhysState);
        this.accumulator -= fixedDt;
        steps++;
      }
      if (this.accumulator > fixedDt * 2) this.accumulator = fixedDt;
      physMs = performance.now() - tPhysStart;

      if (this.lastPhysState.speedKmh > this.peakSpeedKmh) this.peakSpeedKmh = this.lastPhysState.speedKmh;
      if (this.mode === 'rally' && this.lastPhysState.distanceM > this.settings.bestRallyMeters) {
        this.isNewRecord = true;
      }

      // Check Sprint finish
      if (this.mode === 'sprint' && this.lastPhysState.distanceM >= SPRINT_DISTANCE_M) {
        this.phase = 'finished';
        this.input.setGameplayKeysEnabled(false);
        const rec = this.settings.bestSprintMs === null || this.elapsedRunMs < this.settings.bestSprintMs;
        if (rec) {
          this.settings.bestSprintMs = this.elapsedRunMs;
          saveSettings(this.settings);
        }
        recordLeaderboardRun(
          'sprint',
          this.elapsedRunMs,
          this.settings.playerName,
          this.settings.countryCode,
          this.track.seedStr,
          this.settings.tuning.carColor,
          this.peakSpeedKmh,
          SPRINT_DISTANCE_M
        );
        if (this.activeRunToken) {
          const tok = this.activeRunToken;
          this.activeRunToken = null;
          void submitGlobalRun({
            token: tok.token,
            playerName: this.settings.playerName,
            countryCode: this.settings.countryCode,
            mode: 'sprint',
            seed: this.track.seedStr,
            value: this.elapsedRunMs,
            distanceM: SPRINT_DISTANCE_M,
            elapsedMs: this.elapsedRunMs,
            peakSpeedKmh: this.peakSpeedKmh,
            carColor: this.settings.tuning.carColor,
          });
        }
        this.menus.openFinish('sprint', this.elapsedRunMs, SPRINT_DISTANCE_M, rec);
      }

      this.physics.syncNearbyColliders(this.track, this.lastPhysState.currentS);
    }

    const alpha = this.phase === 'playing' ? Math.max(0, Math.min(1, this.accumulator / fixedDt)) : 1;
    const st = this.phase === 'playing'
      ? this.interpolatePhysState(this.prevPhysState, this.lastPhysState, alpha, this.renderPhysState)
      : this.lastPhysState;
    const stereo = this.audio.getStereoState();

    // 1.35 Hz authentic blinker relay cycle + mechanical tick-tock audio
    if (this.blinker !== 'off') {
      this.blinkerTimer += rawDt;
      if (this.blinkerTimer >= 0.37) {
        this.blinkerTimer = 0;
        this.blinkerOn = !this.blinkerOn;
        if (this.phase === 'playing') this.audio.playBlinkerTick(this.blinkerOn);
      }
    } else {
      this.blinkerOn = false;
    }

    if (this.exportBusy) return;
    const isShowcaseCapture = window.location.search.includes('showcase=1');
    if (isShowcaseCapture && this.phase === 'menu') {
      return;
    }
    const activeModal = this.menus.getActiveModal();
    const menuVideoMode = !isShowcaseCapture && this.phase === 'menu' && activeModal !== 'settings' && activeModal !== 'leaderboard' && activeModal !== 'export';
    this.menus.setMenuVideoVisible(menuVideoMode);
    if (menuVideoMode) {
      return;
    }

    if (this.phase === 'playing' && this.replay.isRecording()) {
      this.replay.push(
        this.totalTimeSec,
        this.lastPhysState,
        inputState.brake > 0.1 || inputState.handbrake > 0.1,
        this.lastPhysState.gear === -1,
        this.lightsOn,
        this.highBeams,
        this.blinker,
        this.blinkerOn,
        this.carModel.getActiveCarId(),
        this.settings.weather
      );
    }

    // Update vehicle rig first so wheel contact patches reflect the EXACT active car + suspension state!
    this.carModel.sync(st, inputState.brake > 0.1 || inputState.handbrake > 0.1, st.gear === -1, this.lightsOn, this.blinker, this.blinkerOn, rawDt);
    const patchCount = this.carModel.getWheelContactPatches(this.wheelPatches);

    // Update road chunks using REAL track arc-length `st.currentS` + per-wheel spray origins
    this.env.update(
      rawDt,
      this.track,
      st.currentS,
      st.x,
      st.y,
      st.z,
      st.heading,
      this.phase === 'playing' ? st.speedMs : 0,
      st.inPuddle,
      st.isDrifting,
      st.surfaceTag,
      this.phase === 'playing' ? inputState.brake : 0,
      patchCount >= 4 ? this.wheelPatches : undefined
    );

    // Camera update (pass live track curvature for motivated Cinematic director shots!)
    const activeCurv = this.track.sampleAtS(st.currentS).curvature;
    this.cameraCtrl.update(rawDt, this.totalTimeSec, st, inputState, this.phase === 'menu', (cx, cz) => {
      const p = this.track.project(cx, cz, st.currentS);
      const absL = Math.abs(p.lateral);
      if (absL <= 4.35) return p.sample.y;
      return p.sample.y + getTerrainHeightOffset(p.sample.s, absL, p.lateral >= 0 ? 1 : -1);
    }, activeCurv);

    // Audio update
    this.audio.update({
      rpm: st.rpm,
      maxRpm: st.maxRpm,
      speedKmh: st.speedKmh,
      throttle: inputState.throttle,
      gear: st.gear,
      isDrifting: st.isDrifting,
      driftAngleDeg: st.driftAngleDeg,
      inPuddle: st.inPuddle,
      inCockpit: false,
      wiperPhase: 0,
      wipersOn: this.wipersOn,
      weather: this.settings.weather,
      paused: this.phase !== 'playing',
    });

    const tRenderStart = performance.now();
    // Only un-cull surrounding chunks on frames where the reflection probe or planar mirror actually executes!
    const needProbe = this.gameRenderer.shouldUpdateProbe();
    const needRefl = this.env.shouldRenderReflection();
    let probeRan = false;
    let reflRan = false;
    if (needProbe || needRefl) {
      this.env.setChunksVisibleNear(st.x, st.z, needRefl ? 132 : 96);
      if (needProbe) probeRan = this.gameRenderer.updateEnvironmentProbe(st.x, st.y, st.z, this.carModel.root);
      if (needRefl) reflRan = this.env.renderRoadReflection(this.gameRenderer.renderer, this.gameRenderer.camera, st.y, this.carModel.root);
    }

    // Strict forward-only chunk culling for the main camera pass
    this.env.cullChunksForCamera(this.gameRenderer.camera);

    // Main render pass (updates shadow maps strictly once per frame!)
    this.gameRenderer.render(
      st.speedKmh,
      st.steerAngle,
      rawDt,
      this.phase === 'playing' ? (this.cameraCtrl.mode === 'road' ? 6.8 : 5.4) : 0
    );
    const renderMs = performance.now() - tRenderStart;
    const cpuUpdateMs = tRenderStart - tFrameStart;
    const stats = this.gameRenderer.getPerfStats();
    (window as unknown as { __plus4Perf?: Record<string, unknown> }).__plus4Perf = {
      fps: Math.round(this.fpsSmooth),
      frameMs: +(1000 / Math.max(1, this.fpsSmooth)).toFixed(1),
      cpuUpdateMs: +cpuUpdateMs.toFixed(2),
      physicsMs: +physMs.toFixed(2),
      renderMs: +renderMs.toFixed(2),
      drawCalls: stats.drawCalls,
      triangles: stats.triangles,
      geometries: stats.geometries,
      textures: stats.textures,
      res: `${stats.width}x${stats.height}`,
      preset: this.settings.graphics.preset,
      scale: this.settings.graphics.renderScale,
      shadows: stats.shadows,
      probeRan,
      reflRan,
      car: this.settings.selectedCar,
      weather: this.settings.weather,
    };
    if (this.perfEl && (++this.perfTick % 8 === 0)) {
      this.perfEl.style.display = 'block';
      this.perfEl.textContent =
        `${Math.round(this.fpsSmooth)} FPS (${(1000 / Math.max(1, this.fpsSmooth)).toFixed(1)} ms)\n` +
        `cpu ${cpuUpdateMs.toFixed(1)} | phys ${physMs.toFixed(1)} | rnd ${renderMs.toFixed(1)} ms\n` +
        `dc ${stats.drawCalls} | tri ${(stats.triangles / 1000).toFixed(0)}k | geo ${stats.geometries} | tex ${stats.textures}\n` +
        `${stats.width}x${stats.height} (${this.settings.graphics.preset}) sh:${stats.shadows ? 'on' : 'off'}`;
    }

    // Update live FPS readout inside settings modal if open
    this.menus.updatePerfStat(Math.round(this.fpsSmooth), 1000 / Math.max(1, this.fpsSmooth));

    // Update HUD telemetry
    if (this.phase === 'playing') {
      let roadAngleOffsetRad = st.heading - st.roadHeading;
      while (roadAngleOffsetRad > Math.PI) roadAngleOffsetRad -= Math.PI * 2;
      while (roadAngleOffsetRad < -Math.PI) roadAngleOffsetRad += Math.PI * 2;
      const snap: TelemetrySnapshot = {
        speedKmh: st.speedKmh,
        speedMs: st.speedMs,
        rpm: st.rpm,
        maxRpm: st.maxRpm,
        gear: st.gear,
        throttle: inputState.throttle,
        brake: inputState.brake,
        steer: inputState.steer,
        handbrake: inputState.handbrake,
        driftAngleDeg: st.driftAngleDeg,
        driftDistanceM: st.driftDistanceM,
        isDrifting: st.isDrifting,
        distanceM: st.distanceM,
        elapsedMs: this.elapsedRunMs,
        sprintTargetM: SPRINT_DISTANCE_M,
        mode: this.mode,
        seed: this.track.seedStr,
        pacenote: this.track.getPacenote(st.currentS),
        hitObstacle: st.hitObstacle,
        hitLabel: st.hitLabel,
        wipersOn: this.wipersOn,
        lightsOn: this.lightsOn,
        highBeams: this.highBeams,
        blinker: this.blinker,
        blinkerOn: this.blinkerOn,
        cameraMode: this.cameraCtrl.mode,
        isRecording: this.isRecording,
        isNewRecord: this.isNewRecord,
        postFxEnabled: this.settings.graphics.postFxEnabled,
        drivetrain: this.settings.drivetrain,
        resPreset: this.settings.graphics.resPreset,
        fps: Math.round(this.fpsSmooth),
        frameMs: Math.round((1000 / Math.max(1, this.fpsSmooth)) * 10) / 10,
        latG: st.latG,
        longG: st.longG,
        inPuddle: st.inPuddle,
        absActive: st.absActive,
        tcsActive: st.tcsActive,
        surfaceWetness: st.surfaceWetness,
        snowAccum: this.carModel.getSnowAccum(),
        weather: this.settings.weather,
        sprintRibbon: this.track.getSprintRibbon(st.currentS, st.x, st.z, st.heading),
        progressHeading: st.heading,
        roadAngleOffsetRad,
      };
      this.hud.update(snap, this.settings.bestRallyMeters, this.settings.bestSprintMs);
    }
  };

  public dispose(): void {
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('pointerdown', this.onUnlockAudio);
    window.removeEventListener('keydown', this.onUnlockAudio);
    window.removeEventListener('keydown', this.onQuickCamKey);
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try { this.mediaRecorder.stop(); } catch { /* ignore */ }
    }
    this.recStream?.getTracks().forEach((t) => t.stop());
    this.recStream = null;
    if (this.recRevokeTimer !== null) {
      window.clearTimeout(this.recRevokeTimer);
      this.recRevokeTimer = null;
    }
    this.perfEl?.remove();
    this.perfEl = null;
    this.menus.dispose();
    this.carModel.dispose();
    this.input.dispose();
    this.audio.dispose();
    this.physics.dispose();
    this.env.dispose();
    this.gameRenderer.dispose();
  }
}
