import './ui/styles.css';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
const uiRoot = document.getElementById('ui-root') as HTMLElement | null;

function hasWebGLSupport(): boolean {
  try {
    const probe = document.createElement('canvas');
    return Boolean(probe.getContext('webgl2') || probe.getContext('webgl'));
  } catch {
    return false;
  }
}

function showStartupError(root: HTMLElement, title: string, detail: string, onRetry: () => void): void {
  root.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'init-error-screen';
  wrap.innerHTML = `
    <div class="init-error-card" role="alert">
      <div class="init-error-badge">+4° · STARTUP ERROR</div>
      <h1 class="init-error-title"></h1>
      <p class="init-error-detail"></p>
      <div class="init-error-actions">
        <button class="primary-btn" type="button" data-act="retry">Retry</button>
        <button class="secondary-btn" type="button" data-act="reload">Reload page</button>
      </div>
    </div>
  `;
  (wrap.querySelector('.init-error-title') as HTMLElement).textContent = title;
  (wrap.querySelector('.init-error-detail') as HTMLElement).textContent = detail;
  wrap.querySelector('[data-act="retry"]')?.addEventListener('click', () => {
    wrap.remove();
    onRetry();
  });
  wrap.querySelector('[data-act="reload"]')?.addEventListener('click', () => {
    window.location.reload();
  });
  root.appendChild(wrap);
}

let activeEngine: { dispose: () => void } | null = null;

async function boot(): Promise<void> {
  if (!canvas || !uiRoot) return;

  if (!hasWebGLSupport()) {
    showStartupError(
      uiRoot,
      'WebGL is unavailable',
      'Enable hardware acceleration or try a modern WebGL-capable browser to launch Rain Rally Night Ride.',
      () => void boot()
    );
    return;
  }

  try {
    activeEngine?.dispose();
    activeEngine = null;
    uiRoot.innerHTML = '';

    const { GameEngine } = await import('./core/engine');
    const engine = new GameEngine(canvas, uiRoot);
    activeEngine = engine;
    (window as unknown as { __plus4?: typeof engine }).__plus4 = engine;
    await engine.init();
  } catch (err) {
    console.error('[+4°] Failed to initialize:', err);
    const msg = err instanceof Error ? err.message : String(err);
    showStartupError(
      uiRoot,
      'Could not load the stage',
      `Failed to initialize WebGL, physics, or 3D vehicle assets (${msg.slice(0, 180)}). Check your connection and try again.`,
      () => void boot()
    );
  }
}

void boot();
