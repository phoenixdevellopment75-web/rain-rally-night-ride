import * as THREE from 'three';
import type { DrivingInput } from '../core/input';
import type { CameraMode, CarId } from '../types';
import type { PhysicsState } from '../vehicle/physics';

export type CinematicShotKind =
  | 'drone'
  | 'roadside-apex'
  | 'low-front-34'
  | 'low-rear-34'
  | 'crane-overhead'
  | 'wheel-macro'
  | 'long-lens-brake';

const CAR_CHASE_BASE_DIST: Record<CarId, number> = {
  corvette: 3.68,
  'audi-a3-rally': 4.15,
  'camaro-z28': 3.96,
  'rally-hatch': 3.65,
};

export class CameraController {
  private camera: THREE.PerspectiveCamera;
  public mode: CameraMode = 'chase';
  private activeCarId: CarId = 'corvette';

  // Independent damped chase camera state (zero jitter / zero rubberband)
  private chasePos = new THREE.Vector3(0, 1.5, 3.6);
  private chaseLook = new THREE.Vector3(0, 0.72, -6.5);
  private chaseInitialized = false;
  private chaseOrbitYaw = 0;
  private chaseOrbitPitch = 0;
  private chaseRollSmooth = 0;

  private lookYaw = 0;
  private lookPitch = 0;

  private orbitYaw = 0.62;
  private orbitPitch = 0.22;
  private orbitDist = 4.45;
  private orbitYawSmooth = 0.62;
  private orbitPitchSmooth = 0.22;
  private orbitDistSmooth = 4.45;

  // Cinematic director state (motivated shot selection — zero random jumps!)
  public activeShot: CinematicShotKind = 'low-front-34';
  private shotElapsed = 0;
  private shotDuration = 4.4;
  private shotAnchor = new THREE.Vector3();
  private shotAnchorReady = false;
  private shotCurve: THREE.CatmullRomCurve3 | null = null;
  private cinPosSmooth = new THREE.Vector3();
  private cinLookSmooth = new THREE.Vector3();
  private cinLocalPosSmooth = new THREE.Vector3();
  private cinLocalLookSmooth = new THREE.Vector3();
  private cinFovSmooth = 46;
  private cinInitialized = false;
  private cinWasLocal = false;
  private lastShotIdx = -1;
  private shakeMag = 0;

  private readonly tmpTargetPos = new THREE.Vector3();
  private readonly tmpTargetLook = new THREE.Vector3();
  private readonly tmpLocalPos = new THREE.Vector3();
  private readonly tmpLocalLook = new THREE.Vector3();

  constructor(camera: THREE.PerspectiveCamera) {
    this.camera = camera;
  }

  public setCarId(carId: CarId): void {
    this.activeCarId = carId;
    this.chaseInitialized = false;
  }

  public resetChaseSnap(): void {
    this.chaseInitialized = false;
    this.cinInitialized = false;
    this.shotAnchorReady = false;
  }

  public setMode(mode: CameraMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    if (mode === 'chase') this.chaseInitialized = false;
    if (mode === 'cinematic') {
      this.cinInitialized = false;
      this.shotAnchorReady = false;
      this.shotElapsed = 0;
    }
  }

  public cycleMode(): CameraMode {
    const order: CameraMode[] = ['chase', 'hood', 'road', 'orbit', 'cinematic'];
    const i = order.indexOf(this.mode);
    this.setMode(order[(i + 1) % order.length]);
    return this.mode;
  }

  public addShake(amount: number): void {
    this.shakeMag = Math.min(0.36, this.shakeMag + amount);
  }

  private pickNextShot(state: PhysicsState, curvature: number): CinematicShotKind {
    // Motivated shot selection from real driving physics & road geometry
    const brakingHard = state.longG < -0.32 && state.speedKmh > 40;
    const cornering = Math.abs(curvature) > 0.0055 || Math.abs(state.latG) > 0.25;
    const fastStraight = state.speedKmh > 78 && !cornering;

    if (brakingHard && this.activeShot !== 'long-lens-brake') return 'long-lens-brake';
    if (cornering && this.activeShot !== 'roadside-apex') return 'roadside-apex';
    if (fastStraight && this.activeShot !== 'drone' && this.activeShot !== 'crane-overhead') {
      return this.lastShotIdx % 2 === 0 ? 'drone' : 'crane-overhead';
    }

    const cycle: CinematicShotKind[] = [
      'low-front-34',
      'drone',
      'roadside-apex',
      'low-rear-34',
      'wheel-macro',
      'crane-overhead',
      'long-lens-brake',
    ];
    this.lastShotIdx = (this.lastShotIdx + 1) % cycle.length;
    return cycle[this.lastShotIdx];
  }

