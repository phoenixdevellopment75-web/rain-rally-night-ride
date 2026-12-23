import type { AudioEngine } from '../core/audio';
import { formatTimeMs, loadLeaderboard } from '../storage';
import {
  DEFAULT_SEAT_BASE,
  DEFAULT_SEAT_SPEED,
  DEFAULT_TUNING,
  type GameMode,
  type InputMode,
  type PaintFinish,
  type StoredSettings,
  type WeatherMode,
} from '../types';

export interface MenuCallbacks {
  onStartMode: (mode: GameMode) => void;
  onResume: () => void;
  onRestart: () => void;
  onReturnToMenu: () => void;
  onSettingsChanged: (settings: StoredSettings) => void;
  onToggleRecord: () => void;
  onToggleFullscreen: () => void;
}

type ActiveModal = 'none' | 'pause' | 'settings' | 'leaderboard' | 'stereo' | 'finish';

export class MenuSystem {
  public readonly el: HTMLDivElement;
  private menuLayer: HTMLDivElement;
  private modalHost: HTMLDivElement;
  private loadingEl: HTMLDivElement;
  private loadingFill: HTMLDivElement;
  private returnModal: ActiveModal = 'none';
  private activeModal: ActiveModal = 'none';
  private settingsTab: 'graphics' | 'tune' | 'controls' | 'audio' | 'seat' = 'graphics';
  private seatTab: 'base' | 'speed' = 'base';
  private boardTab: GameMode = 'rally';
  private settings: StoredSettings;
  private audio: AudioEngine;
  private cb: MenuCallbacks;
  private finishSummary = { mode: 'sprint' as GameMode, timeMs: 0, distanceM: 0, isRecord: false };

  constructor(settings: StoredSettings, audio: AudioEngine, cb: MenuCallbacks) {
    this.settings = settings;
    this.audio = audio;
    this.cb = cb;

    this.el = document.createElement('div');

    // Loading screen
    this.loadingEl = document.createElement('div');
    this.loadingEl.className = 'loading-screen';
    this.loadingEl.innerHTML = `
      <div class="loading-title">+4°</div>
      <div class="loading-sub">Rain rally and sprint</div>
      <div class="loading-bar"><div class="loading-bar-fill"></div></div>
    `;
    this.loadingFill = this.loadingEl.querySelector('.loading-bar-fill')!;
    this.el.appendChild(this.loadingEl);

    // Main menu layer
    this.menuLayer = document.createElement('div');
    this.menuLayer.className = 'main-menu';
    this.menuLayer.style.display = 'none';
    this.el.appendChild(this.menuLayer);

    // Modal layer
    this.modalHost = document.createElement('div');
    this.el.appendChild(this.modalHost);

    this.renderMainMenu();
  }

  public setLoadingProgress(pct: number): void {
    this.loadingFill.style.width = `${Math.round(Math.max(0, Math.min(1, pct)) * 100)}%`;
  }

  public hideLoading(): void {
    this.loadingEl.classList.add('hidden');
    setTimeout(() => { this.loadingEl.style.display = 'none'; }, 500);
  }

  public updateSettingsRef(s: StoredSettings): void {
    this.settings = s;
    this.renderMainMenu();
  }

  public setShowMainMenu(show: boolean): void {
    this.menuLayer.style.display = show ? 'flex' : 'none';
    if (show) this.renderMainMenu();
  }

  public getActiveModal(): ActiveModal {
    return this.activeModal;
  }

  public openModal(modal: ActiveModal): void {
    if (modal === 'settings' || modal === 'leaderboard' || modal === 'stereo') {
      if (this.activeModal === 'pause') this.returnModal = 'pause';
      else if (this.activeModal === 'none') this.returnModal = 'none';
    }
    this.activeModal = modal;
    this.renderModal();
  }

  public openFinish(mode: GameMode, timeMs: number, distanceM: number, isRecord: boolean): void {
    this.finishSummary = { mode, timeMs, distanceM, isRecord };
    this.activeModal = 'finish';
    this.renderModal();
  }

  public toggleStereo(): void {
    if (this.activeModal === 'stereo') this.openModal('none');
    else this.openModal('stereo');
  }

  public openTuneModal(): void {
    this.settingsTab = 'tune';
    this.openModal('settings');
  }

  public refreshStereoIfOpen(): void {
    if (this.activeModal === 'stereo') this.renderModal();
  }

  public updatePerfStat(fps: number, frameMs: number): void {
    if (this.activeModal !== 'settings') return;
    const el = this.modalHost.querySelector('[data-el="modal-fps"]');
    if (el) el.textContent = `${fps} FPS · ${frameMs.toFixed(1)} ms`;
  }

