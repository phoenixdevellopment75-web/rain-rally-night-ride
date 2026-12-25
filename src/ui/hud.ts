import { formatTimeMs } from '../storage';
import { DEFAULT_TOUCH_CONFIG, type Pacenote, type TelemetrySnapshot, type TouchControlsConfig } from '../types';

export interface HudActions {
  onCycleCamera: () => void;
  onToggleMute: () => void;
  onToggleFullscreen: () => void;
  onTogglePause: () => void;
  onToggleRecord: () => void;
  onToggleLights: () => void;
  onToggleWipers: () => void;
  onToggleLeftBlinker: () => void;
  onToggleRightBlinker: () => void;
  onToggleHazard: () => void;
  onTogglePostFx: () => void;
  onToggleDrivetrain: () => void;
  onCycleResPreset: () => void;
  onCycleWeather: () => void;
  onOpenTune: () => void;
  onTouchChange: (partial: { throttle?: number; brake?: number; steer?: number; handbrake?: number }) => void;
}

function pacenoteSvg(dir: Pacenote['direction']): string {
  switch (dir) {
    case 'straight':
      return `<path d="M12 20V5M8 9l4-4 4 4"/>`;
    case 'left':
      return `<path d="M16 20v-6a4 4 0 0 0-4-4H6M10 6l-4 4 4 4"/>`;
    case 'right':
      return `<path d="M8 20v-6a4 4 0 0 1 4-4h6M14 6l4 4-4 4"/>`;
    case 'sharp-left':
      return `<path d="M17 20V9H7M11 5L7 9l4 4"/>`;
    case 'sharp-right':
      return `<path d="M7 20V9h10M13 5l4 4-4 4"/>`;
    case 'hairpin-left':
      return `<path d="M17 20V10a5 5 0 0 0-10 0v5M3 12l4 4 4-4"/>`;
    case 'hairpin-right':
      return `<path d="M7 20V10a5 5 0 0 1 10 0v5M13 12l4 4 4-4"/>`;
  }
}

export class HudOverlay {
  public readonly el: HTMLDivElement;
  private modeIconEl: HTMLElement;
  private distEl: HTMLElement;
  private timeEl: HTMLElement;
  private progressFill: HTMLElement;
  private progressMarker: HTMLElement;
  private bestEl: HTMLElement;
  private paceArrow: SVGSVGElement;
  private paceDist: HTMLElement;
  private paceSpd: HTMLElement;
  private rpmArc: SVGCircleElement;
  private gearEl: HTMLElement;
  private speedEl: HTMLElement;
  private rightEl: HTMLElement;
  private keybindEl: HTMLElement;
  private camBtn: HTMLButtonElement;
  private resBtn: HTMLButtonElement;
  private fpsPillEl: HTMLElement;
  private wxBtn: HTMLButtonElement;
  private tuneBtn: HTMLButtonElement;
  private fxBtn: HTMLButtonElement;
  private drvBtn: HTMLButtonElement;
  private recBtn: HTMLButtonElement;
  private muteBtn: HTMLButtonElement;
  private ribbonCanvas: HTMLCanvasElement;
  private ribbonCtx: CanvasRenderingContext2D;
  private lightsBtn: HTMLButtonElement;
  private leftBlinkBtn: HTMLButtonElement;
  private rightBlinkBtn: HTMLButtonElement;
  private hazardBtn: HTMLButtonElement;
  private touchEl: HTMLDivElement;
  private rotatePromptEl: HTMLDivElement;
  private touchConfig: TouchControlsConfig = { ...DEFAULT_TOUCH_CONFIG };
  private touchVisible = false;
  private isPlaying = false;
  private rotateDismissed = false;
  private releaseAllTouch = (): void => {};
  private readonly circumference = 2 * Math.PI * 23;