  private setupShot(kind: CinematicShotKind, state: PhysicsState, curvature: number, sampleGroundY?: (x: number, z: number) => number): void {
    this.activeShot = kind;
    this.shotElapsed = 0;
    this.shotAnchorReady = false;
    this.shotCurve = null;

    const fwdX = -Math.sin(state.heading);
    const fwdZ = -Math.cos(state.heading);
    const rgtX = Math.cos(state.heading);
    const rgtZ = -Math.sin(state.heading);
    const outSide = curvature > 0.001 ? 1 : curvature < -0.001 ? -1 : ((this.lastShotIdx & 1) ? 1 : -1);

    if (kind === 'roadside-apex') {
      this.shotDuration = 4.6;
      const distAhead = Math.max(14, Math.min(34, state.speedMs * 1.15));
      const ax = state.x + fwdX * distAhead + rgtX * (outSide * 6.4);
      const az = state.z + fwdZ * distAhead + rgtZ * (outSide * 6.4);
      const ay = (sampleGroundY ? sampleGroundY(ax, az) : state.y) + 1.35;
      this.shotAnchor.set(ax, ay, az);
      this.shotAnchorReady = true;
    } else if (kind === 'long-lens-brake') {
      this.shotDuration = 4.0;
      const distAhead = Math.max(18, Math.min(38, state.speedMs * 1.25));
      const ax = state.x + fwdX * distAhead + rgtX * (outSide * 5.8);
      const az = state.z + fwdZ * distAhead + rgtZ * (outSide * 5.8);
      const ay = (sampleGroundY ? sampleGroundY(ax, az) : state.y) + 1.05;
      this.shotAnchor.set(ax, ay, az);
      this.shotAnchorReady = true;
    } else if (kind === 'crane-overhead') {
      this.shotDuration = 5.0;
      // Smooth local crane spline (car-space offsets evaluated around car frame)
      this.shotCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-4.6, 2.05, 6.0),
        new THREE.Vector3(-1.5, 3.85, 6.6),
        new THREE.Vector3(2.4, 5.2, 7.8),
        new THREE.Vector3(4.8, 6.1, 6.2),
      ]);
    } else if (kind === 'drone') {
      this.shotDuration = 4.2;
      this.shotCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-4.9, 2.15, 6.2),
        new THREE.Vector3(-5.8, 2.65, 1.2),
        new THREE.Vector3(-5.0, 2.00, -4.1),
        new THREE.Vector3(-3.0, 1.55, -6.2),
      ]);
    } else if (kind === 'wheel-macro') {
      this.shotDuration = 3.2;
    } else if (kind === 'low-front-34') {
      this.shotDuration = 4.6;
    } else {
      this.shotDuration = 4.4;
    }
  }

  public updateCinematicShot(
    dt: number,
    state: PhysicsState,
    curvature: number,
    forcedKind: CinematicShotKind | null,
    forcedProgress01: number | null,
    sampleGroundY?: (x: number, z: number) => number
  ): void {
    if (forcedKind && (forcedKind !== this.activeShot || forcedProgress01 !== null && forcedProgress01 < 0.02 && this.shotElapsed > 0.2)) {
      this.setupShot(forcedKind, state, curvature, sampleGroundY);
      this.cinInitialized = false;
    } else if (!forcedKind) {
      this.shotElapsed += dt;
      if (!this.cinInitialized || this.shotElapsed >= this.shotDuration) {
        this.setupShot(this.pickNextShot(state, curvature), state, curvature, sampleGroundY);
      }
    }

    const p = forcedProgress01 !== null
      ? Math.max(0, Math.min(1, forcedProgress01))
      : Math.max(0, Math.min(1, this.shotElapsed / Math.max(0.1, this.shotDuration)));
    const s = p * p * (3 - 2 * p);

    const cx = state.x;
    const cy = state.y;
    const cz = state.z;
    const fwdX = -Math.sin(state.heading);
    const fwdZ = -Math.cos(state.heading);
    const rgtX = Math.cos(state.heading);
    const rgtZ = -Math.sin(state.heading);
    const localToWorld = (lx: number, ly: number, lz: number, out: THREE.Vector3) => {
      out.set(cx + rgtX * lx - fwdX * lz, cy + ly, cz + rgtZ * lx - fwdZ * lz);
    };

    let targetFov = 46;
    let bankRoll = 0;
    let hardCut = false;
    const isWorldAnchored = this.activeShot === 'roadside-apex' || this.activeShot === 'long-lens-brake';

    if (isWorldAnchored) {
      hardCut = !this.cinInitialized || this.cinWasLocal || this.shotElapsed < 0.08;
      if (!this.shotAnchorReady) this.setupShot(this.activeShot, state, curvature, sampleGroundY);
      this.tmpTargetPos.copy(this.shotAnchor);
      this.tmpTargetLook.set(cx + fwdX * 1.4, cy + 0.68, cz + fwdZ * 1.4);
      targetFov = this.activeShot === 'long-lens-brake' ? 26 : 38;
    } else {
      // Smooth CAR-LOCAL offsets for moving rig shots so the car NEVER outruns or collides with the camera at any speed!
      if ((this.activeShot === 'drone' || this.activeShot === 'crane-overhead') && this.shotCurve) {
        const pt = this.shotCurve.getPointAt(s);
        this.tmpLocalPos.copy(pt);
        if (this.activeShot === 'drone') {
          this.tmpLocalLook.set(0, 0.76, -0.35);
          targetFov = 50;
          bankRoll = Math.sin(s * Math.PI) * 0.06 - state.latG * 0.04;
        } else {
          this.tmpLocalLook.set(0, 0.68, -7.8);
          targetFov = 50;
        }
      } else if (this.activeShot === 'wheel-macro') {
        const lz = THREE.MathUtils.lerp(-2.2, 1.0, s);
        this.tmpLocalPos.set(-2.25, 0.52, lz);
        this.tmpLocalLook.set(-0.62, 0.38, lz * 0.35 - 0.65);
        targetFov = 36;
      } else if (this.activeShot === 'low-front-34') {
        const ang = THREE.MathUtils.lerp(-0.78, -0.32, s);
        const dist = THREE.MathUtils.lerp(5.25, 4.35, s);
        this.tmpLocalPos.set(Math.sin(ang) * dist, THREE.MathUtils.lerp(1.16, 0.84, s), -Math.cos(ang) * dist);
        this.tmpLocalLook.set(0, 0.70, -0.25);
        targetFov = 46;
      } else {
        // low-rear-34
        const ang = THREE.MathUtils.lerp(0.42, 0.92, s);
        const dist = THREE.MathUtils.lerp(4.75, 4.05, s);
        this.tmpLocalPos.set(Math.sin(ang) * dist, THREE.MathUtils.lerp(1.06, 0.82, s), Math.cos(ang) * dist);
        this.tmpLocalLook.set(0, 0.66, 0.25);
        targetFov = 46;
      }
      hardCut = !this.cinInitialized || !this.cinWasLocal || forcedProgress01 !== null;
    }

    const damp = hardCut ? 1.0 : (1 - Math.exp(-7.5 * dt));

    if (isWorldAnchored) {
      this.cinPosSmooth.lerp(this.tmpTargetPos, damp);
      this.cinLookSmooth.lerp(this.tmpTargetLook, damp);
    } else {
      this.cinLocalPosSmooth.lerp(this.tmpLocalPos, damp);
      this.cinLocalLookSmooth.lerp(this.tmpLocalLook, damp);
      localToWorld(this.cinLocalPosSmooth.x, this.cinLocalPosSmooth.y, this.cinLocalPosSmooth.z, this.cinPosSmooth);
      localToWorld(this.cinLocalLookSmooth.x, this.cinLocalLookSmooth.y, this.cinLocalLookSmooth.z, this.cinLookSmooth);
    }

    // Clamp cleanly above road/embankment surface (never clip underground!)
    const gMin = (sampleGroundY ? sampleGroundY(this.cinPosSmooth.x, this.cinPosSmooth.z) : cy) + 0.42;
    if (this.cinPosSmooth.y < gMin) this.cinPosSmooth.y = gMin;

    this.cinFovSmooth += (targetFov - this.cinFovSmooth) * (forcedProgress01 !== null ? 1.0 : damp);
    this.cinInitialized = true;
    this.cinWasLocal = !isWorldAnchored;

    this.camera.fov = this.cinFovSmooth;
    this.camera.updateProjectionMatrix();
    this.camera.position.copy(this.cinPosSmooth);
    this.camera.lookAt(this.cinLookSmooth);
    if (Math.abs(bankRoll) > 0.001) this.camera.rotateZ(bankRoll);
  }

  public update(
    dt: number,
    timeSec: number,
    state: PhysicsState,
    input: DrivingInput,
    menuShowcase: boolean,
    sampleGroundY?: (x: number, z: number) => number,
    curvature = 0
  ): void {
    this.shakeMag = Math.max(0, this.shakeMag - dt * 1.8);

    if (menuShowcase || this.mode === 'cinematic') {
      this.updateCinematicShot(dt, state, curvature, null, null, sampleGroundY);
      return;
    }

    if (Math.abs(input.lookDeltaX) > 0.01 || Math.abs(input.lookDeltaY) > 0.01) {
      if (this.mode === 'orbit') {
        this.orbitYaw -= input.lookDeltaX * 0.0055;
        this.orbitPitch = Math.max(0.06, Math.min(0.88, this.orbitPitch + input.lookDeltaY * 0.0045));
      } else if (this.mode === 'chase') {
        this.chaseOrbitYaw = Math.max(-2.6, Math.min(2.6, this.chaseOrbitYaw - input.lookDeltaX * 0.0055));
        this.chaseOrbitPitch = Math.max(-0.12, Math.min(0.55, this.chaseOrbitPitch + input.lookDeltaY * 0.004));
      } else {
        this.lookYaw = Math.max(-1.60, Math.min(1.60, this.lookYaw - input.lookDeltaX * 0.0045));
        this.lookPitch = Math.max(-0.55, Math.min(0.55, this.lookPitch - input.lookDeltaY * 0.0038));
      }
    } else if (!input.isDragging) {
      const returnDamp = Math.exp(-2.8 * dt);
      if (this.mode === 'hood' || this.mode === 'road') {
        this.lookYaw *= returnDamp;
        this.lookPitch *= returnDamp;
      } else if (this.mode === 'chase') {
        this.chaseOrbitYaw *= returnDamp;
        this.chaseOrbitPitch *= returnDamp;
      }
    }

    if (this.mode === 'orbit' && Math.abs(input.wheelDelta) > 0.001) {
      this.orbitDist = Math.max(2.9, Math.min(9.5, this.orbitDist + input.wheelDelta * 0.48));
    }

    // Impact-only subtle shake (never buzzes continuously while driving!)
    const shakeX = this.shakeMag > 0.005 ? (Math.random() - 0.5) * this.shakeMag * 0.09 : 0;
    const shakeY = this.shakeMag > 0.005 ? (Math.random() - 0.5) * this.shakeMag * 0.07 : 0;
    const speedT = Math.min(1, state.speedKmh / 165);

    const fwdX = -Math.sin(state.heading);
    const fwdZ = -Math.cos(state.heading);
    const rgtX = Math.cos(state.heading);
    const rgtZ = -Math.sin(state.heading);

    if (this.mode === 'road') {
      const targetFov = 63 + speedT * 16;
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
      const roadPulse = Math.min(1, speedT * 1.1) * Math.sin(timeSec * 16.0) * 0.003;
      this.camera.position.set(
        state.x + fwdX * 2.50 + shakeX,
        state.y + 0.44 + (state.heaveOffset ?? 0) * 0.55 + roadPulse + shakeY * 0.7,
        state.z + fwdZ * 2.50
      );
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(
        state.pitch * 0.55 - 0.025 + this.lookPitch * 0.4,
        state.heading + this.lookYaw * 0.45 - state.steerAngle * 0.045,
        state.roll * 0.42 - state.steerAngle * 0.05 * speedT
      );
      return;
    }

    if (this.mode === 'hood') {
      const targetFov = 58 + speedT * 14;
      this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-8 * dt));
      this.camera.updateProjectionMatrix();
      this.camera.position.set(
        state.x + fwdX * 0.72 + shakeX,
        state.y + 1.16 + (state.heaveOffset ?? 0) * 0.6 + shakeY,
        state.z + fwdZ * 0.72
      );
      this.camera.rotation.order = 'YXZ';
      this.camera.rotation.set(
        state.pitch * 0.65 - 0.055 + this.lookPitch * 0.4,
        state.heading + this.lookYaw * 0.45,
        state.roll * 0.38 - state.steerAngle * 0.055 * speedT
      );
      return;
    }

    if (this.mode === 'orbit') {
      this.camera.fov += (50 - this.camera.fov) * (1 - Math.exp(-8 * dt));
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
      const minOrbitY = (sampleGroundY ? sampleGroundY(ox, oz) : state.y) + 0.50;
      const oy = Math.max(minOrbitY, targetY + Math.sin(this.orbitPitchSmooth) * this.orbitDistSmooth);
      this.camera.position.set(ox, oy, oz);
      this.camera.lookAt(targetX, targetY, targetZ);
      return;
    }

    // Closer, smoother, frame-rate-independent Forza/Assetto Corsa chase camera (3.42–3.72 m per car on landscape!)
    // On narrow portrait viewports (aspect < 1.0), gracefully pull back so horizontal FOV doesn't crop into the rear bumper.
    const portraitScale = this.camera.aspect < 1.0 ? Math.min(2.15, 1.06 / Math.max(0.48, this.camera.aspect)) : 1.0;
    const baseDist = (CAR_CHASE_BASE_DIST[this.activeCarId] ?? 3.55) * portraitScale;
    const accelPull = Math.max(-0.26, Math.min(0.32, state.longG * 0.28));
    const desiredDist = baseDist + speedT * 0.38 + accelPull;
    const desiredHeight = 1.48 * Math.min(1.45, 0.8 + portraitScale * 0.2) + speedT * 0.06 - Math.max(-0.07, Math.min(0.08, state.longG * 0.07)) + (state.heaveOffset ?? 0) * 0.25;
    const desiredSway = -state.steerAngle * 0.34 - state.latG * 0.16;

    const orbitAng = state.heading + this.chaseOrbitYaw;
    const rawX = state.x + Math.sin(orbitAng) * desiredDist + rgtX * desiredSway;
    const rawZ = state.z + Math.cos(orbitAng) * desiredDist + rgtZ * desiredSway;
    const groundY = sampleGroundY ? sampleGroundY(rawX, rawZ) : state.y;
    const rawY = Math.max(groundY + 0.62, state.y + Math.max(0.72, desiredHeight + Math.sin(this.chaseOrbitPitch) * desiredDist * 0.62));

    this.tmpTargetPos.set(rawX, rawY, rawZ);
    const lookAhead = 7.4 + speedT * 4.5;
    this.tmpTargetLook.set(
      state.x + fwdX * lookAhead - rgtX * (state.steerAngle * 2.2),
      state.y + 0.72 + (state.heaveOffset ?? 0) * 0.28 + Math.max(-0.05, Math.min(0.04, state.longG * 0.03)),
      state.z + fwdZ * lookAhead - rgtZ * (state.steerAngle * 2.2)
    );

    if (!this.chaseInitialized) {
      this.chasePos.copy(this.tmpTargetPos);
      this.chaseLook.copy(this.tmpTargetLook);
      this.chaseRollSmooth = 0;
      this.chaseInitialized = true;
    } else {
      // Independent time-based exponential smoothing for crisp tracking with zero rubberband lag!
      const posDamp = 1 - Math.exp(-13.5 * dt);
      const lookDamp = 1 - Math.exp(-16.0 * dt);
      const rollDamp = 1 - Math.exp(-10.0 * dt);
      // Keep horizontal offset tightly locked to car frame during high-speed travel so car never pulls ahead/behind!
      this.chasePos.lerp(this.tmpTargetPos, posDamp);
      this.chaseLook.lerp(this.tmpTargetLook, lookDamp);
      const targetRoll = -state.steerAngle * 0.045 * speedT - state.latG * 0.018;
      this.chaseRollSmooth += (targetRoll - this.chaseRollSmooth) * rollDamp;
    }

    // Hard ground & minimum clearance safety check against camera dipping into asphalt/embankment
    const floorSafeY = (sampleGroundY ? sampleGroundY(this.chasePos.x, this.chasePos.z) : state.y) + 0.56;
    if (this.chasePos.y < floorSafeY) this.chasePos.y = floorSafeY;

    const targetFov = 58 + speedT * 15;
    this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-7 * dt));
    this.camera.updateProjectionMatrix();
    this.camera.position.set(this.chasePos.x + shakeX, this.chasePos.y + shakeY, this.chasePos.z);
    this.camera.lookAt(this.chaseLook);
    this.camera.rotateZ(this.chaseRollSmooth);
  }
}
