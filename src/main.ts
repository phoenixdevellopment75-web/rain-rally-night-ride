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

function classifyStartupError(err: unknown): { title: string; detail: string; canRetry: boolean } {
  const msg = err instanceof Error ? err.message : String(err);
  const low = msg.toLowerCase();
  if (low.includes('webgl') || low.includes('context')) {
    return {
      title: 'WebGL error',
      detail: `Graphics context failed (${msg.slice(0, 140)}). Enable hardware acceleration or reload.`,
      canRetry: false,
    };
  }
  if (low.includes('shader') || low.includes('program') || low.includes('glsl')) {
    return {
      title: 'Shader error',
      detail: `Could not compile shaders (${msg.slice(0, 140)}). Try updating graphics drivers or reloading.`,
      canRetry: true,
    };
  }
  if (low.includes('404') || low.includes('.glb') || low.includes('not found') || low.includes('model')) {
    return {
      title: 'Missing 3D asset',
      detail: `Required vehicle or world file failed to load (${msg.slice(0, 140)}).`,
      canRetry: true,
    };
  }
  if (low.includes('fetch') || low.includes('network') || low.includes('failed to fetch')) {
    return {
      title: 'Network error',
      detail: 'Could not reach game assets. Check your connection and retry.',
      canRetry: true,
    };
  }
  if (low.includes('physics')) {
    return {
      title: 'Physics error',
      detail: `Vehicle solver failed to initialize (${msg.slice(0, 140)}).`,
      canRetry: true,
    };
  }
  return {
    title: 'Startup error',
    detail: `Could not initialize the stage (${msg.slice(0, 140)}).`,
    canRetry: true,
  };
}

function showStartupError(root: HTMLElement, title: string, detail: string, canRetry: boolean, onRetry?: () => void): void {
  root.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'init-error-screen';
  wrap.innerHTML = `
    <div class="init-error-card" role="alert">
      <div class="init-error-badge">+4° · STARTUP</div>
      <h1 class="init-error-title"></h1>
      <p class="init-error-detail"></p>
      <div class="init-error-actions">
        ${canRetry ? '<button class="primary-btn" type="button" data-act="retry">Retry</button>' : ''}
        <button class="${canRetry ? 'secondary-btn' : 'primary-btn'}" type="button" data-act="reload">Reload page</button>
      </div>
    </div>
  `;
  (wrap.querySelector('.init-error-title') as HTMLElement).textContent = title;
  (wrap.querySelector('.init-error-detail') as HTMLElement).textContent = detail;
  if (canRetry && onRetry) {
    wrap.querySelector('[data-act="retry"]')?.addEventListener('click', () => {
      wrap.remove();
      onRetry();
    });
  }
  wrap.querySelector('[data-act="reload"]')?.addEventListener('click', () => {
    window.location.reload();
  });
  root.appendChild(wrap);
}

let activeEngine: { dispose: () => void } | null = null;
let contextBanner: HTMLDivElement | null = null;

function setContextLostBanner(root: HTMLElement, lost: boolean): void {
  if (!lost) {
    contextBanner?.remove();
    contextBanner = null;
    return;
  }
  if (contextBanner) return;
  const el = document.createElement('div');
  el.className = 'init-error-screen';
  el.setAttribute('role', 'status');
  el.innerHTML = `
    <div class="init-error-card">
      <div class="init-error-badge">+4° · DISPLAY</div>
      <h1 class="init-error-title">WebGL context lost</h1>
      <p class="init-error-detail">Waiting for GPU recovery. Reload if the display does not restore.</p>
      <div class="init-error-actions">
        <button class="secondary-btn" type="button" data-act="reload">Reload page</button>
      </div>
    </div>
  `;
  el.querySelector('[data-act="reload"]')?.addEventListener('click', () => window.location.reload());
  root.appendChild(el);
  contextBanner = el;
}

if (canvas && uiRoot) {
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    setContextLostBanner(uiRoot, true);
  });
  canvas.addEventListener('webglcontextrestored', () => {
    setContextLostBanner(uiRoot, false);
  });
}

async function boot(): Promise<void> {
  if (!canvas || !uiRoot) return;

  if (!hasWebGLSupport()) {
    showStartupError(
      uiRoot,
      'WebGL is unavailable',
      'This browser or GPU session cannot create a WebGL context. Enable hardware acceleration or open in a WebGL-capable browser.',
      false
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
    const info = classifyStartupError(err);
    showStartupError(uiRoot, info.title, info.detail, info.canRetry, () => void boot());
  }
}

void boot();
