import RAPIER from '@dimforge/rapier3d-compat';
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
const WHEEL_RADIUS = 0.364;

const GEAR_RATIOS = [0, 3.22, 2.15, 1.56, 1.21, 0.96, 0.76];
const FINAL_DRIVE = 3.68;
const MAX_RPM = 6800;
const IDLE_RPM = 820;

const SUSP_SPRING_K = 46.0;
const SUSP_DAMP_C = 13.5; // Critically damped (ζ ≈ 1.0) — zero bouncy oscillation or shaking!

function engineTorqueNm(rpm: number): number {
  const n = Math.max(0, Math.min(1, (rpm - IDLE_RPM) / (MAX_RPM - IDLE_RPM)));
  // Broad LT1 6.2L V8 naturally-aspirated torque curve (strong mid-range, peaking ~460 Nm)
  return 310 + 152 * Math.sin(Math.pow(n, 0.68) * Math.PI * 0.94);
}

/**
 * Pacejka Magic Formula lateral tire curve (tuned for progressive wet tarmac grip & predictable breakaway).
 */
function pacejkaLat(slipAngleRad: number, mu: number): number {
  const B = 8.4;
  const C = 1.38;
  const E = 0.24;
  const Ba = B * slipAngleRad;
  return -mu * Math.sin(C * Math.atan(Ba - E * (Ba - Math.atan(Ba))));
}

export class VehiclePhysics {
  private world: RAPIER.World | null = null;
  private chassisBody: RAPIER.RigidBody | null = null;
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
  private obstacleColliders = new Map<number, RAPIER.Collider>();

  constructor(onImpact: (strength01: number, label: string) => void) {
    this.onImpact = onImpact;
  }

