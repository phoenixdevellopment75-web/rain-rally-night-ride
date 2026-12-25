import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { BlinkerMode, CarDiagnostics, CarId, PaintFinish, RimStyleId, TuningConfig, WeatherMode } from '../types';
import { DEFAULT_TUNING } from '../types';
import { createCorvetteEmblemTexture, createLeatherPbr, createPlasticGrainPbr, createTirePbr, type PbrTextureSet } from '../world/textures';
import type { PhysicsState } from './physics';
import { buildDetailedCaliper, buildRimAssemblyAsync, createBrakeRotorTexture, releaseGrab3dRimCache } from './rimsAndBrakes';

export const CORVETTE_CONFIG = {
  modelPath: './models/corvette.glb',
  wheelPath: './models/wheel.glb',
  wheelMountsPath: './models/corvette-wheels.json',
  rotateY: Math.PI,
  scale: 1.0,
  groundOffsetY: 0.042, // calibrated tarmac-rally arch gap matching wheel.glb bead clearance across full bump + steer!
  steeringWheelAnchor: new THREE.Vector3(-0.387, 0.776, -0.356),
};

// Calibrated per-axle wheel stance (keeps original wheel.glb tire rubber untouched; clears Corvette liners & calipers!)
const WHEEL_FIT: Record<'fl' | 'fr' | 'rl' | 'rr', { xOffset: number; radius: number; width: number; rotorXShift: number; maxComp: number }> = {
  fl: { xOffset: -0.045, radius: 0.338, width: 0.240, rotorXShift: 0.004, maxComp: 0.068 },
  fr: { xOffset: 0.045, radius: 0.338, width: 0.240, rotorXShift: -0.004, maxComp: 0.068 },
  rl: { xOffset: -0.016, radius: 0.350, width: 0.285, rotorXShift: 0.032, maxComp: 0.078 },
  rr: { xOffset: 0.016, radius: 0.350, width: 0.285, rotorXShift: -0.032, maxComp: 0.078 },
};

interface WheelRig {
  id: 'fl' | 'fr' | 'rl' | 'rr';
  isFront: boolean;
  isLeft: boolean;
  baseX: number;
  baseY: number;
  baseZ: number;
  maxComp: number;
  targetW: number;
  beadR: number;
  rotorXShift: number;
  steerPivot: THREE.Group;
  camberPivot: THREE.Group;
  spinPivot: THREE.Group;
  rimGroup: THREE.Group | null;
  caliperGroup: THREE.Group | null;
}

const RALLY_HATCH_MOUNTS: WheelMount[] = [
  { id: 'fl', isFront: true, isLeft: true, x: -0.76, y: 0.332, z: -1.283, radius: 0.332, width: 0.235 },
  { id: 'fr', isFront: true, isLeft: false, x: 0.76, y: 0.332, z: -1.283, radius: 0.332, width: 0.235 },
  { id: 'rl', isFront: false, isLeft: true, x: -0.76, y: 0.332, z: 1.237, radius: 0.332, width: 0.235 },
  { id: 'rr', isFront: false, isLeft: false, x: 0.76, y: 0.332, z: 1.237, radius: 0.332, width: 0.235 },
];

// Scaled 100x from Sketchfab cm export & rotated Y=PI so front +Z -> -Z
const AUDI_A3_MOUNTS: WheelMount[] = [
  { id: 'fl', isFront: true, isLeft: true, x: -0.847, y: 0.319, z: -1.314, radius: 0.319, width: 0.225 },
  { id: 'fr', isFront: true, isLeft: false, x: 0.847, y: 0.319, z: -1.314, radius: 0.319, width: 0.225 },
  { id: 'rl', isFront: false, isLeft: true, x: -0.849, y: 0.319, z: 1.335, radius: 0.319, width: 0.225 },
  { id: 'rr', isFront: false, isLeft: false, x: 0.848, y: 0.319, z: 1.335, radius: 0.319, width: 0.225 },
];

// Seated y + 0.201 & rotated Y=PI so front +Z -> -Z
const CAMARO_Z28_MOUNTS: WheelMount[] = [
  { id: 'fl', isFront: true, isLeft: true, x: -0.763, y: 0.332, z: -1.412, radius: 0.332, width: 0.225 },
  { id: 'fr', isFront: true, isLeft: false, x: 0.763, y: 0.332, z: -1.412, radius: 0.332, width: 0.225 },
  { id: 'rl', isFront: false, isLeft: true, x: -0.771, y: 0.332, z: 1.331, radius: 0.332, width: 0.225 },
  { id: 'rr', isFront: false, isLeft: false, x: 0.771, y: 0.332, z: 1.331, radius: 0.332, width: 0.225 },
];

// Calibrated per-car headlamp lens coordinates (left/right symmetric, car forward = -Z)
const HEADLIGHT_ANCHORS: Record<CarId, { x: number; y: number; z: number; coneZ: number }> = {
  corvette: { x: 0.66, y: 0.64, z: -2.02, coneZ: -2.08 },
  'audi-a3-rally': { x: 0.68, y: 0.72, z: -1.96, coneZ: -2.06 },
  'camaro-z28': { x: 0.70, y: 0.66, z: -2.14, coneZ: -2.20 },
  'rally-hatch': { x: 0.64, y: 0.69, z: -1.98, coneZ: -2.04 },
};

export interface WheelContactPatch {
  x: number;
  y: number;
  z: number;
  side: -1 | 1;
  isFront: boolean;
  radius: number;
  slipRatio: number;
}

interface FinishParams {
  metalness: number;
  roughness: number;
  clearcoat: number;
  clearcoatRoughness: number;
  iridescence: number;
  iridescenceIOR: number;
  envMapIntensity: number;
}

function finishToParams(finish: PaintFinish, isRim: boolean): FinishParams {
  switch (finish) {
    case 'gloss':
      return {
        metalness: isRim ? 0.22 : 0.10,
        roughness: 0.22,
        clearcoat: 0.90,
        clearcoatRoughness: 0.07,
        iridescence: 0,
        iridescenceIOR: 1.3,
        envMapIntensity: 0.76,
      };
    case 'matte':
      return {
        metalness: isRim ? 0.12 : 0.06,
        roughness: 0.82,
        clearcoat: 0.0,
        clearcoatRoughness: 0.6,
        iridescence: 0,
        iridescenceIOR: 1.3,
        envMapIntensity: 0.22,
      };
    case 'satin':
      return {
        metalness: isRim ? 0.52 : 0.36,
        roughness: 0.48,
        clearcoat: 0.16,
        clearcoatRoughness: 0.38,
        iridescence: 0,
        iridescenceIOR: 1.3,
        envMapIntensity: 0.48,
      };
    case 'pearl':
      return {
        metalness: isRim ? 0.52 : 0.40,
        roughness: 0.28,
        clearcoat: 0.82,
        clearcoatRoughness: 0.10,
        iridescence: 0.26,
        iridescenceIOR: 1.38,
        envMapIntensity: 0.72,
      };
    case 'chrome':
      return {
        metalness: 0.96,
        roughness: 0.09,
        clearcoat: 0.60,
        clearcoatRoughness: 0.05,
        iridescence: 0,
        iridescenceIOR: 1.3,
        envMapIntensity: 0.95,
      };
    case 'metallic':
    default:
      return {
        metalness: isRim ? 0.78 : 0.76,
        roughness: isRim ? 0.28 : 0.24,
        clearcoat: 1.0,
        clearcoatRoughness: 0.14,
        iridescence: 0,
        iridescenceIOR: 1.3,
        envMapIntensity: isRim ? 0.56 : 0.48,
      };
  }
}