  constructor(actions: HudActions) {
    this.el = document.createElement('div');
    this.el.className = 'hud';
    this.el.innerHTML = `
      <div class="hud-top-left">
        <div class="hud-dist-row">
          <span class="hud-mode-icon" data-el="mode-icon">∞</span>
          <span class="hud-dist" data-el="dist">0 m</span>
          <span class="hud-time" data-el="time">0:00.00</span>
        </div>
        <div class="hud-progress-track">
          <div class="hud-progress-fill" data-el="prog-fill"></div>
          <div class="hud-progress-marker" data-el="prog-marker" style="display:none"></div>
        </div>
        <div class="hud-best-label" data-el="best">BEST 0 M</div>
      </div>

      <div class="hud-pacenote">
        <svg class="pacenote-arrow" viewBox="0 0 24 24" data-el="pace-arrow">${pacenoteSvg('straight')}</svg>
        <div class="pacenote-text">
          <span class="pacenote-dist" data-el="pace-dist">Flat</span>
          <span class="pacenote-spd" data-el="pace-spd">≈ 120 km/h</span>
        </div>
      </div>

      <div class="hud-top-right">
        <span class="pill-btn hud-cam-pill hud-fps-pill" data-el="fps-pill" title="Frame rate">60 FPS</span>
        <button class="pill-btn hud-cam-pill" data-el="res-btn" title="Graphics preset">720p</button>
        <button class="pill-btn hud-cam-pill" data-el="fx-btn" title="Post-processing (B)">FX</button>
        <button class="pill-btn hud-cam-pill" data-el="drv-btn" title="Drivetrain">RWD</button>
        <button class="pill-btn hud-cam-pill" data-el="cam-btn" title="Camera (C)">Chase</button>
        <button class="icon-btn" data-el="rec-btn" title="Replay / MP4 (V)" aria-label="Replay and export">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/></svg>
        </button>
        <button class="icon-btn" data-el="mute-btn" title="Mute (M)" aria-label="Toggle mute">
          <svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a9 9 0 0 1 0 14"/></svg>
        </button>
        <button class="icon-btn" data-el="fs-btn" title="Fullscreen (F)" aria-label="Toggle fullscreen">
          <svg viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
        </button>
        <button class="icon-btn" data-el="pause-btn" title="Pause (Esc)" aria-label="Pause">
          <svg viewBox="0 0 24 24"><line x1="9" y1="6" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="18"/></svg>
        </button>
      </div>

      <div class="hud-bottom-left">
        <div>
          <div class="minimap-wrap">
            <canvas class="hud-ribbon-canvas" width="396" height="256" data-el="ribbon"></canvas>
          </div>
          <div class="hud-light-controls">
            <button class="mini-pill" data-el="left-blink" title="Left signal (Z)" aria-label="Left signal">◄</button>
            <button class="mini-pill" data-el="lights-btn" title="Lights (L)">LOW</button>
            <button class="mini-pill" data-el="hazard-btn" title="Hazards (T)" aria-label="Hazards">⚠</button>
            <button class="mini-pill" data-el="right-blink" title="Right signal (X)" aria-label="Right signal">►</button>
            <button class="mini-pill" data-el="wx-btn" title="Weather (G)">RAIN</button>
            <button class="mini-pill" data-el="tune-btn" title="Paint and rims">TUNE</button>
          </div>
        </div>
        <div class="hud-cluster">
          <div class="rpm-ring" style="position:relative;width:54px;height:54px;display:flex;align-items:center;justify-content:center">
            <svg viewBox="0 0 54 54" style="width:54px;height:54px;transform:rotate(-90deg)">
              <circle cx="27" cy="27" r="23" stroke="rgba(242,240,236,0.14)" stroke-width="2.5" fill="none"/>
              <circle data-el="rpm-arc" cx="27" cy="27" r="23" stroke="#d87a38" stroke-width="2.5" fill="none" stroke-linecap="round"/>
            </svg>
            <span class="rpm-gear" data-el="gear" style="position:absolute;font-family:var(--font-mono);font-size:18px;font-weight:500">1</span>
          </div>
          <div style="display:flex;align-items:baseline;gap:6px;font-variant-numeric:tabular-nums">
            <span class="hud-speed-num" data-el="speed" style="font-size:44px;font-weight:300;line-height:1">0</span>
            <span class="hud-speed-unit" style="font-family:var(--font-mono);font-size:10px;color:var(--text-dim)">KM/H</span>
          </div>
        </div>
      </div>

      <div class="hud-bottom-right" data-el="right-info"></div>

      <div class="hud-keybinds" data-el="keybinds">
        <span><kbd>WASD</kbd>Drive</span>
        <span><kbd>Space</kbd>Brake</span>
        <span><kbd>C</kbd>Cam</span>
        <span><kbd>G</kbd>Weather</span>
        <span><kbd>L</kbd>Lights</span>
        <span><kbd>V</kbd>Replay</span>
        <span><kbd>H</kbd>HUD</span>
      </div>

      <div class="touch-controls" data-el="touch" data-steer="buttons" data-layout="right-gas" style="display:none">
        <div class="touch-steer-zone">
          <div class="touch-group touch-steer-buttons" data-tz="buttons">
            <button class="touch-btn touch-steer-btn" data-t="left" aria-label="Steer Left">◀</button>
            <button class="touch-btn touch-steer-btn" data-t="right" aria-label="Steer Right">▶</button>
          </div>
          <div class="touch-wheel" data-tz="wheel" role="slider" aria-label="Steering wheel" aria-valuemin="-100" aria-valuemax="100" aria-valuenow="0">
            <svg class="touch-wheel-svg" viewBox="0 0 120 120" data-el="wheel-svg">
              <circle cx="60" cy="60" r="50" fill="none" stroke="rgba(242,240,236,0.22)" stroke-width="11"/>
              <circle cx="60" cy="60" r="50" fill="none" stroke="rgba(242,240,236,0.72)" stroke-width="2"/>
              <rect x="56" y="4" width="8" height="14" rx="2" fill="#d87a38"/>
              <path d="M16 62 L46 62 M74 62 L104 62 M60 72 L60 105" stroke="rgba(242,240,236,0.55)" stroke-width="8" stroke-linecap="round"/>
              <circle cx="60" cy="62" r="14" fill="#13161b" stroke="rgba(242,240,236,0.35)" stroke-width="2"/>
            </svg>
          </div>
          <div class="touch-joystick" data-tz="joystick" role="slider" aria-label="Steering joystick" aria-valuemin="-100" aria-valuemax="100" aria-valuenow="0">
            <div class="touch-joy-axis"></div>
            <div class="touch-joy-knob" data-el="joy-knob"></div>
          </div>
        </div>

        <div class="touch-quick">
          <button class="touch-mini" data-ta="cam" aria-label="Cycle camera">CAM</button>
          <button class="touch-mini" data-ta="lgt" aria-label="Toggle headlights">LGT</button>
          <button class="touch-mini" data-ta="wx" aria-label="Cycle weather">WX</button>
        </div>

        <div class="touch-group touch-pedals">
          <button class="touch-btn hb" data-t="hb" aria-label="Handbrake">HB</button>
          <button class="touch-btn brk" data-t="brake" aria-label="Brake or reverse"><span>BRAKE</span><small>REV</small></button>
          <button class="touch-btn gas" data-t="gas" aria-label="Accelerate"><span>GAS</span><small>GO</small></button>
        </div>
      </div>

      <div class="rotate-prompt" data-el="rotate-prompt" style="display:none">
        <div class="rotate-card">
          <svg viewBox="0 0 24 24" class="rotate-icon" aria-hidden="true">
            <rect x="7" y="2" width="10" height="20" rx="2"/>
            <line x1="12" y1="18" x2="12" y2="18.01"/>
          </svg>
          <div class="rotate-title">Rotate to landscape</div>
          <p class="rotate-sub">Landscape gives full road visibility and room for both thumbs.</p>
          <button class="secondary-btn rotate-dismiss" data-el="rotate-dismiss">Continue in portrait</button>
        </div>
      </div>
    `;

    this.modeIconEl = this.el.querySelector('[data-el="mode-icon"]')!;
    this.distEl = this.el.querySelector('[data-el="dist"]')!;
    this.timeEl = this.el.querySelector('[data-el="time"]')!;
    this.progressFill = this.el.querySelector('[data-el="prog-fill"]')!;
    this.progressMarker = this.el.querySelector('[data-el="prog-marker"]')!;
    this.bestEl = this.el.querySelector('[data-el="best"]')!;
    this.paceArrow = this.el.querySelector('[data-el="pace-arrow"]')!;
    this.paceDist = this.el.querySelector('[data-el="pace-dist"]')!;
    this.paceSpd = this.el.querySelector('[data-el="pace-spd"]')!;
    this.rpmArc = this.el.querySelector('[data-el="rpm-arc"]')!;
    this.gearEl = this.el.querySelector('[data-el="gear"]')!;
    this.speedEl = this.el.querySelector('[data-el="speed"]')!;
    this.rightEl = this.el.querySelector('[data-el="right-info"]')!;
    this.keybindEl = this.el.querySelector('[data-el="keybinds"]')!;
    this.camBtn = this.el.querySelector('[data-el="cam-btn"]')!;
    this.resBtn = this.el.querySelector('[data-el="res-btn"]')!;
    this.fpsPillEl = this.el.querySelector('[data-el="fps-pill"]')!;
    this.wxBtn = this.el.querySelector('[data-el="wx-btn"]')!;
    this.tuneBtn = this.el.querySelector('[data-el="tune-btn"]')!;
    this.fxBtn = this.el.querySelector('[data-el="fx-btn"]')!;
    this.drvBtn = this.el.querySelector('[data-el="drv-btn"]')!;
    this.recBtn = this.el.querySelector('[data-el="rec-btn"]')!;
    this.muteBtn = this.el.querySelector('[data-el="mute-btn"]')!;
    this.ribbonCanvas = this.el.querySelector('[data-el="ribbon"]')!;
    this.ribbonCtx = this.ribbonCanvas.getContext('2d')!;
    this.lightsBtn = this.el.querySelector('[data-el="lights-btn"]')!;
    this.leftBlinkBtn = this.el.querySelector('[data-el="left-blink"]')!;
    this.rightBlinkBtn = this.el.querySelector('[data-el="right-blink"]')!;
    this.hazardBtn = this.el.querySelector('[data-el="hazard-btn"]')!;
    this.touchEl = this.el.querySelector('[data-el="touch"]')!;
    this.rotatePromptEl = this.el.querySelector('[data-el="rotate-prompt"]')!;

    this.rpmArc.style.strokeDasharray = `${this.circumference}`;
    this.rpmArc.style.strokeDashoffset = `${this.circumference}`;

    this.camBtn.addEventListener('click', actions.onCycleCamera);
    this.wxBtn.addEventListener('click', actions.onCycleWeather);
    this.tuneBtn.addEventListener('click', actions.onOpenTune);
    this.resBtn.addEventListener('click', actions.onCycleResPreset);
    this.fxBtn.addEventListener('click', actions.onTogglePostFx);
    this.drvBtn.addEventListener('click', actions.onToggleDrivetrain);
    this.recBtn.addEventListener('click', actions.onToggleRecord);
    this.muteBtn.addEventListener('click', actions.onToggleMute);
    this.lightsBtn.addEventListener('click', actions.onToggleLights);
    this.leftBlinkBtn.addEventListener('click', actions.onToggleLeftBlinker);
    this.rightBlinkBtn.addEventListener('click', actions.onToggleRightBlinker);
    this.hazardBtn.addEventListener('click', actions.onToggleHazard);
    this.el.querySelector('[data-el="fs-btn"]')?.addEventListener('click', actions.onToggleFullscreen);
    this.el.querySelector('[data-el="pause-btn"]')?.addEventListener('click', actions.onTogglePause);
    this.touchEl.querySelector('[data-ta="cam"]')?.addEventListener('click', actions.onCycleCamera);
    this.touchEl.querySelector('[data-ta="lgt"]')?.addEventListener('click', actions.onToggleLights);
    this.touchEl.querySelector('[data-ta="wx"]')?.addEventListener('click', actions.onCycleWeather);
    this.el.querySelector('[data-el="rotate-dismiss"]')?.addEventListener('click', () => {
      this.rotateDismissed = true;
      this.syncRotatePrompt();
    });

    this.bindTouchControls(actions.onTouchChange);
    this.setTouchConfig(this.touchConfig);
    window.addEventListener('resize', () => this.syncRotatePrompt());
    window.addEventListener('blur', () => this.releaseAllTouch());
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this.releaseAllTouch();
    });
  }

  private bindTouchControls(onChange: HudActions['onTouchChange']): void {
    const leftIds = new Set<number>();
    const rightIds = new Set<number>();
    const gasIds = new Set<number>();
    const brakeIds = new Set<number>();
    const hbIds = new Set<number>();

    let wheelPid: number | null = null;
    let wheelOriginX = 0;
    let wheelSteer = 0;
    let joyPid: number | null = null;
    let joyOriginX = 0;
    let joySteer = 0;

    const wheelSvg = this.touchEl.querySelector('[data-el="wheel-svg"]') as SVGElement | null;
    const wheelEl = this.touchEl.querySelector('[data-tz="wheel"]') as HTMLElement | null;
    const joyEl = this.touchEl.querySelector('[data-tz="joystick"]') as HTMLElement | null;
    const joyKnob = this.touchEl.querySelector('[data-el="joy-knob"]') as HTMLElement | null;

    const syncButtons = () => {
      const btnSteer = (rightIds.size > 0 ? 1 : 0) - (leftIds.size > 0 ? 1 : 0);
      const steer = wheelPid !== null ? wheelSteer : joyPid !== null ? joySteer : btnSteer;
      onChange({
        steer,
        throttle: gasIds.size > 0 ? 1 : 0,
        brake: brakeIds.size > 0 ? 1 : 0,
        handbrake: hbIds.size > 0 ? 1 : 0,
      });
      this.touchEl.querySelector('[data-t="left"]')?.classList.toggle('is-pressed', leftIds.size > 0);
      this.touchEl.querySelector('[data-t="right"]')?.classList.toggle('is-pressed', rightIds.size > 0);
      this.touchEl.querySelector('[data-t="gas"]')?.classList.toggle('is-pressed', gasIds.size > 0);
      this.touchEl.querySelector('[data-t="brake"]')?.classList.toggle('is-pressed', brakeIds.size > 0);
      this.touchEl.querySelector('[data-t="hb"]')?.classList.toggle('is-pressed', hbIds.size > 0);
    };

    const resetWheelVisual = () => {
      wheelSteer = 0;
      if (wheelSvg) wheelSvg.style.transform = 'rotate(0deg)';
      wheelEl?.setAttribute('aria-valuenow', '0');
      wheelEl?.classList.remove('is-pressed');
    };
    const resetJoyVisual = () => {
      joySteer = 0;
      if (joyKnob) joyKnob.style.transform = 'translate(-50%, -50%)';
      joyEl?.setAttribute('aria-valuenow', '0');
      joyEl?.classList.remove('is-pressed');
    };

    this.releaseAllTouch = () => {
      leftIds.clear();
      rightIds.clear();
      gasIds.clear();
      brakeIds.clear();
      hbIds.clear();
      wheelPid = null;
      joyPid = null;
      resetWheelVisual();
      resetJoyVisual();
      syncButtons();
    };

    // Strict pointerId tracking per button — multitouch-safe & never gets stuck when sliding off!
    const bindBtn = (sel: string, ids: Set<number>) => {
      const btn = this.touchEl.querySelector(sel) as HTMLElement | null;
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        ids.add(e.pointerId);
        syncButtons();
      });
      const release = (e: PointerEvent) => {
        if (!ids.delete(e.pointerId)) return;
        syncButtons();
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('lostpointercapture', release);
      btn.addEventListener('contextmenu', (e) => e.preventDefault());
    };
    bindBtn('[data-t="left"]', leftIds);
    bindBtn('[data-t="right"]', rightIds);
    bindBtn('[data-t="gas"]', gasIds);
    bindBtn('[data-t="brake"]', brakeIds);
    bindBtn('[data-t="hb"]', hbIds);

    // Virtual steering wheel (horizontal drag maps smoothly ±135° for effortless thumb reach!)
    if (wheelEl) {
      const applyWheel = (clientX: number) => {
        const range = Math.max(46, wheelEl.getBoundingClientRect().width * 0.52);
        const raw = Math.max(-1, Math.min(1, (clientX - wheelOriginX) / range));
        wheelSteer = Math.abs(raw) < 0.05 ? 0 : raw;
        if (wheelSvg) wheelSvg.style.transform = `rotate(${(wheelSteer * 135).toFixed(1)}deg)`;
        wheelEl.setAttribute('aria-valuenow', String(Math.round(wheelSteer * 100)));
        syncButtons();
      };
      wheelEl.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (wheelPid !== null) return;
        wheelPid = e.pointerId;
        wheelOriginX = e.clientX;
        wheelEl.classList.add('is-pressed');
        try { wheelEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        applyWheel(e.clientX);
      });
      wheelEl.addEventListener('pointermove', (e) => {
        if (e.pointerId !== wheelPid) return;
        e.preventDefault();
        applyWheel(e.clientX);
      });
      const releaseWheel = (e: PointerEvent) => {
        if (e.pointerId !== wheelPid) return;
        wheelPid = null;
        resetWheelVisual();
        syncButtons();
      };
      wheelEl.addEventListener('pointerup', releaseWheel);
      wheelEl.addEventListener('pointercancel', releaseWheel);
      wheelEl.addEventListener('lostpointercapture', releaseWheel);
      wheelEl.addEventListener('contextmenu', (e) => e.preventDefault());
    }

    // Virtual steering joystick (smooth floating thumb knob with horizontal axis + deadzone)
    if (joyEl) {
      const applyJoy = (clientX: number, clientY: number) => {
        const rect = joyEl.getBoundingClientRect();
        const maxR = Math.max(30, rect.width * 0.36);
        const dx = Math.max(-maxR, Math.min(maxR, clientX - joyOriginX));
        const dy = Math.max(-maxR * 0.25, Math.min(maxR * 0.25, clientY - (rect.top + rect.height * 0.5)));
        const raw = dx / maxR;
        joySteer = Math.abs(raw) < 0.06 ? 0 : raw;
        if (joyKnob) joyKnob.style.transform = `translate(calc(-50% + ${dx.toFixed(1)}px), calc(-50% + ${dy.toFixed(1)}px))`;
        joyEl.setAttribute('aria-valuenow', String(Math.round(joySteer * 100)));
        syncButtons();
      };
      joyEl.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        if (joyPid !== null) return;
        joyPid = e.pointerId;
        const rect = joyEl.getBoundingClientRect();
        joyOriginX = rect.left + rect.width * 0.5;
        joyEl.classList.add('is-pressed');
        try { joyEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        applyJoy(e.clientX, e.clientY);
      });
      joyEl.addEventListener('pointermove', (e) => {
        if (e.pointerId !== joyPid) return;
        e.preventDefault();
        applyJoy(e.clientX, e.clientY);
      });
      const releaseJoy = (e: PointerEvent) => {
        if (e.pointerId !== joyPid) return;
        joyPid = null;
        resetJoyVisual();
        syncButtons();
      };
      joyEl.addEventListener('pointerup', releaseJoy);
      joyEl.addEventListener('pointercancel', releaseJoy);
      joyEl.addEventListener('lostpointercapture', releaseJoy);
      joyEl.addEventListener('contextmenu', (e) => e.preventDefault());
    }
  }

  public setTouchConfig(cfg: TouchControlsConfig): void {
    this.touchConfig = { ...cfg };
    this.releaseAllTouch();
    this.touchEl.dataset.steer = cfg.steerStyle;
    this.touchEl.dataset.layout = cfg.layout;
    this.touchEl.style.setProperty('--touch-scale', String(Math.max(0.8, Math.min(1.25, cfg.scale))));
    this.touchEl.style.setProperty('--touch-opacity', String(Math.max(0.45, Math.min(1.0, cfg.opacity))));
  }

  public setPlaying(playing: boolean): void {
    this.isPlaying = playing;
    if (!playing) this.releaseAllTouch();
    else this.rotateDismissed = false;
    this.syncRotatePrompt();
  }

  private syncRotatePrompt(): void {
    const isPortraitPhone = this.touchVisible && this.isPlaying && window.innerHeight > window.innerWidth && window.innerWidth <= 720;
    this.rotatePromptEl.style.display = isPortraitPhone && !this.rotateDismissed ? 'flex' : 'none';
  }

  public setVisible(visible: boolean): void {
    this.el.classList.toggle('hidden', !visible);
    if (!visible) this.releaseAllTouch();
  }

  public setShowKeybinds(show: boolean): void {
    this.keybindEl.classList.toggle('kb-hidden', !show);
  }

  public setShowTouch(show: boolean): void {
    this.touchVisible = show;
    this.touchEl.style.display = show ? 'flex' : 'none';
    if (!show) this.releaseAllTouch();
    this.syncRotatePrompt();
  }

  public setMuted(muted: boolean): void {
    this.muteBtn.classList.toggle('active', muted);
    this.muteBtn.innerHTML = muted
      ? `<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
      : `<svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a9 9 0 0 1 0 14"/></svg>`;
  }

  public update(t: TelemetrySnapshot, bestRallyM: number, bestSprintMs: number | null): void {
    const isSprint = t.mode === 'sprint';
    this.modeIconEl.textContent = isSprint ? '>>>' : '∞';
    this.distEl.textContent = isSprint
      ? `${Math.floor(t.distanceM)} / ${t.sprintTargetM} m`
      : `${Math.floor(t.distanceM)} m`;
    this.timeEl.textContent = formatTimeMs(t.elapsedMs);

    if (isSprint) {
      const frac = Math.max(0, Math.min(1, t.distanceM / t.sprintTargetM));
      this.progressFill.style.width = `${frac * 100}%`;
      this.progressMarker.style.display = 'none';
      this.bestEl.textContent = bestSprintMs ? `BEST ${formatTimeMs(bestSprintMs)}` : 'SPRINT STAGE';
      this.bestEl.classList.toggle('record', false);
    } else {
      const denom = Math.max(100, bestRallyM);
      const frac = Math.max(0, Math.min(1, t.distanceM / denom));
      this.progressFill.style.width = `${frac * 100}%`;
      if (bestRallyM > 0) {
        this.progressMarker.style.display = 'block';
        this.progressMarker.style.left = `${Math.min(100, (bestRallyM / denom) * 100)}%`;
      } else {
        this.progressMarker.style.display = 'none';
      }
      this.bestEl.textContent = t.isNewRecord ? 'NEW RECORD' : `BEST ${Math.floor(bestRallyM)} M`;
      this.bestEl.classList.toggle('record', t.isNewRecord);
    }

    // Pacenote
    this.paceArrow.innerHTML = pacenoteSvg(t.pacenote.direction);
    this.paceDist.textContent = t.pacenote.direction === 'straight' ? 'Flat' : `${t.pacenote.distanceM} m · ${t.pacenote.label}`;
    this.paceSpd.textContent = `≈ ${t.pacenote.recommendedKmh} km/h`;

    // Camera, weather, graphics preset, FX, drivetrain pills & record indicator
    this.camBtn.textContent = t.cameraMode;
    this.wxBtn.textContent = t.weather.toUpperCase();
    this.resBtn.textContent = t.resPreset;
    this.fpsPillEl.textContent = `${t.fps} FPS · ${t.frameMs.toFixed(0)}ms`;
    this.fxBtn.textContent = t.postFxEnabled ? 'FX' : 'NO FX';
    this.fxBtn.classList.toggle('active', t.postFxEnabled);
    this.drvBtn.textContent = t.drivetrain.toUpperCase();
    this.recBtn.classList.toggle('active', t.isRecording);
    this.recBtn.classList.toggle('rec-dot-active', t.isRecording);

    // RPM arc & gear & speed
    const rpmN = Math.max(0, Math.min(1, t.rpm / t.maxRpm));
    this.rpmArc.style.strokeDashoffset = `${this.circumference * (1 - rpmN)}`;
    this.rpmArc.setAttribute('stroke', rpmN > 0.88 ? '#ff3a22' : '#e65a38');
    this.gearEl.textContent = t.gear === -1 ? 'R' : t.gear === 0 ? 'N' : String(t.gear);
    this.speedEl.textContent = String(Math.round(t.speedKmh));

    // Contextual bottom-right readout (including live progressive snow accumulation/melt readout!)
    const snowPct = Math.round((t.snowAccum ?? 0) * 100);
    if (t.hitObstacle) {
      this.rightEl.innerHTML = `<div class="hud-prompt alert"><strong>${t.hitLabel}</strong><br/>S · Reverse</div>`;
    } else if (t.isDrifting) {
      this.rightEl.innerHTML = `<div class="hud-drift">DRIFT ${Math.round(t.driftAngleDeg)}° · ${t.driftDistanceM.toFixed(1)} m</div>`;
    } else if (t.distanceM < 3 && t.speedKmh < 2) {
      const snowNote = snowPct >= 2 ? ` · ${t.weather === 'snow' ? 'SNOW' : 'MELTING'} ${snowPct}%` : '';
      this.rightEl.innerHTML = `<div class="hud-prompt hud-spawn-pill"><strong>W</strong> Gas · <strong>G</strong> Weather · <strong>C</strong> Cam${snowNote}</div>`;
    } else if (snowPct >= 2 && t.weather === 'snow') {
      this.rightEl.innerHTML = `<div class="hud-prompt">SNOW ACCUM ${snowPct}%</div>`;
    } else if (snowPct >= 2) {
      this.rightEl.innerHTML = `<div class="hud-prompt">MELTING ${snowPct}%</div>`;
    } else if (t.inPuddle && t.weather === 'rain') {
      this.rightEl.innerHTML = `<div class="hud-prompt">STANDING WATER</div>`;
    } else {
      this.rightEl.innerHTML = '';
    }

    // Lights & blinker button active states
    this.lightsBtn.textContent = !t.lightsOn ? 'OFF' : t.highBeams ? 'HIGH' : 'LOW';
    this.lightsBtn.classList.toggle('on', t.lightsOn);
    this.leftBlinkBtn.classList.toggle('blink', t.blinkerOn && (t.blinker === 'left' || t.blinker === 'hazard'));
    this.rightBlinkBtn.classList.toggle('blink', t.blinkerOn && (t.blinker === 'right' || t.blinker === 'hazard'));
    this.hazardBtn.classList.toggle('hazard', t.blinker === 'hazard' && t.blinkerOn);

    // True 3D perspective tilted GPS minimap (always visible in ALL modes & cameras!)
    if (t.sprintRibbon.length > 1) {
      this.drawForza3dMinimap(t.sprintRibbon, t.pacenote.direction, t.roadAngleOffsetRad, t.progressHeading);
    }
  }

  private drawForza3dMinimap(
    pts: Array<{ x: number; y: number; curvature: number; tx: number; ty: number }>,
    dir: Pacenote['direction'],
    roadAngleOffsetRad: number,
    headingRad: number
  ): void {
    const ctx = this.ribbonCtx;
    const w = this.ribbonCanvas.width;
    const h = this.ribbonCanvas.height;

    // Deep atmospheric horizon-to-ground gradient backdrop for crisp 3D depth!
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#070b11');
    bg.addColorStop(0.28, '#0b121b');
    bg.addColorStop(1, '#0d131a');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    // Subtle 3D tilted camera projection parameters (Forza Horizon / GT7 GPS radar style)
    const camY = -44;     // behind car
    const camZ = 92;      // elevated above car looking down & forward
    const pitchSin = 0.56;
    const pitchCos = Math.sqrt(1 - pitchSin * pitchSin);
    const fov = 265;
    const cx = w * 0.5;
    const horizonY = h * 0.14;

    const proj = (wx: number, wy: number, wz = 0): { sx: number; sy: number; s: number } | null => {
      const rx = wx;
      const ry = wy - camY;
      const rz = wz - camZ;
      const depth = ry * pitchCos - rz * pitchSin;
      const elev = ry * pitchSin + rz * pitchCos;
      if (depth < 14) return null;
      const s = fov / depth;
      return { sx: cx + rx * s, sy: horizonY - elev * s, s };
    };

    // Subtle 3D perspective ground radar grid lines
    ctx.strokeStyle = 'rgba(130, 170, 215, 0.08)';
    ctx.lineWidth = 1;
    for (let gx = -120; gx <= 120; gx += 30) {
      const p0 = proj(gx, -25);
      const p1 = proj(gx, 220);
      if (p0 && p1) {
        ctx.beginPath(); ctx.moveTo(p0.sx, p0.sy); ctx.lineTo(p1.sx, p1.sy); ctx.stroke();
      }
    }
    for (const gy of [0, 50, 100, 150, 200]) {
      const p0 = proj(-130, gy);
      const p1 = proj(130, gy);
      if (p0 && p1) {
        ctx.beginPath(); ctx.moveTo(p0.sx, p0.sy); ctx.lineTo(p1.sx, p1.sy); ctx.stroke();
      }
    }

    // Distance reference arcs projected onto the 3D ground plane!
    ctx.strokeStyle = 'rgba(180, 208, 240, 0.12)';
    ctx.lineWidth = 1.2;
    for (const meters of [50, 100, 150]) {
      ctx.beginPath();
      let started = false;
      for (let i = -10; i <= 10; i++) {
        const a = (i / 10) * Math.PI * 0.48;
        const p = proj(Math.sin(a) * meters, Math.cos(a) * meters);
        if (!p) continue;
        if (!started) { ctx.moveTo(p.sx, p.sy); started = true; }
        else ctx.lineTo(p.sx, p.sy);
      }
      ctx.stroke();
    }

    // Helper: draw 3D extruded road ribbon segments from back (horizon) to front (car)!
    const projected: Array<{ p: { sx: number; sy: number; s: number }; curv: number; tx: number; ty: number }> = [];
    for (let i = 0; i < pts.length; i++) {
      const p = proj(pts[i].x, pts[i].y, 0);
      if (p) projected.push({ p, curv: pts[i].curvature, tx: pts[i].tx, ty: pts[i].ty });
    }

    const drawRibbonLayer = (halfScale: number, yDrop: number, colorFn: (curv: number) => string) => {
      for (let i = projected.length - 1; i >= 1; i--) {
        const a = projected[i];
        const b = projected[i - 1];
        ctx.strokeStyle = colorFn(a.curv);
        ctx.lineCap = 'round';
        ctx.lineWidth = Math.max(2, ((a.p.s + b.p.s) * 0.5) * halfScale);
        ctx.beginPath();
        ctx.moveTo(a.p.sx, a.p.sy + yDrop);
        ctx.lineTo(b.p.sx, b.p.sy + yDrop);
        ctx.stroke();
      }
    };

    // 1. Extruded grounded 3D drop shadow under road deck
    drawRibbonLayer(13.5, 5, () => 'rgba(0, 0, 0, 0.55)');
    // 2. Beveled shoulder outer curb rim
    drawRibbonLayer(12.2, 1.5, () => '#2e3b4c');
    // 3. Elevated asphalt road surface
    drawRibbonLayer(9.6, 0, () => '#18202a');
    // 4. Crisp dashed center guide line
    for (let i = projected.length - 1; i >= 1; i -= 2) {
      const a = projected[i];
      const b = projected[i - 1];
      ctx.strokeStyle = 'rgba(220, 232, 246, 0.34)';
      ctx.lineWidth = Math.max(1, a.p.s * 0.7);
      ctx.beginPath();
      ctx.moveTo(a.p.sx, a.p.sy);
      ctx.lineTo(b.p.sx, b.p.sy);
      ctx.stroke();
    }
    // 5. Dynamic racing line colored by upcoming curve severity (amber -> crisp orange -> red hairpin!)
    drawRibbonLayer(2.1, -0.5, (curv) => {
      const ac = Math.abs(curv);
      return ac > 0.012 ? '#ff3a28' : ac > 0.007 ? '#ff8b2c' : '#e6a038';
    });

    // Subtle upcoming road direction chevron pointing along the road toward upcoming path
    if (projected.length > 6) {
      const lookIdx = Math.min(projected.length - 2, 7);
      const rp = projected[lookIdx];
      const pAhead = projected[lookIdx + 1]?.p;
      if (pAhead) {
        const ang = Math.atan2(pAhead.sx - rp.p.sx, -(pAhead.sy - rp.p.sy));
        ctx.save();
        ctx.translate(rp.p.sx, rp.p.sy - 2);
        ctx.rotate(ang);
        ctx.strokeStyle = 'rgba(255, 224, 150, 0.9)';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(-7, 5);
        ctx.lineTo(0, -5);
        ctx.lineTo(7, 5);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Horizon atmospheric mist fade across top edge of 3D minimap
    const haze = ctx.createLinearGradient(0, 0, 0, h * 0.36);
    haze.addColorStop(0, '#070b11');
    haze.addColorStop(0.55, 'rgba(7, 11, 17, 0.55)');
    haze.addColorStop(1, 'rgba(7, 11, 17, 0)');
    ctx.fillStyle = haze;
    ctx.fillRect(0, 0, w, h * 0.36);

    // Elevated 3D split-facet player arrow chevron facing strictly forward along car heading!
    const carP = proj(0, 0, 0);
    if (carP) {
      // Car arrow stays facing straight forward UP into the 3D road ahead (tiny tilt hint if drifting)
      const tilt = Math.max(-0.35, Math.min(0.35, roadAngleOffsetRad * 0.3));
      ctx.save();
      ctx.translate(carP.sx, carP.sy);
      // Soft grounded arrow drop shadow
      ctx.fillStyle = 'rgba(0, 0, 0, 0.65)';
      ctx.beginPath();
      ctx.ellipse(0, 8, 12, 5, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.rotate(tilt);
      // Left lit bevel facet
      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.moveTo(0, -16);
      ctx.lineTo(-11, 9);
      ctx.lineTo(0, 3);
      ctx.closePath();
      ctx.fill();
      // Right shaded bevel facet (crisp 3D arrowhead!)
      ctx.fillStyle = '#c4d4e6';
      ctx.beginPath();
      ctx.moveTo(0, -16);
      ctx.lineTo(0, 3);
      ctx.lineTo(11, 9);
      ctx.closePath();
      ctx.fill();
      // Crisp dark outline + glowing amber tail notch
      ctx.strokeStyle = '#090d14';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(0, -16); ctx.lineTo(-11, 9); ctx.lineTo(0, 3); ctx.lineTo(11, 9); ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = '#ff6b35';
      ctx.beginPath();
      ctx.arc(0, -2, 2.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Crisp minimal compass heading & range telemetry labels
    const deg = (((-headingRad * 180) / Math.PI) % 360 + 360) % 360;
    ctx.fillStyle = 'rgba(220, 232, 246, 0.62)';
    ctx.font = '600 16px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(`HDG ${String(Math.round(deg) % 360).padStart(3, '0')}°`, 12, 24);
    ctx.fillStyle = 'rgba(220, 232, 246, 0.42)';
    ctx.font = '500 14px "JetBrains Mono", monospace';
    ctx.fillText('200M', 12, h - 10);

    if (dir !== 'straight') {
      ctx.fillStyle = dir.includes('hairpin') ? '#ff4433' : '#f5a524';
      ctx.font = '700 16px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(dir.includes('left') ? '◄ LEFT' : 'RIGHT ►', w - 12, 24);
    }
  }
}
