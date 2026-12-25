import type RAPIER_NS from '@dimforge/rapier3d-compat';
import type { DrivingInput } from '../core/input';
import type { WeatherMode } from '../types';
import { getTerrainHeightOffset, ROAD_HALF_WIDTH, SHOULDER_WIDTH, type TrackGenerator } from '../world/track';

export interface WheelVisualState {
  id: string;
  isFront: boolean;
  isLeft: boolean;
  compression: number;
  steerAngle: number;
  spinAngle: number;
  grounded: boolean;
  slipRatio: number;
}

export interface PhysicsState {
  x: number;
  y: number;
  z: number;
  quat: { x: number; y: number; z: number; w: number };
  heading: number;
  speedMs: number;
  speedKmh: number;
  forwardSpeedMs: number;
  lateralSpeedMs: number;
  rpm: number;
  maxRpm: number;
  gear: number;
  heaveOffset: number;
  pitch: number;
  roll: number;
  latG: number;
  longG: number;
  steerAngle: number;
  driftAngleDeg: number;
  driftDistanceM: number;
  isDrifting: boolean;
  inPuddle: boolean;
  surfaceWetness: number;
  absActive: boolean;
  tcsActive: boolean;
  hitObstacle: boolean;
  hitLabel: string;
  distanceM: number;
  currentS: number;
  roadHeading: number;
  shiftPulse: number;
  shiftDir: number;
  surfaceTag: 'road' | 'shoulder' | 'offroad';
  wheels: WheelVisualState[];
}

// Corvette C7 Stingray LT1 front-mid-engine physical specs (50/50 weight balance)
const MASS = 1520;
const GRAVITY = 9.81;
const INERTIA_Y = 2580;
const WHEELBASE = 2.71;
const LF = 1.355; // CG to front axle (exact 50/50!)
const LR = 1.355; // CG to rear axle
const HALF_TRACK = 0.83;
const CG_HEIGHT = 0.43;
const WHEEL_RADIUS_FRONT = 0.338;
const WHEEL_RADIUS_REAR = 0.350;
const WHEEL_RADIUS = 0.344;

// Calibrated Corvette C7 wheel-well clearance limits (prevents tire-vs-fender clipping at every load state!)
export const MAX_BUMP_STROKE = 0.046;
export const MAX_REBOUND_STROKE = -0.068;
export const MAX_STEER_LOCK_RAD = 0.32;
export const MAX_PITCH_RAD = 0.022;
export const MAX_ROLL_RAD = 0.026;

const GEAR_RATIOS = [0, 3.22, 2.15, 1.56, 1.21, 0.96, 0.76];
const FINAL_DRIVE = 3.68;
const MAX_RPM = 6800;
const IDLE_RPM = 820;

// Taut tarmac-rally asymmetric coilover spring-damper + anti-roll bar tuning (ζ ≈ 0.88 — planted, crisp!)
const SUSP_SPRING_K = 78.0;
const SUSP_DAMP_BUMP = 17.2;
const SUSP_DAMP_REBOUND = 13.6;
const ARB_FRONT_SHARE = 0.56; // mild neutral-to-safe front roll stiffness bias

/**
 * Tire vertical load sensitivity: real pneumatic rubber loses slight friction efficiency as load increases,
 * giving authentic weight-transfer balance during trail-braking and corner exit.
 */
function tireLoadMu(baseMu: number, axleLoadN: number): number {
  const nominalAxle = MASS * GRAVITY * 0.5;
  const rel = Math.max(-0.4, Math.min(0.8, (axleLoadN - nominalAxle) / nominalAxle));
  return baseMu * (1.0 - 0.13 * rel);
}

function engineTorqueNm(rpm: number): number {
  const n = Math.max(0, Math.min(1, (rpm - IDLE_RPM) / (MAX_RPM - IDLE_RPM)));
  // Broad LT1 6.2L V8 naturally-aspirated torque curve (strong mid-range, peaking ~460 Nm)
  return 310 + 152 * Math.sin(Math.pow(n, 0.68) * Math.PI * 0.94);
}

/**
 * Pacejka Magic Formula lateral tire curve (tuned for progressive wet tarmac grip & predictable breakaway).
 */
function pacejkaLat(slipAngleRad: number, mu: number): number {
  const B = 8.9;
  const C = 1.35;
  const E = 0.28;
  const Ba = B * slipAngleRad;
  return -mu * Math.sin(C * Math.atan(Ba - E * (Ba - Math.atan(Ba))));
}

export class VehiclePhysics {
  private rapier: typeof RAPIER_NS | null = null;
  private world: RAPIER_NS.World | null = null;
  private chassisBody: RAPIER_NS.RigidBody | null = null;
  private ready = false;
  private onImpact: (strength01: number, label: string) => void;

  private pos = { x: 0, y: 0, z: 0 };
  private vel = { x: 0, y: 0, z: 0 };
  private heading = 0; // 0 = -Z forward
  private yawRate = 0;
  private steerAngle = 0;
  private wheelSpin = 0;

  // Dynamic heave / pitch / roll spring-damper states
  private heave = 0;
  private heaveVel = 0;
  private pitch = 0;
  private pitchVel = 0;
  private roll = 0;
  private rollVel = 0;
  private latG = 0;
  private longG = 0;
  private smoothedGroundY = 0;
  private smoothedRoadPitch = 0;
  private smoothedRoadRoll = 0;
  private wheelCompVel = [0, 0, 0, 0];
  private wheelSpinRates = [0, 0, 0, 0];

