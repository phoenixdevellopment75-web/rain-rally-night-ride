import type { GameMode, Pacenote } from '../types';

export interface TrackSample {
  s: number;
  x: number;
  y: number;
  z: number;
  heading: number; // yaw radians; 0 = facing -Z
  tx: number;
  tz: number;
  rx: number;
  rz: number;
  curvature: number;
  bank: number;
  puddle: number; // 0..1 wetness puddle intensity
}

export interface RoadsideObstacle {
  id: number;
  x: number;
  y: number;
  z: number;
  radius: number;
  kind: 'tree' | 'pole' | 'rail';
}

export interface LampPostSpec {
  s: number;
  x: number;
  y: number;
  z: number;
  poleX: number;
  poleZ: number;
  side: -1 | 1;
  warm: boolean;
  heading: number;
  height: number;
}

export interface TreeSpec {
  id: number;
  x: number;
  y: number;
  z: number;
  scale: number;
  rotY: number;
  variant: number;
  trunkRadius: number;
}

export function hashSeed(str: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export class SeededRng {
  private s: number;
  constructor(seed: number) {
    this.s = seed >>> 0 || 1;
  }
  next(): number {
    let t = (this.s += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(min: number, max: number): number {
    return min + this.next() * (max - min);
  }
}

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

export const ROAD_HALF_WIDTH = 4.35; // 8.7m realistic two-lane rural forest highway
export const SHOULDER_WIDTH = 2.8;
export const SAMPLE_STEP_M = 3; // tighter C2 spline control spacing = silky smooth road!
export const TERRAIN_MID_W = ROAD_HALF_WIDTH + SHOULDER_WIDTH + 9.0;
export const TERRAIN_FAR_W = 68.0;

/**
 * Shared curve-clamped terrain reach matching BOTH the rendered terrain mesh
 * AND the 4-wheel off-road physics raycasts — zero sinking into embankment hills on curves!
 */
export function getClampedTerrainWidths(curvature: number): {
  farWL: number;
  farWR: number;
  midWL: number;
  midWR: number;
} {
  const absCurv = Math.max(0.0005, Math.abs(curvature));
  const farWL = curvature > 0 ? Math.min(TERRAIN_FAR_W, 0.72 / absCurv) : TERRAIN_FAR_W;
  const farWR = curvature < 0 ? Math.min(TERRAIN_FAR_W, 0.72 / absCurv) : TERRAIN_FAR_W;
  const midWL = Math.min(TERRAIN_MID_W, farWL * 0.48);
  const midWR = Math.min(TERRAIN_MID_W, farWR * 0.48);
  return { farWL, farWR, midWL, midWR };
}

/**
 * Shared deterministic terrain height offset above road elevation `sp.y`,
 * used by both the rolling terrain mesh AND every tree/shrub/grass/rock/pole
 * AND off-road vehicle wheel sampling so tires ALWAYS sit ON soil!
 */
export function getTerrainHeightOffset(
  s: number,
  absLat: number,
  side: -1 | 1,
  curvature = 0
): number {
  const { farWL, farWR, midWL, midWR } = getClampedTerrainWidths(curvature);
  const midW = side < 0 ? midWL : midWR;
  const farW = side < 0 ? farWL : farWR;

  const ditch = side < 0 ? -0.14 + Math.sin(s * 0.06) * 0.06 : -0.14 + Math.cos(s * 0.07) * 0.06;
  const mound =
    side < 0
      ? 1.55 + Math.sin(s * 0.08 + 0.8) * 0.62 + Math.cos(s * 0.19) * 0.34
      : 1.48 + Math.cos(s * 0.09 + 2.1) * 0.62 + Math.sin(s * 0.17) * 0.34;
  const far =
    side < 0
      ? 7.2 + Math.sin(s * 0.042 + 1.4) * 3.4 + Math.cos(s * 0.12) * 1.6
      : 7.8 + Math.cos(s * 0.038 + 2.9) * 3.1 + Math.sin(s * 0.11) * 1.7;

  const edgeX = ROAD_HALF_WIDTH - 0.18;
  if (absLat <= edgeX) return ditch * 0.22 - 0.015;
  if (absLat <= midW) {
    const t = (absLat - edgeX) / Math.max(0.01, midW - edgeX);
    // Smooth eased embankment rise instead of harsh kink at shoulder edge!
    const smoothT = t * t * (3 - 2 * t);
    return (ditch * 0.22 - 0.015) * (1 - smoothT) + mound * smoothT;
  }
  const t = Math.min(1, (absLat - midW) / Math.max(0.01, farW - midW));
  return mound * (1 - t) + far * t;
}

export class TrackGenerator {
  public readonly seedStr: string;
  public readonly seedNum: number;
  public readonly mode: GameMode;
  private rng: SeededRng;
  public samples: TrackSample[] = [];
  private curvatureState = 0;
  private curvatureVel = 0;
  private targetCurvature = 0;
  private curHoldRemaining = 68;
  private sCurveQueuedDir = 0;
  private elevSlope = 0;
  private elevTargetSlope = 0;
  private elevHold = 96;
  private lastX = 0;
  private lastY = 0;
  private lastZ = 0;
  private lastHeading = 0;

  public obstacles: RoadsideObstacle[] = [];
  private nextObstacleId = 1;

  constructor(mode: GameMode, seedStr?: string) {
    this.mode = mode;
    this.seedStr = seedStr || (mode === 'sprint' ? '4DEG-SPRINT' : Math.random().toString(16).slice(2, 10).toUpperCase());
    this.seedNum = hashSeed(this.seedStr);
    this.rng = new SeededRng(this.seedNum);

    this.samples.push({
      s: 0,
      x: 0,
      y: 0,
      z: 0,
      heading: 0,
      tx: 0,
      tz: -1,
      rx: 1,
      rz: 0,
      curvature: 0,
      bank: 0,
      puddle: 0.45,
    });
    this.ensureLength(640);
  }

  public getMaxGeneratedS(): number {
    return this.samples.length > 0 ? this.samples[this.samples.length - 1].s : 0;
  }

  public ensureLength(targetS: number): void {
    while (this.getMaxGeneratedS() < targetS) {
      this.appendNextSample();
    }
  }

  private appendNextSample(): void {
    const prev = this.samples[this.samples.length - 1];
    const nextS = prev.s + SAMPLE_STEP_M;

    this.curHoldRemaining -= SAMPLE_STEP_M;
    if (this.curHoldRemaining <= 0) {
      if (this.sCurveQueuedDir !== 0) {
        // Complete the second half of a flowing rally S-curve chicane pair!
        this.targetCurvature = this.sCurveQueuedDir * this.rng.range(0.0055, 0.0105);
        this.curHoldRemaining = this.rng.range(48, 78);
        this.sCurveQueuedDir = 0;
      } else {
        const roll = this.rng.next();
        if (nextS < 50) {
          this.targetCurvature = 0;
          this.curHoldRemaining = 42;
        } else if (roll < 0.22) {
          // Fast sightline straightaway
          this.targetCurvature = this.rng.range(-0.0014, 0.0014);
          this.curHoldRemaining = this.rng.range(54, 96);
        } else if (roll < 0.52) {
          // Rhythmic flowing S-curve pair
          const dir = this.rng.next() < 0.5 ? -1 : 1;
          this.targetCurvature = dir * this.rng.range(0.0055, 0.0102);
          this.curHoldRemaining = this.rng.range(44, 68);
          this.sCurveQueuedDir = -dir;
        } else if (roll < 0.82) {
          // Medium sweeping rally bend
          const dir = this.rng.next() < 0.5 ? -1 : 1;
          this.targetCurvature = dir * this.rng.range(0.0044, 0.0094);
          this.curHoldRemaining = this.rng.range(56, 102);
        } else {
          // Tight technical forest hairpin with generous banking
          const dir = this.rng.next() < 0.5 ? -1 : 1;
          this.targetCurvature = dir * this.rng.range(0.0115, 0.0168);
          this.curHoldRemaining = this.rng.range(40, 66);
        }
      }
      if (this.mode === 'sprint' && nextS > 2360 && nextS < 2680) {
        this.targetCurvature = 0;
        this.sCurveQueuedDir = 0;
        this.curHoldRemaining = 300;
      }
    }

    // Critically-damped spring clothoid transition (ZERO abrupt curvature kinks or wobble!)
    const stiffness = 0.018;
    const damping = 0.24;
    this.curvatureVel += (this.targetCurvature - this.curvatureState) * stiffness - this.curvatureVel * damping;
    this.curvatureState += this.curvatureVel;

    if (this.lastHeading > 1.25 && this.curvatureState > 0) this.targetCurvature = -Math.abs(this.targetCurvature);
    if (this.lastHeading < -1.25 && this.curvatureState < 0) this.targetCurvature = Math.abs(this.targetCurvature);

    // Richer rolling alpine forest elevation (gentle crests & dips that excite suspension!)
    this.elevHold -= SAMPLE_STEP_M;
    if (this.elevHold <= 0) {
      const targetRelY = this.rng.range(-5.8, 9.2);
      this.elevTargetSlope = Math.max(-0.052, Math.min(0.052, (targetRelY - this.lastY) * 0.011));
      this.elevHold = this.rng.range(72, 136);
    }
    this.elevSlope += (this.elevTargetSlope - this.elevSlope) * 0.055;

    const newHeading = this.lastHeading + this.curvatureState * SAMPLE_STEP_M;
    const midHeading = (this.lastHeading + newHeading) * 0.5;
    const tx = -Math.sin(midHeading);
    const tz = -Math.cos(midHeading);

    const x = this.lastX + tx * SAMPLE_STEP_M;
    const z = this.lastZ + tz * SAMPLE_STEP_M;
    const y = this.lastY + this.elevSlope * SAMPLE_STEP_M;

    const ftx = -Math.sin(newHeading);
    const ftz = -Math.cos(newHeading);
    const rx = Math.cos(newHeading);
    const rz = -Math.sin(newHeading);

    // Rich continuous standing-water puddle patches along road (including near launch so visible immediately!)
    const pWave =
      Math.sin(nextS * 0.048 + this.seedNum * 0.001) * 0.55 +
      Math.cos(nextS * 0.021 - this.seedNum * 0.002) * 0.45;
    const launchBoost = nextS < 90 ? 0.35 : 0;
    const puddle = Math.max(0.18, Math.min(1, pWave * 0.65 + 0.55 + launchBoost));

    this.lastX = x;
    this.lastY = y;
    this.lastZ = z;
    this.lastHeading = newHeading;

    this.samples.push({
      s: nextS,
      x,
      y,
      z,
      heading: newHeading,
      tx: ftx,
      tz: ftz,
      rx,
      rz,
      curvature: this.curvatureState,
      bank: Math.max(-0.028, Math.min(0.028, this.curvatureState * 1.4)),
      puddle,
    });
  }

  /**
   * True C2 Catmull-Rom cubic interpolation — completely eliminates road wobbiness / segment kinks!
   */
  public sampleAtS(s: number): TrackSample {
    if (s <= 0) {
      return {
        s,
        x: 0,
        y: 0,
        z: -s,
        heading: 0,
        tx: 0,
        tz: -1,
        rx: 1,
        rz: 0,
        curvature: 0,
        bank: 0,
        puddle: 0.55,
      };
    }
    this.ensureLength(s + SAMPLE_STEP_M * 6);
    const f = s / SAMPLE_STEP_M;
    const n = this.samples.length;
    const i1 = Math.max(0, Math.min(n - 2, Math.floor(f)));
    const i0 = Math.max(0, i1 - 1);
    const i2 = Math.min(n - 1, i1 + 1);
    const i3 = Math.min(n - 1, i1 + 2);
    const t = Math.max(0, Math.min(1, f - i1));

    const p0 = this.samples[i0];
    const p1 = this.samples[i1];
    const p2 = this.samples[i2];
    const p3 = this.samples[i3];

    const heading = catmullRom(p0.heading, p1.heading, p2.heading, p3.heading, t);
    return {
      s,
      x: catmullRom(p0.x, p1.x, p2.x, p3.x, t),
      y: catmullRom(p0.y, p1.y, p2.y, p3.y, t),
      z: catmullRom(p0.z, p1.z, p2.z, p3.z, t),
      heading,
      tx: -Math.sin(heading),
      tz: -Math.cos(heading),
      rx: Math.cos(heading),
      rz: -Math.sin(heading),
      curvature: catmullRom(p0.curvature, p1.curvature, p2.curvature, p3.curvature, t),
      bank: catmullRom(p0.bank, p1.bank, p2.bank, p3.bank, t),
      puddle: Math.max(0, Math.min(1, catmullRom(p0.puddle, p1.puddle, p2.puddle, p3.puddle, t))),
    };
  }

  public project(x: number, z: number, hintS: number): { sample: TrackSample; lateral: number } {
    const safeHint = Math.max(0, hintS);
    if (safeHint + 160 > this.getMaxGeneratedS()) {
      this.ensureLength(safeHint + 360);
    }
    const startIdx = Math.max(0, Math.floor((safeHint - 80) / SAMPLE_STEP_M));
    const endIdx = Math.min(this.samples.length - 1, Math.ceil((safeHint + 120) / SAMPLE_STEP_M));
    let bestI = Math.max(0, Math.min(this.samples.length - 1, Math.floor(safeHint / SAMPLE_STEP_M)));
    let bestD2 = Infinity;
    for (let i = startIdx; i <= endIdx; i++) {
      const sp = this.samples[i];
      const dx = x - sp.x;
      const dz = z - sp.z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bestD2) {
        bestD2 = d2;
        bestI = i;
      }
    }
    // Fail-safe global scan if local window ever drifts far from the car (prevents abrupt end-of-map stall!)
    if (bestD2 > 55 * 55) {
      for (let i = 0; i < this.samples.length; i++) {
        const sp = this.samples[i];
        const dx = x - sp.x;
        const dz = z - sp.z;
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestI = i;
        }
      }
      // If car somehow reached the very tip, keep generating ahead seamlessly
      if (bestI >= this.samples.length - 6) {
        this.ensureLength(this.samples[bestI].s + 420);
      }
    }
    const base = this.samples[bestI];
    const along = (x - base.x) * base.tx + (z - base.z) * base.tz;
    const refined = this.sampleAtS(Math.max(0, base.s + along));
    const lateral = (x - refined.x) * refined.rx + (z - refined.z) * refined.rz;
    return { sample: refined, lateral };
  }

  public getLampsInRange(s0: number, s1: number): LampPostSpec[] {
    const spacing = 28;
    const firstIdx = Math.max(-2, Math.floor(s0 / spacing));
    const lastIdx = Math.ceil(s1 / spacing);
    const out: LampPostSpec[] = [];

    for (let i = firstIdx; i <= lastIdx; i++) {
      const s = i * spacing + 12;
      const sp = this.sampleAtS(s);
      // Alternating highway pole cadence clear of trees so glowing fixtures & shadows frame the road!
      const side: -1 | 1 = ((i % 2) + 2) % 2 === 0 ? 1 : -1;
      const poleDist = ROAD_HALF_WIDTH + 0.90;
      const poleX = sp.x + sp.rx * side * poleDist;
      const poleZ = sp.z + sp.rz * side * poleDist;
      const headOffset = ROAD_HALF_WIDTH - 0.15;
      const lx = sp.x + sp.rx * side * headOffset;
      const lz = sp.z + sp.rz * side * headOffset;
      const height = 6.8;
      const warm = ((i % 3) + 3) % 3 !== 1;
      out.push({
        s,
        x: lx,
        y: sp.y + height,
        z: lz,
        poleX,
        poleZ,
        side,
        warm,
        heading: sp.heading,
        height,
      });
    }
    return out;
  }

  public getTreesInRange(s0: number, s1: number, density: number): TreeSpec[] {
    const out: TreeSpec[] = [];
    const chunkRng = new SeededRng(this.seedNum ^ Math.floor((s0 + 500) * 19.7 + 131));
    const step = 4.6 / Math.max(0.45, density);

    for (let s = s0; s < s1; s += step) {
      const sp = this.sampleAtS(s);
      // Organic forest density modulation (occasional scenic forest clearings vs dense pine tunnels!)
      const clearingMod = 0.72 + 0.35 * Math.sin(s * 0.017 + this.seedNum * 0.003);
      for (const side of [-1, 1] as const) {
        const rows = density >= 0.85 ? 4 : 3;
        for (let r = 0; r < rows; r++) {
          if (r === 0 && clearingMod < 0.56 && chunkRng.next() < 0.45) continue;
          const baseDist = ROAD_HALF_WIDTH + 4.35 + r * 5.6 + chunkRng.range(0.0, 4.8);
          const jitterAlong = chunkRng.range(-2.3, 2.3);
          const tx = sp.x + sp.rx * side * baseDist + sp.tx * jitterAlong;
          const tz = sp.z + sp.rz * side * baseDist + sp.tz * jitterAlong;
          const scale = chunkRng.range(0.82, 1.62) * (1 + r * 0.10);
          out.push({
            id: this.nextObstacleId++,
            x: tx,
            y: sp.y + getTerrainHeightOffset(s + jitterAlong, baseDist, side, sp.curvature) - 0.18,
            z: tz,
            scale,
            rotY: chunkRng.range(0, Math.PI * 2),
            variant: Math.floor(chunkRng.next() * 4),
            trunkRadius: 0.24 + scale * 0.11,
          });
        }
      }
    }
    return out;
  }

  public getPacenote(currentS: number): Pacenote {
    let peakCurv = 0;
    let peakDist = 0;
    for (let d = 12; d <= 165; d += 8) {
      const sp = this.sampleAtS(currentS + d);
      if (Math.abs(sp.curvature) > Math.abs(peakCurv)) {
        peakCurv = sp.curvature;
        peakDist = d;
      }
    }
    const absC = Math.abs(peakCurv);
    if (absC < 0.0038) {
      return { direction: 'straight', distanceM: Math.round(peakDist), recommendedKmh: 120, label: 'Flat' };
    }
    const isLeft = peakCurv > 0;
    if (absC < 0.0085) {
      return { direction: isLeft ? 'left' : 'right', distanceM: Math.round(peakDist), recommendedKmh: 95, label: isLeft ? 'Left' : 'Right' };
    }
    if (absC < 0.0135) {
      return { direction: isLeft ? 'sharp-left' : 'sharp-right', distanceM: Math.round(peakDist), recommendedKmh: 72, label: isLeft ? 'Hard Left' : 'Hard Right' };
    }
    return { direction: isLeft ? 'hairpin-left' : 'hairpin-right', distanceM: Math.round(peakDist), recommendedKmh: 52, label: isLeft ? 'Tight Left' : 'Tight Right' };
  }

  public getSprintRibbon(
    currentS: number,
    carX: number,
    carZ: number,
    carHeading: number
  ): Array<{ x: number; y: number; curvature: number; tx: number; ty: number }> {
    const pts: Array<{ x: number; y: number; curvature: number; tx: number; ty: number }> = [];
    // Rotate world offset by -carHeading around +Y (Three.js right-handed):
    // forward vector (-sin(h), -cos(h)) maps cleanly to local (0, -1) -> screen y = +1 (UP!)
    const cosH = Math.cos(carHeading);
    const sinH = Math.sin(carHeading);
    for (let d = -28; d <= 216; d += 8) {
      const sp = this.sampleAtS(currentS + d);
      const dx = sp.x - carX;
      const dz = sp.z - carZ;
      const lx = dx * cosH - dz * sinH;
      const lz = dx * sinH + dz * cosH;
      const ltx = sp.tx * cosH - sp.tz * sinH;
      const ltz = sp.tx * sinH + sp.tz * cosH;
      pts.push({ x: lx, y: -lz, curvature: sp.curvature, tx: ltx, ty: -ltz });
    }
    return pts;
  }
}
