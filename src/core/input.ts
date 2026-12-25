import type { InputMode } from '../types';

export interface DrivingInput {
  throttle: number; // 0..1
  brake: number; // 0..1
  steer: number; // -1 (left) .. +1 (right)
  handbrake: number; // 0..1
  zoomHeld: boolean;
  lookDeltaX: number;
  lookDeltaY: number;
  wheelDelta: number;
  isDragging: boolean;
}

export interface InputCallbacks {
  onToggleWipers?: () => void;
  onToggleLights?: () => void;
  onToggleLeftBlinker?: () => void;
  onToggleRightBlinker?: () => void;
  onToggleHazard?: () => void;
  onTogglePostFx?: () => void;
  onCycleWeather?: () => void;
  onCycleCamera?: () => void;
  onRestart?: () => void;
  onTogglePause?: () => void;
  onToggleMute?: () => void;
  onToggleHud?: () => void;
  onToggleFullscreen?: () => void;
  onToggleStereo?: () => void;
  onStereoPlayPause?: () => void;
  onStereoPrev?: () => void;
  onStereoNext?: () => void;
  onToggleRecord?: () => void;
}

export class InputManager {
  private keys = new Set<string>();
  private touchState = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
  private dragActive = false;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pendingLookX = 0;
  private pendingLookY = 0;
  private pendingWheel = 0;
  private callbacks: InputCallbacks;
  private inputMode: InputMode = 'auto';
  private enabled = true;
  private canvas: HTMLElement;

  constructor(canvas: HTMLElement, callbacks: InputCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.bindEvents();
  }

  public setInputMode(mode: InputMode): void {
    this.inputMode = mode;
  }

  public setGameplayKeysEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.keys.clear();
  }

  public setTouchControls(partial: Partial<typeof this.touchState>): void {
    Object.assign(this.touchState, partial);
  }

  public resetTouchControls(): void {
    this.touchState.throttle = 0;
    this.touchState.brake = 0;
    this.touchState.steer = 0;
    this.touchState.handbrake = 0;
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
      return;
    }

    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }

    const isRepeat = e.repeat;
    this.keys.add(code);

    if (isRepeat) return;

    if (code === 'Escape' || code === 'KeyP') {
      this.callbacks.onTogglePause?.();
      return;
    }
    if (code === 'KeyM') {
      this.callbacks.onToggleMute?.();
      return;
    }
    if (code === 'KeyF') {
      this.callbacks.onToggleFullscreen?.();
      return;
    }
    if (code === 'KeyO') {
      this.callbacks.onToggleStereo?.();
      return;
    }
    if (code === 'KeyK') {
      this.callbacks.onStereoPlayPause?.();
      return;
    }
    if (code === 'BracketLeft') {
      this.callbacks.onStereoPrev?.();
      return;
    }
    if (code === 'BracketRight') {
      this.callbacks.onStereoNext?.();
      return;
    }
    if (code === 'KeyH') {
      this.callbacks.onToggleHud?.();
      return;
    }
    if (code === 'KeyV') {
      this.callbacks.onToggleRecord?.();
      return;
    }

    if (!this.enabled) return;

    if (code === 'KeyE') this.callbacks.onToggleWipers?.();
    else if (code === 'KeyL') this.callbacks.onToggleLights?.();
    else if (code === 'KeyZ') this.callbacks.onToggleLeftBlinker?.();
    else if (code === 'KeyX') this.callbacks.onToggleRightBlinker?.();
    else if (code === 'KeyT') this.callbacks.onToggleHazard?.();
    else if (code === 'KeyB') this.callbacks.onTogglePostFx?.();
    else if (code === 'KeyG') this.callbacks.onCycleWeather?.();
    else if (code === 'KeyC') this.callbacks.onCycleCamera?.();
    else if (code === 'KeyR') this.callbacks.onRestart?.();
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keys.delete(e.code);
  };

  private onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement)?.closest('button, input, .modal, .touch-controls')) return;
    this.dragActive = true;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
  };

  private onPointerMove = (e: PointerEvent): void => {
    if (!this.dragActive) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.pendingLookX += dx;
    this.pendingLookY += dy;
  };

  private onPointerUp = (): void => {
    this.dragActive = false;
  };

  private onWheel = (e: WheelEvent): void => {
    if ((e.target as HTMLElement)?.closest('.modal, .stereo-deck')) return;
    this.pendingWheel += Math.sign(e.deltaY) * Math.min(1.2, Math.abs(e.deltaY) * 0.01);
  };

  private onBlur = (): void => {
    this.keys.clear();
    this.resetTouchControls();
    this.dragActive = false;
  };

  private bindEvents(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: true });
    window.addEventListener('pointermove', this.onPointerMove);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
  }

  public sample(): DrivingInput {
    let throttle = this.touchState.throttle;
    let brake = this.touchState.brake;
    let steer = this.touchState.steer;
    let handbrake = this.touchState.handbrake;

    if (this.enabled && this.inputMode !== 'controller') {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) throttle = Math.max(throttle, 1);
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) brake = Math.max(brake, 1);
      const left = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
      const right = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
      if (left || right) steer = right - left;
      if (this.keys.has('Space')) handbrake = Math.max(handbrake, 1);
    }

    // Gamepad polling
    if (this.enabled && this.inputMode !== 'keyboard' && typeof navigator.getGamepads === 'function') {
      const pads = navigator.getGamepads();
      for (const pad of pads) {
        if (!pad) continue;
        const deadzone = 0.08;
        const rawAxis = pad.axes[0] ?? 0;
        const ax = Math.abs(rawAxis) > deadzone ? (rawAxis - Math.sign(rawAxis) * deadzone) / (1 - deadzone) : 0;
        if (Math.abs(ax) > 0.01) steer = Math.max(-1, Math.min(1, ax));
        const r2 = pad.buttons[7]?.value ?? 0;
        const l2 = pad.buttons[6]?.value ?? 0;
        if (r2 > 0.03) throttle = Math.max(throttle, r2);
        if (l2 > 0.03) brake = Math.max(brake, l2);
        if (pad.buttons[0]?.pressed || pad.buttons[1]?.pressed) handbrake = 1;
        break;
      }
    }

    const lookDeltaX = this.pendingLookX;
    const lookDeltaY = this.pendingLookY;
    const wheelDelta = this.pendingWheel;
    this.pendingLookX = 0;
    this.pendingLookY = 0;
    this.pendingWheel = 0;

    return {
      throttle,
      brake,
      steer,
      handbrake,
      zoomHeld: this.keys.has('KeyI'),
      lookDeltaX,
      lookDeltaY,
      wheelDelta,
      isDragging: this.dragActive,
    };
  }

  public dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
  }
}
