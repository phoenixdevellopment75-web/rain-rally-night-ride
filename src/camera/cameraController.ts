import * as THREE from 'three';
import type { CameraMode, SeatConfig } from '../types';
import type { DrivingInput } from '../core/input';
import type { PhysicsState } from '../vehicle/physics';
import { CORVETTE_CONFIG } from '../vehicle/carModel';

export class CameraController {
  private camera: THREE.PerspectiveCamera;
  public mode: CameraMode = 'cockpit';
  private seatBase: SeatConfig;
  private seatAtSpeed: SeatConfig;

  private lookYaw = 0;
  private lookPitch = 0;
  private zoomBlend = 0;

  private chaseOrbitYaw = 0;
  private chaseOrbitPitch = 0;
  private chaseSwaySmooth = 0;
  private chaseDistSmooth = 3.95;

  private orbitYaw = 0.62;
  private orbitPitch = 0.22;
  private orbitDist = 4.65;
  private orbitYawSmooth = 0.62;
  private orbitPitchSmooth = 0.22;
  private orbitDistSmooth = 4.65;

  private shakeMag = 0;
  private readonly driverX = CORVETTE_CONFIG.steeringWheelAnchor.x; // -0.387
  public menuShotIndex = 0;
  private readonly shotDuration = 5.6;

  public getMenuShotKind(timeSec: number): 'exterior' | 'interior' {
    const idx = Math.floor(timeSec / this.shotDuration) % 5;
    this.menuShotIndex = idx;
    return idx === 1 ? 'interior' : 'exterior';
  }

  constructor(camera: THREE.PerspectiveCamera, seatBase: SeatConfig, seatAtSpeed: SeatConfig) {
    this.camera = camera;
    this.seatBase = { ...seatBase };
    this.seatAtSpeed = { ...seatAtSpeed };
  }

  public setSeatConfig(base: SeatConfig, atSpeed: SeatConfig): void {
    this.seatBase = { ...base };
    this.seatAtSpeed = { ...atSpeed };
  }

  public cycleMode(): CameraMode {
    const order: CameraMode[] = ['cockpit', 'chase', 'hood', 'orbit'];
    const i = order.indexOf(this.mode);
    this.mode = order[(i + 1) % order.length];
    return this.mode;
  }

  public addShake(amount: number): void {
    this.shakeMag = Math.min(0.42, this.shakeMag + amount);
  }