  private renderMainMenu(): void {
    const rallyBest = this.settings.bestRallyMeters > 0 ? `Best ${Math.floor(this.settings.bestRallyMeters)} m` : 'No record';
    const sprintBest = this.settings.bestSprintMs ? `Best ${formatTimeMs(this.settings.bestSprintMs)}` : '2500 m stage';
    const wxTag =
      this.settings.weather === 'snow'
        ? '-2° · Snow stage'
        : this.settings.weather === 'foggy'
        ? '+4° · Dense fog'
        : this.settings.weather === 'clear'
        ? '+4° · Clear night'
        : '+4° · Wet forest';

    this.menuLayer.innerHTML = `
      <div class="menu-top">
        <span class="menu-tag">${wxTag}</span>
        <button class="pill-btn" data-act="fs">Full screen</button>
      </div>

      <div class="menu-center">
        <div class="menu-row">
          <button class="mode-btn" data-act="rally">
            <span class="mode-glyph">∞</span>
            <span class="mode-label">Endless rally</span>
            <span class="mode-best">${rallyBest}</span>
          </button>

          <div class="menu-hero">
            <div class="menu-temp">+4°</div>
            <div class="menu-subtitle">Rain rally and sprint</div>
          </div>

          <button class="mode-btn" data-act="sprint">
            <span class="mode-glyph">&gt;&gt;&gt;</span>
            <span class="mode-label">Sprint</span>
            <span class="mode-best">${sprintBest}</span>
          </button>
        </div>

        <div class="menu-links">
          <button class="text-btn" data-act="name">${this.escapeHtml(this.settings.playerName)}</button>
          <span style="color:var(--text-muted)">·</span>
          <button class="text-btn" data-act="board">Leaderboard</button>
        </div>
      </div>

      <div class="menu-bottom">
        <div class="menu-bottom-left">
          <button class="icon-btn" data-act="settings" title="Settings">
            <svg viewBox="0 0 24 24"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>
          </button>
          <span class="perf-hint">Drag to look · C switches cockpit &amp; exterior car</span>
        </div>
        <div class="menu-bottom-right">
          <button class="pill-btn" data-act="weather">Weather: ${this.settings.weather.toUpperCase()}</button>
          <button class="pill-btn" data-act="tune">Tune car</button>
          <button class="pill-btn" data-act="stereo">USB Stereo · O</button>
          <button class="pill-btn" data-act="record"><span class="rec-dot"></span>Record run</button>
        </div>
      </div>
    `;

    this.menuLayer.querySelector('[data-act="rally"]')?.addEventListener('click', () => this.cb.onStartMode('rally'));
    this.menuLayer.querySelector('[data-act="sprint"]')?.addEventListener('click', () => this.cb.onStartMode('sprint'));
    this.menuLayer.querySelector('[data-act="settings"]')?.addEventListener('click', () => this.openModal('settings'));
    this.menuLayer.querySelector('[data-act="tune"]')?.addEventListener('click', () => this.openTuneModal());
    this.menuLayer.querySelector('[data-act="weather"]')?.addEventListener('click', () => {
      const order: WeatherMode[] = ['rain', 'foggy', 'snow', 'clear'];
      this.settings.weather = order[(order.indexOf(this.settings.weather) + 1) % order.length];
      this.cb.onSettingsChanged(this.settings);
      this.renderMainMenu();
    });
    this.menuLayer.querySelector('[data-act="board"]')?.addEventListener('click', () => this.openModal('leaderboard'));
    this.menuLayer.querySelector('[data-act="stereo"]')?.addEventListener('click', () => this.toggleStereo());
    this.menuLayer.querySelector('[data-act="record"]')?.addEventListener('click', () => this.cb.onToggleRecord());
    this.menuLayer.querySelector('[data-act="fs"]')?.addEventListener('click', () => this.cb.onToggleFullscreen());
    this.menuLayer.querySelector('[data-act="name"]')?.addEventListener('click', () => {
      const next = window.prompt('Driver name', this.settings.playerName);
      if (next !== null && next.trim()) {
        this.settings.playerName = next.trim().slice(0, 24);
        this.cb.onSettingsChanged(this.settings);
        this.renderMainMenu();
      }
    });
  }

