import { formatTimeMs } from '../storage';
import type { Pacenote, TelemetrySnapshot } from '../types';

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
        <span class="pill-btn hud-cam-pill" data-el="fps-pill" title="Live FPS & Frame Time" style="pointer-events:none;opacity:0.78">60 FPS</span>
        <button class="pill-btn hud-cam-pill" data-el="res-btn" title="Graphics Preset (1080p / 720p / Low)">720p</button>
        <button class="pill-btn hud-cam-pill" data-el="fx-btn" title="Toggle Post-Processing (B)">FX</button>
        <button class="pill-btn hud-cam-pill" data-el="drv-btn" title="Toggle Drivetrain (RWD / AWD)">RWD</button>
        <button class="pill-btn hud-cam-pill" data-el="cam-btn" title="Switch Camera (C: Chase / Hood / Road / Orbit)">Chase</button>
        <button class="icon-btn" data-el="rec-btn" title="Record Run (V)">
          <svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="2.5" fill="currentColor"/></svg>
        </button>
        <button class="icon-btn" data-el="mute-btn" title="Mute (M)">
          <svg viewBox="0 0 24 24"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a9 9 0 0 1 0 14"/></svg>
        </button>
        <button class="icon-btn" data-el="fs-btn" title="Fullscreen (F)">
          <svg viewBox="0 0 24 24"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/></svg>
        </button>
        <button class="icon-btn" data-el="pause-btn" title="Pause (Esc)">
          <svg viewBox="0 0 24 24"><line x1="9" y1="6" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="18"/></svg>
        </button>
      </div>

      <div class="hud-bottom-left">
        <div>
          <div class="minimap-wrap">
            <canvas class="hud-ribbon-canvas" width="396" height="256" data-el="ribbon"></canvas>
          </div>
          <div class="hud-light-controls">
            <button class="mini-pill" data-el="left-blink" title="Left Blinker (Z)">◄ Z</button>
            <button class="mini-pill" data-el="lights-btn" title="Headlights / High / Off (L)">LGT</button>
            <button class="mini-pill" data-el="hazard-btn" title="Hazard (T)">⚠ T</button>
            <button class="mini-pill" data-el="right-blink" title="Right Blinker (X)">X ►</button>
            <button class="mini-pill" data-el="wx-btn" title="Cycle Weather (G)">RAIN</button>
            <button class="mini-pill" data-el="tune-btn" title="Tune Paint & Rims">TUNE</button>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:4px">
          <div class="rpm-ring" style="position:relative;width:54px;height:54px;display:flex;align-items:center;justify-content:center">
            <svg viewBox="0 0 54 54" style="width:54px;height:54px;transform:rotate(-90deg)">
              <circle cx="27" cy="27" r="23" stroke="rgba(255,255,255,0.14)" stroke-width="2.5" fill="none"/>
              <circle data-el="rpm-arc" cx="27" cy="27" r="23" stroke="#e65a38" stroke-width="2.5" fill="none" stroke-linecap="round"/>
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
        <span><kbd>G</kbd>Weather</span>
        <span><kbd>L</kbd>Lights</span>
        <span><kbd>Z/X</kbd>Blink</span>
        <span><kbd>E</kbd>Wipers</span>
        <span><kbd>B</kbd>FX</span>
        <span><kbd>C</kbd>Cam</span>
        <span><kbd>H</kbd>HUD</span>
      </div>

      <div class="touch-controls" data-el="touch" style="display:none">
        <div class="touch-group touch-steer">
          <button class="touch-btn" data-t="left" aria-label="Steer Left">◀</button>
          <button class="touch-btn" data-t="right" aria-label="Steer Right">▶</button>
        </div>
        <div class="touch-quick">
          <button class="touch-mini" data-ta="cam">CAM</button>
          <button class="touch-mini" data-ta="wip">WIP</button>
          <button class="touch-mini" data-ta="lgt">LGT</button>
          <button class="touch-mini" data-ta="wx">WX</button>
        </div>
        <div class="touch-group touch-pedals">
          <button class="touch-btn hb" data-t="hb">HB</button>
          <button class="touch-btn brk" data-t="brake">BRK</button>
          <button class="touch-btn gas" data-t="gas">GAS</button>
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
    this.touchEl.querySelector('[data-ta="wip"]')?.addEventListener('click', actions.onToggleWipers);
    this.touchEl.querySelector('[data-ta="lgt"]')?.addEventListener('click', actions.onToggleLights);
    this.touchEl.querySelector('[data-ta="wx"]')?.addEventListener('click', actions.onCycleWeather);

    this.bindTouchButtons(actions.onTouchChange);
  }

  private bindTouchButtons(onChange: HudActions['onTouchChange']): void {
    let leftDown = false;
    let rightDown = false;
    const bind = (sel: string, down: () => void, up: () => void) => {
      const btn = this.touchEl.querySelector(sel);
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        (e.target as HTMLElement).setPointerCapture((e as PointerEvent).pointerId);
        down();
      });
      const release = (e: Event) => {
        e.preventDefault();
        up();
      };
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
    };
    const updateSteer = () => onChange({ steer: (rightDown ? 1 : 0) - (leftDown ? 1 : 0) });
    bind('[data-t="left"]', () => { leftDown = true; updateSteer(); }, () => { leftDown = false; updateSteer(); });
    bind('[data-t="right"]', () => { rightDown = true; updateSteer(); }, () => { rightDown = false; updateSteer(); });
    bind('[data-t="gas"]', () => onChange({ throttle: 1 }), () => onChange({ throttle: 0 }));
    bind('[data-t="brake"]', () => onChange({ brake: 1 }), () => onChange({ brake: 0 }));
    bind('[data-t="hb"]', () => onChange({ handbrake: 1 }), () => onChange({ handbrake: 0 }));
  }

  public setVisible(visible: boolean): void {
    this.el.classList.toggle('hidden', !visible);
  }

  public setShowKeybinds(show: boolean): void {
    this.keybindEl.classList.toggle('kb-hidden', !show);
  }

  public setShowTouch(show: boolean): void {
    this.touchEl.style.display = show ? 'flex' : 'none';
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
    this.keybindEl.classList.toggle('in-cockpit', false);
    this.rightEl.classList.toggle('in-cockpit', false);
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
      const snowNote = snowPct >= 2 ? ` · SNOW ${snowPct}%` : '';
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