  public update(
    dt: number,
    timeSec: number,
    state: PhysicsState,
    input: DrivingInput,
    menuShowcase: boolean,
    sampleGroundY?: (x: number, z: number) => number
  ): void {
    this.shakeMag = Math.max(0, this.shakeMag - dt * 1.6);

    if (menuShowcase) {
      // Multi-shot real-time cinematic homepage showcase cycling smoothly every 5.6s!
      const shotIdx = Math.floor(timeSec / this.shotDuration) % 5;
      this.menuShotIndex = shotIdx;
      const p = (timeSec % this.shotDuration) / this.shotDuration;
      const s = p * p * (3 - 2 * p); // smooth ease-in-out glide

      const cx = state.x;
      const cy = state.y;
      const cz = state.z;
      this.camera.rotation.order = 'YXZ';

      if (shotIdx === 0) {
        // Shot 0: Dramatic low front-3/4 hero tracking glide framing Corvette cleanly below title sky band
        const ang = THREE.MathUtils.lerp(-0.92, -0.38, s);
        const dist = THREE.MathUtils.lerp(5.05, 4.2, s);
        const h = THREE.MathUtils.lerp(1.26, 0.98, s);
        this.camera.fov = 44;
        this.camera.updateProjectionMatrix();
        this.camera.position.set(cx + Math.sin(ang) * dist, cy + h, cz - Math.cos(ang) * dist);
        this.camera.lookAt(cx + 0.05, cy + 0.80, cz - 0.12);
      } else if (shotIdx === 1) {
        // Shot 1: Intimate interior cockpit slider panning across steering wheel, OLED cluster & retro cassette deck
        const lx = THREE.MathUtils.lerp(-0.46, 0.10, s);
        const ly = THREE.MathUtils.lerp(1.06, 0.99, s);
        const lz = THREE.MathUtils.lerp(0.22, 0.06, s);
        this.camera.fov = 58;
        this.camera.updateProjectionMatrix();
        this.camera.position.set(cx + lx, cy + ly, cz + lz);
        this.camera.lookAt(cx + THREE.MathUtils.lerp(-0.34, 0.04, s), cy + THREE.MathUtils.lerp(0.84, 0.78, s), cz - 0.44);
      } else if (shotIdx === 2) {
        // Shot 2: Sweeping low rear-3/4 shot showcasing quad taillights, exhausts & wet reflections
        const ang = THREE.MathUtils.lerp(0.45, 1.05, s);
        const dist = THREE.MathUtils.lerp(4.45, 3.95, s);
        const h = THREE.MathUtils.lerp(1.05, 0.86, s);
        this.camera.fov = 46;
        this.camera.updateProjectionMatrix();
        this.camera.position.set(cx + Math.sin(ang) * dist, cy + h, cz + Math.cos(ang) * dist);
        this.camera.lookAt(cx, cy + 0.62, cz + 0.25);
      } else if (shotIdx === 3) {
        // Shot 3: Tight low wheel-arch macro glide highlighting rebuilt smooth tire, split-spoke rim & gravel
        const zOff = THREE.MathUtils.lerp(-2.2, 1.1, s);
        this.camera.fov = 38;
        this.camera.updateProjectionMatrix();
        this.camera.position.set(cx - 2.25, cy + 0.56, cz + zOff);
        this.camera.lookAt(cx - 0.55, cy + 0.44, cz + zOff * 0.45 - 0.55);
      } else {
        // Shot 4: Atmospheric overhead crane pulling up down the misty forest highway
        const h = THREE.MathUtils.lerp(1.85, 3.8, s);
        const zOff = THREE.MathUtils.lerp(4.8, 7.2, s);
        this.camera.fov = 52;
        this.camera.updateProjectionMatrix();
        this.camera.position.set(cx + THREE.MathUtils.lerp(-1.4, 1.2, s), cy + h, cz + zOff);
        this.camera.lookAt(cx, cy + 0.72, cz - 14.0);
      }
      return;
    }

    if (Math.abs(input.lookDeltaX) > 0.01 || Math.abs(input.lookDeltaY) > 0.01) {
      if (this.mode === 'orbit') {
        this.orbitYaw -= input.lookDeltaX * 0.0055;
        this.orbitPitch = Math.max(0.06, Math.min(0.88, this.orbitPitch + input.lookDeltaY * 0.0045));
      } else if (this.mode === 'chase') {
        this.chaseOrbitYaw = Math.max(-2.6, Math.min(2.6, this.chaseOrbitYaw - input.lookDeltaX * 0.0055));
        this.chaseOrbitPitch = Math.max(-0.14, Math.min(0.55, this.chaseOrbitPitch + input.lookDeltaY * 0.004));
      } else {
        this.lookYaw = Math.max(-1.60, Math.min(1.60, this.lookYaw - input.lookDeltaX * 0.0045));
        this.lookPitch = Math.max(-0.55, Math.min(0.55, this.lookPitch - input.lookDeltaY * 0.0038));
      }
    } else if (!input.isDragging) {
      if (this.mode === 'cockpit') {
        this.lookYaw *= Math.exp(-3.2 * dt);
        this.lookPitch *= Math.exp(-3.2 * dt);
      } else if (this.mode === 'chase') {
        this.chaseOrbitYaw *= Math.exp(-2.4 * dt);
        this.chaseOrbitPitch *= Math.exp(-2.4 * dt);
      }
    }

    if (this.mode === 'orbit' && Math.abs(input.wheelDelta) > 0.001) {
      this.orbitDist = Math.max(3.0, Math.min(9.5, this.orbitDist + input.wheelDelta * 0.48));
    }

    // Only shake on genuine physical collision impacts — zero constant buzzing jitter while driving!
    const shakeX = this.shakeMag > 0.005 ? (Math.random() - 0.5) * this.shakeMag * 0.11 : 0;
    const shakeY = this.shakeMag > 0.005 ? (Math.random() - 0.5) * this.shakeMag * 0.09 : 0;
    const speedT = Math.min(1, state.speedKmh / 160);

    const fwdX = -Math.sin(state.heading);
    const fwdZ = -Math.cos(state.heading);
    const rgtX = Math.cos(state.heading);
    const rgtZ = -Math.sin(state.heading);

    if (this.mode === 'cockpit') {
      this.zoomBlend += ((input.zoomHeld ? 1 : 0) - this.zoomBlend) * Math.min(1, dt * 9);

      const ox = THREE.MathUtils.lerp(this.seatBase.offsetX, this.seatAtSpeed.offsetX, speedT);
      const oy = THREE.MathUtils.lerp(this.seatBase.offsetY, this.seatAtSpeed.offsetY, speedT);
      const oz = THREE.MathUtils.lerp(this.seatBase.offsetZ, this.seatAtSpeed.offsetZ, speedT);
      const tilt = THREE.MathUtils.lerp(this.seatBase.tiltDeg, this.seatAtSpeed.tiltDeg, speedT);

      const headBob = Math.min(1, Math.max(0, (state.speedKmh - 18) / 110)) * Math.sin(timeSec * 10.5) * 0.0026;
      const targetFov = THREE.MathUtils.lerp(56 + speedT * 16, 32, this.zoomBlend);
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8);
      this.camera.updateProjectionMatrix();

      // Calm, planted Assetto Corsa cockpit view (minimal nauseating bounce while preserving speed/G feel!)
      const lx = this.driverX + ox - state.latG * 0.010 + this.zoomBlend * 0.24 + shakeX;
      const ly = 1.072 + oy + headBob - this.zoomBlend * 0.12 + shakeY;
      const lz = 0.185 + oz - state.longG * 0.010 - this.zoomBlend * 0.12;

      this.camera.position.set(
        state.x + rgtX * lx + fwdX * -lz,
        state.y + ly + (state.heaveOffset ?? 0) * 0.88,
        state.z + rgtZ * lx + fwdZ * -lz
      );
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(
        (-tilt * Math.PI) / 180 - 0.024 + this.lookPitch + state.pitch * 0.88 - this.zoomBlend * 0.22,
        state.heading + this.lookYaw - state.steerAngle * 0.075 - this.zoomBlend * 0.44,
        state.roll * 0.88 - state.steerAngle * 0.048 * speedT
      );
      return;
    }

