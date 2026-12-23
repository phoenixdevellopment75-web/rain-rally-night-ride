import './ui/styles.css';
import { GameEngine } from './core/engine';

const canvas = document.getElementById('game-canvas') as HTMLCanvasElement | null;
const uiRoot = document.getElementById('ui-root') as HTMLElement | null;

if (canvas && uiRoot) {
  const engine = new GameEngine(canvas, uiRoot);
  // Expose lightweight debug handle for automated QA verification
  (window as unknown as { __plus4?: GameEngine }).__plus4 = engine;
  engine.init().catch((err) => {
    console.error('[+4°] Failed to initialize:', err);
  });
}