  public async init(): Promise<void> {
    await RAPIER.init();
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
    if (!this.world) return;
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
        const desc = RAPIER.ColliderDesc.cylinder(3.2, obs.radius).setTranslation(obs.x, obs.y + 3.2, obs.z);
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
    // Real embankment / ditch terrain surface outside tarmac — tire sits ON soil, NEVER sinks into hill!
    const side: -1 | 1 = proj.lateral >= 0 ? 1 : -1;
    const terrOff = getTerrainHeightOffset(sp.s, absLat, side);
    const roughBump = (Math.sin(wx * 2.1 + wz * 1.4) * 0.025 + Math.cos(wx * 4.3 - wz * 3.1) * 0.015) *
      Math.min(1, (absLat - ROAD_HALF_WIDTH) / 2.2);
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

    // Progressive speed-sensitive steering + subtle self-aligning countersteer assist when tail slides out
    const maxSteer = 0.52 * (1.0 - Math.min(0.66, speedKmh / 270));
    const slipRad = speedMs > 4.0 ? Math.atan2(vLat, Math.max(3.5, Math.abs(vFwd))) : 0;
    const selfAlign = Math.abs(input.steer) < 0.05 && Math.abs(vFwd) > 5.0
      ? Math.max(-0.18, Math.min(0.18, slipRad * 0.48))
      : 0;
    const targetSteer = -input.steer * maxSteer + selfAlign;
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

    // Transmission & LT1 V8 drivetrain (smooth dead-stop before engaging Reverse!)
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    if (input.brake > 0.25 && Math.abs(vFwd) < 0.45 && input.throttle < 0.12) {
      this.brakeStopHold += dt;
    } else if (vFwd > 0.8 || input.throttle > 0.15 || input.brake < 0.12) {
      this.brakeStopHold = 0;
    }
    const wantReverse = (this.gear === -1 && input.brake > 0.1 && input.throttle < 0.12) || (input.brake > 0.25 && Math.abs(vFwd) < 0.45 && this.brakeStopHold > 0.22);
    let wheelDriveForce = 0;

    if (wantReverse) {
      this.gear = -1;
      wheelDriveForce = -input.brake * 5200;
      const targetRpm = IDLE_RPM + Math.abs(vFwd) * 260 + input.brake * 780;
      this.rpm += (Math.min(4400, targetRpm) - this.rpm) * (1 - Math.exp(-10 * dt));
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
      fBrakeRear += input.handbrake * 12400;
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
    const fxRearLimit = muBrake * fzRear * (hbLock ? 0.54 : 1.08);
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

    let fyFront = pacejkaLat(alphaFront, mu) * fzFront * frontLatAvail;
    let fyRear = pacejkaLat(alphaRear, mu * 1.06) * fzRear * rearLatAvail;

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

    // Rock-solid dead-stop threshold when stopped or gently braking past zero (zero creep/tremor!)
    const brakeStop = !wantReverse && input.brake > 0.05 && input.throttle < 0.05 && Math.abs(newVFwd) < 0.28;
    const idleStop = Math.abs(newVFwd) < 0.16 && input.throttle < 0.05 && input.brake < 0.05;
    const fVFwd = brakeStop || idleStop ? 0 : Math.max(-18, Math.min(76, newVFwd));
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

    // Exponentially smoothed road elevation + critically damped suspension (zero bob/shake!)
    const gCenter = this.sampleGroundHeight(track, this.pos.x, this.pos.z);
    this.smoothedGroundY += (gCenter.y - this.smoothedGroundY) * (1 - Math.exp(-16 * dt));
    this.pos.y = this.smoothedGroundY;

    const targetPitch = this.smoothedRoadPitch + this.longG * 0.032;
    const targetRoll = this.latG * 0.030 + gCenter.bank * 0.80;
    this.pitchVel += ((targetPitch - this.pitch) * SUSP_SPRING_K - this.pitchVel * SUSP_DAMP_C) * dt;
    this.pitch += this.pitchVel * dt;
    this.rollVel += ((targetRoll - this.roll) * SUSP_SPRING_K - this.rollVel * SUSP_DAMP_C) * dt;
    this.roll += this.rollVel * dt;

    const targetHeave = Math.max(-0.022, Math.min(0.022, (gCenter.y - this.smoothedGroundY) * 0.5));
    this.heaveVel += ((targetHeave - this.heave) * 58 - this.heaveVel * 15) * dt;
    this.heave += this.heaveVel * dt;

    // Solid roadside obstacle collisions with glancing spinout torque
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
        this.pos.x += nx * (minDist - d);
        this.pos.z += nz * (minDist - d);

        const impactSpeed = Math.hypot(this.vel.x, this.vel.z);
        const vn = this.vel.x * nx + this.vel.z * nz;
        if (vn < 0) {
          this.vel.x -= 1.32 * vn * nx;
          this.vel.z -= 1.32 * vn * nz;
          this.vel.x *= 0.44;
          this.vel.z *= 0.44;
          const sideHit = nx * nrX + nz * nrZ;
          this.yawRate += sideHit * Math.min(1.5, impactSpeed * 0.11);
        }
        collided = true;
        hitType = obs.kind === 'pole' ? 'HIT A POLE' : 'HIT A TREE';
        if (impactSpeed > 2.2) this.onImpact(Math.min(1, impactSpeed / 22), hitType);
        break;
      }
    }

    const maxLatBound = ROAD_HALF_WIDTH + SHOULDER_WIDTH + 3.0;
    if (Math.abs(lateral) > maxLatBound) {
      const sign = Math.sign(lateral);
      this.pos.x = sp.x + sp.rx * sign * maxLatBound;
      this.pos.z = sp.z + sp.rz * sign * maxLatBound;
      this.vel.x *= 0.48;
      this.vel.z *= 0.48;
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

    const wDamp = 1 - Math.exp(-16 * dt);
    this.wheelSpin -= (fVFwd / WHEEL_RADIUS) * dt;
    for (let i = 0; i < this.wheels.length; i++) {
      const w = this.wheels[i];
      w.spinAngle = this.wheelSpin;
      w.steerAngle = w.isFront ? this.steerAngle : 0;
      const sx = w.isLeft ? -HALF_TRACK : HALF_TRACK;
      const sz = w.isFront ? -LF : LR;
      const wx = this.pos.x + nrX * sx - nfX * sz;
      const wz = this.pos.z + nrZ * sx - nfZ * sz;
      const wg = this.sampleGroundHeight(track, wx, wz);
      const bodyCornerY = this.pos.y + this.heave - sz * Math.sin(this.pitch) + sx * Math.sin(this.roll);
      const targetComp = Math.max(-0.04, Math.min(0.058, (wg.y - bodyCornerY) * 0.65));
      w.compression += (targetComp - w.compression) * wDamp;
      w.slipRatio = w.isFront ? frontLongFrac : rearLongFrac;
      w.grounded = true;
    }
  }

  public dispose(): void {
    this.world?.free();
    this.world = null;
  }
}