  private gear = 1;
  private rpm = IDLE_RPM;
  private shiftCooldown = 0;
  private driftDistanceM = 0;
  private driftAngleDeg = 0;
  private isDrifting = false;
  private distanceM = 0;
  private currentS = 0;
  private roadHeading = 0;
  private shiftPulse = 0;
  private shiftDir = 0;
  private surfaceTag: 'road' | 'shoulder' | 'offroad' = 'road';
  private hintS = 0;
  private brakeStopHold = 0;
  private weather: WeatherMode = 'rain';
  private hitObstacle = false;
  private hitLabel = '';
  private hitTimer = 0;
  private inPuddle = false;
  private absActive = false;
  private tcsActive = false;
  public drivetrain: 'rwd' | 'awd' = 'rwd';

  private wheels: WheelVisualState[] = [
    { id: 'fl', isFront: true, isLeft: true, compression: 0, steerAngle: 0, spinAngle: 0, grounded: true, slipRatio: 0 },
    { id: 'fr', isFront: true, isLeft: false, compression: 0, steerAngle: 0, spinAngle: 0, grounded: true, slipRatio: 0 },
    { id: 'rl', isFront: false, isLeft: true, compression: 0, steerAngle: 0, spinAngle: 0, grounded: true, slipRatio: 0 },
    { id: 'rr', isFront: false, isLeft: false, compression: 0, steerAngle: 0, spinAngle: 0, grounded: true, slipRatio: 0 },
  ];

  // Zero-GC reusable state object returned from step()
  private stateOut: PhysicsState = {
    x: 0, y: 0, z: 0,
    quat: { x: 0, y: 0, z: 0, w: 1 },
    heading: 0, speedMs: 0, speedKmh: 0, forwardSpeedMs: 0, lateralSpeedMs: 0,
    rpm: IDLE_RPM, maxRpm: MAX_RPM, gear: 1, heaveOffset: 0, pitch: 0, roll: 0,
    latG: 0, longG: 0, steerAngle: 0, driftAngleDeg: 0, driftDistanceM: 0,
    isDrifting: false, inPuddle: false, surfaceWetness: 0.72,
    absActive: false, tcsActive: false, hitObstacle: false, hitLabel: '',
    distanceM: 0, currentS: 0, roadHeading: 0, shiftPulse: 0, shiftDir: 0, surfaceTag: 'road',
    wheels: this.wheels,
  };

  private syncedMinS = -1;
  private syncedMaxS = -1;
  private obstacleColliders = new Map<number, RAPIER_NS.Collider>();

  constructor(onImpact: (strength01: number, label: string) => void) {
    this.onImpact = onImpact;
  }

  public isReady(): boolean {
    return this.ready;
  }

  public async init(): Promise<void> {
    if (this.ready) return;
    const mod = await import('@dimforge/rapier3d-compat');
    const RAPIER = mod.default;
    await RAPIER.init();
    this.rapier = RAPIER;
    this.world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    const bodyDesc = RAPIER.RigidBodyDesc.dynamic()
      .setTranslation(0, 0.55, 0)
      .setLinearDamping(0.2)
      .setAngularDamping(1.8);
    this.chassisBody = this.world.createRigidBody(bodyDesc);
    const colDesc = RAPIER.ColliderDesc.cuboid(0.96, 0.42, 2.15).setMass(MASS);
    this.world.createCollider(colDesc, this.chassisBody);
    this.ready = true;
  }

  public setWeather(mode: WeatherMode): void {
    this.weather = mode;
    if (mode !== 'rain') {
      this.inPuddle = false;
      this.stateOut.inPuddle = false;
    }
    this.stateOut.surfaceWetness = mode === 'clear' ? 0.08 : mode === 'foggy' ? 0.48 : mode === 'snow' ? 0.62 : 0.72;
  }