    if (this.mode === 'hood') {
      const targetFov = 58 + speedT * 15;
      this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 8);
      this.camera.updateProjectionMatrix();
      this.camera.position.set(
        state.x + fwdX * 0.72 + shakeX,
        state.y + 1.15 + (state.heaveOffset ?? 0) * 0.6 + shakeY,
        state.z + fwdZ * 0.72
      );
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(state.pitch * 0.65 - 0.055, state.heading + this.lookYaw * 0.45, state.roll * 0.4 - state.steerAngle * 0.06 * speedT);
      return;
    }

    if (this.mode === 'orbit') {
      // ZERO-GLITCH orbit cam: smooth spherical angles only, lock rigidly onto interpolated car position!
      // Eliminates frame-lag judder completely while driving at high speed!
      this.camera.fov += (50 - this.camera.fov) * Math.min(1, dt * 8);
      this.camera.updateProjectionMatrix();

      const damp = 1 - Math.exp(-10 * dt);
      this.orbitYawSmooth += (this.orbitYaw - this.orbitYawSmooth) * damp;
      this.orbitPitchSmooth += (this.orbitPitch - this.orbitPitchSmooth) * damp;
      this.orbitDistSmooth += (this.orbitDist - this.orbitDistSmooth) * damp;

      const ang = state.heading + this.orbitYawSmooth;
      const cosP = Math.cos(this.orbitPitchSmooth);
      const targetX = state.x;
      const targetY = state.y + 0.62 + (state.heaveOffset ?? 0) * 0.35;
      const targetZ = state.z;

      const ox = targetX + Math.sin(ang) * cosP * this.orbitDistSmooth;
      const oz = targetZ + Math.cos(ang) * cosP * this.orbitDistSmooth;
      const minOrbitY = (sampleGroundY ? sampleGroundY(ox, oz) : state.y) + 0.55;
      const oy = Math.max(minOrbitY, targetY + Math.sin(this.orbitPitchSmooth) * this.orbitDistSmooth);
      this.camera.position.set(ox, oy, oz);
      this.camera.lookAt(targetX, targetY, targetZ);
      return;
    }

    // Closer, sportier Assetto Corsa / Forza-style chase cam with car-relative damped offset (zero rubberband!)
    const targetDist = 4.25 + speedT * 0.55;
    const baseHeight = 1.66 + speedT * 0.08;
    const targetSway = -state.steerAngle * 0.38;
    const damp = 1 - Math.exp(-9 * dt);
    this.chaseDistSmooth += (targetDist - this.chaseDistSmooth) * damp;
    this.chaseSwaySmooth += (targetSway - this.chaseSwaySmooth) * damp;

    const orbitAng = state.heading + this.chaseOrbitYaw;
    const camX = state.x + Math.sin(orbitAng) * this.chaseDistSmooth + rgtX * this.chaseSwaySmooth + shakeX;
    const camZ = state.z + Math.cos(orbitAng) * this.chaseDistSmooth + rgtZ * this.chaseSwaySmooth;
    const minChaseY = (sampleGroundY ? sampleGroundY(camX, camZ) : state.y) + 0.65;
    const camY = Math.max(minChaseY, state.y + Math.max(0.75, baseHeight + Math.sin(this.chaseOrbitPitch) * this.chaseDistSmooth * 0.65) + shakeY);

    const targetFov = 56 + speedT * 16;
    this.camera.fov += (targetFov - this.camera.fov) * Math.min(1, dt * 6);
    this.camera.updateProjectionMatrix();
    this.camera.position.set(camX, camY, camZ);
    this.camera.lookAt(
      state.x + fwdX * 6.8,
      state.y + 0.72 + (state.heaveOffset ?? 0) * 0.35,
      state.z + fwdZ * 6.8
    );
    this.camera.rotateZ(-state.steerAngle * 0.055 * speedT);
  }
}