function createRainBeadNormalMap(): THREE.DataTexture {
  // High-detail 512x512 rain droplet + elongated teardrop streak normal map (crisp specular beading on clearcoat!)
  const size = 512;
  const height = new Float32Array(size * size);
  for (let i = 0; i < 680; i++) {
    const cx = Math.floor(Math.random() * size);
    const cy = Math.floor(Math.random() * size);
    const isStreak = i % 3 === 0;
    const rx = isStreak ? 1.5 + Math.random() * 1.4 : 1.9 + Math.random() * 3.1;
    const ry = isStreak ? rx * (3.2 + Math.random() * 3.5) : rx * (1.0 + Math.random() * 0.25);
    const rxi = Math.ceil(rx);
    const ryi = Math.ceil(ry);
    for (let dy = -ryi; dy <= ryi; dy++) {
      for (let dx = -rxi; dx <= rxi; dx++) {
        const nx = dx / rx;
        const ny = dy / ry;
        const d2 = nx * nx + ny * ny;
        if (d2 > 1.0) continue;
        // Taper streak tail smoothly upward so droplets look like wind-driven rain beads!
        const tail = isStreak ? 0.55 + 0.45 * Math.max(0, 1 - (ny + 1) * 0.5) : 1.0;
        const t = Math.sqrt(Math.max(0, 1.0 - d2)) * tail;
        const px = (cx + dx + size) % size;
        const py = (cy + dy + size) % size;
        const idx = py * size + px;
        height[idx] = Math.max(height[idx], t);
      }
    }
  }
  const data = new Uint16Array(size * size * 4);
  const toH = THREE.DataUtils.toHalfFloat;
  const oneH = toH(1.0);
  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      let nx = (height[y * size + xm] - height[y * size + xp]) * 3.2;
      let ny = (height[ym * size + x] - height[yp * size + x]) * 3.2;
      let nz = 1.0;
      const inv = 1 / Math.hypot(nx, ny, nz);
      nx *= inv; ny *= inv; nz *= inv;
      const o = (y * size + x) * 4;
      data[o] = toH(nx * 0.5 + 0.5);
      data[o + 1] = toH(ny * 0.5 + 0.5);
      data[o + 2] = toH(nz * 0.5 + 0.5);
      data[o + 3] = oneH;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(4, 4);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

interface WheelMount {
  id: 'fl' | 'fr' | 'rl' | 'rr';
  isFront: boolean;
  isLeft: boolean;
  x: number;
  y: number;
  z: number;
  radius: number;
  width: number;
}

/**
 * Splits a symmetric light-housing mesh into Left (carX < 0) and Right (carX >= 0) sub-geometries
 * using the mesh's world X after carWrap.rotation.y = Math.PI (so raw X > 0 => car Left!).
 */
function splitGeometryByCarSide(
  geo: THREE.BufferGeometry,
  worldMat: THREE.Matrix4,
  splitMargin = 0.05
): { left: THREE.BufferGeometry | null; right: THREE.BufferGeometry | null } {
  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const uv = geo.attributes.uv;
  if (!pos) return { left: null, right: null };

  const idx = geo.index;
  const triCount = (idx ? idx.count : pos.count) / 3;
  const lPos: number[] = [], lNorm: number[] = [], lUv: number[] = [];
  const rPos: number[] = [], rNorm: number[] = [], rUv: number[] = [];

  const va = new THREE.Vector3(), vb = new THREE.Vector3(), vc = new THREE.Vector3();
  const pushVert = (i: number, pArr: number[], nArr: number[], uArr: number[]) => {
    pArr.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    if (norm) nArr.push(norm.getX(i), norm.getY(i), norm.getZ(i));
    if (uv) uArr.push(uv.getX(i), uv.getY(i));
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = idx ? idx.getX(t * 3) : t * 3;
    const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    va.set(pos.getX(i0), pos.getY(i0), pos.getZ(i0)).applyMatrix4(worldMat);
    vb.set(pos.getX(i1), pos.getY(i1), pos.getZ(i1)).applyMatrix4(worldMat);
    vc.set(pos.getX(i2), pos.getY(i2), pos.getZ(i2)).applyMatrix4(worldMat);
    // Remember: carWrap rotates Y by Math.PI, so carX = -worldX!
    const carX = -((va.x + vb.x + vc.x) / 3);
    if (carX < -splitMargin) {
      pushVert(i0, lPos, lNorm, lUv);
      pushVert(i1, lPos, lNorm, lUv);
      pushVert(i2, lPos, lNorm, lUv);
    } else if (carX > splitMargin) {
      pushVert(i0, rPos, rNorm, rUv);
      pushVert(i1, rPos, rNorm, rUv);
      pushVert(i2, rPos, rNorm, rUv);
    }
  }

  const mk = (p: number[], n: number[], u: number[]): THREE.BufferGeometry | null => {
    if (p.length === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
    if (n.length === p.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(n, 3));
    else g.computeVertexNormals();
    if (u.length === (p.length / 3) * 2) g.setAttribute('uv', new THREE.Float32BufferAttribute(u, 2));
    return g;
  };
  return { left: mk(lPos, lNorm, lUv), right: mk(rPos, rNorm, rUv) };
}

export class SportsCarModel {
  public readonly root = new THREE.Group();
  public readonly headlightRig = new THREE.Group();
  private headlightBody = new THREE.Group();
  public readonly bodyGroup = new THREE.Group();
  private wheelRigs: WheelRig[] = [];
  private origSteeringWheel: THREE.Object3D | null = null;
  private origInteriorShell: THREE.Object3D | null = null;
  private exteriorWiperParts: THREE.Object3D[] = [];
  private sideGlassMeshes: THREE.Object3D[] = [];

  public realWindshieldGeo: THREE.BufferGeometry | null = null;
  public realSideLeftGeo: THREE.BufferGeometry | null = null;
  public realSideRightGeo: THREE.BufferGeometry | null = null;
  public realMirrorLeftGeo: THREE.BufferGeometry | null = null;
  public realMirrorRightGeo: THREE.BufferGeometry | null = null;

  private bodyPaintMat: THREE.MeshPhysicalMaterial | null = null;
  private rallyPaintMat: THREE.MeshPhysicalMaterial | null = null;
  private audiPaintMats: THREE.MeshPhysicalMaterial[] = [];
  private camaroPaintMats: THREE.MeshPhysicalMaterial[] = [];
  private extraEnvMats: THREE.MeshStandardMaterial[] = [];
  private corvetteWrap: THREE.Group | null = null;
  private audiWrap: THREE.Group | null = null;
  private camaroWrap: THREE.Group | null = null;
  private rallyWrap: THREE.Group | null = null;
  private activeCarId: CarId = 'corvette';
  private activeRimStyle: RimStyleId = DEFAULT_TUNING.rimStyle;
  private corvetteMounts: WheelMount[] = [];
  private sharedWheelScene: THREE.Group | null = null;
  private wheelSrcCenter = new THREE.Vector3();
  private wheelSrcRadius = 0.35;
  private wheelSrcWidth = 0.299;
  private wheelSrcInnerR = 0.2685;
  private sharedRimMat: THREE.MeshPhysicalMaterial | null = null;
  private sharedLugMat: THREE.MeshStandardMaterial | null = null;
  private sharedCapAccentMat: THREE.MeshStandardMaterial | null = null;
  private sharedRotorMat: THREE.MeshStandardMaterial | null = null;
  private caliperMat: THREE.MeshPhysicalMaterial | null = null;
  private dynamicCubeTex: THREE.CubeTexture | null = null;
  private rimMaterials: THREE.MeshPhysicalMaterial[] = [];
  private currentTuning: TuningConfig = { ...DEFAULT_TUNING };
  private currentWeather: WeatherMode = 'rain';
  private snowAccum = 0; // true progressive 0..1 snow buildup & melt!
  private carInvMatUniform = { value: new THREE.Matrix4() };
  private rimSwapSeq = 0;
  private carSwapSeq = 0;

  private headlights: THREE.SpotLight[] = [];
  private headlightBeams: THREE.Mesh[] = [];
  private headEmitterMats: THREE.MeshStandardMaterial[] = [];
  private tailEmitterMats: THREE.MeshStandardMaterial[] = [];
  private brakeOnlyMats: THREE.MeshStandardMaterial[] = [];
  private frontMarkerLeftMat!: THREE.MeshStandardMaterial;
  private frontMarkerRightMat!: THREE.MeshStandardMaterial;
  private rearBlinkLeftMat!: THREE.MeshStandardMaterial;
  private rearBlinkRightMat!: THREE.MeshStandardMaterial;
  private reverseMats: THREE.MeshStandardMaterial[] = [];
  private reverseGlow!: THREE.PointLight;
  private sideMarkerRearMat!: THREE.MeshStandardMaterial;
  private rearGlow!: THREE.PointLight;

  private blinkerLightLeft!: THREE.PointLight;
  private blinkerLightRight!: THREE.PointLight;
  private blinkerFrontLightLeft!: THREE.PointLight;
  private blinkerFrontLightRight!: THREE.PointLight;

  private exhaustFlashLight!: THREE.PointLight;
  private exhaustSprites: THREE.Sprite[] = [];
  private exhaustFlash = 0;

  private beadNormalTex: THREE.DataTexture;
  private microFlakeTex: THREE.DataTexture;
  private emblemTex: THREE.CanvasTexture;
  private rotorTex: THREE.CanvasTexture;
  private tirePbr: PbrTextureSet;
  private carSnowUniform = { value: 0.0 };
  private carRainUniform = { value: 1.0 };
  private carSpeedUniform = { value: 0.0 };
  private carLatGUniform = { value: 0.0 };
  private carWaterTimeUniform = { value: 0.0 };
  private tireWetUniform = { value: 0.72 };
  private readonly tmpPatchPos = new THREE.Vector3();
  private wheelSlipBuf: [number, number, number, number] = [0, 0, 0, 0];
  private beadTime = 0;
  private idleVibPhase = 0;
  public diagnostics: CarDiagnostics | null = null;
  public loaded = false;

  constructor() {
    this.root.add(this.bodyGroup);
    this.headlightRig.add(this.headlightBody);
    this.beadNormalTex = createRainBeadNormalMap();
    this.microFlakeTex = this.createMicroFlakeNormalMap();
    this.emblemTex = createCorvetteEmblemTexture();
    this.rotorTex = createBrakeRotorTexture();
    this.tirePbr = createTirePbr();
    this.createContactShadow();
    this.createShadowProxy();
    this.createLightingHardware();
  }

  private attachCarSnowShader(mat: THREE.MeshStandardMaterial | THREE.MeshPhysicalMaterial, strength = 0.88): void {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uCarSnowAmt = this.carSnowUniform;
      shader.uniforms.uCarRainAmt = this.carRainUniform;
      shader.uniforms.uCarSpeedMs = this.carSpeedUniform;
      shader.uniforms.uCarLatG = this.carLatGUniform;
      shader.uniforms.uCarWaterTime = this.carWaterTimeUniform;
      shader.uniforms.uCarInvMat = this.carInvMatUniform;
      shader.vertexShader =
        `uniform mat4 uCarInvMat;\nvarying vec3 vCarWorldN;\nvarying vec3 vCarLocalP;\n` +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>\nvec4 _cwp = modelMatrix * vec4(transformed, 1.0);\nvCarLocalP = (uCarInvMat * _cwp).xyz;\nvCarWorldN = normalize(mat3(modelMatrix) * objectNormal);`
        );
      shader.fragmentShader =
        `uniform float uCarSnowAmt, uCarRainAmt, uCarSpeedMs, uCarLatG, uCarWaterTime;\nvarying vec3 vCarWorldN;\nvarying vec3 vCarLocalP;\n` +
        `float _csHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123); }\n` +
        `float _csNoise(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(_csHash(i), _csHash(i+vec2(1.0,0.0)), f.x), mix(_csHash(i+vec2(0.0,1.0)), _csHash(i+vec2(1.0,1.0)), f.x), f.y); }\n` +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           float _csMask = 0.0;
           float _wetSheet = 0.0;
           float _beadSpec = 0.0;
           if (uCarSnowAmt > 0.005) {
             float nMacro = _csNoise(vCarLocalP.xz * 2.6 + vec2(1.3, 0.7));
             float nFine = _csNoise(vCarLocalP.xz * 15.0 + 4.1);
             float patchField = nMacro * 0.62 + nFine * 0.38;
             float threshold = mix(0.95, 0.14, clamp(uCarSnowAmt, 0.0, 1.0));
             float coverage = smoothstep(threshold - 0.18, threshold + 0.20, patchField + uCarSnowAmt * 0.36);
             float up = smoothstep(0.56, 0.92, vCarWorldN.y);
             float extY = smoothstep(0.36, 0.62, vCarLocalP.y);
             _csMask = clamp(up * extY * coverage * uCarSnowAmt * ${strength.toFixed(2)}, 0.0, 0.86);
             diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.89, 0.96), _csMask);
           }
           // Surface-attached layered water beads, gravity drips & speed-driven sheeting (zero floating flat quads!)
           if (uCarRainAmt > 0.01 && _csMask < 0.35) {
             float isSide = 1.0 - smoothstep(0.42, 0.78, abs(vCarWorldN.y));
             float spdStretch = 1.0 + clamp(uCarSpeedMs * 0.09, 0.0, 2.8);
             vec2 horizFlow = vec2(vCarLocalP.x * 26.0 - vCarLocalP.z * uCarLatG * 0.35, vCarLocalP.z * (18.0 / spdStretch) - uCarWaterTime * (0.28 + uCarSpeedMs * 0.055));
             vec2 sideFlow = vec2(vCarLocalP.z * (22.0 / (0.8 + spdStretch * 0.35)) - uCarWaterTime * (0.10 + uCarSpeedMs * 0.042), vCarLocalP.y * 20.0 + uCarWaterTime * 0.32);
             vec2 cellUv = mix(horizFlow, sideFlow, isSide);
             vec2 ci = floor(cellUv);
             vec2 cf = fract(cellUv) - 0.5;
             float rnd = _csHash(ci * 1.37 + 3.1);
             vec2 jitter = vec2(_csHash(ci + 1.7) - 0.5, _csHash(ci + 5.9) - 0.5) * 0.42;
             vec2 dd = cf - jitter;
             dd.y *= mix(1.0, 0.52, clamp(uCarSpeedMs / 28.0, 0.0, 1.0));
             float bead = smoothstep(0.24, 0.06, length(dd)) * step(0.46, rnd);
             float streakTrail = smoothstep(0.085, 0.015, abs(dd.x)) * smoothstep(-0.48, 0.14, dd.y) * smoothstep(0.22, -0.02, dd.y) * step(0.62, rnd);
             float sheetNoise = _csNoise(mix(vCarLocalP.xz, vCarLocalP.zy, isSide) * 7.5 + vec2(0.0, -uCarWaterTime * 0.15));
             _wetSheet = clamp((0.35 + sheetNoise * 0.65) * uCarRainAmt, 0.0, 1.0);
             _beadSpec = clamp((bead * 0.92 + streakTrail * 0.55) * uCarRainAmt * (1.0 - _csMask), 0.0, 1.0);
             // Slight wet-paint darkening inside wet sheen films
             diffuseColor.rgb *= (1.0 - _wetSheet * 0.075);
           }`
        ).replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           if (_wetSheet > 0.01) {
             roughnessFactor = mix(roughnessFactor, 0.09, _wetSheet * 0.38);
           }
           if (_csMask > 0.005) {
             roughnessFactor = mix(roughnessFactor, 0.94, _csMask);
           }`
        ).replace(
          '#include <lights_physical_fragment>',
          `#include <lights_physical_fragment>
           #ifdef USE_CLEARCOAT
             if (_beadSpec > 0.01) {
               material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.032, _beadSpec * 0.85);
             } else if (_wetSheet > 0.01) {
               material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.10, _wetSheet * 0.35);
             }
             if (_csMask > 0.005) {
               material.clearcoat *= (1.0 - _csMask * 0.94);
               material.clearcoatRoughness = mix(material.clearcoatRoughness, 0.96, _csMask);
             }
           #endif`
        );
    };
  }

  private attachTireShader(mat: THREE.MeshStandardMaterial): void {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uTireWetness = this.tireWetUniform;
      shader.vertexShader =
        `varying vec3 vTireLocalP;\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>\nvTireLocalP = position;`
        );
      shader.fragmentShader =
        `uniform float uTireWetness;\nvarying vec3 vTireLocalP;\n` +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           float _tr = length(vTireLocalP.yz);
           float _tw = vTireLocalP.x;
           float _ta = atan(vTireLocalP.y, vTireLocalP.z);
           float _crownMask = smoothstep(0.285, 0.312, _tr);
           // 4 sharp circumferential water evacuation grooves across tread crown
           float _g1 = smoothstep(0.011, 0.004, abs(abs(_tw) - 0.030));
           float _g2 = smoothstep(0.010, 0.0035, abs(abs(_tw) - 0.088));
           float _groove = clamp(max(_g1, _g2) * _crownMask, 0.0, 1.0);
           // Subtle angled V-tread shoulder blocks & siping (zero UV seams across ±π!)
           float _angPhase = fract((_ta / 6.2831853) * 34.0 + abs(_tw) * 5.8);
           float _latSipe = smoothstep(0.08, 0.02, abs(_angPhase - 0.5)) * smoothstep(0.032, 0.055, abs(_tw)) * _crownMask;
           // Subtle moulded sidewall concentric rib rings + edge wear transition
           float _swMask = (1.0 - _crownMask) * smoothstep(0.20, 0.23, _tr);
           float _swRib = smoothstep(0.004, 0.001, abs(_tr - 0.268)) + smoothstep(0.003, 0.001, abs(_tr - 0.246)) * 0.6;
           float _channelAO = clamp(_groove * 0.72 + _latSipe * 0.38, 0.0, 0.78);
           // Vulcanized dark charcoal rubber with subtle edge scuff & darkened wet grooves
           vec3 _baseRub = diffuseColor.rgb * (1.0 - _channelAO * 0.62) + vec3(0.024) * _swMask * _swRib;
           diffuseColor.rgb = _baseRub * (1.0 - uTireWetness * 0.14);`
        ).replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
           float _trR = length(vTireLocalP.yz);
           float _crownR = smoothstep(0.285, 0.312, _trR);
           float _gR = max(smoothstep(0.011, 0.004, abs(abs(vTireLocalP.x) - 0.030)), smoothstep(0.010, 0.0035, abs(abs(vTireLocalP.x) - 0.088))) * _crownR;
           float _wetSheen = clamp(uTireWetness * (0.42 + _gR * 0.55), 0.0, 0.90);
           roughnessFactor = mix(0.86, 0.36, _wetSheen);`
        );
    };
  }

  private applyHeadlightAnchors(carId: CarId): void {
    const a = HEADLIGHT_ANCHORS[carId] ?? HEADLIGHT_ANCHORS.corvette;
    for (let i = 0; i < this.headlights.length; i++) {
      const side = i === 0 ? -1 : 1;
      this.headlights[i].position.set(side * a.x, a.y, a.z);
    }
    for (let i = 0; i < this.headlightBeams.length; i++) {
      const side = i === 0 ? -1 : 1;
      this.headlightBeams[i].position.set(side * a.x, a.y - 0.02, a.coneZ);
    }
  }

  public getWheelContactPatches(out: WheelContactPatch[]): number {
    let n = 0;
    for (let i = 0; i < this.wheelRigs.length && i < out.length; i++) {
      const rig = this.wheelRigs[i];
      rig.steerPivot.getWorldPosition(this.tmpPatchPos);
      out[n].x = this.tmpPatchPos.x;
      out[n].y = this.tmpPatchPos.y - rig.baseY; // ground contact patch height!
      out[n].z = this.tmpPatchPos.z;
      out[n].side = rig.isLeft ? -1 : 1;
      out[n].isFront = rig.isFront;
      out[n].radius = rig.baseY;
      out[n].slipRatio = this.wheelSlipBuf[i] ?? 0;
      n++;
    }
    return n;
  }

  public getSnowAccum(): number {
    return this.snowAccum;
  }

  public getActiveRimStyle(): RimStyleId {
    return this.activeRimStyle;
  }

  public getActiveCarId(): CarId {
    return this.activeCarId;
  }

  private createMicroFlakeNormalMap(): THREE.DataTexture {
    const size = 256;
    const data = new Uint8Array(size * size * 4);
    for (let i = 0; i < size * size; i++) {
      // Deterministic tiny metallic flake tilts centered softly around tangent +Z
      let h = Math.imul(i + 1, 2654435761) >>> 0;
      const r1 = ((h ^ (h >>> 13)) >>> 0) / 4294967296;
      h = Math.imul(h + 1013904223, 1664525) >>> 0;
      const r2 = ((h ^ (h >>> 11)) >>> 0) / 4294967296;
      const nx = (r1 - 0.5) * 0.42;
      const ny = (r2 - 0.5) * 0.42;
      const nz = Math.sqrt(Math.max(0.01, 1 - nx * nx - ny * ny));
      data[i * 4] = Math.round((nx * 0.5 + 0.5) * 255);
      data[i * 4 + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      data[i * 4 + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      data[i * 4 + 3] = 255;
    }
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(22, 22);
    tex.needsUpdate = true;
    return tex;
  }

  private createContactShadow(): void {
    // Soft multi-stop 512x512 Gaussian AO shadow map — deepest under 4 exact tires + floorpan,
    // feathering smoothly to zero BEFORE the plane edges (zero rectangular block shadow!).
    const c = document.createElement('canvas');
    c.width = 512; c.height = 512;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 512, 512);

    const drawEllipseAO = (cx: number, cy: number, rx: number, ry: number, alpha: number) => {
      ctx.save();
      ctx.translate(cx, cy);
      ctx.scale(rx, ry);
      const g = ctx.createRadialGradient(0, 0, 0.05, 0, 0, 1.0);
      g.addColorStop(0, `rgba(0,0,0,${alpha})`);
      g.addColorStop(0.45, `rgba(0,0,0,${alpha * 0.62})`);
      g.addColorStop(0.78, `rgba(0,0,0,${alpha * 0.16})`);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(0, 0, 1.0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    // Broad feathered floorpan ambient occlusion + crisp tight sill/bumper shadow core
    drawEllipseAO(256, 256, 168, 202, 0.80);
    drawEllipseAO(256, 256, 118, 158, 0.68);
    // Deep contact pools directly beneath each of the 4 tire patches!
    const wheelU = (x: number) => 256 + (x / 1.40) * 256;
    const wheelV = (z: number) => 256 + (z / 2.70) * 256;
    for (const [wx, wz] of [[-0.774, -1.345], [0.774, -1.345], [-0.774, 1.350], [0.774, 1.350]]) {
      drawEllipseAO(wheelU(wx), wheelV(wz), 56, 66, 0.94);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.anisotropy = 4;
    const plane = new THREE.Mesh(
      new THREE.PlaneGeometry(2.78, 5.38),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, opacity: 0.96, polygonOffset: true, polygonOffsetFactor: -1 })
    );
    plane.rotation.x = -Math.PI / 2;
    plane.position.set(0, 0.014, 0);
    this.root.add(plane);
  }

  private createShadowProxy(): void {
    // Multi-section sculpted Corvette C7 fastback silhouette proxy (~380 tris vs 979k tris)
    // Tapered curved nose, narrow pinched glasshouse, flared rear haunches, wing mirrors & 4 wheel cylinders
    // — casts an unmistakable organic sports-car shadow with ZERO boxy edges!
    const proxyMat = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });

    const addSection = (
      pts: Array<[number, number]>,
      depth: number,
      bevelT: number,
      bevelS: number,
      yOff = 0
    ) => {
      const sh = new THREE.Shape();
      sh.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i += 2) {
        const cx = pts[i][0], cy = pts[i][1];
        const ex = pts[Math.min(i + 1, pts.length - 1)][0];
        const ey = pts[Math.min(i + 1, pts.length - 1)][1];
        sh.quadraticCurveTo(cx, cy, ex, ey);
      }
      sh.closePath();
      const g = new THREE.ExtrudeGeometry(sh, {
        depth, bevelEnabled: true, bevelThickness: bevelT, bevelSize: bevelS, bevelSegments: 3, curveSegments: 14,
      });
      g.translate(0, yOff, -depth * 0.5);
      g.rotateY(-Math.PI / 2); // aligns shape X (-2.10 nose .. +2.10 tail) to carZ (-Z forward!)
      const m = new THREE.Mesh(g, proxyMat);
      m.position.y = CORVETTE_CONFIG.groundOffsetY;
      m.castShadow = true;
      this.bodyGroup.add(m);
    };

    // Lower sleek tapered body hull (narrower than outer fenders so beveled shoulders curve organically)
    addSection([
      [-2.10, 0.25], [-2.00, 0.46], [-1.72, 0.60],
      [-1.28, 0.74], [-0.74, 0.80], [-0.15, 0.82],
      [0.65, 0.83], [1.45, 0.86], [2.04, 0.74],
      [2.12, 0.48], [1.96, 0.25],
    ], 1.16, 0.28, 0.05);

    // Pinched teardrop fastback cabin canopy (gives authentic narrow waist shadow from overhead & side sun/moon!)
    addSection([
      [-0.78, 0.80], [-0.36, 1.09], [0.08, 1.24],
      [0.52, 1.25], [0.96, 1.14], [1.62, 0.94],
      [1.76, 0.80], [0.40, 0.78], [-0.78, 0.80],
    ], 0.94, 0.22, 0.04);

    // Wide sculpted rear fender haunches + subtle side mirrors
    const fGeo = new THREE.SphereGeometry(0.46, 12, 8);
    fGeo.scale(0.68, 0.62, 1.85);
    for (const sx of [-0.72, 0.72]) {
      const rf = new THREE.Mesh(fGeo, proxyMat);
      rf.position.set(sx, 0.56 + CORVETTE_CONFIG.groundOffsetY, 1.18);
      rf.castShadow = true;
      const ff = new THREE.Mesh(fGeo, proxyMat);
      ff.position.set(sx * 0.96, 0.52 + CORVETTE_CONFIG.groundOffsetY, -1.24);
      ff.scale.set(0.86, 0.82, 0.78);
      ff.castShadow = true;
      const mr = new THREE.Mesh(new THREE.SphereGeometry(0.11, 8, 6), proxyMat);
      mr.scale.set(1.25, 0.62, 0.75);
      mr.position.set(sx * 1.38, 0.92 + CORVETTE_CONFIG.groundOffsetY, -0.05);
      mr.castShadow = true;
      this.bodyGroup.add(rf, ff, mr);
    }

    // 4 true wheel cylinders seated at calibrated front/rear radius & stance (zero floating/offset shadow!)
    const wfCylGeo = new THREE.CylinderGeometry(0.338, 0.338, 0.240, 14);
    wfCylGeo.rotateZ(Math.PI / 2);
    const wrCylGeo = new THREE.CylinderGeometry(0.350, 0.350, 0.285, 14);
    wrCylGeo.rotateZ(Math.PI / 2);
    for (const [wx, wy, wz, isF] of [
      [-0.8186, 0.338, -1.345, true],
      [0.8197, 0.338, -1.345, true],
      [-0.7896, 0.350, 1.3496, false],
      [0.7907, 0.350, 1.3496, false],
    ] as const) {
      const wm = new THREE.Mesh(isF ? wfCylGeo : wrCylGeo, proxyMat);
      wm.position.set(wx, wy, wz);
      wm.castShadow = true;
      this.root.add(wm);
    }
  }

  private createExhaustFlashTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const ctx = c.getContext('2d')!;
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    g.addColorStop(0, 'rgba(255,240,180,1)');
    g.addColorStop(0.35, 'rgba(255,140,35,0.75)');
    g.addColorStop(1, 'rgba(255,70,10,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 64, 64);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private createLightingHardware(): void {
    const volConeMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uColor: { value: new THREE.Color(0xeef4ff) }, uOpacity: { value: 0.044 } },
      ]),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      fog: true,
      vertexShader: /* glsl */ `
        #include <fog_pars_vertex>
        varying vec2 vUv; varying vec3 vN; varying vec3 vV; varying float vCamDist;
        void main() {
          vUv = uv;
          vN = normalize(normalMatrix * normal);
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vV = -mvPosition.xyz;
          vCamDist = length(mvPosition.xyz);
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <fog_pars_fragment>
        uniform vec3 uColor; uniform float uOpacity;
        varying vec2 vUv; varying vec3 vN; varying vec3 vV; varying float vCamDist;
        void main() {
          float rim = pow(abs(dot(normalize(vN), normalize(vV))), 2.6);
          float fade = smoothstep(0.0, 0.72, vUv.y) * smoothstep(1.0, 0.80, vUv.y);
          float nearFade = smoothstep(0.95, 2.9, vCamDist);
          float a = rim * fade * nearFade * uOpacity;
          gl_FragColor = vec4(uColor * a, a);
          #ifdef USE_FOG
            float fogAtt = 1.0;
            #ifdef FOG_EXP2
              fogAtt = exp(-fogDensity * fogDensity * vFogDepth * vFogDepth);
            #else
              fogAtt = 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
            #endif
            gl_FragColor.rgb *= fogAtt;
          #endif
        }
      `,
    });

    // Dedicated real-lens left/right blinker materials (applied to ACTUAL Corvette lens triangles!)
    this.frontMarkerLeftMat = new THREE.MeshStandardMaterial({
      color: 0x622800,
      emissive: new THREE.Color(0xff9414),
      emissiveIntensity: 0.35,
      roughness: 0.22,
      metalness: 0.05,
      side: THREE.DoubleSide,
    });
    this.frontMarkerRightMat = this.frontMarkerLeftMat.clone();

    this.rearBlinkLeftMat = new THREE.MeshStandardMaterial({
      color: 0x350202,
      emissive: new THREE.Color(0xb80205),
      emissiveIntensity: 0.62,
      roughness: 0.16,
      metalness: 0.08,
      side: THREE.DoubleSide,
    });
    this.rearBlinkRightMat = this.rearBlinkLeftMat.clone();

    this.sideMarkerRearMat = new THREE.MeshStandardMaterial({
      color: 0x4a0808,
      emissive: new THREE.Color(0xd81818),
      emissiveIntensity: 0.45,
      roughness: 0.24,
      side: THREE.DoubleSide,
    });

    for (const side of [-1, 1] as const) {
      // Focused automotive beams mounted on independent headlightRig so exterior carModel.root
      // stays 100% hidden in cockpit mode while real lights & beams still illuminate the road!
      const spot = new THREE.SpotLight(0xfff1dc, 285, 145, Math.PI * 0.175, 0.62, 1.28);
      spot.position.set(side * 0.66, 0.64, -2.02);
      const target = new THREE.Object3D();
      target.position.set(side * 0.72, -0.45, -34);
      this.headlightBody.add(target);
      spot.target = target;
      this.headlightBody.add(spot);
      this.headlights.push(spot);

      const coneGeo = new THREE.ConeGeometry(3.5, 22, 16, 1, true);
      coneGeo.translate(0, -11, 0);
      coneGeo.rotateX(Math.PI / 2);
      const beam = new THREE.Mesh(coneGeo, volConeMat.clone());
      beam.position.set(side * 0.66, 0.62, -2.08);
      beam.rotation.y = side * 0.015;
      beam.rotation.x = -0.025;
      this.headlightBody.add(beam);
      this.headlightBeams.push(beam);
    }

    // Pull rearGlow back/lower so it washes the wet tarmac behind without creating a red dot on the trunk badge!
    this.rearGlow = new THREE.PointLight(0xff1414, 0.36, 7.5, 2.0);
    this.rearGlow.position.set(0, 0.28, 3.85);
    this.reverseGlow = new THREE.PointLight(0xeef4ff, 0, 12.0, 1.6);
    this.reverseGlow.position.set(0, 0.72, 2.75);
    this.bodyGroup.add(this.rearGlow, this.reverseGlow);

    // Subtle ground spill lights tied tightly to the actual Corvette lens corners (zero floating boxes!)
    this.blinkerLightLeft = new THREE.PointLight(0xff9810, 0, 4.2, 2.2);
    this.blinkerLightLeft.position.set(-0.98, 0.74, 2.22);
    this.blinkerLightRight = new THREE.PointLight(0xff9810, 0, 4.2, 2.2);
    this.blinkerLightRight.position.set(0.98, 0.74, 2.22);
    this.blinkerFrontLightLeft = new THREE.PointLight(0xff9810, 0, 1.8, 2.8);
    this.blinkerFrontLightLeft.position.set(-0.98, 0.48, -1.86);
    this.blinkerFrontLightRight = new THREE.PointLight(0xff9810, 0, 1.8, 2.8);
    this.blinkerFrontLightRight.position.set(0.98, 0.48, -1.86);
    this.bodyGroup.add(this.blinkerLightLeft, this.blinkerLightRight, this.blinkerFrontLightLeft, this.blinkerFrontLightRight);

    // Subtle quad exhaust backfire flash on hard upshift/downshift
    const exTex = this.createExhaustFlashTexture();
    const exMat = new THREE.SpriteMaterial({
      map: exTex,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    for (const ex of [-0.17, 0.17]) {
      const sp = new THREE.Sprite(exMat.clone());
      sp.position.set(ex, 0.34, 2.18);
      sp.scale.set(0.28, 0.28, 1);
      this.bodyGroup.add(sp);
      this.exhaustSprites.push(sp);
    }
    this.exhaustFlashLight = new THREE.PointLight(0xff8a22, 0, 4.5, 2.0);
    this.exhaustFlashLight.position.set(0, 0.34, 2.40);
    this.bodyGroup.add(this.exhaustFlashLight);
  }

  private mapBodyMaterial(
    orig: THREE.Material,
    leatherPbr: ReturnType<typeof createLeatherPbr>,
    plasticPbr: ReturnType<typeof createPlasticGrainPbr>
  ): THREE.Material {
    const nm = (orig.name || '').toLowerCase();
    if (nm.includes('car_paint_main')) {
      const fp = finishToParams(this.currentTuning.carFinish, false);
      const m = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(this.currentTuning.carColor),
        metalness: fp.metalness,
        roughness: fp.roughness,
        clearcoat: fp.clearcoat,
        clearcoatRoughness: fp.clearcoatRoughness,
        iridescence: fp.iridescence,
        iridescenceIOR: fp.iridescenceIOR,
        normalMap: this.microFlakeTex,
        normalScale: new THREE.Vector2(0.055, 0.055),
        clearcoatNormalMap: this.beadNormalTex,
        clearcoatNormalScale: new THREE.Vector2(0.11, 0.11),
        envMapIntensity: fp.envMapIntensity,
        side: THREE.FrontSide,
      });
      this.attachCarSnowShader(m, 0.78);
      this.bodyPaintMat = m;
      return m;
    }
    if (nm.includes('car_paint_secondary')) {
      // Hood vents, splitter, diffuser & lower skirts stay restrained satin dark trim (no random glassy shine!)
      const m = new THREE.MeshPhysicalMaterial({
        color: 0x16191f,
        metalness: 0.14,
        roughness: 0.66,
        clearcoat: 0.06,
        clearcoatRoughness: 0.48,
        envMapIntensity: 0.24,
        side: THREE.DoubleSide,
      });
      this.attachCarSnowShader(m, 0.60);
      return m;
    }
    if (nm.includes('car_painnt_black')) {
      const m = new THREE.MeshPhysicalMaterial({
        color: 0x0d1014,
        metalness: 0.16,
        roughness: 0.30,
        clearcoat: 0.45,
        clearcoatRoughness: 0.18,
        envMapIntensity: 0.40,
        side: THREE.DoubleSide,
      });
      this.attachCarSnowShader(m, 0.56);
      return m;
    }
    if (nm.includes('flag_logo')) {
      // Proper Corvette crossed-flags metallic badge instead of falling through to black slab!
      return new THREE.MeshPhysicalMaterial({
        color: 0xd0d6de,
        map: this.emblemTex,
        metalness: 0.64,
        roughness: 0.32,
        clearcoat: 0.45,
        envMapIntensity: 0.58,
        side: THREE.DoubleSide,
      });
    }
    if (nm.includes('glass_-_orange')) {
      return this.frontMarkerLeftMat; // Replaced per-side for Bumber_Front.007 during load!
    }
    if (nm.includes('side_light_bulb')) {
      return this.sideMarkerRearMat;
    }
    if (nm.includes('glass_red') || nm.includes('glass_-_red') || nm.includes('light_bulb_off')) {
      const m = new THREE.MeshStandardMaterial({
        color: 0x350202,
        emissive: new THREE.Color(0xb80205),
        emissiveIntensity: 0.62,
        roughness: 0.16,
        metalness: 0.10,
        side: THREE.DoubleSide,
      });
      this.tailEmitterMats.push(m);
      return m;
    }
    if (nm.includes('white_light_bulb')) {
      const m = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        emissive: new THREE.Color(0xfff4e0),
        emissiveIntensity: 2.6,
        roughness: 0.12,
        side: THREE.DoubleSide,
      });
      this.headEmitterMats.push(m);
      return m;
    }
    if (nm.includes('glass_tinted')) {
      return new THREE.MeshPhysicalMaterial({
        color: 0x0a1017,
        roughness: 0.10,
        metalness: 0.06,
        transparent: true,
        opacity: 0.48,
        clearcoat: 0.55,
        clearcoatRoughness: 0.08,
        envMapIntensity: 0.48,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    }
    if (nm.includes('glass_clear') || nm.includes('glass_')) {
      const fluted = nm.includes('ridged') || nm.includes('bump');
      return new THREE.MeshPhysicalMaterial({
        color: 0xcfdce8,
        roughness: fluted ? 0.18 : 0.09,
        metalness: 0.04,
        transparent: true,
        opacity: fluted ? 0.22 : 0.14,
        clearcoat: 0.50,
        clearcoatRoughness: 0.08,
        envMapIntensity: 0.46,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
    }
    if (nm.includes('metal_chrome_dark')) {
      return new THREE.MeshStandardMaterial({ color: 0x3b424c, metalness: 0.72, roughness: 0.44, envMapIntensity: 0.40, side: THREE.DoubleSide });
    }
    if (nm.includes('metal_chrome')) {
      return new THREE.MeshStandardMaterial({ color: 0xbec7d2, metalness: 0.88, roughness: 0.24, envMapIntensity: 0.62, side: THREE.DoubleSide });
    }
    if (nm.includes('metal_black') || nm.includes('metal-black')) {
      return new THREE.MeshStandardMaterial({ color: 0x181b20, metalness: 0.45, roughness: 0.48, envMapIntensity: 0.32, side: THREE.DoubleSide });
    }
    if (nm.includes('rubber') || nm.includes('window_border')) {
      return new THREE.MeshStandardMaterial({ color: 0x101215, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.10, side: THREE.DoubleSide });
    }
    if (nm.includes('plastic_black')) {
      return new THREE.MeshStandardMaterial({
        map: plasticPbr.map,
        roughnessMap: plasticPbr.roughnessMap,
        normalMap: plasticPbr.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        color: 0x1c2026,
        roughness: 0.86,
        metalness: 0.01,
        envMapIntensity: 0.14,
        side: THREE.DoubleSide,
      });
    }
    if (nm.includes('interior')) {
      return new THREE.MeshStandardMaterial({
        map: leatherPbr.map,
        roughnessMap: leatherPbr.roughnessMap,
        normalMap: leatherPbr.normalMap,
        normalScale: new THREE.Vector2(0.40, 0.40),
        color: 0x1a1d22,
        roughness: 0.90,
        metalness: 0.0,
        envMapIntensity: 0.12,
        side: THREE.DoubleSide,
      });
    }
    return new THREE.MeshStandardMaterial({ color: 0x181b20, roughness: 0.80, metalness: 0.06, envMapIntensity: 0.18, side: THREE.DoubleSide });
  }

  public async load(onProgress?: (pct: number) => void, initialCar: CarId = 'corvette'): Promise<CarDiagnostics> {
    const leatherPbr = createLeatherPbr();
    const plasticPbr = createPlasticGrainPbr();
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    const [corvetteGltf, wheelGltf, mounts] = await Promise.all([
      new Promise<Awaited<ReturnType<GLTFLoader['loadAsync']>>>((res, rej) => {
        loader.load(CORVETTE_CONFIG.modelPath, res, (e) => { if (e.total > 0 && onProgress) onProgress(0.65 * (e.loaded / e.total)); }, rej);
      }),
      loader.loadAsync(CORVETTE_CONFIG.wheelPath),
      fetch(CORVETTE_CONFIG.wheelMountsPath).then((r) => r.json() as Promise<WheelMount[]>),
    ]);

    const carWrap = new THREE.Group();
    carWrap.rotation.y = CORVETTE_CONFIG.rotateY;
    carWrap.scale.setScalar(CORVETTE_CONFIG.scale);
    carWrap.position.y = CORVETTE_CONFIG.groundOffsetY;
    carWrap.add(corvetteGltf.scene);
    carWrap.updateMatrixWorld(true);

    let totalTris = 0;
    let totalVerts = 0;
    const matCache = new Map<string, THREE.Material>();

    // Collect real blinker/brake meshes to split cleanly AFTER traversal
    const splitCandidates: Array<{ mesh: THREE.Mesh; kind: 'front-amber' | 'rear-blink' | 'rear-marker' | 'brake-only' }> = [];

    corvetteGltf.scene.traverse((obj) => {
      if (obj.name === 'Interior_-_Steering_Wheel') this.origSteeringWheel = obj;
      if (obj.name === 'Interior_-_Shell') this.origInteriorShell = obj;
      // GLTFLoader strips '.' from Blender node names (e.g. 'Roof_2.005' -> 'Roof_2005', 'Plane.013' -> 'Plane013')!
      const normName = obj.name.replace(/\./g, '');
      const normParent = (obj.parent?.name || '').replace(/\./g, '');
      if (
        normName === 'Plane013' ||
        normName === 'Plane016' ||
        normName === 'Plane017' ||
        normName === 'Circle005' ||
        normName === 'Roof_2005' ||
        normParent === 'Roof_2005'
      ) {
        this.exteriorWiperParts.push(obj);
      }
      if (normName === 'Roof_1009' || normParent === 'Roof_1009') {
        this.sideGlassMeshes.push(obj);
      }

      if (obj instanceof THREE.Mesh) {
        // Extract exact Corvette curved windshield (Roof_2.005) & side windows (Roof_1.009) in car space
        // so CockpitRig's raindrop & wiper shader hugs the REAL car silhouette with zero misalignment!
        if (normName === 'Roof_2005' || normParent === 'Roof_2005') {
          if (!this.realWindshieldGeo && obj.geometry?.attributes?.position) {
            const g = obj.geometry.clone();
            g.applyMatrix4(obj.matrixWorld);
            g.rotateY(CORVETTE_CONFIG.rotateY);
            g.translate(0, CORVETTE_CONFIG.groundOffsetY, 0);
            // Compute clean planar-projected UVs [0..1] across real windshield bounds (X left->right, Y/Z bot->top)
            g.computeBoundingBox();
            const bb = g.boundingBox!;
            const p = g.attributes.position as THREE.BufferAttribute;
            const uvs = new Float32Array(p.count * 2);
            const spanX = Math.max(0.01, bb.max.x - bb.min.x);
            const spanY = Math.max(0.01, bb.max.y - bb.min.y);
            for (let i = 0; i < p.count; i++) {
              uvs[i * 2] = (p.getX(i) - bb.min.x) / spanX;
              uvs[i * 2 + 1] = (p.getY(i) - bb.min.y) / spanY;
            }
            g.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
            g.computeVertexNormals();
            this.realWindshieldGeo = g;
          }
        } else if (normName === 'Roof_1009' || normParent === 'Roof_1009') {
          if (!this.realSideLeftGeo && obj.geometry?.attributes?.position) {
            const { left, right } = splitGeometryByCarSide(obj.geometry, obj.matrixWorld, 0.05);
            const bakeSide = (sub: THREE.BufferGeometry | null) => {
              if (!sub) return null;
              sub.applyMatrix4(obj.matrixWorld);
              sub.rotateY(CORVETTE_CONFIG.rotateY);
              sub.translate(0, CORVETTE_CONFIG.groundOffsetY, 0);
              sub.computeBoundingBox();
              const bb = sub.boundingBox!;
              const p = sub.attributes.position as THREE.BufferAttribute;
              const uvs = new Float32Array(p.count * 2);
              const spanZ = Math.max(0.01, bb.max.z - bb.min.z);
              const spanY = Math.max(0.01, bb.max.y - bb.min.y);
              for (let i = 0; i < p.count; i++) {
                uvs[i * 2] = (p.getZ(i) - bb.min.z) / spanZ;
                uvs[i * 2 + 1] = (p.getY(i) - bb.min.y) / spanY;
              }
              sub.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
              sub.computeVertexNormals();
              return sub;
            };
            this.realSideLeftGeo = bakeSide(left);
            this.realSideRightGeo = bakeSide(right);
          }
        } else if (normName === 'Plane001' || normParent === 'Plane001') {
          // Exact Corvette side-mirror glass faces (`Plane.001`) so live reflections sit flush INSIDE bezels!
          if (!this.realMirrorLeftGeo && obj.geometry?.attributes?.position) {
            const { left, right } = splitGeometryByCarSide(obj.geometry, obj.matrixWorld, 0.25);
            const bakeMirror = (sub: THREE.BufferGeometry | null) => {
              if (!sub) return null;
              sub.applyMatrix4(obj.matrixWorld);
              sub.rotateY(CORVETTE_CONFIG.rotateY);
              sub.translate(0, CORVETTE_CONFIG.groundOffsetY, 0.004);
              sub.computeBoundingBox();
              const bb = sub.boundingBox!;
              const p = sub.attributes.position as THREE.BufferAttribute;
              const uvs = new Float32Array(p.count * 2);
              const spanX = Math.max(0.01, bb.max.x - bb.min.x);
              const spanY = Math.max(0.01, bb.max.y - bb.min.y);
              for (let i = 0; i < p.count; i++) {
                uvs[i * 2] = 1.0 - (p.getX(i) - bb.min.x) / spanX; // mirrored X for authentic rearview reflection!
                uvs[i * 2 + 1] = (p.getY(i) - bb.min.y) / spanY;
              }
              sub.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
              sub.computeVertexNormals();
              return sub;
            };
            this.realMirrorLeftGeo = bakeMirror(left);
            this.realMirrorRightGeo = bakeMirror(right);
          }
        }
        obj.castShadow = false;
        obj.receiveShadow = true;
        totalVerts += obj.geometry.attributes.position?.count ?? 0;
        totalTris += (obj.geometry.index ? obj.geometry.index.count : obj.geometry.attributes.position?.count ?? 0) / 3;

        // Hide old flat baked Corvette calipers (parent node is `CAR-_WheelBrake.*`, child mesh names differ!)
        let anc: THREE.Object3D | null = obj;
        while (anc) {
          if (anc.name.startsWith('CAR-_WheelBrake')) {
            obj.visible = false;
            return;
          }
          anc = anc.parent;
        }

        // High-mount center 3rd brake light (`Tail013` bulb + `Tail014` trunk lens bar)
        const baseName = obj.name.replace(/\./g, '').replace(/_\d+$/, '');
        if (baseName === 'Tail013' || baseName === 'Tail014') {
          const bm = new THREE.MeshStandardMaterial({
            color: 0x3b0404, emissive: new THREE.Color(0xff1414), emissiveIntensity: 0.05, roughness: 0.20, metalness: 0.08, side: THREE.DoubleSide,
          });
          this.brakeOnlyMats.push(bm);
          obj.material = bm;
          return;
        }

        // Realistic soot-darkened titanium quad exhaust tips (`Circle001`, `Circle003`) — zero glowing white circles!
        if (baseName === 'Circle001' || baseName === 'Circle003') {
          obj.material = new THREE.MeshStandardMaterial({
            color: 0x454a52, metalness: 0.78, roughness: 0.42, envMapIntensity: 0.42, side: THREE.DoubleSide,
          });
          return;
        }

        // Detect meshes belonging to left/right real turn-signals & markers (normalized for GLTFLoader stripped dots!)
        const logicalName = `${normName} ${normParent}`;
        const matName = Array.isArray(obj.material)
          ? obj.material.map((m) => m.name).join(',')
          : (obj.material?.name || '');

        if (
          logicalName.includes('Bumber_Front007') ||
          (logicalName.includes('Sphere') &&
            !logicalName.includes('Sphere001') &&
            !logicalName.includes('Sphere002') &&
            !logicalName.includes('Sphere01'))
        ) {
          if (matName.includes('Orange') || matName.includes('Side_Light_Bulb')) {
            splitCandidates.push({ mesh: obj, kind: 'front-amber' });
            return;
          }
        }
        // Split ALL outer rear blinker layers (Tail010_1 AND Tail010_2 + Tail008_3) so zero red bleed behind amber!
        if (logicalName.includes('Tail010') && (matName.includes('Side_Light_Bulb') || matName.includes('Light_Bulb_OFF'))) {
          splitCandidates.push({ mesh: obj, kind: 'rear-blink' });
          return;
        }
        if (logicalName.includes('Tail008') && matName.includes('Light_Bulb_OFF')) {
          splitCandidates.push({ mesh: obj, kind: 'rear-blink' });
          return;
        }
        // Inner rear reverse/backup lights (`Tail004_3`, `Tail007_2`) glow white when reversing!
        if ((logicalName.includes('Tail004') || logicalName.includes('Tail007')) && matName.includes('Light_Bulb_OFF')) {
          const rm = new THREE.MeshStandardMaterial({
            color: 0x4a0404,
            emissive: new THREE.Color(0xe61010),
            emissiveIntensity: 1.15,
            roughness: 0.18,
            metalness: 0.08,
            side: THREE.DoubleSide,
          });
          this.reverseMats.push(rm);
          obj.material = rm;
          return;
        }

        const mapOne = (m: THREE.Material) => {
          const key = m.name || 'default';
          let cached = matCache.get(key);
          if (!cached) { cached = this.mapBodyMaterial(m, leatherPbr, plasticPbr); matCache.set(key, cached); }
          return cached;
        };
        obj.material = Array.isArray(obj.material) ? obj.material.map(mapOne) : mapOne(obj.material);
      }
    });

    // Replace real Corvette indicator meshes with left/right independent emissive meshes
    // AND anchor each blinker PointLight to the EXACT real lens centroid (zero offset below/beside)!
    const frontLeftAcc = new THREE.Vector3(), frontRightAcc = new THREE.Vector3();
    let fLCnt = 0, fRCnt = 0;
    const rearLeftAcc = new THREE.Vector3(), rearRightAcc = new THREE.Vector3();
    let rLCnt = 0, rRCnt = 0;
    const tmpCenter = new THREE.Vector3();

    for (const sc of splitCandidates) {
      const m = sc.mesh;
      const parent = m.parent;
      if (!parent) continue;
      const { left, right } = splitGeometryByCarSide(m.geometry, m.matrixWorld, 0.04);
      if (!left && !right) continue;
      const lMat = sc.kind === 'front-amber' ? this.frontMarkerLeftMat : this.rearBlinkLeftMat;
      const rMat = sc.kind === 'front-amber' ? this.frontMarkerRightMat : this.rearBlinkRightMat;
      if (left) {
        const lm = new THREE.Mesh(left, lMat);
        lm.position.copy(m.position);
        lm.rotation.copy(m.rotation);
        lm.scale.copy(m.scale);
        parent.add(lm);
        left.computeBoundingBox();
        left.boundingBox!.getCenter(tmpCenter).applyMatrix4(m.matrixWorld);
        const carX = -tmpCenter.x, carY = tmpCenter.y + CORVETTE_CONFIG.groundOffsetY, carZ = -tmpCenter.z;
        if (sc.kind === 'front-amber') { frontLeftAcc.x += carX; frontLeftAcc.y += carY; frontLeftAcc.z += carZ; fLCnt++; }
        else { rearLeftAcc.x += carX; rearLeftAcc.y += carY; rearLeftAcc.z += carZ; rLCnt++; }
      }
      if (right) {
        const rm = new THREE.Mesh(right, rMat);
        rm.position.copy(m.position);
        rm.rotation.copy(m.rotation);
        rm.scale.copy(m.scale);
        parent.add(rm);
        right.computeBoundingBox();
        right.boundingBox!.getCenter(tmpCenter).applyMatrix4(m.matrixWorld);
        const carX = -tmpCenter.x, carY = tmpCenter.y + CORVETTE_CONFIG.groundOffsetY, carZ = -tmpCenter.z;
        if (sc.kind === 'front-amber') { frontRightAcc.x += carX; frontRightAcc.y += carY; frontRightAcc.z += carZ; fRCnt++; }
        else { rearRightAcc.x += carX; rearRightAcc.y += carY; rearRightAcc.z += carZ; rRCnt++; }
      }
      m.visible = false;
    }

    if (fLCnt > 0) this.blinkerFrontLightLeft.position.set(frontLeftAcc.x / fLCnt - 0.08, frontLeftAcc.y / fLCnt, frontLeftAcc.z / fLCnt - 0.14);
    if (fRCnt > 0) this.blinkerFrontLightRight.position.set(frontRightAcc.x / fRCnt + 0.08, frontRightAcc.y / fRCnt, frontRightAcc.z / fRCnt - 0.14);
    if (rLCnt > 0) this.blinkerLightLeft.position.set(rearLeftAcc.x / rLCnt - 0.04, rearLeftAcc.y / rLCnt, rearLeftAcc.z / rLCnt + 0.08);
    if (rRCnt > 0) this.blinkerLightRight.position.set(rearRightAcc.x / rRCnt + 0.04, rearRightAcc.y / rRCnt, rearRightAcc.z / rRCnt + 0.08);

    // Keep rear & front light materials on real exterior car meshes cleanly separated (cockpit mode removed)

    this.corvetteWrap = carWrap;
    this.corvetteMounts = mounts;
    this.bodyGroup.add(carWrap);

    // Prepare wheel model: KEEP original `wheel.glb` tire rubber intact; replace ONLY the rim/bolts/cap with
    // the 1 selected rim style + cross-drilled rotor + sculpted 6-piston racing caliper!
    wheelGltf.scene.updateMatrixWorld(true);
    const tireBox = new THREE.Box3();
    let srcInnerR = 0.2685;
    let tireFound = false;
    const tmpV = new THREE.Vector3();
    wheelGltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.name.toLowerCase().includes('tire')) {
        tireFound = true;
        tireBox.expandByObject(obj);
        const pos = obj.geometry.attributes.position as THREE.BufferAttribute;
        if (pos) {
          let minR = 9;
          for (let i = 0; i < pos.count; i++) {
            tmpV.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(obj.matrixWorld);
            const r = Math.hypot(tmpV.y, tmpV.z);
            if (r < minR) minR = r;
          }
          if (minR < 2) srcInnerR = minR;
        }
      }
    });
    const wBox = tireFound ? tireBox : new THREE.Box3().setFromObject(wheelGltf.scene);
    const wCenter = new THREE.Vector3();
    const wSize = new THREE.Vector3();
    wBox.getCenter(wCenter);
    wBox.getSize(wSize);
    this.wheelSrcCenter.copy(wCenter);
    this.wheelSrcRadius = Math.max(wSize.y, wSize.z) * 0.5 || 0.35;
    this.wheelSrcWidth = wSize.x || 0.299;
    this.wheelSrcInnerR = srcInnerR;

    const rimFp = finishToParams(this.currentTuning.rimFinish, true);
    const sharedRimMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(this.currentTuning.rimColor),
      metalness: rimFp.metalness,
      roughness: rimFp.roughness,
      clearcoat: rimFp.clearcoat,
      clearcoatRoughness: rimFp.clearcoatRoughness,
      iridescence: rimFp.iridescence,
      iridescenceIOR: rimFp.iridescenceIOR,
      envMapIntensity: Math.max(0.78, rimFp.envMapIntensity),
    });
    this.sharedRimMat = sharedRimMat;
    this.rimMaterials.push(sharedRimMat);
    this.sharedLugMat = new THREE.MeshStandardMaterial({ color: 0xc9d2de, metalness: 0.92, roughness: 0.22, envMapIntensity: 0.72 });
    this.sharedCapAccentMat = new THREE.MeshStandardMaterial({ color: 0x161920, metalness: 0.45, roughness: 0.42, envMapIntensity: 0.35 });
    this.sharedRotorMat = new THREE.MeshStandardMaterial({
      map: this.rotorTex,
      color: 0xbac2cc,
      metalness: 0.84,
      roughness: 0.36,
      envMapIntensity: 0.52,
    });
    this.caliperMat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(this.currentTuning.caliperColor || '#9c171b'),
      metalness: 0.34,
      roughness: 0.32,
      clearcoat: 0.75,
      clearcoatRoughness: 0.14,
      envMapIntensity: 0.55,
    });

    // Keep tire rubber mesh 100% intact; hide old rim/bolts/cap nodes (replaced by selectable rim style!)
    let tireMatTemplate: THREE.MeshStandardMaterial | null = null;
    wheelGltf.scene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = false;
        obj.receiveShadow = true;
        const nm = obj.name.toLowerCase();
        if (nm.includes('tire')) {
          if (!tireMatTemplate) {
            tireMatTemplate = new THREE.MeshStandardMaterial({
              color: 0xffffff,
              map: this.tirePbr.map,
              normalMap: this.tirePbr.normalMap,
              roughnessMap: this.tirePbr.roughnessMap,
              normalScale: new THREE.Vector2(0.85, 0.85),
              roughness: 1.0,
              metalness: 0.0,
              envMapIntensity: 0.22,
            });
            this.attachTireShader(tireMatTemplate);
          }
          obj.material = tireMatTemplate;
        } else {
          obj.visible = false;
        }
      }
    });
    this.sharedWheelScene = wheelGltf.scene;
    this.activeRimStyle = this.currentTuning.rimStyle || 'forged-split5';

    const wheelInfo = await this.rebuildWheelRigsForCar(initialCar);

    const globalBox = new THREE.Box3().setFromObject(carWrap);
    const dim = new THREE.Vector3();
    globalBox.getSize(dim);

    this.diagnostics = {
      originalFile: initialCar === 'audi-a3-rally'
        ? 'audi-a3-rally.glb + wheel.glb'
        : initialCar === 'camaro-z28'
          ? 'camaro-z28-70.glb + wheel.glb'
          : initialCar === 'rally-hatch'
            ? 'rally-hatch-cc0.glb + wheel.glb'
            : 'corvette.glb + wheel.glb',
      nodeCount: 119,
      meshCount: 119,
      triangleCount: Math.round(totalTris),
      vertexCount: totalVerts,
      dimensions: { width: +dim.x.toFixed(3), height: +dim.y.toFixed(3), length: +dim.z.toFixed(3) },
      wheelsSeparated: true,
      wheelPositions: wheelInfo,
    };
    this.loaded = true;
    await this.setCar(initialCar);
    this.applyTuning(this.currentTuning);
    this.setWeather(this.currentWeather);
    if (onProgress) onProgress(1.0);
    return this.diagnostics;
  }

  private clearWheelRigs(): void {
    for (const rig of this.wheelRigs) {
      this.root.remove(rig.steerPivot);
      rig.steerPivot.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry && obj.name === '__disposable_wheel_part__') {
          obj.geometry.dispose();
        }
      });
    }
    this.wheelRigs = [];
  }

  private async rebuildWheelRigsForCar(carId: CarId): Promise<CarDiagnostics['wheelPositions']> {
    this.clearWheelRigs();
    if (!this.sharedWheelScene || !this.sharedRimMat || !this.sharedLugMat || !this.sharedCapAccentMat || !this.sharedRotorMat || !this.caliperMat) {
      return [];
    }
    const mounts = carId === 'audi-a3-rally'
      ? AUDI_A3_MOUNTS
      : carId === 'camaro-z28'
        ? CAMARO_Z28_MOUNTS
        : carId === 'rally-hatch'
          ? RALLY_HATCH_MOUNTS
          : this.corvetteMounts;
    const wheelInfo: CarDiagnostics['wheelPositions'] = [];
    for (const mt of mounts) {
      const fit = carId === 'audi-a3-rally'
        ? { xOffset: 0, radius: 0.319, width: 0.225, rotorXShift: mt.isLeft ? -0.012 : 0.012, maxComp: 0.068 }
        : carId === 'camaro-z28'
          ? { xOffset: 0, radius: 0.332, width: 0.225, rotorXShift: mt.isLeft ? -0.014 : 0.014, maxComp: 0.070 }
          : carId === 'rally-hatch'
            ? { xOffset: 0, radius: 0.332, width: 0.235, rotorXShift: mt.isLeft ? -0.015 : 0.015, maxComp: 0.088 }
            : WHEEL_FIT[mt.id];
      const targetX = mt.x + fit.xOffset;
      const targetR = fit.radius;
      const targetW = fit.width;
      const targetY = targetR;

      const steerPivot = new THREE.Group();
      steerPivot.position.set(targetX, targetY, mt.z);

      const camberPivot = new THREE.Group();
      const spinPivot = new THREE.Group();
      const clone = this.sharedWheelScene.clone(true);
      const wrap = new THREE.Group();
      clone.position.set(-this.wheelSrcCenter.x, -this.wheelSrcCenter.y, -this.wheelSrcCenter.z);
      wrap.add(clone);
      wrap.scale.set(targetW / this.wheelSrcWidth, targetR / this.wheelSrcRadius, targetR / this.wheelSrcRadius);
      if (mt.isLeft) wrap.rotation.y = Math.PI;
      spinPivot.add(wrap);

      const beadR = this.wheelSrcInnerR * (targetR / this.wheelSrcRadius) + 0.002;
      const rimGroup = await buildRimAssemblyAsync(
        this.activeRimStyle,
        beadR,
        targetW,
        this.sharedRimMat,
        this.sharedLugMat,
        this.sharedCapAccentMat
      );
      if (mt.isLeft) rimGroup.rotation.y = Math.PI;
      spinPivot.add(rimGroup);

      const rotorR = mt.isFront ? 0.184 : 0.176;
      const rotorGeo = new THREE.CylinderGeometry(rotorR, rotorR, 0.028, 36);
      rotorGeo.rotateZ(Math.PI / 2);
      const rotor = new THREE.Mesh(rotorGeo, this.sharedRotorMat);
      rotor.position.set(fit.rotorXShift, 0, 0);
      rotor.name = '__disposable_wheel_part__';
      spinPivot.add(rotor);

      // Detailed unbranded 6-piston monoblock racing caliper mounted rigidly to steerPivot (never spins!)
      const caliperGroup = buildDetailedCaliper(
        mt.isFront,
        mt.isLeft,
        rotorR,
        fit.rotorXShift,
        this.caliperMat,
        this.sharedLugMat
      );
      camberPivot.add(spinPivot);
      steerPivot.add(camberPivot, caliperGroup);
      this.root.add(steerPivot);
      this.wheelRigs.push({
        id: mt.id,
        isFront: mt.isFront,
        isLeft: mt.isLeft,
        baseX: targetX,
        baseY: targetY,
        baseZ: mt.z,
        maxComp: fit.maxComp,
        targetW,
        beadR,
        rotorXShift: fit.rotorXShift,
        steerPivot,
        camberPivot,
        spinPivot,
        rimGroup,
        caliperGroup,
      });
      wheelInfo.push({ name: mt.id.toUpperCase(), x: +targetX.toFixed(4), y: +targetY.toFixed(4), z: mt.z, radius: targetR });
    }
    return wheelInfo;
  }

  public async setCar(carId: CarId): Promise<void> {
    const seq = ++this.carSwapSeq;
    this.activeCarId = carId;
    const loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);

    if (carId === 'audi-a3-rally' && !this.audiWrap) {
      try {
        const gltf = await loader.loadAsync('./models/audi-a3-rally.glb');
        const aw = new THREE.Group();
        aw.scale.setScalar(100); // Sketchfab export is 0.01x centimeters -> real meters
        aw.rotation.y = Math.PI; // front +Z -> -Z
        aw.position.y = 0.0;
        const hideCornerRe = /Ani_Wheel_Caliper|SK_Brake_101|Ani_Disc_Scale|SK_Tyre_101/i;
        gltf.scene.traverse((obj) => {
          const n = obj.name || '';
          const pn = obj.parent?.name || '';
          if (hideCornerRe.test(n) || hideCornerRe.test(pn)) {
            obj.visible = false;
            return;
          }
          if (!(obj instanceof THREE.Mesh)) return;
          obj.receiveShadow = true;
          obj.castShadow = false;
          const orig = (Array.isArray(obj.material) ? obj.material[0] : obj.material) as THREE.MeshStandardMaterial;
          const mn = (orig?.name || '').toLowerCase();
          if (mn.includes('glass_in_window') || mn.includes('glass_light')) {
            const g = new THREE.MeshPhysicalMaterial({
              color: 0x091018, roughness: 0.06, metalness: 0.08, transparent: true, opacity: mn.includes('light') ? 0.38 : 0.52,
              clearcoat: 0.85, clearcoatRoughness: 0.04, envMapIntensity: 0.72, envMap: this.dynamicCubeTex, side: THREE.DoubleSide,
            });
            obj.material = g;
            this.extraEnvMats.push(g);
          } else if (mn.includes('1443010001')) {
            const p = new THREE.MeshPhysicalMaterial({
              map: orig.map ?? null,
              normalMap: orig.normalMap ?? null,
              roughnessMap: orig.roughnessMap ?? null,
              metalnessMap: orig.metalnessMap ?? null,
              color: 0xffffff,
              metalness: 0.34,
              roughness: 0.22,
              clearcoat: 0.90,
              clearcoatRoughness: 0.09,
              clearcoatNormalMap: this.beadNormalTex,
              clearcoatNormalScale: new THREE.Vector2(0.085, 0.085),
              envMapIntensity: 0.54,
              envMap: this.dynamicCubeTex,
              side: THREE.DoubleSide,
            });
            this.attachCarSnowShader(p, 0.88);
            this.audiPaintMats.push(p);
            this.extraEnvMats.push(p);
            obj.material = p;
          } else if (mn.includes('a3mi_light1')) {
            const isRear = /Light_B|Trunk|Bumper_B/i.test(n) || /Light_B|Trunk|Bumper_B/i.test(pn);
            const lm = new THREE.MeshStandardMaterial({
              map: orig.map ?? null,
              color: isRear ? 0x420606 : 0xdde6f2,
              emissiveMap: isRear ? null : (orig.emissiveMap ?? orig.map ?? null),
              emissive: new THREE.Color(isRear ? 0xd91212 : 0xfff1dc),
              emissiveIntensity: isRear ? 0.65 : 1.9,
              roughness: 0.14,
              metalness: 0.18,
              side: THREE.DoubleSide,
            });
            if (isRear) this.tailEmitterMats.push(lm);
            else this.headEmitterMats.push(lm);
            obj.material = lm;
          } else if (/glass[lr]tl_detail_glass_red/i.test(n) || /glass[lr]tl_detail_glass_red/i.test(pn)) {
            const tm = new THREE.MeshStandardMaterial({
              color: 0x3b0404,
              emissive: new THREE.Color(0xd91212),
              emissiveIntensity: 0.65,
              roughness: 0.16,
              metalness: 0.08,
              side: THREE.DoubleSide,
            });
            this.tailEmitterMats.push(tm);
            obj.material = tm;
          } else if (/headlight[lr]_head_light/i.test(n) || /headlight[lr]_head_light/i.test(pn)) {
            const hm = new THREE.MeshStandardMaterial({
              color: 0xe6eef8,
              emissive: new THREE.Color(0xfff1dc),
              emissiveIntensity: 2.1,
              roughness: 0.10,
              metalness: 0.20,
              side: THREE.DoubleSide,
            });
            this.headEmitterMats.push(hm);
            obj.material = hm;
          } else if (orig) {
            orig.envMap = this.dynamicCubeTex;
            orig.envMapIntensity = 0.42;
            orig.needsUpdate = true;
            this.extraEnvMats.push(orig);
          }
        });
        aw.add(gltf.scene);
        this.audiWrap = aw;
        this.bodyGroup.add(aw);
      } catch (e) {
        console.warn('[+4°] Could not load audi-a3-rally.glb, staying on Corvette:', e);
        this.activeCarId = 'corvette';
      }
    }

    if (carId === 'camaro-z28' && !this.camaroWrap) {
      try {
        const gltf = await loader.loadAsync('./models/camaro-z28-70.glb');
        const cw = new THREE.Group();
        cw.rotation.y = Math.PI; // front +Z -> -Z
        cw.position.y = 0.201; // seat tires flush on y=0
        const hideCamaroWheelRe = /_wheel_wheel_tire|caliper(lf|lr|rf|rr)|rotor(lf|lr|rf|rr)/i;
        gltf.scene.traverse((obj) => {
          const n = obj.name || '';
          const pn = obj.parent?.name || '';
          if (hideCamaroWheelRe.test(n) || hideCamaroWheelRe.test(pn)) {
            obj.visible = false;
            return;
          }
          if (!(obj instanceof THREE.Mesh)) return;
          obj.receiveShadow = true;
          obj.castShadow = false;
          const orig = (Array.isArray(obj.material) ? obj.material[0] : obj.material) as THREE.MeshStandardMaterial;
          const mn = (orig?.name || '').toLowerCase();
          if (mn === 'body' || mn === 'body_2') {
            const p = new THREE.MeshPhysicalMaterial({
              map: orig.map ?? null,
              normalMap: orig.normalMap ?? null,
              roughnessMap: orig.roughnessMap ?? null,
              metalnessMap: orig.metalnessMap ?? null,
              color: orig.map ? new THREE.Color(0xffffff) : orig.color?.clone() ?? new THREE.Color(0x9a1c1c),
              metalness: 0.52,
              roughness: 0.20,
              clearcoat: 0.92,
              clearcoatRoughness: 0.09,
              normalScale: orig.normalMap ? new THREE.Vector2(0.4, 0.4) : new THREE.Vector2(0.05, 0.05),
              clearcoatNormalMap: this.beadNormalTex,
              clearcoatNormalScale: new THREE.Vector2(0.09, 0.09),
              envMapIntensity: 0.58,
              envMap: this.dynamicCubeTex,
              side: THREE.FrontSide,
            });
            this.attachCarSnowShader(p, 0.88);
            this.camaroPaintMats.push(p);
            this.extraEnvMats.push(p);
            obj.material = p;
          } else if (mn === 'window' || mn === 'black_glass' || mn === 'detail_glass_clear') {
            const g = new THREE.MeshPhysicalMaterial({
              color: mn === 'detail_glass_clear' ? 0xdbe6f2 : 0x0b121b,
              roughness: 0.06,
              metalness: 0.08,
              transparent: true,
              opacity: mn === 'detail_glass_clear' ? 0.34 : 0.56,
              clearcoat: 0.85,
              clearcoatRoughness: 0.04,
              envMapIntensity: 0.72,
              envMap: this.dynamicCubeTex,
              side: THREE.DoubleSide,
            });
            obj.material = g;
            this.extraEnvMats.push(g);
          } else if (mn === 'chrome' || mn === 'chrome_2' || mn === 'mirrorleft') {
            const ch = new THREE.MeshStandardMaterial({
              color: 0xdce4ee,
              metalness: 0.96,
              roughness: 0.14,
              envMapIntensity: 0.95,
              envMap: this.dynamicCubeTex,
            });
            obj.material = ch;
            this.extraEnvMats.push(ch);
          } else if (/glass[lr]tl_detail_glass_red/i.test(n) || /glass[lr]tl_detail_glass_red/i.test(pn)) {
            const tm = new THREE.MeshStandardMaterial({
              color: 0x3b0404,
              emissive: new THREE.Color(0xd91212),
              emissiveIntensity: 0.65,
              roughness: 0.16,
              metalness: 0.08,
              side: THREE.DoubleSide,
            });
            this.tailEmitterMats.push(tm);
            obj.material = tm;
          } else if (/headlight[lr]_head_light/i.test(n) || /headlight[lr]_head_light/i.test(pn)) {
            const hm = new THREE.MeshStandardMaterial({
              color: 0xe6eef8,
              emissive: new THREE.Color(0xfff1dc),
              emissiveIntensity: 2.1,
              roughness: 0.10,
              metalness: 0.20,
              side: THREE.DoubleSide,
            });
            this.headEmitterMats.push(hm);
            obj.material = hm;
          } else if (orig) {
            orig.envMap = this.dynamicCubeTex;
            orig.envMapIntensity = 0.40;
            orig.needsUpdate = true;
            this.extraEnvMats.push(orig);
          }
        });
        cw.add(gltf.scene);
        this.camaroWrap = cw;
        this.bodyGroup.add(cw);
      } catch (e) {
        console.warn('[+4°] Could not load camaro-z28-70.glb, staying on Corvette:', e);
        this.activeCarId = 'corvette';
      }
    }

    if (carId === 'rally-hatch' && !this.rallyWrap) {
      try {
        const gltf = await loader.loadAsync('./models/rally-hatch-cc0.glb');
        const rw = new THREE.Group();
        rw.rotation.y = Math.PI; // front wheels sit at +Z in source -> align front to -Z!
        rw.position.y = 0.01;
        gltf.scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            if (obj.name.includes('wheel_')) {
              obj.visible = false; // reuse wheel.glb tire rubber + selected rim + detailed caliper!
              return;
            }
            obj.receiveShadow = true;
            obj.castShadow = false;
            const orig = (Array.isArray(obj.material) ? obj.material[0] : obj.material) as THREE.MeshStandardMaterial;
            if (obj.name.includes('window')) {
              obj.material = new THREE.MeshPhysicalMaterial({
                color: 0x0b121b, roughness: 0.08, metalness: 0.06, transparent: true, opacity: 0.56,
                clearcoat: 0.65, clearcoatRoughness: 0.06, envMapIntensity: 0.60, side: THREE.DoubleSide,
              });
            } else {
              const p = new THREE.MeshPhysicalMaterial({
                map: orig.map ?? null,
                normalMap: orig.normalMap ?? null,
                roughnessMap: orig.roughnessMap ?? null,
                metalnessMap: orig.metalnessMap ?? null,
                color: new THREE.Color(this.currentTuning.carColor).lerp(new THREE.Color(0xffffff), 0.35),
                metalness: 0.48,
                roughness: 0.28,
                clearcoat: 0.95,
                clearcoatRoughness: 0.08,
                clearcoatNormalMap: this.beadNormalTex,
                clearcoatNormalScale: new THREE.Vector2(0.08, 0.08),
                envMapIntensity: 0.58,
                envMap: this.dynamicCubeTex,
              });
              this.attachCarSnowShader(p, 0.90);
              this.rallyPaintMat = p;
              obj.material = p;
            }
          }
        });
        rw.add(gltf.scene);
        // Add flush emissive taillight & headlamp lenses so Rally Hatch lights match other cars
        const rHeadMat = new THREE.MeshStandardMaterial({ color: 0xeef4ff, emissive: new THREE.Color(0xfff1dc), emissiveIntensity: 2.1, roughness: 0.12 });
        const rTailMat = new THREE.MeshStandardMaterial({ color: 0x3b0404, emissive: new THREE.Color(0xd91212), emissiveIntensity: 0.65, roughness: 0.16 });
        this.headEmitterMats.push(rHeadMat);
        this.tailEmitterMats.push(rTailMat);
        const rHeadGeo = new THREE.BoxGeometry(0.26, 0.10, 0.05);
        const rTailGeo = new THREE.BoxGeometry(0.32, 0.09, 0.04);
        for (const sx of [-0.62, 0.62]) {
          const hm = new THREE.Mesh(rHeadGeo, rHeadMat);
          hm.position.set(sx, 0.69, 2.16);
          const tm = new THREE.Mesh(rTailGeo, rTailMat);
          tm.position.set(sx * 0.92, 0.85, -2.17);
          rw.add(hm, tm);
        }
        this.rallyWrap = rw;
        this.bodyGroup.add(rw);
      } catch (e) {
        console.warn('[+4°] Could not load rally-hatch-cc0.glb, staying on Corvette:', e);
        this.activeCarId = 'corvette';
      }
    }
    if (seq !== this.carSwapSeq) return;
    if (this.corvetteWrap) this.corvetteWrap.visible = this.activeCarId === 'corvette';
    if (this.audiWrap) this.audiWrap.visible = this.activeCarId === 'audi-a3-rally';
    if (this.camaroWrap) this.camaroWrap.visible = this.activeCarId === 'camaro-z28';
    if (this.rallyWrap) this.rallyWrap.visible = this.activeCarId === 'rally-hatch';
    await this.rebuildWheelRigsForCar(this.activeCarId);
    if (seq !== this.carSwapSeq) return;
    this.applyHeadlightAnchors(this.activeCarId);
    this.applyTuning(this.currentTuning);
  }

  public async setRimStyle(style: RimStyleId): Promise<void> {
    if (style === this.activeRimStyle && this.wheelRigs.length > 0) return;
    this.activeRimStyle = style;
    const seq = ++this.rimSwapSeq;
    if (!this.sharedRimMat || !this.sharedLugMat || !this.sharedCapAccentMat) return;
    if (style !== 'grab3d-double5') releaseGrab3dRimCache();
    for (const rig of this.wheelRigs) {
      const nextRim = await buildRimAssemblyAsync(
        style,
        rig.beadR,
        rig.targetW,
        this.sharedRimMat,
        this.sharedLugMat,
        this.sharedCapAccentMat
      );
      if (seq !== this.rimSwapSeq) {
        nextRim.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry?.dispose(); });
        return;
      }
      if (rig.isLeft) nextRim.rotation.y = Math.PI;
      if (rig.rimGroup) {
        rig.spinPivot.remove(rig.rimGroup);
        rig.rimGroup.traverse((o) => {
          if (o instanceof THREE.Mesh && o.geometry) o.geometry.dispose();
        });
      }
      rig.rimGroup = nextRim;
      rig.spinPivot.add(nextRim);
    }
  }

  public applyTuning(tuning: TuningConfig): void {
    this.currentTuning = { ...tuning };
    if (this.bodyPaintMat) {
      const fp = finishToParams(tuning.carFinish, false);
      this.bodyPaintMat.color.set(tuning.carColor);
      this.bodyPaintMat.metalness = fp.metalness;
      this.bodyPaintMat.roughness = fp.roughness;
      this.bodyPaintMat.clearcoat = fp.clearcoat;
      this.bodyPaintMat.clearcoatRoughness = fp.clearcoatRoughness;
      this.bodyPaintMat.iridescence = fp.iridescence;
      this.bodyPaintMat.iridescenceIOR = fp.iridescenceIOR;
      this.bodyPaintMat.envMapIntensity = fp.envMapIntensity;
      this.bodyPaintMat.needsUpdate = true;
    }
    if (this.caliperMat && tuning.caliperColor) {
      this.caliperMat.color.set(tuning.caliperColor);
    }
    if (this.rallyPaintMat) {
      this.rallyPaintMat.color.set(tuning.carColor).lerp(new THREE.Color(0xffffff), 0.32);
    }
    // Keep Audi Pegasus livery graphics clean when default red is active; gently tint when customized
    const isDefaultColor = tuning.carColor.toLowerCase() === DEFAULT_TUNING.carColor.toLowerCase();
    for (const am of this.audiPaintMats) {
      if (isDefaultColor) am.color.setHex(0xffffff);
      else am.color.set(tuning.carColor).lerp(new THREE.Color(0xffffff), 0.48);
    }
    for (const cm of this.camaroPaintMats) {
      if (!cm.map || !isDefaultColor) {
        cm.color.set(tuning.carColor).lerp(new THREE.Color(0xffffff), cm.map ? 0.32 : 0.0);
      } else {
        cm.color.setHex(0xffffff);
      }
    }
    const rfp = finishToParams(tuning.rimFinish, true);
    for (const rm of this.rimMaterials) {
      rm.color.set(tuning.rimColor);
      rm.metalness = rfp.metalness;
      rm.roughness = rfp.roughness;
      rm.clearcoat = rfp.clearcoat;
      rm.clearcoatRoughness = rfp.clearcoatRoughness;
      rm.iridescence = rfp.iridescence;
      rm.iridescenceIOR = rfp.iridescenceIOR;
      rm.envMapIntensity = rfp.envMapIntensity;
      rm.needsUpdate = true;
    }
  }

  public setWeather(mode: WeatherMode): void {
    this.currentWeather = mode;
    if (this.bodyPaintMat) {
      const scale = mode === 'rain' ? 0.115 : mode === 'foggy' ? 0.028 : 0.0;
      this.bodyPaintMat.clearcoatNormalScale.set(scale, scale);
    }
    const extraScale = mode === 'rain' ? 0.095 : mode === 'foggy' ? 0.024 : 0.0;
    for (const m of this.audiPaintMats) m.clearcoatNormalScale.set(extraScale, extraScale);
    for (const m of this.camaroPaintMats) m.clearcoatNormalScale.set(extraScale, extraScale);
    if (this.rallyPaintMat) this.rallyPaintMat.clearcoatNormalScale.set(extraScale, extraScale);
    this.carRainUniform.value = mode === 'rain' ? 1.0 : mode === 'foggy' ? 0.35 : 0.0;
    this.tireWetUniform.value = mode === 'rain' ? 0.78 : mode === 'foggy' ? 0.44 : mode === 'snow' ? 0.56 : 0.08;
  }

  public setDynamicEnvMap(cubeTex: THREE.CubeTexture): void {
    this.dynamicCubeTex = cubeTex;
    if (this.bodyPaintMat) {
      this.bodyPaintMat.envMap = cubeTex;
      this.bodyPaintMat.needsUpdate = true;
    }
    if (this.rallyPaintMat) {
      this.rallyPaintMat.envMap = cubeTex;
      this.rallyPaintMat.needsUpdate = true;
    }
    if (this.caliperMat) {
      this.caliperMat.envMap = cubeTex;
      this.caliperMat.needsUpdate = true;
    }
    for (const em of this.extraEnvMats) {
      em.envMap = cubeTex;
      em.needsUpdate = true;
    }
    for (const rm of this.rimMaterials) {
      rm.envMap = cubeTex;
      rm.needsUpdate = true;
    }
  }

  public setCockpitMode(_inCockpit: boolean): void {
    // Exterior-only cameras (cockpit mode removed)
    this.root.visible = true;
    this.headlightRig.visible = true;
  }

  public setLights(lightsOn: boolean, highBeams: boolean): void {
    const intensity = !lightsOn ? 0 : highBeams ? 420 : 260;
    const dist = highBeams ? 175 : 138;
    const ang = highBeams ? Math.PI * 0.22 : Math.PI * 0.17;
    for (let i = 0; i < this.headlights.length; i++) {
      const s = this.headlights[i];
      const side = i === 0 ? -1 : 1;
      s.intensity = intensity;
      s.distance = dist;
      s.angle = ang;
      s.color.setHex(highBeams ? 0xeef5ff : 0xfff1dc);
      s.target.position.set(side * (highBeams ? 0.86 : 0.72), highBeams ? -0.25 : -0.45, highBeams ? -56 : -34);
    }
    for (const b of this.headlightBeams) {
      b.visible = lightsOn;
      const mat = b.material as THREE.ShaderMaterial;
      if (mat.uniforms?.uOpacity) {
        const weatherBoost = this.currentWeather === 'foggy' ? 1.48 : this.currentWeather === 'snow' ? 0.88 : this.currentWeather === 'clear' ? 0.65 : 1.0;
        mat.uniforms.uOpacity.value = (highBeams ? 0.068 : 0.044) * weatherBoost;
      }
      b.scale.set(highBeams ? 1.18 : 1.0, highBeams ? 1.14 : 1.0, highBeams ? 1.28 : 1.0);
    }
    for (const hm of this.headEmitterMats) hm.emissiveIntensity = lightsOn ? (highBeams ? 3.2 : 2.3) : 0.0;
    for (const tm of this.tailEmitterMats) tm.emissiveIntensity = lightsOn ? 0.62 : 0.04;
    this.sideMarkerRearMat.emissiveIntensity = lightsOn ? 0.45 : 0.04;
    this.rearGlow.intensity = lightsOn ? 0.36 : 0.0;
  }

  public sync(
    state: PhysicsState,
    braking: boolean,
    reverse: boolean,
    lightsOn: boolean,
    blinker: BlinkerMode,
    blinkerOn: boolean,
    dt = 0.016
  ): void {
    this.root.position.set(state.x, state.y, state.z);
    this.root.rotation.set(0, state.heading, 0);
    this.headlightRig.position.set(state.x, state.y, state.z);
    this.headlightRig.rotation.set(0, state.heading, 0);

    // Progressive car-local snow accumulation (~14-20s buildup in snow) & visible melt (~9-15s out of snow)!
    if (this.currentWeather === 'snow') {
      const speedBlow = Math.min(0.022, state.speedMs * 0.00055);
      this.snowAccum = Math.min(1.0, this.snowAccum + dt * (0.072 - speedBlow));
    } else if (this.snowAccum > 0) {
      const meltRate = this.currentWeather === 'rain' ? 0.115 + state.speedMs * 0.002 : 0.068;
      this.snowAccum = Math.max(0.0, this.snowAccum - dt * meltRate);
    }
    this.carSnowUniform.value = this.snowAccum;
    this.carSpeedUniform.value = state.speedMs;
    this.carLatGUniform.value = state.latG;
    this.tireWetUniform.value = state.surfaceWetness;
    this.carWaterTimeUniform.value += dt * (0.85 + Math.min(2.8, state.speedMs * 0.09));

    // Clearcoat rain beads stream visibly backward across hood/roof scaled by car velocity + melting snow sheen!
    if (this.currentWeather === 'rain' || this.snowAccum > 0.02) {
      this.beadTime += dt * (0.055 + state.speedKmh * 0.014);
      this.beadNormalTex.offset.set(0, -this.beadTime * 0.11);
      if (this.bodyPaintMat) {
        const sBoost = this.currentWeather === 'rain'
          ? 0.095 + Math.min(0.045, state.speedKmh * 0.0003)
          : 0.035 * Math.min(1, this.snowAccum * 2.0);
        this.bodyPaintMat.clearcoatNormalScale.set(sBoost, sBoost * 1.15);
      }
    }

    // Ultra-subtle damped V8 idle hum only when stationary (eliminates high-frequency aliasing jitter!)
    this.idleVibPhase += dt * 11.0;
    const idleFade = Math.max(0, 1 - state.speedKmh / 14);
    const vibY = Math.sin(this.idleVibPhase) * 0.00035 * idleFade;

    this.bodyGroup.position.y = (state.heaveOffset ?? 0) + vibY;
    this.bodyGroup.rotation.set(state.pitch, 0, state.roll);
    this.bodyGroup.updateMatrixWorld(true);
    this.carInvMatUniform.value.copy(this.bodyGroup.matrixWorld).invert();
    this.headlightBody.position.y = (state.heaveOffset ?? 0) + vibY;
    this.headlightBody.rotation.set(state.pitch, 0, state.roll);

    // Dynamic wheel vertical travel with HARD body-relative fender ceiling clamp (zero clipping at any bump/dive/roll/steer!)
    for (let i = 0; i < this.wheelRigs.length; i++) {
      const rig = this.wheelRigs[i];
      let ws: PhysicsState['wheels'][number] | undefined;
      for (let j = 0; j < state.wheels.length; j++) {
        if (state.wheels[j].id === rig.id) { ws = state.wheels[j]; break; }
      }
      if (!ws) continue;
      const bodyCornerDrop = (state.heaveOffset ?? 0) - rig.baseZ * Math.sin(state.pitch) + rig.baseX * Math.sin(state.roll);
      const safeMaxComp = Math.min(rig.maxComp, bodyCornerDrop + rig.maxComp);
      const safeComp = Math.max(-0.075, Math.min(safeMaxComp, ws.compression));
      this.wheelSlipBuf[i] = ws.slipRatio;
      rig.steerPivot.position.y = rig.baseY + safeComp;
      rig.steerPivot.rotation.y = Math.max(-0.32, Math.min(0.32, ws.steerAngle));
      // Subtle dynamic negative camber under cornering load + slight squat camber under heavy acceleration
      const staticCamber = rig.isFront ? -0.022 : -0.032;
      const dynCamber = rig.isFront ? -state.latG * 0.020 : -state.latG * 0.014 - Math.max(0, state.longG) * 0.010;
      rig.camberPivot.rotation.z = (rig.isLeft ? -1 : 1) * (staticCamber + dynCamber);
      rig.spinPivot.rotation.x = ws.spinAngle;
    }

    // Brake lights: taillights brighten + high-mount 3rd brake strip lights strictly on brake!
    for (const tm of this.tailEmitterMats) {
      tm.emissiveIntensity = braking ? 1.85 : lightsOn ? 0.62 : 0.04;
    }
    for (const bm of this.brakeOnlyMats) {
      bm.emissiveIntensity = braking ? 2.4 : 0.04;
    }
    // Inner rear lamps double as crisp white reverse backup lamps when reversing!
    for (const rm of this.reverseMats) {
      if (reverse) {
        rm.emissive.setHex(0xeef4ff);
        rm.emissiveIntensity = 2.4;
      } else {
        rm.emissive.setHex(0xb80205);
        rm.emissiveIntensity = braking ? 1.85 : lightsOn ? 0.62 : 0.04;
      }
    }
    this.reverseGlow.intensity = reverse ? 8.5 : 0.0;
    this.rearGlow.intensity = braking ? 0.92 : lightsOn ? 0.36 : 0.0;

    // Real Corvette lens blinkers (front amber markers + rear outer tail blinkers!) — zero floating boxes!
    const leftActive = blinkerOn && (blinker === 'left' || blinker === 'hazard');
    const rightActive = blinkerOn && (blinker === 'right' || blinker === 'hazard');

    this.frontMarkerLeftMat.emissive.setHex(0xff9414);
    this.frontMarkerLeftMat.emissiveIntensity = leftActive ? 2.0 : lightsOn ? 0.32 : 0.04;
    this.frontMarkerRightMat.emissive.setHex(0xff9414);
    this.frontMarkerRightMat.emissiveIntensity = rightActive ? 2.0 : lightsOn ? 0.32 : 0.04;

    if (leftActive) {
      this.rearBlinkLeftMat.emissive.setHex(0xff9810);
      this.rearBlinkLeftMat.emissiveIntensity = 2.1;
    } else {
      this.rearBlinkLeftMat.emissive.setHex(0xb80205);
      this.rearBlinkLeftMat.emissiveIntensity = braking ? 1.80 : lightsOn ? 0.60 : 0.04;
    }
    if (rightActive) {
      this.rearBlinkRightMat.emissive.setHex(0xff9810);
      this.rearBlinkRightMat.emissiveIntensity = 2.1;
    } else {
      this.rearBlinkRightMat.emissive.setHex(0xb80205);
      this.rearBlinkRightMat.emissiveIntensity = braking ? 1.80 : lightsOn ? 0.60 : 0.04;
    }

    this.blinkerLightLeft.intensity = leftActive ? 0.72 : 0;
    this.blinkerLightRight.intensity = rightActive ? 0.72 : 0;
    this.blinkerFrontLightLeft.intensity = leftActive ? 0.24 : 0;
    this.blinkerFrontLightRight.intensity = rightActive ? 0.24 : 0;

    // Subtle exhaust pop flash on gear shift!
    if (state.shiftPulse > 0.72) {
      this.exhaustFlash = 1.0;
    }
    this.exhaustFlash = Math.max(0, this.exhaustFlash - dt * 11.5);
    for (const sp of this.exhaustSprites) {
      (sp.material as THREE.SpriteMaterial).opacity = this.exhaustFlash * 0.85;
      const sc = 0.16 + this.exhaustFlash * 0.24;
      sp.scale.set(sc, sc, 1);
    }
    this.exhaustFlashLight.intensity = this.exhaustFlash * 5.2;
  }

  public dispose(): void {
    const disposedGeos = new Set<THREE.BufferGeometry>();
    const disposedMats = new Set<THREE.Material>();
    const disposedTex = new Set<THREE.Texture>([
      this.beadNormalTex, this.microFlakeTex, this.emblemTex, this.rotorTex,
      this.tirePbr.map, this.tirePbr.normalMap, this.tirePbr.roughnessMap,
    ]);

    const sweep = (grp: THREE.Object3D) => {
      grp.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh || obj instanceof THREE.Sprite) {
          if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh) {
            if (obj.geometry && !disposedGeos.has(obj.geometry)) {
              disposedGeos.add(obj.geometry);
              obj.geometry.dispose();
            }
          }
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!m || disposedMats.has(m)) continue;
            disposedMats.add(m);
            const std = m as THREE.MeshStandardMaterial;
            if (std.map) disposedTex.add(std.map);
            if (std.normalMap) disposedTex.add(std.normalMap);
            if (std.roughnessMap) disposedTex.add(std.roughnessMap);
            if (std.metalnessMap) disposedTex.add(std.metalnessMap);
            if (std.emissiveMap) disposedTex.add(std.emissiveMap);
            m.dispose();
          }
        }
      });
    };
    sweep(this.root);
    sweep(this.headlightRig);
    for (const t of disposedTex) t.dispose();
    releaseGrab3dRimCache();
  }
}