  private renderModal(): void {
    this.modalHost.innerHTML = '';
    if (this.activeModal === 'none') return;

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        if (this.activeModal === 'pause') this.cb.onResume();
        else this.openModal('none');
      }
    });

    if (this.activeModal === 'pause') {
      backdrop.innerHTML = `
        <div class="modal">
          <div class="modal-header">
            <div class="modal-title">Paused</div>
            <button class="text-btn" data-act="close">Esc</button>
          </div>
          <div class="btn-row" style="margin-top:4px">
            <button class="primary-btn" data-act="resume">Resume</button>
            <button class="secondary-btn" data-act="restart">Restart (R)</button>
          </div>
          <div class="btn-row" style="margin-top:10px">
            <button class="secondary-btn" data-act="settings">Settings</button>
            <button class="secondary-btn" data-act="stereo">USB Stereo (O)</button>
          </div>
          <div class="btn-row" style="margin-top:10px">
            <button class="secondary-btn" data-act="record">Record run (V)</button>
            <button class="secondary-btn" data-act="menu">Menu</button>
          </div>
        </div>
      `;
      backdrop.querySelector('[data-act="close"]')?.addEventListener('click', () => this.cb.onResume());
      backdrop.querySelector('[data-act="resume"]')?.addEventListener('click', () => this.cb.onResume());
      backdrop.querySelector('[data-act="restart"]')?.addEventListener('click', () => this.cb.onRestart());
      backdrop.querySelector('[data-act="settings"]')?.addEventListener('click', () => this.openModal('settings'));
      backdrop.querySelector('[data-act="stereo"]')?.addEventListener('click', () => this.openModal('stereo'));
      backdrop.querySelector('[data-act="record"]')?.addEventListener('click', () => this.cb.onToggleRecord());
      backdrop.querySelector('[data-act="menu"]')?.addEventListener('click', () => this.cb.onReturnToMenu());
    } else if (this.activeModal === 'finish') {
      const f = this.finishSummary;
      backdrop.innerHTML = `
        <div class="modal">
          <div class="modal-header">
            <div class="modal-title">Stage complete · 2500 m</div>
            <span style="font-family:var(--font-mono);font-size:11px;color:${f.isRecord ? 'var(--accent)' : 'var(--text-dim)'}">${f.isRecord ? 'NEW RECORD' : 'SPRINT'}</span>
          </div>
          <div style="font-size:44px;font-weight:200;font-family:var(--font-mono);margin:8px 0 18px">${formatTimeMs(f.timeMs)}</div>
          <div class="btn-row">
            <button class="primary-btn" data-act="retry">Drive again</button>
            <button class="secondary-btn" data-act="menu">Main menu</button>
          </div>
        </div>
      `;
      backdrop.querySelector('[data-act="retry"]')?.addEventListener('click', () => this.cb.onRestart());
      backdrop.querySelector('[data-act="menu"]')?.addEventListener('click', () => this.cb.onReturnToMenu());
    } else if (this.activeModal === 'leaderboard') {
      const board = loadLeaderboard()
        .filter((e) => e.mode === this.boardTab)
        .sort((a, b) => (this.boardTab === 'rally' ? b.value - a.value : a.value - b.value));

      const rows = board.length
        ? board
            .map(
              (e, i) => `
          <div class="board-row">
            <span class="board-rank">${i + 1}</span>
            <span>${this.escapeHtml(e.name)}</span>
            <span class="board-score">${this.boardTab === 'rally' ? `${Math.floor(e.value)} m` : formatTimeMs(e.value)}</span>
          </div>`
            )
            .join('')
        : `<div style="color:var(--text-muted);font-size:12px;padding:18px 0;text-align:center">No runs saved on this device yet.</div>`;

      backdrop.innerHTML = `
        <div class="modal">
          <div class="modal-header">
            <div class="modal-title">Leaderboard · On device</div>
            <button class="text-btn" data-act="close">Done</button>
          </div>
          <div class="tabs">
            <button class="tab-btn ${this.boardTab === 'rally' ? 'active' : ''}" data-bt="rally">Endless rally</button>
            <button class="tab-btn ${this.boardTab === 'sprint' ? 'active' : ''}" data-bt="sprint">Sprint 2500 m</button>
          </div>
          <div class="board-list">${rows}</div>
        </div>
      `;
      backdrop.querySelector('[data-act="close"]')?.addEventListener('click', () => this.openModal(this.returnModal));
      backdrop.querySelectorAll('[data-bt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.boardTab = (btn as HTMLElement).dataset.bt as GameMode;
          this.renderModal();
        });
      });
    } else if (this.activeModal === 'stereo') {
      const st = this.audio.getStereoState();
      const pct = st.duration > 0 ? (st.currentTime / st.duration) * 100 : 0;
      backdrop.innerHTML = `
        <div class="stereo-deck">
          <div class="modal-header">
            <div class="modal-title">USB Stereo · Local Audio</div>
            <button class="text-btn" data-act="close">Close (O)</button>
          </div>
          <div class="stereo-screen">
            <div class="stereo-track">${this.escapeHtml(st.trackName)}</div>
            <div class="stereo-meta">
              <span>${st.playing ? 'PLAYING' : st.hasTracks ? 'PAUSED' : 'NO USB FILES'}</span>
              <span>${st.hasTracks ? `${st.trackIndex + 1} / ${st.trackCount}` : '0 / 0'}</span>
            </div>
          </div>
          <input type="range" min="0" max="100" value="${Math.round(pct)}" data-el="seek" style="width:100%;accent-color:var(--accent);margin-bottom:12px" />
          <div class="stereo-controls">
            <button class="secondary-btn" data-act="prev">Prev [</button>
            <button class="primary-btn" data-act="play">${st.playing ? 'Pause (K)' : 'Play (K)'}</button>
            <button class="secondary-btn" data-act="next">Next ]</button>
          </div>
          <label class="stereo-file-label">
            Choose audio files on this device (MP3 / WAV / FLAC / OGG)
            <input type="file" accept="audio/*" multiple style="display:none" data-el="file" />
          </label>
          <div class="setting-row">
            <span class="setting-label">Stereo volume</span>
            <input type="range" min="0" max="100" value="${Math.round(this.settings.audio.stereoVolume * 100)}" data-el="svol" />
            <span class="setting-val">${Math.round(this.settings.audio.stereoVolume * 100)}%</span>
          </div>
        </div>
      `;
      backdrop.querySelector('[data-act="close"]')?.addEventListener('click', () => this.openModal(this.returnModal));
      backdrop.querySelector('[data-act="prev"]')?.addEventListener('click', () => this.audio.prevTrack());
      backdrop.querySelector('[data-act="next"]')?.addEventListener('click', () => this.audio.nextTrack());
      backdrop.querySelector('[data-act="play"]')?.addEventListener('click', () => this.audio.togglePlayPause());
      backdrop.querySelector('[data-el="seek"]')?.addEventListener('input', (e) => {
        this.audio.seekStereo(Number((e.target as HTMLInputElement).value) / 100);
      });
      backdrop.querySelector('[data-el="file"]')?.addEventListener('change', (e) => {
        const files = (e.target as HTMLInputElement).files;
        if (files && files.length > 0) this.audio.addFiles(files);
      });
      backdrop.querySelector('[data-el="svol"]')?.addEventListener('input', (e) => {
        this.settings.audio.stereoVolume = Number((e.target as HTMLInputElement).value) / 100;
        this.cb.onSettingsChanged(this.settings);
      });
    } else if (this.activeModal === 'settings') {
      backdrop.innerHTML = this.buildSettingsHtml();
      this.wireSettingsEvents(backdrop);
    }

    this.modalHost.appendChild(backdrop);
  }

  private buildSettingsHtml(): string {
    const s = this.settings;
    let body = '';

    if (this.settingsTab === 'graphics') {
      const g = s.graphics;
      const weatherOpts: WeatherMode[] = ['rain', 'foggy', 'snow', 'clear'];
      const reflOpts: Array<{ label: string; val: number }> = [
        { label: 'Off', val: 0 },
        { label: '0.25x', val: 0.25 },
        { label: '0.35x', val: 0.35 },
        { label: '0.5x', val: 0.5 },
      ];
      const scaleOpts = [0.75, 0.85, 1.0];
      body = `
        <div class="setting-row">
          <span class="setting-label">Weather</span>
          <div class="seg-group">
            ${weatherOpts.map((w) => `<button class="seg-btn ${s.weather === w ? 'active' : ''}" data-wx="${w}">${w}</button>`).join('')}
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">Hardware preset</span>
          <div class="seg-group seg-wrap">
            <button class="seg-btn ${g.preset === 'high' ? 'active' : ''}" data-hw-preset="high">High Quality</button>
            <button class="seg-btn ${g.preset === 'medium' ? 'active' : ''}" data-hw-preset="balanced">HD 520 Balanced</button>
            <button class="seg-btn ${g.preset === 'low' ? 'active' : ''}" data-hw-preset="maxfps">Max FPS</button>
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">Render distance</span>
          <input type="range" min="150" max="800" step="25" value="${g.renderDistance}" data-r="renderDistance" />
          <span class="setting-val">${g.renderDistance} m</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">Internal render scale</span>
          <div class="seg-group">
            ${scaleOpts.map((sc) => `<button class="seg-btn ${Math.abs(g.renderScale - sc) < 0.04 ? 'active' : ''}" data-rscale="${sc}">${sc.toFixed(2)}x</button>`).join('')}
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">Wet road reflections</span>
          <div class="seg-group">
            ${reflOpts.map((r) => `<button class="seg-btn ${Math.abs(g.roadReflectionScale - r.val) < 0.04 ? 'active' : ''}" data-refl="${r.val}">${r.label}</button>`).join('')}
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">Night shadows</span>
          <div class="seg-group">
            <button class="seg-btn ${g.nightShadowMode === 'ao' ? 'active' : ''}" data-shmode="ao">Soft AO</button>
            <button class="seg-btn ${g.nightShadowMode === 'dynamic' ? 'active' : ''}" data-shmode="dynamic">Streetlight + AO</button>
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">Foliage density</span>
          <input type="range" min="35" max="100" step="5" value="${Math.round(g.foliageDensity * 100)}" data-r="foliageDensity" />
          <span class="setting-val">${Math.round(g.foliageDensity * 100)}%</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">Rain streak count</span>
          <input type="range" min="600" max="3800" step="200" value="${g.rainCount}" data-r="rainCount" />
          <span class="setting-val">${g.rainCount}</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">Post-FX</span>
          <div class="seg-group seg-wrap">
            <button class="seg-btn ${g.bloomEnabled ? 'active' : ''}" data-toggle="bloomEnabled">Bloom</button>
            <button class="seg-btn ${g.aa !== 'off' ? 'active' : ''}" data-toggle-smaa="1">SMAA</button>
            <button class="seg-btn ${g.lensDistortionEnabled ? 'active' : ''}" data-toggle="lensDistortionEnabled">Lens</button>
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">HUD &amp; touch</span>
          <div class="seg-group">
            <button class="seg-btn ${g.showHud ? 'active' : ''}" data-toggle="showHud">HUD</button>
            <button class="seg-btn ${g.showTouchControls ? 'active' : ''}" data-toggle="showTouchControls">Touch</button>
          </div>
        </div>
      `;
    } else if (this.settingsTab === 'tune') {
      const t = s.tuning;
      const finishes: PaintFinish[] = ['metallic', 'gloss', 'matte', 'satin', 'pearl', 'chrome'];
      const carSwatches = [
        { name: 'Torch Red', hex: '#8d1014' },
        { name: 'Laguna Blue', hex: '#0e4d82' },
        { name: 'Obsidian', hex: '#12151b' },
        { name: 'Arctic White', hex: '#dce2e8' },
        { name: 'Racing Yellow', hex: '#c99a12' },
        { name: 'Blade Silver', hex: '#9ca4ad' },
        { name: 'Racing Green', hex: '#0f3c28' },
        { name: 'Sunset Copper', hex: '#a84418' },
        { name: 'Deep Plum', hex: '#3e1234' },
      ];
      const rimSwatches = [
        { name: 'Alloy Silver', hex: '#b8bfc8' },
        { name: 'Satin Bronze', hex: '#8f744c' },
        { name: 'Gunmetal', hex: '#3e444d' },
        { name: 'Stealth Black', hex: '#14161a' },
        { name: 'Champ Gold', hex: '#b89442' },
        { name: 'Forged White', hex: '#d4dae0' },
        { name: 'Copper', hex: '#a05a38' },
      ];
      body = `
        <div class="tune-section">
          <div class="tune-head">
            <span class="setting-label">Car paint color</span>
            <input type="color" value="${t.carColor}" data-tune-color="carColor" class="color-pick" />
          </div>
          <div class="swatch-row">
            ${carSwatches.map((sw) => `<button class="swatch-btn ${t.carColor.toLowerCase() === sw.hex ? 'active' : ''}" style="background:${sw.hex}" title="${sw.name}" data-swatch-target="carColor" data-hex="${sw.hex}"></button>`).join('')}
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">Paint finish</span>
          <div class="seg-group seg-wrap">
            ${finishes.map((f) => `<button class="seg-btn ${t.carFinish === f ? 'active' : ''}" data-finish-target="carFinish" data-fin="${f}">${f}</button>`).join('')}
          </div>
        </div>
        <div class="tune-section" style="margin-top:8px">
          <div class="tune-head">
            <span class="setting-label">Rim color</span>
            <input type="color" value="${t.rimColor}" data-tune-color="rimColor" class="color-pick" />
          </div>
          <div class="swatch-row">
            ${rimSwatches.map((sw) => `<button class="swatch-btn ${t.rimColor.toLowerCase() === sw.hex ? 'active' : ''}" style="background:${sw.hex}" title="${sw.name}" data-swatch-target="rimColor" data-hex="${sw.hex}"></button>`).join('')}
          </div>
        </div>
        <div class="setting-row">
          <span class="setting-label">Rim finish</span>
          <div class="seg-group seg-wrap">
            ${finishes.map((f) => `<button class="seg-btn ${t.rimFinish === f ? 'active' : ''}" data-finish-target="rimFinish" data-fin="${f}">${f}</button>`).join('')}
          </div>
        </div>
        <div class="btn-row">
          <button class="secondary-btn" data-act="tune-reset">Reset paint &amp; rims</button>
        </div>
      `;
    } else if (this.settingsTab === 'audio') {
      const a = s.audio;
      const slider = (key: keyof typeof a, label: string) => `
        <div class="setting-row">
          <span class="setting-label">${label}</span>
          <input type="range" min="0" max="100" value="${Math.round((a[key] as number) * 100)}" data-aud="${key}" />
          <span class="setting-val">${Math.round((a[key] as number) * 100)}%</span>
        </div>`;
      body = `
        ${slider('master', 'Master volume')}
        ${slider('tyresAndRain', 'Tyres and rain')}
        ${slider('engine', 'Engine')}
        ${slider('exhaust', 'Exhaust')}
        ${slider('stereoVolume', 'USB Stereo')}
      `;
    } else if (this.settingsTab === 'controls') {
      const modes: InputMode[] = ['auto', 'keyboard', 'controller'];
      body = `
        <div class="setting-row" style="margin-bottom:10px">
          <span class="setting-label">Input method</span>
          <div class="seg-group">
            ${modes.map((m) => `<button class="seg-btn ${s.inputMode === m ? 'active' : ''}" data-inmode="${m}">${m}</button>`).join('')}
          </div>
        </div>
        <div class="kb-grid">
          <span>Accelerate / Brake / Reverse</span><code>W S · ↑ ↓</code>
          <span>Steer</span><code>A D · ← →</code>
          <span>Handbrake</span><code>Space</code>
          <span>Switch camera (Cockpit / Chase / Hood / Orbit)</span><code>C</code>
          <span>Cycle weather (Rain / Foggy / Snow / Clear)</span><code>G</code>
          <span>Wipers</span><code>E</code>
          <span>Headlights / High / Off</span><code>L</code>
          <span>Left / Right blinker / Hazard</span><code>Z · X · T</code>
          <span>Post-processing FX toggle</span><code>B</code>
          <span>Look around / Orbit zoom</span><code>Drag · Wheel</code>
          <span>Zoom to retro stereo / console</span><code>Hold I</code>
          <span>USB Stereo / Play / Track</span><code>O · K · [ ]</code>
          <span>Record run (WebM)</span><code>V</code>
          <span>Mute · HUD · Fullscreen</span><code>M · H · F</code>
          <span>Pause · Restart</span><code>Esc/P · R</code>
        </div>
      `;
    } else {
      const seat = this.seatTab === 'base' ? s.seatBase : s.seatAtSpeed;
      body = `
        <div class="tabs" style="margin-top:-6px">
          <button class="tab-btn ${this.seatTab === 'base' ? 'active' : ''}" data-stab="base">Seat</button>
          <button class="tab-btn ${this.seatTab === 'speed' ? 'active' : ''}" data-stab="speed">At speed</button>
        </div>
        <div class="setting-row">
          <span class="setting-label">Focal length</span>
          <input type="range" min="14" max="42" step="0.5" value="${seat.focalLengthMm}" data-seat="focalLengthMm" />
          <span class="setting-val">${seat.focalLengthMm.toFixed(1)} mm</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">Left / right</span>
          <input type="range" min="-20" max="20" step="1" value="${Math.round(seat.offsetX * 100)}" data-seat="offsetX" />
          <span class="setting-val">${Math.round(seat.offsetX * 100)} cm</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">Lower / higher</span>
          <input type="range" min="-15" max="15" step="1" value="${Math.round(seat.offsetY * 100)}" data-seat="offsetY" />
          <span class="setting-val">${Math.round(seat.offsetY * 100)} cm</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">Back / forward</span>
          <input type="range" min="-20" max="20" step="1" value="${Math.round(seat.offsetZ * 100)}" data-seat="offsetZ" />
          <span class="setting-val">${Math.round(seat.offsetZ * 100)} cm</span>
        </div>
        <div class="setting-row">
          <span class="setting-label">View tilt</span>
          <input type="range" min="-10" max="12" step="0.5" value="${seat.tiltDeg}" data-seat="tiltDeg" />
          <span class="setting-val">${seat.tiltDeg > 0 ? '+' : ''}${seat.tiltDeg.toFixed(1)}°</span>
        </div>
        <div class="btn-row">
          <button class="secondary-btn" data-act="seat-reset">Reset seat</button>
        </div>
      `;
    }

    return `
      <div class="modal">
        <div class="modal-header">
          <div class="modal-title">Settings <span data-el="modal-fps" style="font-family:var(--font-mono);font-size:10px;color:var(--amber);margin-left:10px;font-weight:400">-- FPS</span></div>
          <button class="text-btn" data-act="close">Done (Esc)</button>
        </div>
        <div class="tabs">
          <button class="tab-btn ${this.settingsTab === 'graphics' ? 'active' : ''}" data-tab="graphics">Graphics</button>
          <button class="tab-btn ${this.settingsTab === 'tune' ? 'active' : ''}" data-tab="tune">Tune</button>
          <button class="tab-btn ${this.settingsTab === 'audio' ? 'active' : ''}" data-tab="audio">Audio</button>
          <button class="tab-btn ${this.settingsTab === 'controls' ? 'active' : ''}" data-tab="controls">Controls</button>
          <button class="tab-btn ${this.settingsTab === 'seat' ? 'active' : ''}" data-tab="seat">Seat &amp; lens</button>
        </div>
        ${body}
      </div>
    `;
  }

  private wireSettingsEvents(root: HTMLElement): void {
    root.querySelector('[data-act="close"]')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLElement)?.blur();
      this.openModal(this.returnModal);
    });
    root.querySelectorAll('[data-tab]').forEach((b) =>
      b.addEventListener('click', () => {
        this.settingsTab = (b as HTMLElement).dataset.tab as typeof this.settingsTab;
        this.renderModal();
      })
    );
    root.querySelectorAll('[data-stab]').forEach((b) =>
      b.addEventListener('click', () => {
        this.seatTab = (b as HTMLElement).dataset.stab as 'base' | 'speed';
        this.renderModal();
      })
    );
    root.querySelectorAll('[data-wx]').forEach((b) =>
      b.addEventListener('click', () => {
        this.settings.weather = (b as HTMLElement).dataset.wx as WeatherMode;
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelectorAll('[data-swatch-target]').forEach((b) =>
      b.addEventListener('click', () => {
        const key = (b as HTMLElement).dataset.swatchTarget as 'carColor' | 'rimColor';
        const hex = (b as HTMLElement).dataset.hex || '#8d1014';
        this.settings.tuning[key] = hex;
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelectorAll('[data-tune-color]').forEach((el) =>
      el.addEventListener('input', (e) => {
        const key = (el as HTMLElement).dataset.tuneColor as 'carColor' | 'rimColor';
        this.settings.tuning[key] = (e.target as HTMLInputElement).value;
        this.cb.onSettingsChanged(this.settings);
      })
    );
    root.querySelectorAll('[data-finish-target]').forEach((b) =>
      b.addEventListener('click', () => {
        const key = (b as HTMLElement).dataset.finishTarget as 'carFinish' | 'rimFinish';
        this.settings.tuning[key] = (b as HTMLElement).dataset.fin as PaintFinish;
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelector('[data-act="tune-reset"]')?.addEventListener('click', () => {
      this.settings.tuning = { ...DEFAULT_TUNING };
      this.cb.onSettingsChanged(this.settings);
      this.renderModal();
    });
    root.querySelectorAll('[data-hw-preset]').forEach((b) =>
      b.addEventListener('click', () => {
        const mode = (b as HTMLElement).dataset.hwPreset;
        const g = this.settings.graphics;
        if (mode === 'high') {
          g.preset = 'high'; g.renderScale = 1.0; g.renderDistance = 420; g.roadReflectionScale = 0.5;
          g.nightShadowMode = 'dynamic'; g.foliageDensity = 0.92; g.rainCount = 3000;
          g.bloomEnabled = true; g.lensDistortionEnabled = true; g.aa = '2x'; g.resPreset = '1080p';
        } else if (mode === 'maxfps') {
          g.preset = 'low'; g.renderScale = 0.75; g.renderDistance = 200; g.roadReflectionScale = 0;
          g.nightShadowMode = 'ao'; g.foliageDensity = 0.50; g.rainCount = 1000;
          g.bloomEnabled = false; g.lensDistortionEnabled = false; g.aa = 'off'; g.resPreset = 'low';
        } else {
          g.preset = 'medium'; g.renderScale = 0.85; g.renderDistance = 320; g.roadReflectionScale = 0.35;
          g.nightShadowMode = 'dynamic'; g.foliageDensity = 0.78; g.rainCount = 2200;
          g.bloomEnabled = true; g.lensDistortionEnabled = true; g.aa = '2x'; g.resPreset = '720p';
        }
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelectorAll('[data-rscale]').forEach((b) =>
      b.addEventListener('click', () => {
        this.settings.graphics.renderScale = Number((b as HTMLElement).dataset.rscale);
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelectorAll('[data-refl]').forEach((b) =>
      b.addEventListener('click', () => {
        this.settings.graphics.roadReflectionScale = Number((b as HTMLElement).dataset.refl);
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelectorAll('[data-shmode]').forEach((b) =>
      b.addEventListener('click', () => {
        this.settings.graphics.nightShadowMode = (b as HTMLElement).dataset.shmode as 'ao' | 'dynamic';
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelector('[data-toggle-smaa]')?.addEventListener('click', () => {
      this.settings.graphics.aa = this.settings.graphics.aa === 'off' ? '2x' : 'off';
      this.cb.onSettingsChanged(this.settings);
      this.renderModal();
    });
    root.querySelectorAll('[data-inmode]').forEach((b) =>
      b.addEventListener('click', () => {
        this.settings.inputMode = (b as HTMLElement).dataset.inmode as InputMode;
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelectorAll('[data-toggle]').forEach((b) =>
      b.addEventListener('click', () => {
        const key = (b as HTMLElement).dataset.toggle as 'showHud' | 'showTouchControls' | 'bloomEnabled' | 'lensDistortionEnabled';
        this.settings.graphics[key] = !this.settings.graphics[key];
        this.cb.onSettingsChanged(this.settings);
        this.renderModal();
      })
    );
    root.querySelector('[data-r="renderDistance"]')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.settings.graphics.renderDistance = val;
      const lbl = (e.target as HTMLElement).nextElementSibling;
      if (lbl) lbl.textContent = `${val} m`;
      this.cb.onSettingsChanged(this.settings);
    });
    root.querySelector('[data-r="foliageDensity"]')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.settings.graphics.foliageDensity = val / 100;
      const lbl = (e.target as HTMLElement).nextElementSibling;
      if (lbl) lbl.textContent = `${val}%`;
      this.cb.onSettingsChanged(this.settings);
    });
    root.querySelector('[data-r="rainCount"]')?.addEventListener('input', (e) => {
      const val = Number((e.target as HTMLInputElement).value);
      this.settings.graphics.rainCount = val;
      const lbl = (e.target as HTMLElement).nextElementSibling;
      if (lbl) lbl.textContent = String(val);
      this.cb.onSettingsChanged(this.settings);
    });
    root.querySelectorAll('[data-aud]').forEach((el) =>
      el.addEventListener('input', (e) => {
        const key = (el as HTMLElement).dataset.aud as keyof StoredSettings['audio'];
        const val = Number((e.target as HTMLInputElement).value);
        (this.settings.audio[key] as number) = val / 100;
        const lbl = (e.target as HTMLElement).nextElementSibling;
        if (lbl) lbl.textContent = `${val}%`;
        this.cb.onSettingsChanged(this.settings);
      })
    );
    root.querySelectorAll('[data-seat]').forEach((el) =>
      el.addEventListener('input', (e) => {
        const key = (el as HTMLElement).dataset.seat as keyof StoredSettings['seatBase'];
        const raw = Number((e.target as HTMLInputElement).value);
        const seat = this.seatTab === 'base' ? this.settings.seatBase : this.settings.seatAtSpeed;
        if (key === 'offsetX' || key === 'offsetY' || key === 'offsetZ') {
          seat[key] = raw / 100;
          const lbl = (e.target as HTMLElement).nextElementSibling;
          if (lbl) lbl.textContent = `${raw} cm`;
        } else if (key === 'focalLengthMm') {
          seat[key] = raw;
          const lbl = (e.target as HTMLElement).nextElementSibling;
          if (lbl) lbl.textContent = `${raw.toFixed(1)} mm`;
        } else {
          seat[key] = raw;
          const lbl = (e.target as HTMLElement).nextElementSibling;
          if (lbl) lbl.textContent = `${raw > 0 ? '+' : ''}${raw.toFixed(1)}°`;
        }
        this.cb.onSettingsChanged(this.settings);
      })
    );
    root.querySelector('[data-act="seat-reset"]')?.addEventListener('click', () => {
      this.settings.seatBase = { ...DEFAULT_SEAT_BASE };
      this.settings.seatAtSpeed = { ...DEFAULT_SEAT_SPEED };
      this.cb.onSettingsChanged(this.settings);
      this.renderModal();
    });
  }

  private escapeHtml(str: string): string {
    return str.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]!));
  }
}