  public reset(): void {
    this.pos = { x: 0, y: 0, z: 0 };
    this.vel = { x: 0, y: 0, z: 0 };
    this.heading = 0;
    this.yawRate = 0;
    this.steerAngle = 0;
    this.wheelSpin = 0;
    this.heave = 0; this.heaveVel = 0;
    this.pitch = 0; this.pitchVel = 0;
    this.roll = 0; this.rollVel = 0;
    this.latG = 0; this.longG = 0;
    this.smoothedGroundY = 0;
    this.smoothedRoadPitch = 0;
    this.smoothedRoadRoll = 0;
    this.wheelCompVel = [0, 0, 0, 0];
    this.wheelSpinRates = [0, 0, 0, 0];
    for (const w of this.wheels) { w.compression = 0; w.spinAngle = 0; w.steerAngle = 0; w.slipRatio = 0; }
    this.gear = 1;
    this.rpm = IDLE_RPM;
    this.shiftCooldown = 0;
    this.shiftPulse = 0;
    this.shiftDir = 0;
    this.driftDistanceM = 0;
    this.driftAngleDeg = 0;
    this.isDrifting = false;
    this.distanceM = 0;
    this.currentS = 0;
    this.roadHeading = 0;
    this.surfaceTag = 'road';
    this.hintS = 0;
    this.brakeStopHold = 0;
    this.hitObstacle = false;
    this.hitLabel = '';
    this.hitTimer = 0;
    this.inPuddle = false;
    this.absActive = false;
    this.tcsActive = false;

    if (this.chassisBody) {
      this.chassisBody.setTranslation({ x: 0, y: 0.55, z: 0 }, true);
      this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
      this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.chassisBody.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true);
    }
  }

  public syncNearbyColliders(track: TrackGenerator, currentS: number): void {
    if (!this.world || !this.rapier) return;
    const minS = Math.max(0, Math.floor((currentS - 60) / 40) * 40);
    const maxS = Math.ceil((currentS + 160) / 40) * 40;
    if (minS === this.syncedMinS && maxS === this.syncedMaxS) return;
    this.syncedMinS = minS;
    this.syncedMaxS = maxS;

    for (const [id, col] of this.obstacleColliders) {
      const tr = col.translation();
      if ((tr.x - this.pos.x) ** 2 + (tr.z - this.pos.z) ** 2 > 220 * 220) {
        this.world.removeCollider(col, true);
        this.obstacleColliders.delete(id);
      }
    }

    for (const obs of track.obstacles) {
      if (this.obstacleColliders.has(obs.id)) continue;
      if ((obs.x - this.pos.x) ** 2 + (obs.z - this.pos.z) ** 2 < 170 * 170) {
        const desc = this.rapier.ColliderDesc.cylinder(3.2, obs.radius).setTranslation(obs.x, obs.y + 3.2, obs.z);
        this.obstacleColliders.set(obs.id, this.world.createCollider(desc));
      }
    }
  }

  private sampleGroundHeight(track: TrackGenerator, wx: number, wz: number): { y: number; puddle: number; lateral: number; bank: number } {
    const proj = track.project(wx, wz, this.hintS);
    const sp = proj.sample;
    const absLat = Math.abs(proj.lateral);
    if (absLat <= ROAD_HALF_WIDTH) {
      const crown = (1 - (proj.lateral / ROAD_HALF_WIDTH) ** 2) * 0.028;
      return {
        y: sp.y + proj.lateral * Math.sin(sp.bank) + crown,
        puddle: sp.puddle,
        lateral: proj.lateral,
        bank: sp.bank,
      };
    }
    // Real embankment / ditch terrain surface matching EXACT curve-clamped terrain mesh — tire sits ON soil!
    const side: -1 | 1 = proj.lateral >= 0 ? 1 : -1;
    const terrOff = getTerrainHeightOffset(sp.s, absLat, side, sp.curvature);
    const roughBump = (Math.sin(wx * 2.1 + wz * 1.4) * 0.042 + Math.cos(wx * 4.3 - wz * 3.1) * 0.024) *
      Math.min(1, (absLat - ROAD_HALF_WIDTH) / 2.0);
    return {
      y: sp.y + terrOff + roughBump,
      puddle: 0,
      lateral: proj.lateral,
      bank: sp.bank * 0.35,
    };
  }

  public step(dt: number, input: DrivingInput, track: TrackGenerator): PhysicsState {
    // Sub-step internally at 180 Hz (3 × 60 Hz) for rock-solid Pacejka & suspension stability
    const subSteps = 3;
    const h = Math.min(0.05, Math.max(0.001, dt)) / subSteps;
    for (let s = 0; s < subSteps; s++) {
      this.subStep(h, input, track);
    }

    const cy = Math.cos(this.heading * 0.5);
    const sy = Math.sin(this.heading * 0.5);
    const cp = Math.cos(this.pitch * 0.5);
    const sp2 = Math.sin(this.pitch * 0.5);
    const cr = Math.cos(this.roll * 0.5);
    const sr = Math.sin(this.roll * 0.5);
    const qx = cr * sp2 * cy + sr * cp * sy;
    const qy = cr * cp * sy - sr * sp2 * cy;
    const qz = sr * cp * cy - cr * sp2 * sy;
    const qw = cr * cp * cy + sr * sp2 * sy;

    if (this.ready && this.world && this.chassisBody) {
      this.chassisBody.setTranslation({ x: this.pos.x, y: this.pos.y + 0.55, z: this.pos.z }, true);
      this.chassisBody.setLinvel({ x: this.vel.x, y: 0, z: this.vel.z }, true);
      this.chassisBody.setRotation({ x: qx, y: qy, z: qz, w: qw }, true);
      this.world.step();
    }

    const fwdX = -Math.sin(this.heading);
    const fwdZ = -Math.cos(this.heading);
    const rgtX = Math.cos(this.heading);
    const rgtZ = -Math.sin(this.heading);
    const vFwd = this.vel.x * fwdX + this.vel.z * fwdZ;
    const vLat = this.vel.x * rgtX + this.vel.z * rgtZ;
    const speedMs = Math.hypot(vFwd, vLat);

    const out = this.stateOut;
    out.x = this.pos.x;
    out.y = this.pos.y;
    out.z = this.pos.z;
    out.quat.x = qx; out.quat.y = qy; out.quat.z = qz; out.quat.w = qw;
    out.heading = this.heading;
    out.speedMs = speedMs;
    out.speedKmh = speedMs * 3.6;
    out.forwardSpeedMs = vFwd;
    out.lateralSpeedMs = vLat;
    out.rpm = Math.round(this.rpm);
    out.maxRpm = MAX_RPM;
    out.gear = this.gear;
    out.heaveOffset = this.heave;
    out.pitch = this.pitch;
    out.roll = this.roll;
    out.latG = this.latG;
    out.longG = this.longG;
    out.steerAngle = this.steerAngle;
    out.driftAngleDeg = this.driftAngleDeg;
    out.driftDistanceM = this.driftDistanceM;
    out.isDrifting = this.isDrifting;
    out.inPuddle = this.inPuddle;
    out.surfaceWetness = this.weather === 'clear' ? 0.08 : this.weather === 'foggy' ? 0.48 : this.weather === 'snow' ? 0.62 : (this.inPuddle ? 1.0 : 0.72);
    out.absActive = this.absActive;
    out.tcsActive = this.tcsActive;
    out.hitObstacle = this.hitObstacle;
    out.hitLabel = this.hitLabel;
    out.distanceM = this.distanceM;
    out.currentS = this.currentS;
    out.roadHeading = this.roadHeading;
    out.shiftPulse = this.shiftPulse;
    out.shiftDir = this.shiftDir;
    out.surfaceTag = this.surfaceTag;
    return out;
  }

  private subStep(dt: number, input: DrivingInput, track: TrackGenerator): void {
    const proj = track.project(this.pos.x, this.pos.z, this.hintS);
    const sp = proj.sample;
    const lateral = proj.lateral;
    this.hintS = Math.max(0, sp.s);
    this.currentS = Math.max(0, sp.s);
    this.roadHeading = sp.heading;
    if (sp.s > this.distanceM) this.distanceM = sp.s;
    this.shiftPulse = Math.max(0, this.shiftPulse - dt * 5.2);

    const fwdX = -Math.sin(this.heading);
    const fwdZ = -Math.cos(this.heading);
    const rgtX = Math.cos(this.heading);
    const rgtZ = -Math.sin(this.heading);

    const vFwd = this.vel.x * fwdX + this.vel.z * fwdZ;
    const vLat = this.vel.x * rgtX + this.vel.z * rgtZ;
    const speedMs = Math.hypot(vFwd, vLat);
    const speedKmh = speedMs * 3.6;

    // Progressive speed-sensitive steering calibrated to inner fender liner clearance + self-aligning countersteer
    const maxSteer = MAX_STEER_LOCK_RAD * (1.0 - Math.min(0.54, speedKmh / 270));
    const slipRad = speedMs > 4.0 ? Math.atan2(vLat, Math.max(3.5, Math.abs(vFwd))) : 0;
    const selfAlign = Math.abs(input.steer) < 0.05 && Math.abs(vFwd) > 5.0
      ? Math.max(-0.14, Math.min(0.14, slipRad * 0.44))
      : 0;
    const targetSteer = Math.max(-MAX_STEER_LOCK_RAD, Math.min(MAX_STEER_LOCK_RAD, -input.steer * maxSteer + selfAlign));
    const steerRate = Math.abs(targetSteer) > Math.abs(this.steerAngle) ? 6.4 : 10.5;
    this.steerAngle += (targetSteer - this.steerAngle) * Math.min(1, dt * steerRate);

    // Surface friction & weather-responsive grip / aquaplaning / snow slip
    const absLat = Math.abs(lateral);
    const inShoulder = absLat > ROAD_HALF_WIDTH + 0.12 && absLat <= ROAD_HALF_WIDTH + SHOULDER_WIDTH;
    const deepOffroad = absLat > ROAD_HALF_WIDTH + SHOULDER_WIDTH;
    this.surfaceTag = deepOffroad ? 'offroad' : inShoulder ? 'shoulder' : 'road';
    this.inPuddle = !inShoulder && !deepOffroad && this.weather === 'rain' && sp.puddle > 0.68;

    let mu = this.weather === 'clear' ? 1.24 : this.weather === 'foggy' ? 1.02 : this.weather === 'snow' ? 0.80 : 1.06;
    let rollingCrr = this.weather === 'snow' ? 0.024 : this.weather === 'clear' ? 0.011 : 0.014;
    if (this.inPuddle) {
      const hydro = Math.min(0.18, (speedMs * speedMs) / 7600);
      mu = Math.max(0.80, 0.96 - hydro);
      rollingCrr = 0.028;
    } else if (inShoulder) {
      mu = this.weather === 'snow' ? 0.56 : 0.72;
      rollingCrr = 0.048;
    } else if (deepOffroad) {
      mu = this.weather === 'snow' ? 0.44 : 0.56;
      rollingCrr = 0.095;
    }

    // Dynamic front/rear axle normal loads + instant braking weight transfer (zero mushy ABS lag!)
    const aeroDownforce = 0.28 * vFwd * vFwd;
    const fzFrontStatic = MASS * GRAVITY * (LR / WHEELBASE) + aeroDownforce * 0.42;
    const fzRearStatic = MASS * GRAVITY * (LF / WHEELBASE) + aeroDownforce * 0.58;
    const estBrakeDecelG = (!this.absActive && input.brake > 0.05 && vFwd > 0.4) ? -input.brake * mu * 1.02 : 0;
    const effectiveLongG = Math.min(this.longG, estBrakeDecelG);
    const longTransfer = (MASS * (effectiveLongG * GRAVITY) * CG_HEIGHT) / WHEELBASE;
    const fzFront = Math.max(1600, fzFrontStatic - longTransfer);
    const fzRear = Math.max(1400, fzRearStatic + longTransfer);

    // Transmission & LT1 V8 drivetrain (fast crisp reverse engagement — zero sluggish wait!)
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    if (input.brake > 0.2 && Math.abs(vFwd) < 0.6 && input.throttle < 0.12 && input.handbrake < 0.1) {
      this.brakeStopHold += dt;
    } else if (vFwd > 0.8 || input.throttle > 0.15 || input.brake < 0.1 || input.handbrake > 0.1) {
      this.brakeStopHold = 0;
    }
    const wantReverse =
      input.handbrake < 0.1 &&
      ((this.gear === -1 && input.brake > 0.08 && input.throttle < 0.12) ||
        (input.brake > 0.2 && Math.abs(vFwd) < 0.6 && this.brakeStopHold > 0.07));
    let wheelDriveForce = 0;

    if (wantReverse) {
      this.gear = -1;
      wheelDriveForce = -input.brake * 10800;
      const targetRpm = IDLE_RPM + Math.abs(vFwd) * 260 + input.brake * 980;
      this.rpm += (Math.min(4800, targetRpm) - this.rpm) * (1 - Math.exp(-12 * dt));
    } else {
      if (this.gear === -1 && (input.throttle > 0.1 || vFwd > -0.25)) this.gear = 1;
      if (this.gear <= 0) this.gear = 1;

      const ratio = GEAR_RATIOS[this.gear];
      const wheelOmega = Math.max(0, vFwd) / WHEEL_RADIUS;
      const coupledRpm = (wheelOmega * ratio * FINAL_DRIVE * 60) / (2 * Math.PI);
      const launchSlipRpm = input.throttle * Math.max(0, 1900 - vFwd * 220);
      const targetRpm = Math.max(IDLE_RPM + input.throttle * 650, coupledRpm + launchSlipRpm);
      this.rpm += (Math.min(MAX_RPM + 120, targetRpm) - this.rpm) * (1 - Math.exp(-14 * dt));

      const torque = this.rpm >= MAX_RPM ? 0 : engineTorqueNm(this.rpm);
      wheelDriveForce = (input.throttle * torque * ratio * FINAL_DRIVE * 0.90) / WHEEL_RADIUS;

      const maxTrac = mu * (this.drivetrain === 'awd' ? (fzFront + fzRear) * 0.94 : fzRear * 1.16);
      if (wheelDriveForce > maxTrac && this.inPuddle && speedKmh > 28) {
        this.tcsActive = true;
        wheelDriveForce = maxTrac * 0.97;
      } else {
        this.tcsActive = false;
      }

      if (this.shiftCooldown <= 0) {
        if (this.rpm > 6350 && this.gear < 6 && input.throttle > 0.25) {
          this.gear++;
          this.rpm *= 0.72;
          this.shiftCooldown = 0.26;
          this.shiftPulse = 1.0;
          this.shiftDir = 1;
        } else if (this.rpm < 2050 && this.gear > 1) {
          this.gear--;
          this.rpm *= 1.32;
          this.shiftCooldown = 0.24;
          this.shiftPulse = 1.0;
          this.shiftDir = -1;
        }
      }
    }

    // Brembo carbon-ceramic 6-piston brakes (decisive bite + instant front transfer + 4-channel ABS!)
    let fBrakeFront = 0;
    let fBrakeRear = 0;
    this.absActive = false;
    const muBrake = mu * (deepOffroad ? 1.0 : 1.18);
    if (!wantReverse && input.brake > 0.01 && vFwd > 0.04) {
      const totalBrake = input.brake * 29500;
      fBrakeFront = totalBrake * 0.68;
      fBrakeRear = totalBrake * 0.32;
      if (fBrakeFront > muBrake * fzFront && speedKmh > 12) {
        this.absActive = true;
        fBrakeFront = muBrake * fzFront * 0.98;
      }
      if (fBrakeRear > muBrake * fzRear && speedKmh > 12) {
        this.absActive = true;
        fBrakeRear = muBrake * fzRear * 0.97;
      }
    }
    const hbLock = input.handbrake > 0.1;
    if (hbLock) {
      // Space handbrake bites hard to stop decisively (never triggers reverse!)
      // Straight-line stops blend subtle front stabilizer drag; steering kicks rear loose smoothly.
      const straightStop = Math.max(0, 1 - Math.abs(input.steer) * 2.5);
      fBrakeRear += input.handbrake * 18500;
      fBrakeFront += input.handbrake * 9200 * straightStop;
    }

    // Smooth road slope tracking + zero-chatter tanh friction forces
    const gAhead = this.sampleGroundHeight(track, this.pos.x + fwdX * (WHEELBASE * 0.5), this.pos.z + fwdZ * (WHEELBASE * 0.5));
    const gBehind = this.sampleGroundHeight(track, this.pos.x - fwdX * (WHEELBASE * 0.5), this.pos.z - fwdZ * (WHEELBASE * 0.5));
    const roadPitchTarget = Math.atan2(gAhead.y - gBehind.y, WHEELBASE);
    this.smoothedRoadPitch += (roadPitchTarget - this.smoothedRoadPitch) * (1 - Math.exp(-12 * dt));

    const vSignSmooth = Math.tanh(vFwd * 2.5);
    const aeroDrag = 0.34 * vFwd * Math.abs(vFwd);
    const engineBrake = input.throttle < 0.05 && Math.abs(vFwd) > 0.15 ? 880 + this.rpm * 0.14 : 0;
    const rollDrag = MASS * GRAVITY * rollingCrr * vSignSmooth;
    const gradeForce = -MASS * GRAVITY * Math.sin(this.smoothedRoadPitch);

    // Per-axle torque distribution (RWD vs 35/65 performance AWD)
    const frontDriveShare = this.drivetrain === 'awd' ? wheelDriveForce * 0.35 : 0;
    const rearDriveShare = this.drivetrain === 'awd' ? wheelDriveForce * 0.65 : wheelDriveForce;
    const fxRearRaw = rearDriveShare - vSignSmooth * (fBrakeRear + engineBrake);
    const fxRearLimit = muBrake * fzRear * (hbLock ? 0.94 : 1.08);
    const fxRear = Math.max(-fxRearLimit, Math.min(fxRearLimit, fxRearRaw));
    const fxFrontRaw = frontDriveShare - vSignSmooth * fBrakeFront;
    const fxFrontLimit = muBrake * fzFront;
    const fxFront = Math.max(-fxFrontLimit, Math.min(fxFrontLimit, fxFrontRaw));

    // Pacejka Magic Formula lateral forces with planted rear stability (ZERO uncommanded sliding!)
    const effSpeed = Math.max(2.2, Math.abs(vFwd));
    const steerSign = Math.max(-1, Math.min(1, vFwd / 1.8));
    const alphaFront = Math.atan2(vLat - this.yawRate * LF, effSpeed) + this.steerAngle * steerSign;
    const alphaRear = Math.atan2(vLat + this.yawRate * LR, effSpeed);

    const rearLongFrac = Math.min(0.86, Math.abs(fxRear) / Math.max(1, muBrake * fzRear));
    const rearLatAvail = Math.sqrt(Math.max(0.40, 1 - rearLongFrac * rearLongFrac * 0.72)) * (hbLock ? 0.28 : 1.0);
    const frontLongFrac = Math.min(0.84, Math.abs(fxFront) / Math.max(1, muBrake * fzFront));
    const frontLatAvail = Math.sqrt(Math.max(0.36, 1 - frontLongFrac * frontLongFrac * 0.72));

    // Load-sensitive Pacejka lateral grip with anti-roll bar front/rear balance transfer
    const latLoadTotal = Math.abs(MASS * this.latG * GRAVITY * CG_HEIGHT) / (HALF_TRACK * 2);
    const muFront = tireLoadMu(mu, fzFront + latLoadTotal * ARB_FRONT_SHARE);
    const muRear = tireLoadMu(mu * 1.06, fzRear + latLoadTotal * (1 - ARB_FRONT_SHARE));
    let fyFront = pacejkaLat(alphaFront, muFront) * fzFront * frontLatAvail;
    let fyRear = pacejkaLat(alphaRear, muRear) * fzRear * rearLatAvail;

    const lowSpdFade = Math.min(1, speedMs / 2.2);
    fyFront *= lowSpdFade;
    fyRear *= lowSpdFade;

    // Gentle electronic stability / LSD counter-yaw damping when not handbraking (stops random tail-slides!)
    const espStabilize = !hbLock ? -this.yawRate * (Math.abs(input.steer) < 0.08 ? 420 : 210) : 0;

    const totalFx = fxFront * Math.cos(this.steerAngle) + fyFront * Math.sin(this.steerAngle) + fxRear - aeroDrag - rollDrag + gradeForce;
    const totalFy = fyFront * Math.cos(this.steerAngle) - fxFront * Math.sin(this.steerAngle) + fyRear;
    const yawTorque = -(fyFront * Math.cos(this.steerAngle) - fxFront * Math.sin(this.steerAngle)) * LF + fyRear * LR + espStabilize;

    const axBody = totalFx / MASS - vLat * this.yawRate;
    const ayBody = totalFy / MASS + vFwd * this.yawRate;

    const newVFwd = vFwd + axBody * dt;
    const newVLat = vLat + ayBody * dt;
    const yawDamp = speedMs < 2.2 ? 9.0 : (hbLock ? 1.0 : 2.55);
    this.yawRate += ((yawTorque / INERTIA_Y) - this.yawRate * yawDamp) * dt;
    this.yawRate = Math.max(-2.4, Math.min(2.4, this.yawRate));

    // Rock-solid dead-stop threshold when stopped or braking past zero (Space handbrake clamps straight to 0!)
    const brakeStop = (!wantReverse && input.brake > 0.05 && input.throttle < 0.05 && Math.abs(newVFwd) < 0.35) ||
      (hbLock && Math.abs(newVFwd) < 0.65 && input.throttle < 0.2);
    const idleStop = Math.abs(newVFwd) < 0.16 && input.throttle < 0.05 && input.brake < 0.05;
    const fVFwd = brakeStop || idleStop ? 0 : Math.max(-25, Math.min(76, newVFwd));
    // Strong lateral damping when driving straight without handbrake kills spurious side-sliding
    const latKill = !hbLock && Math.abs(input.steer) < 0.06 && Math.abs(newVLat) < 0.45 ? Math.exp(-8 * dt) : 1.0;
    const fVLat = Math.abs(fVFwd) < 0.28 && Math.abs(newVLat) < 0.32 ? 0 : Math.max(-22, Math.min(22, newVLat * latKill));
    if (Math.abs(fVFwd) < 0.45) this.yawRate *= Math.exp(-10 * dt);

    const rawLongG = Math.max(-2.0, Math.min(2.0, (totalFx / MASS) / GRAVITY));
    const rawLatG = Math.max(-2.0, Math.min(2.0, (totalFy / MASS) / GRAVITY));
    const gSmooth = 1 - Math.exp(-18 * dt);
    this.longG += ((brakeStop || idleStop ? 0 : rawLongG) - this.longG) * gSmooth;
    this.latG += ((brakeStop || idleStop ? 0 : rawLatG) - this.latG) * gSmooth;

    this.heading += this.yawRate * dt;
    const nfX = -Math.sin(this.heading);
    const nfZ = -Math.cos(this.heading);
    const nrX = Math.cos(this.heading);
    const nrZ = -Math.sin(this.heading);

    this.vel.x = nfX * fVFwd + nrX * fVLat;
    this.vel.z = nfZ * fVFwd + nrZ * fVLat;
    this.pos.x += this.vel.x * dt;
    this.pos.z += this.vel.z * dt;

    // Exact 4-corner terrain plane sampling so off-road slopes tilt the chassis ONTO the hillside (never inside it!)
    const gFL = this.sampleGroundHeight(track, this.pos.x + nrX * -HALF_TRACK + nfX * LF, this.pos.z + nrZ * -HALF_TRACK + nfZ * LF);
    const gFR = this.sampleGroundHeight(track, this.pos.x + nrX * HALF_TRACK + nfX * LF, this.pos.z + nrZ * HALF_TRACK + nfZ * LF);
    const gRL = this.sampleGroundHeight(track, this.pos.x + nrX * -HALF_TRACK - nfX * LR, this.pos.z + nrZ * -HALF_TRACK - nfZ * LR);
    const gRR = this.sampleGroundHeight(track, this.pos.x + nrX * HALF_TRACK - nfX * LR, this.pos.z + nrZ * HALF_TRACK - nfZ * LR);
    const avgCornerY = (gFL.y + gFR.y + gRL.y + gRR.y) * 0.25;
    const roadPitchPlane = Math.atan2((gFL.y + gFR.y) * 0.5 - (gRL.y + gRR.y) * 0.5, WHEELBASE);
    // In Three.js right-handed space, right (+X) higher than left (-X) gives +roll (Z rotation)
    const roadRollPlane = Math.atan2((gFR.y + gRR.y) * 0.5 - (gFL.y + gRL.y) * 0.5, HALF_TRACK * 2);

    this.smoothedGroundY += (avgCornerY - this.smoothedGroundY) * (1 - Math.exp(-22 * dt));
    this.smoothedRoadPitch += (roadPitchPlane - this.smoothedRoadPitch) * (1 - Math.exp(-16 * dt));
    this.smoothedRoadRoll += (roadRollPlane - this.smoothedRoadRoll) * (1 - Math.exp(-16 * dt));
    this.pos.y = this.smoothedGroundY;

    // Composed tarmac-rally asymmetric coilover weight transfer clamped strictly inside fender clearance envelope!
    const targetPitch = Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, this.smoothedRoadPitch + Math.max(-MAX_PITCH_RAD, Math.min(MAX_PITCH_RAD, this.longG * 0.014))));
    const targetRoll = Math.max(-MAX_ROLL_RAD, Math.min(MAX_ROLL_RAD, this.smoothedRoadRoll + Math.max(-MAX_ROLL_RAD, Math.min(MAX_ROLL_RAD, this.latG * 0.017))));
    const pitchDamp = (targetPitch - this.pitch) * this.pitchVel < 0 ? SUSP_DAMP_REBOUND : SUSP_DAMP_BUMP;
    const rollDamp = (targetRoll - this.roll) * this.rollVel < 0 ? SUSP_DAMP_REBOUND : SUSP_DAMP_BUMP;
    this.pitchVel += ((targetPitch - this.pitch) * SUSP_SPRING_K - this.pitchVel * pitchDamp) * dt;
    this.pitch = Math.max(-MAX_PITCH_RAD * 1.15, Math.min(MAX_PITCH_RAD * 1.15, this.pitch + this.pitchVel * dt));
    this.rollVel += ((targetRoll - this.roll) * SUSP_SPRING_K - this.rollVel * rollDamp) * dt;
    this.roll = Math.max(-MAX_ROLL_RAD * 1.15, Math.min(MAX_ROLL_RAD * 1.15, this.roll + this.rollVel * dt));

    // Subtle micro-bump chassis heave
    const bumpExc = Math.max(-0.020, Math.min(0.020, (avgCornerY - this.smoothedGroundY) * 0.65));
    const targetHeave = bumpExc - Math.abs(this.longG) * 0.0022;
    this.heaveVel += ((targetHeave - this.heave) * 76 - this.heaveVel * 14.5) * dt;
    this.heave = Math.max(-0.028, Math.min(0.028, this.heave + this.heaveVel * dt));

    // Solid roadside obstacle & highway guardrail collisions (abrupt hard stop on barriers — ZERO phasing!)
    const carRadius = 1.02;
    let collided = false;
    let hitType = '';
    for (let i = 0; i < track.obstacles.length; i++) {
      const obs = track.obstacles[i];
      const dx = this.pos.x - obs.x;
      const dz = this.pos.z - obs.z;
      const minDist = obs.radius + carRadius;
      const d2 = dx * dx + dz * dz;
      if (d2 < minDist * minDist) {
        const d = Math.max(0.001, Math.sqrt(d2));
        const nx = dx / d;
        const nz = dz / d;
        this.pos.x += nx * (minDist - d + 0.03);
        this.pos.z += nz * (minDist - d + 0.03);

        const impactSpeed = Math.hypot(this.vel.x, this.vel.z);
        const vn = this.vel.x * nx + this.vel.z * nz;
        if (obs.kind === 'rail') {
          // Steep barrier impact checks the car abruptly; glancing scrape rebounds firmly and kills momentum!
          const hitCos = impactSpeed > 0.2 ? Math.abs(vn) / impactSpeed : 1;
          if (vn < 0) {
            const bounce = hitCos > 0.45 ? 1.28 : 1.20;
            this.vel.x -= bounce * vn * nx;
            this.vel.z -= bounce * vn * nz;
          }
          const damp = hitCos > 0.45 ? 0.30 : 0.52;
          this.vel.x *= damp;
          this.vel.z *= damp;
          const sideHit = nx * nrX + nz * nrZ;
          this.yawRate = this.yawRate * 0.35 + sideHit * Math.min(1.6, impactSpeed * 0.14);
          // Crisp chassis jolt pitch/roll reaction
          this.pitchVel -= Math.min(0.65, impactSpeed * 0.035);
          this.rollVel += sideHit * Math.min(0.85, impactSpeed * 0.045);
          collided = true;
          hitType = 'HIT GUARDRAIL';
          if (impactSpeed > 1.8) this.onImpact(Math.min(1, impactSpeed / 18), hitType);
          break;
        }

        if (vn < 0) {
          this.vel.x -= 1.32 * vn * nx;
          this.vel.z -= 1.32 * vn * nz;
          this.vel.x *= 0.38;
          this.vel.z *= 0.38;
          const sideHit = nx * nrX + nz * nrZ;
          this.yawRate += sideHit * Math.min(1.5, impactSpeed * 0.11);
        }
        collided = true;
        hitType = obs.kind === 'pole' ? 'HIT A POLE' : 'HIT A TREE';
        if (impactSpeed > 2.2) this.onImpact(Math.min(1, impactSpeed / 22), hitType);
        break;
      }
    }

    // Hard mathematical clamp along active outer-curve W-beam guardrails (prevents high-speed tunneling!)
    if (Math.abs(sp.curvature) > 0.0072) {
      const railSide = sp.curvature > 0 ? 1 : -1;
      const railEdgeLat = ROAD_HALF_WIDTH + 0.68 - 0.34 - carRadius; // ~3.67m
      if (lateral * railSide > railEdgeLat) {
        this.pos.x = sp.x + sp.rx * railSide * railEdgeLat;
        this.pos.z = sp.z + sp.rz * railSide * railEdgeLat;
        const nOutX = -sp.rx * railSide;
        const nOutZ = -sp.rz * railSide;
        const impactSpeed = Math.hypot(this.vel.x, this.vel.z);
        const vn = this.vel.x * nOutX + this.vel.z * nOutZ;
        if (vn < 0) {
          const hitCos = impactSpeed > 0.2 ? Math.abs(vn) / impactSpeed : 1;
          this.vel.x -= 1.24 * vn * nOutX;
          this.vel.z -= 1.24 * vn * nOutZ;
          const damp = hitCos > 0.45 ? 0.30 : 0.54;
          this.vel.x *= damp;
          this.vel.z *= damp;
          this.pitchVel -= Math.min(0.6, impactSpeed * 0.03);
          this.yawRate *= 0.35;
          if (impactSpeed > 1.8) this.onImpact(Math.min(1, impactSpeed / 18), 'HIT GUARDRAIL');
        }
        collided = true;
        hitType = 'HIT GUARDRAIL';
      }
    }

    const maxLatBound = ROAD_HALF_WIDTH + SHOULDER_WIDTH + 3.0;
    if (Math.abs(lateral) > maxLatBound) {
      const sign = Math.sign(lateral);
      this.pos.x = sp.x + sp.rx * sign * maxLatBound;
      this.pos.z = sp.z + sp.rz * sign * maxLatBound;
      this.vel.x *= 0.42;
      this.vel.z *= 0.42;
      collided = true;
      hitType = 'HIT A TREE';
    }

    if (collided) {
      this.hitObstacle = true;
      this.hitLabel = hitType;
      this.hitTimer = 2.4;
    } else if (this.hitTimer > 0) {
      this.hitTimer -= dt;
      if (this.hitTimer <= 0 || Math.abs(fVFwd) > 3.5) this.hitObstacle = false;
    }

    if (speedKmh > 22 && Math.abs(fVLat) > 1.35) {
      this.driftAngleDeg = Math.min(72, (Math.atan2(Math.abs(fVLat), Math.max(0.5, Math.abs(fVFwd))) * 180) / Math.PI);
      this.isDrifting = this.driftAngleDeg >= 8.0;
      if (this.isDrifting) this.driftDistanceM += speedMs * dt;
    } else {
      this.isDrifting = false;
      this.driftAngleDeg *= Math.exp(-8 * dt);
      if (speedKmh < 12) this.driftDistanceM = 0;
    }

    // Independent 4-corner spring-damper wheel articulation with progressive rubber bump stops
    const cornerGrounds = [gFL, gFR, gRL, gRR];
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i];
      const wRad = w.isFront ? WHEEL_RADIUS_FRONT : WHEEL_RADIUS_REAR;
      const baseOmega = -fVFwd / wRad;
      let targetOmega = baseOmega;
      if (hbLock && !w.isFront) targetOmega = 0;
      else if (this.absActive && input.brake > 0.45) targetOmega = baseOmega * 0.68;
      else if (input.throttle > 0.65 && !w.isFront && speedKmh < 40 && this.drivetrain === 'rwd') targetOmega = baseOmega * 1.28;
      this.wheelSpinRates[i] += (targetOmega - this.wheelSpinRates[i]) * (1 - Math.exp(-18 * dt));
      w.spinAngle += this.wheelSpinRates[i] * dt;
      w.steerAngle = w.isFront ? this.steerAngle : 0;

      const sx = w.isLeft ? -HALF_TRACK : HALF_TRACK;
      const sz = w.isFront ? -LF : LR;
      const wg = cornerGrounds[i];
      const bodyCornerY = this.pos.y + this.heave - sz * Math.sin(this.pitch) + sx * Math.sin(this.roll);
      // Calibrate max bump compression against real fender arch height so tire NEVER passes through body!
      const archMaxComp = Math.min(MAX_BUMP_STROKE, (bodyCornerY - this.pos.y) + (w.isFront ? 0.068 : 0.078));
      const targetComp = Math.max(MAX_REBOUND_STROKE, Math.min(archMaxComp, wg.y - bodyCornerY));
      const bumpOver = Math.max(0, w.compression - 0.030);
      const springK = 98 + bumpOver * bumpOver * 42000; // progressive rubber bump stop near upper travel
      const dampC = this.wheelCompVel[i] > 0 ? 15.0 + bumpOver * 180 : 12.2;
      this.wheelCompVel[i] += ((targetComp - w.compression) * springK - this.wheelCompVel[i] * dampC) * dt;
      w.compression = Math.max(MAX_REBOUND_STROKE, Math.min(archMaxComp, w.compression + this.wheelCompVel[i] * dt));
      w.slipRatio = w.isFront ? frontLongFrac : rearLongFrac;
      w.grounded = wg.y - bodyCornerY > -0.14;
    }
  }

  public dispose(): void {
    for (const col of this.obstacleColliders.values()) {
      this.world?.removeCollider(col, true);
    }
    this.obstacleColliders.clear();
    this.world?.free();
    this.world = null;
    this.chassisBody = null;
    this.rapier = null;
    this.ready = false;
  }
}
