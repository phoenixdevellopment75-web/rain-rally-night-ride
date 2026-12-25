import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { SPRINT_DISTANCE_M, type WeatherMode } from '../types';

export interface LampSweepSample {
  warmLocal: THREE.Vector3;
  warmWeight: number;
  coolLocal: THREE.Vector3;
  coolWeight: number;
}
import {
  createAsphaltPbr,
  createBarkPbr,
  createForestFloorPbr,
  createGalvanizedMetalPbr,
  createGlowingChevronTexture,
  createGrassClumpTexture,
  createLeafClusterTexture,
  createRockPbr,
  createSpruceBoughTexture,
} from './textures';
import {
  getClampedTerrainWidths,
  ROAD_HALF_WIDTH,
  SHOULDER_WIDTH,
  TERRAIN_FAR_W,
  TERRAIN_MID_W,
  getTerrainHeightOffset,
  type LampPostSpec,
  type RoadsideObstacle,
  type TrackGenerator,
} from './track';

export const DEFAULT_ROAD_REFLECTION_SCALE = 0.42;

interface WorldChunk {
  index: number;
  s0: number;
  s1: number;
  group: THREE.Group;
  roadMesh: THREE.Mesh;
  center: THREE.Vector3;
  radius: number;
  lamps: LampPostSpec[];
  obstacles: RoadsideObstacle[];
}

const CHUNK_LEN = 48;
const MAX_SHADER_LAMPS = 6;

export class RainForestEnvironment {
  private scene: THREE.Scene;
  private chunks = new Map<number, WorldChunk>();
  private maxLights = 6;
  private treeDensity = 0.9;
  private reflectionScale = DEFAULT_ROAD_REFLECTION_SCALE;
  private shadowsEnabled = true;
  private weather: WeatherMode = 'rain';

  private reflectionRT: THREE.WebGLRenderTarget;
  private reflectionCamera = new THREE.PerspectiveCamera();
  private textureMatrix = new THREE.Matrix4();

  // Shared shader uniforms for road/terrain area lights, wetness, snow dusting & passing shadows!
  private worldUniforms = {
    uReflectionMap: { value: null as THREE.Texture | null },
    uTextureMatrix: { value: new THREE.Matrix4() },
    uReflectionStrength: { value: 0.28 },
    uRippleTime: { value: 0 },
    uSnowAmount: { value: 0 },
    uLampCount: { value: 0 },
    uLampPos: { value: Array.from({ length: MAX_SHADER_LAMPS }, () => new THREE.Vector3(0, -100, 0)) },
    uLampCol: { value: Array.from({ length: MAX_SHADER_LAMPS }, () => new THREE.Color(0xffab48)) },
    uCarPosW: { value: new THREE.Vector3() },
    uCarFwdW: { value: new THREE.Vector3(0, 0, -1) },
    uHeadlightAmt: { value: 1.0 },
    uShadowSweepPhase: { value: 0 },
  };

  private moonLight!: THREE.DirectionalLight;
  private hemiLight!: THREE.HemisphereLight;
  private lampShadowLight!: THREE.DirectionalLight;
  private shadowMode: 'ao' | 'dynamic' = 'dynamic';
  private renderDistance = 320;
  private maxRainCount = 3800;
  private activeRainCount = 2200;
  private roadMat!: THREE.MeshPhysicalMaterial;
  private shoulderMat!: THREE.MeshStandardMaterial;
  private barkMat!: THREE.MeshStandardMaterial;
  private birchBarkMat!: THREE.MeshStandardMaterial;
  private spruceMat!: THREE.MeshStandardMaterial;
  private spruceCoreMat!: THREE.MeshStandardMaterial;
  private leafMat!: THREE.MeshStandardMaterial;
  private grassMat!: THREE.MeshStandardMaterial;
  private rockMat!: THREE.MeshStandardMaterial;
  private poleMat!: THREE.MeshStandardMaterial;
  private guardrailWoodMat!: THREE.MeshStandardMaterial;
  private guardrailPostMat!: THREE.MeshStandardMaterial;
  private chevronMat!: THREE.MeshStandardMaterial;
  private markerPostMat!: THREE.MeshStandardMaterial;
  private markerReflectorMat!: THREE.MeshBasicMaterial;
  private warmBulbMat!: THREE.MeshBasicMaterial;
  private coolBulbMat!: THREE.MeshBasicMaterial;
  private warmConeMat!: THREE.ShaderMaterial;
  private coolConeMat!: THREE.ShaderMaterial;
  private wireMat!: THREE.LineBasicMaterial;

  // Multi-layered lush procedural geometries
  private spruceTrunkGeo!: THREE.BufferGeometry;
  private spruceFoliageGeo!: THREE.BufferGeometry;
  private spruceCoreGeo!: THREE.BufferGeometry;
  private borealTrunkGeo!: THREE.BufferGeometry;
  private borealFoliageGeo!: THREE.BufferGeometry;
  private alderTrunkGeo!: THREE.BufferGeometry;
  private alderFoliageGeo!: THREE.BufferGeometry;
  private shrubGeo!: THREE.BufferGeometry;
  private grassClumpGeo!: THREE.BufferGeometry;
  private rockGeo!: THREE.BufferGeometry;
  private poleGeo!: THREE.BufferGeometry;
  private poleHeight = 7.8;
  private poleArmTip = new THREE.Vector3(-1.95, 7.62, 0);
  private coneGeo!: THREE.ConeGeometry;
  private lampLensGeo!: THREE.BoxGeometry;
  private postGeo!: THREE.BoxGeometry;
  private signPostGeo!: THREE.BoxGeometry;
  private catsEyeGeo!: THREE.BoxGeometry;
  private wBeamUnitGeo!: THREE.BufferGeometry;
  private reflectorGeo!: THREE.PlaneGeometry;
  private chevronGeo!: THREE.PlaneGeometry;

  // Optimized Poly Haven CC0 roadside props (gracefully falls back to procedural geometry on offline / Low preset!)
  private phRockVariants: Array<{ geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial; yMin: number }> = [];
  private phStumpGeo: THREE.BufferGeometry | null = null;
  private phStumpMat: THREE.MeshStandardMaterial | null = null;
  private phStumpYMin = -0.19;
  private phDeadLogGeo: THREE.BufferGeometry | null = null;
  private phDeadLogMat: THREE.MeshStandardMaterial | null = null;
  private phDeadLogYMin = -0.03;
  private phBarrierGeo: THREE.BufferGeometry | null = null;
  private phBarrierMat: THREE.MeshStandardMaterial | null = null;
  private phBarrierYMin = 0;
  private phSaplingParts: Array<{ geo: THREE.BufferGeometry; mat: THREE.MeshStandardMaterial }> = [];
  private phSaplingYMin = 0;
  private useRichProps = true;
  private reflTick = 0;
  private reflSeeded = false;

  private pooledLights: THREE.PointLight[] = [];
  private activeLamps: LampPostSpec[] = [];

  // Zero-GC tire skid/snow track decal ring buffer
  private readonly maxSkids = 420;
  private skidIM!: THREE.InstancedMesh;
  private skidHead = 0;
  private skidCooldown = 0;
  private readonly tmpSkidDummy = new THREE.Object3D();

  // Zero-GC gravel / off-road soil / puddle spray debris particle pool (260 instances, 1 draw call!)
  private readonly maxDebris = 260;
  private debrisIM!: THREE.InstancedMesh;
  private debrisPos!: Float32Array;
  private debrisVel!: Float32Array;
  private debrisLife!: Float32Array;
  private debrisScale!: Float32Array;
  private debrisHead = 0;
  private debrisEmitAcc = 0;
  private readonly tmpDummy = new THREE.Object3D();
  private readonly tmpColor = new THREE.Color();
  private readonly tmpLookDir = new THREE.Vector3();
  private readonly tmpTarget = new THREE.Vector3();
  private readonly tmpCamFwd = new THREE.Vector3();
  private readonly tmpToChunk = new THREE.Vector3();
  private readonly tmpSphere = new THREE.Sphere();
  private readonly tmpFrustum = new THREE.Frustum();
  private readonly tmpProjScreen = new THREE.Matrix4();
  private readonly hiddenRoadBuf: THREE.Object3D[] = [];
  private readonly sortedLampsBuf: LampPostSpec[] = [];

  // Zero-GC soft translucent tire-spray rooster-tail mist plume pool (1 draw call!)
  private readonly maxSpray = 96;
  private activeSprayMax = 72;
  private sprayIM!: THREE.InstancedMesh;
  private sprayPos!: Float32Array;
  private sprayVel!: Float32Array;
  private sprayLife!: Float32Array;
  private sprayScale!: Float32Array;
  private sprayHead = 0;
  private sprayEmitAcc = 0;

  private rainMesh!: THREE.Mesh;
  private snowMesh!: THREE.Mesh;
  private mistMesh!: THREE.Mesh;
  private rainFallTime = 0;
  private precipUniforms = {
    uTime: { value: 0 },
    uRainFall: { value: 0 },
    uRainAdvect: { value: new THREE.Vector3() },
    uCarPos: { value: new THREE.Vector3() },
    uCarFwd: { value: new THREE.Vector3(0, 0, -1) },
    uCarVel: { value: new THREE.Vector3() },
    uWarmPos: { value: new THREE.Vector3(4, 7.6, -18) },
    uCoolPos: { value: new THREE.Vector3(4, 7.6, -54) },
    uHeadlightAmt: { value: 1.0 },
  };
  private skyMesh!: THREE.Mesh;
  private skyUniforms = {
    uHorizonCol: { value: new THREE.Color(0x132236) },
    uZenithCol: { value: new THREE.Color(0x070f1b) },
    uCloudCol: { value: new THREE.Color(0x1c2c42) },
    uCloudStrength: { value: 0.55 },
    uStarStrength: { value: 0.0 },
    uMoonStrength: { value: 0.0 },
    uTime: { value: 0 },
  };

  private readonly tmpSweepWarmLocal = new THREE.Vector3();
  private readonly tmpSweepCoolLocal = new THREE.Vector3();
  private readonly sweepSampleOut: LampSweepSample = {
    warmLocal: this.tmpSweepWarmLocal,
    warmWeight: 0,
    coolLocal: this.tmpSweepCoolLocal,
    coolWeight: 0,
  };

  constructor(
    scene: THREE.Scene,
    maxLights: number,
    rainCount: number,
    treeDensity: number,
    reflectionScale = DEFAULT_ROAD_REFLECTION_SCALE,
    shadowMapSize = 2048,
    shadowsEnabled = true
  ) {
    this.scene = scene;
    this.maxLights = maxLights;
    this.treeDensity = treeDensity;
    this.reflectionScale = reflectionScale;
    this.shadowsEnabled = shadowsEnabled;

    const rw = Math.max(128, Math.round(window.innerWidth * this.reflectionScale));
    const rh = Math.max(128, Math.round(window.innerHeight * this.reflectionScale));
    this.reflectionRT = new THREE.WebGLRenderTarget(rw, rh, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      type: THREE.HalfFloatType,
    });
    this.worldUniforms.uReflectionMap.value = this.reflectionRT.texture;

    this.initMaterialsAndGeometries();
    this.initLightingAndSky(shadowMapSize);
    this.initRainSystem(Math.max(3800, rainCount));
    this.activeRainCount = Math.min(this.maxRainCount, rainCount);
    this.rainMesh.geometry.setDrawRange(0, this.activeRainCount * 6);
    this.initSnowSystem(Math.round(rainCount * 0.9));
    this.initMistSystem(Math.round(rainCount * 0.28));
    this.initSkidPool();
    this.initDebrisParticlePool();
    this.initTireSprayPool();
    this.setWeather('rain');
  }

  private mergeBufferGeometries(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
    let totalVerts = 0;
    let totalIdx = 0;
    for (const g of list) {
      totalVerts += g.attributes.position.count;
      totalIdx += g.index ? g.index.count : g.attributes.position.count;
    }
    const pos = new Float32Array(totalVerts * 3);
    const norm = new Float32Array(totalVerts * 3);
    const uv = new Float32Array(totalVerts * 2);
    const idx = new Uint32Array(totalIdx);
    let vOff = 0;
    let iOff = 0;
    for (const g of list) {
      const p = g.attributes.position;
      const n = g.attributes.normal;
      const u = g.attributes.uv;
      for (let i = 0; i < p.count; i++) {
        pos[(vOff + i) * 3] = p.getX(i);
        pos[(vOff + i) * 3 + 1] = p.getY(i);
        pos[(vOff + i) * 3 + 2] = p.getZ(i);
        norm[(vOff + i) * 3] = n ? n.getX(i) : 0;
        norm[(vOff + i) * 3 + 1] = n ? n.getY(i) : 1;
        norm[(vOff + i) * 3 + 2] = n ? n.getZ(i) : 0;
        uv[(vOff + i) * 2] = u ? u.getX(i) : 0;
        uv[(vOff + i) * 2 + 1] = u ? u.getY(i) : 0;
      }
      if (g.index) {
        const gi = g.index;
        for (let i = 0; i < gi.count; i++) idx[iOff + i] = gi.getX(i) + vOff;
        iOff += gi.count;
      } else {
        for (let i = 0; i < p.count; i++) idx[iOff + i] = vOff + i;
        iOff += p.count;
      }
      vOff += p.count;
      g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
    merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    merged.setIndex(new THREE.BufferAttribute(idx, 1));
    return merged;
  }

  /**
   * Realistic lush Norway Spruce conifer:
   * - Flared buttress root trunk with subtle organic curve
   * - Dark inner needle volume core cone (prevents bald sky gaps through tree center!)
   * - 9 overlapping drooping whorls of cambered 3D V-ribbed bough fans (catches real 3D moonlight!)
   */
  /**
   * Soften foliage vertex normals strongly upward so bushes & pine needles don't catch plastic specular glare!
   */
  private softenFoliageNormalsUpward(geo: THREE.BufferGeometry, upBias = 0.84): void {
    const nAttr = geo.attributes.normal as THREE.BufferAttribute | undefined;
    if (!nAttr) return;
    for (let i = 0; i < nAttr.count; i++) {
      const nx = nAttr.getX(i) * (1 - upBias);
      const ny = nAttr.getY(i) * (1 - upBias) + upBias;
      const nz = nAttr.getZ(i) * (1 - upBias);
      const inv = 1 / Math.max(0.001, Math.hypot(nx, ny, nz));
      nAttr.setXYZ(i, nx * inv, ny * inv, nz * inv);
    }
    nAttr.needsUpdate = true;
  }

  private buildSpruceGeometries(): void {
    // High-detail fluted, buttress-rooted organic conifer trunk (NO plain cylinder!)
    const trunk = new THREE.CylinderGeometry(0.05, 0.21, 13.4, 12, 7);
    trunk.translate(0, 6.7, 0);
    const tp = trunk.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < tp.count; i++) {
      const x = tp.getX(i);
      const y = tp.getY(i);
      const z = tp.getZ(i);
      const t = y / 13.4;
      const ang = Math.atan2(z, x);
      const rootZone = Math.max(0, 1.0 - y / 1.55);
      // 5 distinct flared buttress roots gripping the soil + gnarled bark rib wobble
      const rootFlute = 1.0 + rootZone * rootZone * (0.48 + 0.34 * Math.max(0, Math.sin(ang * 5.0 + 0.4)));
      const barkRib = 1.0 + Math.sin(ang * 7.0 + y * 1.4) * 0.045;
      const knot = Math.sin(y * 3.1 + ang * 2.0) * 0.015;
      tp.setX(i, x * rootFlute * barkRib + Math.sin(t * 2.6) * 0.14 + knot);
      tp.setZ(i, z * rootFlute * barkRib + Math.cos(t * 2.1) * 0.10 - knot);
    }
    trunk.computeVertexNormals();
    this.spruceTrunkGeo = trunk;

    // Dense tapered inner silhouette core tucked inside outer whorls
    const cores: THREE.BufferGeometry[] = [];
    for (const [cy, cr, ch] of [[2.8, 1.12, 3.8], [5.9, 0.90, 3.8], [8.9, 0.60, 3.5], [11.4, 0.30, 2.7]]) {
      const c = new THREE.ConeGeometry(cr, ch, 7, 1, false);
      c.translate(0, cy, 0);
      cores.push(c);
    }
    this.spruceCoreGeo = this.mergeBufferGeometries(cores);

    const boughs: THREE.BufferGeometry[] = [];
    const tiers = [
      { y: 0.95, r: 2.25, count: 6, droop: 0.58, scale: 0.96 },
      { y: 2.05, r: 2.15, count: 6, droop: 0.60, scale: 0.94 },
      { y: 3.25, r: 1.98, count: 6, droop: 0.62, scale: 0.90 },
      { y: 4.50, r: 1.80, count: 6, droop: 0.64, scale: 0.84 },
      { y: 5.80, r: 1.60, count: 5, droop: 0.66, scale: 0.78 },
      { y: 7.10, r: 1.38, count: 5, droop: 0.68, scale: 0.72 },
      { y: 8.40, r: 1.14, count: 5, droop: 0.71, scale: 0.64 },
      { y: 9.75, r: 0.90, count: 4, droop: 0.74, scale: 0.54 },
      { y: 11.0, r: 0.64, count: 4, droop: 0.76, scale: 0.44 },
      { y: 12.2, r: 0.38, count: 3, droop: 0.80, scale: 0.32 },
    ];
    for (let ti = 0; ti < tiers.length; ti++) {
      const tr = tiers[ti];
      for (let k = 0; k < tr.count; k++) {
        const jitter = Math.sin(ti * 7.3 + k * 4.1) * 0.14;
        const ang = (k / tr.count) * Math.PI * 2 + ti * 0.58 + jitter;
        const card = new THREE.PlaneGeometry(tr.r * 1.48, tr.r * 1.58, 2, 2);
        const p = card.attributes.position as THREE.BufferAttribute;
        for (let vi = 0; vi < p.count; vi++) {
          const vx = p.getX(vi);
          const vy = p.getY(vi);
          const normT = (vy + tr.r * 0.79) / (tr.r * 1.58);
          const normX = Math.abs(vx) / (tr.r * 0.74);
          // Arch downward along length + subtle V dihedral camber across width for true 3D shading!
          p.setZ(vi, -normT * normT * 0.46 * tr.scale - normX * 0.24 * tr.scale);
        }
        card.translate(0, tr.r * 0.60, 0);
        card.rotateX(-Math.PI * 0.5 + tr.droop + (k % 2 === 0 ? 0.05 : -0.04));
        card.rotateY(ang);
        card.translate(Math.sin(ang) * 0.12, tr.y + (k % 3 - 1) * 0.12, Math.cos(ang) * 0.12);
        card.computeVertexNormals();
        boughs.push(card);
      }
    }
    this.spruceFoliageGeo = this.mergeBufferGeometries(boughs);
    this.softenFoliageNormalsUpward(this.spruceFoliageGeo, 0.85);

    // Tall narrow Borealis Scots/Black Pine (distinct bare lower trunk + high irregular crooked crown!)
    const bLimbs: THREE.BufferGeometry[] = [];
    const bStem = new THREE.CylinderGeometry(0.055, 0.22, 14.8, 10, 8);
    bStem.translate(0, 7.4, 0);
    const bsp = bStem.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bsp.count; i++) {
      const x = bsp.getX(i), y = bsp.getY(i), z = bsp.getZ(i);
      const t = y / 14.8;
      const ang = Math.atan2(z, x);
      const rootZ = Math.max(0, 1 - y / 1.4);
      const flare = 1.0 + rootZ * rootZ * (0.45 + 0.30 * Math.max(0, Math.sin(ang * 4.0)));
      bsp.setX(i, x * flare + Math.sin(t * 4.2 + 0.4) * 0.26);
      bsp.setZ(i, z * flare + Math.cos(t * 3.1) * 0.18);
    }
    bStem.computeVertexNormals();
    bLimbs.push(bStem);
    const bCrownCards: THREE.BufferGeometry[] = [];
    const bBranches: Array<[number, number, number, number]> = [
      [5.4, 0.4, 2.2, 0.95], [6.6, 2.1, 2.4, 1.02], [7.8, 4.0, 2.5, 1.08],
      [9.0, 0.9, 2.3, 0.98], [10.1, 3.1, 2.1, 0.92], [11.2, 5.2, 1.9, 0.85],
      [12.3, 1.6, 1.6, 0.78], [13.2, 3.8, 1.25, 0.68], [14.1, 0.2, 0.95, 0.56],
    ];
    for (let bi = 0; bi < bBranches.length; bi++) {
      const [by, ba, brLen, scale] = bBranches[bi];
      const br = new THREE.CylinderGeometry(0.025, 0.068, brLen, 5);
      br.translate(0, brLen * 0.5, 0);
      br.rotateZ(-1.12 - (bi % 2) * 0.14);
      br.rotateY(ba);
      br.translate(0, by, 0);
      bLimbs.push(br);
      // Paired angled cambered pine needle pads out along each woody limb!
      for (const sideAng of [-0.28, 0.28]) {
        const pad = new THREE.PlaneGeometry(brLen * 1.15 * scale, brLen * 1.22 * scale, 2, 2);
        const pp = pad.attributes.position as THREE.BufferAttribute;
        for (let vi = 0; vi < pp.count; vi++) {
          const px = pp.getX(vi), py = pp.getY(vi);
          const rr = (px * px + py * py) / Math.max(0.01, brLen * brLen * 0.65);
          pp.setZ(vi, -rr * 0.34);
        }
        pad.rotateX(-Math.PI * 0.42 + (bi % 2 === 0 ? 0.14 : -0.10));
        pad.rotateY(ba + sideAng);
        const reach = brLen * 0.58;
        pad.translate(Math.cos(ba) * reach, by + 0.38 + (sideAng > 0 ? 0.18 : 0), -Math.sin(ba) * reach);
        pad.computeVertexNormals();
        bCrownCards.push(pad);
      }
    }
    this.borealTrunkGeo = this.mergeBufferGeometries(bLimbs);
    this.borealFoliageGeo = this.mergeBufferGeometries(bCrownCards);
    this.softenFoliageNormalsUpward(this.borealFoliageGeo, 0.86);
  }

  /**
   * Boreal Alder / Silver Birch tree with gnarled multi-forked trunk and domed 3D leaf clusters.
   */
  private buildAlderGeometries(): void {
    const limbs: THREE.BufferGeometry[] = [];
    // Gnarled fluted root-flared hardwood stem
    const stem = new THREE.CylinderGeometry(0.09, 0.23, 8.2, 10, 6);
    stem.translate(0, 4.1, 0);
    const sp = stem.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sp.count; i++) {
      const x = sp.getX(i);
      const y = sp.getY(i);
      const z = sp.getZ(i);
      const ang = Math.atan2(z, x);
      const rootZone = Math.max(0, 1.0 - y / 1.35);
      const flare = 1.0 + rootZone * rootZone * (0.42 + 0.28 * Math.max(0, Math.sin(ang * 4.0 + 1.1)));
      sp.setX(i, x * flare + Math.sin(y * 0.50) * 0.18);
      sp.setZ(i, z * flare + Math.cos(y * 0.38) * 0.12);
    }
    stem.computeVertexNormals();
    limbs.push(stem);
    for (let b = 0; b < 5; b++) {
      const ang = (b / 5) * Math.PI * 2 + 0.35;
      const br = new THREE.CylinderGeometry(0.036, 0.098, 4.1, 5);
      br.translate(0, 2.05, 0);
      br.rotateZ(0.42 + (b % 2) * 0.18);
      br.rotateY(ang);
      br.translate(0, 4.0 + b * 0.38, 0);
      limbs.push(br);
      // Secondary woody sub-branch fork visible inside canopy!
      const tw = new THREE.CylinderGeometry(0.018, 0.042, 2.0, 4);
      tw.translate(0, 1.0, 0);
      tw.rotateZ(0.68);
      tw.rotateY(ang + (b % 2 === 0 ? 0.65 : -0.65));
      tw.translate(Math.sin(ang) * 1.15, 5.75 + (b % 3) * 0.32, Math.cos(ang) * 1.15);
      limbs.push(tw);
    }
    this.alderTrunkGeo = this.mergeBufferGeometries(limbs);

    const clusters: THREE.BufferGeometry[] = [];
    const pts = [
      [0, 8.9, 0, 4.0],
      [-1.9, 7.5, 0.9, 3.4],
      [2.0, 7.2, -0.8, 3.5],
      [0.4, 7.6, 1.9, 3.3],
      [-0.7, 7.7, -1.8, 3.2],
      [-1.3, 6.2, -1.1, 2.8],
      [1.4, 6.3, 1.3, 2.9],
      [0.2, 9.6, -0.6, 2.7],
    ];
    for (let i = 0; i < pts.length; i++) {
      const [px, py, pz, s] = pts[i];
      for (let c = 0; c < 2; c++) {
        const card = new THREE.PlaneGeometry(s, s, 2, 2);
        const cp = card.attributes.position as THREE.BufferAttribute;
        for (let vi = 0; vi < cp.count; vi++) {
          const r2 = (cp.getX(vi) ** 2 + cp.getY(vi) ** 2) / (s * s * 0.5);
          cp.setZ(vi, -r2 * 0.42);
        }
        card.rotateY(i * 0.95 + c * (Math.PI * 0.5));
        card.rotateX(c === 0 ? 0.25 : -0.22);
        card.translate(px, py, pz);
        card.computeVertexNormals();
        clusters.push(card);
      }
    }
    this.alderFoliageGeo = this.mergeBufferGeometries(clusters);
    this.softenFoliageNormalsUpward(this.alderFoliageGeo, 0.86);

    // Dense roadside shrub/underbrush masking eye-level trunk gaps & forest boundary
    const shrubs: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const card = new THREE.PlaneGeometry(2.1, 1.4, 1, 1);
      card.translate(0, 0.55, 0);
      card.rotateY((i / 4) * Math.PI + 0.2);
      card.rotateX(i % 2 === 0 ? 0.22 : -0.18);
      shrubs.push(card);
    }
    this.shrubGeo = this.mergeBufferGeometries(shrubs);
    this.softenFoliageNormalsUpward(this.shrubGeo, 0.90);
  }

  private buildGrassClumpGeo(): void {
    const planes: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) {
      const p = new THREE.PlaneGeometry(0.95, 0.66, 1, 1);
      p.translate(0, 0.30, 0);
      p.rotateY((i / 3) * Math.PI);
      p.rotateX(0.10 * (i % 2 === 0 ? 1 : -1));
      planes.push(p);
    }
    this.grassClumpGeo = this.mergeBufferGeometries(planes);
    this.softenFoliageNormalsUpward(this.grassClumpGeo, 0.92);
  }

  private initSkidPool(): void {
    // Procedural 128x256 feathered multi-grooved tire-tread rubber skid texture (zero boxy black rectangles!)
    const c = document.createElement('canvas');
    c.width = 128;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 128, 256);

    // 4 longitudinal tread ribs separated by 3 rain sipes (outer shoulders fade smoothly to transparent!)
    const ribs: Array<[number, number, number]> = [
      [14, 18, 0.52],
      [38, 21, 0.85],
      [67, 21, 0.85],
      [94, 18, 0.52],
    ];
    for (const [rx, rw, strength] of ribs) {
      for (let y = 0; y < 256; y++) {
        const v = y / 255;
        // Soft longitudinal feathering so overlapping stamps blend into seamless continuous ribbons
        const endFade = Math.sin(v * Math.PI);
        const treadBlock = 0.76 + 0.24 * Math.sin(y * 0.55 + rx * 0.2);
        const grain = 0.82 + 0.18 * Math.sin(y * 1.7 + rx * 0.9);
        const alpha = Math.pow(endFade, 0.75) * strength * treadBlock * grain * 0.48;
        const g = ctx.createLinearGradient(rx, 0, rx + rw, 0);
        g.addColorStop(0, `rgba(8, 10, 12, ${(alpha * 0.22).toFixed(3)})`);
        g.addColorStop(0.5, `rgba(5, 6, 8, ${alpha.toFixed(3)})`);
        g.addColorStop(1, `rgba(8, 10, 12, ${(alpha * 0.22).toFixed(3)})`);
        ctx.fillStyle = g;
        ctx.fillRect(rx, y, rw, 1);
      }
    }
    const skidTex = new THREE.CanvasTexture(c);
    skidTex.colorSpace = THREE.SRGBColorSpace;
    skidTex.anisotropy = 4;

    const geo = new THREE.PlaneGeometry(0.28, 1.24);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: skidTex,
      transparent: true,
      opacity: 0.92,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -2,
    });
    this.skidIM = new THREE.InstancedMesh(geo, mat, this.maxSkids);
    this.skidIM.frustumCulled = false;
    this.tmpSkidDummy.position.set(0, -100, 0);
    this.tmpSkidDummy.scale.setScalar(0);
    this.tmpSkidDummy.updateMatrix();
    for (let i = 0; i < this.maxSkids; i++) this.skidIM.setMatrixAt(i, this.tmpSkidDummy.matrix);
    this.skidIM.instanceMatrix.needsUpdate = true;
    this.scene.add(this.skidIM);
  }

  /**
   * High-efficiency single-draw-call InstancedMesh pool for flying tire debris:
   * - Road tarmac: dark crushed wet-granite gravel grit pebbles
   * - Shoulder / Off-road: warm brown soil/mud clods & flying grit
   * - Puddles: bright slate-white rooster-tail water droplets
   */
  private initDebrisParticlePool(): void {
    // Angular flat crushed-gravel / dirt-chip shard geometry (NO floating round spheres in rain!)
    const geo = new THREE.OctahedronGeometry(0.026, 0);
    const p = geo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
      const asym = 0.72 + Math.abs(Math.sin(vx * 90 + vz * 73)) * 0.68;
      p.setXYZ(i, vx * asym * 1.25, vy * 0.42, vz * asym * 0.92);
    }
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
    });
    this.debrisIM = new THREE.InstancedMesh(geo, mat, this.maxDebris);
    this.debrisIM.frustumCulled = false;
    this.debrisPos = new Float32Array(this.maxDebris * 3);
    this.debrisVel = new Float32Array(this.maxDebris * 3);
    this.debrisLife = new Float32Array(this.maxDebris);
    this.debrisScale = new Float32Array(this.maxDebris);

    this.tmpDummy.position.set(0, -100, 0);
    this.tmpDummy.scale.setScalar(0);
    this.tmpDummy.updateMatrix();
    for (let i = 0; i < this.maxDebris; i++) {
      this.debrisIM.setMatrixAt(i, this.tmpDummy.matrix);
      this.tmpColor.setHex(0x4b4e54);
      this.debrisIM.setColorAt(i, this.tmpColor);
    }
    this.debrisIM.instanceMatrix.needsUpdate = true;
    if (this.debrisIM.instanceColor) this.debrisIM.instanceColor.needsUpdate = true;
    this.scene.add(this.debrisIM);
  }

  private createSprayTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 96; c.height = 96;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 96, 96);
    // Irregular multi-lobe turbulent mist puff tapering cleanly to 0 before edges (zero square quad borders!)
    const lobes = [
      [48, 48, 30, 0.34],
      [36, 44, 20, 0.24],
      [60, 42, 18, 0.22],
      [44, 60, 19, 0.20],
      [57, 56, 17, 0.18],
    ];
    for (const [lx, ly, r, a] of lobes) {
      const g = ctx.createRadialGradient(lx, ly, 1, lx, ly, r);
      g.addColorStop(0, `rgba(176,188,204,${a})`);
      g.addColorStop(0.55, `rgba(138,152,172,${a * 0.45})`);
      g.addColorStop(1, 'rgba(98,112,130,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(lx, ly, r, 0, Math.PI * 2);
      ctx.fill();
    }
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  /**
   * Lightweight 1-draw-call wispy mist plume pool emitted directly from active wheel contact patches!
   */
  private initTireSprayPool(): void {
    const geo = new THREE.PlaneGeometry(0.92, 0.72);
    const mat = new THREE.MeshBasicMaterial({
      map: this.createSprayTexture(),
      color: 0x8e9cac,
      transparent: true,
      opacity: 0.20,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.sprayIM = new THREE.InstancedMesh(geo, mat, this.maxSpray);
    this.sprayIM.frustumCulled = false;
    this.sprayPos = new Float32Array(this.maxSpray * 3);
    this.sprayVel = new Float32Array(this.maxSpray * 3);
    this.sprayLife = new Float32Array(this.maxSpray);
    this.sprayScale = new Float32Array(this.maxSpray);
    this.tmpDummy.position.set(0, -100, 0);
    this.tmpDummy.scale.setScalar(0);
    this.tmpDummy.updateMatrix();
    for (let i = 0; i < this.maxSpray; i++) this.sprayIM.setMatrixAt(i, this.tmpDummy.matrix);
    this.sprayIM.instanceMatrix.needsUpdate = true;
    this.scene.add(this.sprayIM);
  }

  public setHeadlightLevel(lightsOn: boolean, highBeams: boolean): void {
    const amt = !lightsOn ? 0.0 : highBeams ? 1.55 : 1.0;
    this.worldUniforms.uHeadlightAmt.value = amt;
    this.precipUniforms.uHeadlightAmt.value = amt;
  }

  /**
   * Load `poles.glb`, bake `Single_arm` world matrix, CENTER vertical shaft base exactly at (0,0,0),
   * scale to 7.8m, and measure exact luminaire fixture arm tip!
   */
  public async loadAssets(): Promise<void> {
    const loader = new GLTFLoader();
    try {
      const poleGltf = await loader.loadAsync('./models/poles.glb');
      poleGltf.scene.updateMatrixWorld(true);
      const single = poleGltf.scene.getObjectByName('Single_arm') as THREE.Mesh | undefined;
      const srcMesh = single ?? (poleGltf.scene.children[0] as THREE.Mesh | undefined);
      if (srcMesh && srcMesh.geometry) {
        const srcPos = srcMesh.geometry.attributes.position as THREE.BufferAttribute;
        const g = new THREE.BufferGeometry();
        // Dequantize KHR_mesh_quantization Int16 normalized POSITION into plain Float32Array
        // BEFORE applyMatrix4/translate/scale (otherwise Three.js clamps verts into [-1, +1]!).
        const fPos = new Float32Array(srcPos.count * 3);
        for (let i = 0; i < srcPos.count; i++) {
          fPos[i * 3] = srcPos.getX(i);
          fPos[i * 3 + 1] = srcPos.getY(i);
          fPos[i * 3 + 2] = srcPos.getZ(i);
        }
        g.setAttribute('position', new THREE.BufferAttribute(fPos, 3));
        const srcIdx = srcMesh.geometry.getIndex();
        if (srcIdx) {
          const idxArr = srcIdx.count > 65535 ? new Uint32Array(srcIdx.count) : new Uint16Array(srcIdx.count);
          for (let i = 0; i < srcIdx.count; i++) idxArr[i] = srcIdx.getX(i);
          g.setIndex(new THREE.BufferAttribute(idxArr, 1));
        }
        g.applyMatrix4(srcMesh.matrixWorld);
        g.computeBoundingBox();
        const bb = g.boundingBox!;
        const minY = bb.min.y;
        const pos = g.attributes.position as THREE.BufferAttribute;

        // Compute true shaft base center from vertices near bottom 0.5m
        let bxSum = 0, bzSum = 0, bCnt = 0;
        for (let i = 0; i < pos.count; i++) {
          const vy = pos.getY(i);
          if (vy < minY + 0.5) {
            bxSum += pos.getX(i);
            bzSum += pos.getZ(i);
            bCnt++;
          }
        }
        const cx = bCnt > 0 ? bxSum / bCnt : 0;
        const cz = bCnt > 0 ? bzSum / bCnt : 0;

        const targetH = 6.8;
        const sc = targetH / Math.max(0.1, bb.max.y - minY);
        g.translate(-cx, -minY, -cz);
        g.scale(sc, sc, sc);
        g.computeVertexNormals();

        // Measure exact arm luminaire tip (farthest upper vertex in -X / +X)
        const nPos = g.attributes.position as THREE.BufferAttribute;
        let tipX = 0, tipYSum = 0, tipCnt = 0;
        let maxAbsX = 0;
        for (let i = 0; i < nPos.count; i++) {
          const vy = nPos.getY(i);
          if (vy > targetH * 0.85) {
            const vx = nPos.getX(i);
            if (Math.abs(vx) > maxAbsX) {
              maxAbsX = Math.abs(vx);
              tipX = vx;
            }
          }
        }
        for (let i = 0; i < nPos.count; i++) {
          const vy = nPos.getY(i);
          const vx = nPos.getX(i);
          if (vy > targetH * 0.85 && Math.abs(vx - tipX) < 0.35) {
            tipYSum += vy;
            tipCnt++;
          }
        }
        const tipY = tipCnt > 0 ? tipYSum / tipCnt : targetH - 0.15;
        // Inset slightly inward from outer lip of cobrahead housing so LED lens sits flush inside head!
        this.poleArmTip.set(tipX * 0.86, tipY - 0.08, 0);
        this.poleGeo = g;
        this.poleHeight = targetH;
      }
    } catch (e) {
      console.warn('[+4°] Could not load poles.glb:', e);
    }

    // Optional optimized Poly Haven CC0 environmental props (instanced roadside; procedural fallback if unavailable)
    const tunePropMat = (src: THREE.Material): THREE.MeshStandardMaterial => {
      const m = (src as THREE.MeshStandardMaterial).clone();
      m.roughness = Math.max(0.84, m.roughness ?? 0.90);
      m.metalness = 0.0;
      m.envMapIntensity = 0.10;
      this.attachSnowShader(m, 0.36, 'vec3(0.42, 0.50, 0.62)', 0.0, false);
      return m;
    };
    try {
      const rockGltf = await loader.loadAsync('./models/rock_moss_set_01.glb');
      const want = new Set(['rock_moss_set_01_rock03', 'rock_moss_set_01_rock06']);
      rockGltf.scene.updateMatrixWorld(true);
      rockGltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry && (want.has(obj.name) || want.has(obj.parent?.name ?? ''))) {
          const g = obj.geometry.clone();
          g.applyMatrix4(obj.matrixWorld);
          g.computeBoundingBox();
          const yMin = g.boundingBox ? g.boundingBox.min.y : -0.4;
          const m = tunePropMat(Array.isArray(obj.material) ? obj.material[0] : obj.material);
          this.phRockVariants.push({ geo: g, mat: m, yMin });
        }
      });
    } catch (e) {
      console.warn('[+4°] Poly Haven rock_moss_set_01 unavailable, using procedural boulders:', e);
    }
    try {
      const stumpGltf = await loader.loadAsync('./models/tree_stump_01.glb');
      stumpGltf.scene.updateMatrixWorld(true);
      stumpGltf.scene.traverse((obj) => {
        if (!this.phStumpGeo && obj instanceof THREE.Mesh && obj.geometry) {
          const g = obj.geometry.clone();
          g.applyMatrix4(obj.matrixWorld);
          g.computeBoundingBox();
          this.phStumpYMin = g.boundingBox ? g.boundingBox.min.y : -0.19;
          this.phStumpGeo = g;
          this.phStumpMat = tunePropMat(Array.isArray(obj.material) ? obj.material[0] : obj.material);
        }
      });
    } catch (e) {
      console.warn('[+4°] Poly Haven tree_stump_01 unavailable:', e);
    }
    try {
      const logGltf = await loader.loadAsync('./models/dead_tree_trunk.glb');
      logGltf.scene.updateMatrixWorld(true);
      logGltf.scene.traverse((obj) => {
        if (!this.phDeadLogGeo && obj instanceof THREE.Mesh && obj.geometry) {
          const g = obj.geometry.clone();
          g.applyMatrix4(obj.matrixWorld);
          g.computeBoundingBox();
          this.phDeadLogYMin = g.boundingBox ? g.boundingBox.min.y : -0.03;
          this.phDeadLogGeo = g;
          this.phDeadLogMat = tunePropMat(Array.isArray(obj.material) ? obj.material[0] : obj.material);
        }
      });
    } catch (e) {
      console.warn('[+4°] Poly Haven dead_tree_trunk unavailable:', e);
    }
    try {
      const barGltf = await loader.loadAsync('./models/concrete_road_barrier_02.glb');
      barGltf.scene.updateMatrixWorld(true);
      barGltf.scene.traverse((obj) => {
        if (!this.phBarrierGeo && obj instanceof THREE.Mesh && obj.geometry) {
          const g = obj.geometry.clone();
          g.applyMatrix4(obj.matrixWorld);
          g.computeBoundingBox();
          this.phBarrierYMin = g.boundingBox ? g.boundingBox.min.y : 0;
          this.phBarrierGeo = g;
          const m = tunePropMat(Array.isArray(obj.material) ? obj.material[0] : obj.material);
          m.roughness = 0.88;
          this.phBarrierMat = m;
        }
      });
    } catch (e) {
      console.warn('[+4°] Poly Haven concrete_road_barrier_02 unavailable:', e);
    }
    try {
      const sapGltf = await loader.loadAsync('./models/fir_sapling.glb');
      sapGltf.scene.updateMatrixWorld(true);
      let yMin = 99;
      sapGltf.scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh && obj.geometry) {
          const g = obj.geometry.clone();
          g.applyMatrix4(obj.matrixWorld);
          g.computeBoundingBox();
          if (g.boundingBox) yMin = Math.min(yMin, g.boundingBox.min.y);
          const orig = Array.isArray(obj.material) ? obj.material[0] : obj.material;
          const m = (orig as THREE.MeshStandardMaterial).clone();
          m.roughness = 0.94;
          m.metalness = 0.0;
          m.envMapIntensity = 0.04;
          const isTwig = (m.name || '').includes('twig');
          if (isTwig) m.side = THREE.DoubleSide;
          this.attachSnowShader(m, 0.48, 'vec3(0.32, 0.40, 0.52)', 0.0, isTwig);
          this.phSaplingParts.push({ geo: g, mat: m });
        }
      });
      if (Number.isFinite(yMin)) this.phSaplingYMin = yMin;
    } catch (e) {
      console.warn('[+4°] Poly Haven fir_sapling unavailable:', e);
    }
  }

  /**
   * Soft wide atmospheric streetlamp down-wash curtain (ZERO circular sphere dots!).
   */
  private createSoftFogConeMaterial(hex: number, opacity: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        { uColor: { value: new THREE.Color(hex) }, uOpacity: { value: opacity } },
      ]),
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      fog: true,
      vertexShader: /* glsl */ `
        #include <fog_pars_vertex>
        varying vec2 vUv; varying vec3 vNormalW; varying vec3 vViewPos;
        void main() {
          vUv = uv;
          vNormalW = normalize(normalMatrix * normal);
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          vViewPos = -mvPosition.xyz;
          gl_Position = projectionMatrix * mvPosition;
          #include <fog_vertex>
        }
      `,
      fragmentShader: /* glsl */ `
        #include <fog_pars_fragment>
        uniform vec3 uColor; uniform float uOpacity;
        varying vec2 vUv; varying vec3 vNormalW; varying vec3 vViewPos;
        void main() {
          float rim = pow(abs(dot(normalize(vNormalW), normalize(vViewPos))), 2.1);
          float vert = smoothstep(0.0, 0.72, vUv.y) * smoothstep(1.0, 0.82, vUv.y);
          float a = rim * vert * uOpacity;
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
  }

  private createChevronTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 128; c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#181c22'; ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = '#ffaa33'; ctx.lineWidth = 22; ctx.lineCap = 'square';
    ctx.beginPath(); ctx.moveTo(34, 18); ctx.lineTo(94, 64); ctx.lineTo(34, 110); ctx.stroke();
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private attachSnowShader(
    mat: THREE.MeshStandardMaterial,
    upBias: number,
    snowColorHex = 'vec3(0.42, 0.50, 0.62)',
    baseFrost = 0.0,
    enableLeafSss = false
  ): void {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSnowAmount = this.worldUniforms.uSnowAmount;
      if (enableLeafSss) {
        shader.uniforms.uLampCount = this.worldUniforms.uLampCount;
        shader.uniforms.uLampPos = this.worldUniforms.uLampPos;
        shader.uniforms.uLampCol = this.worldUniforms.uLampCol;
        shader.uniforms.uCarPosW = this.worldUniforms.uCarPosW;
        shader.uniforms.uCarFwdW = this.worldUniforms.uCarFwdW;
        shader.uniforms.uHeadlightAmt = this.worldUniforms.uHeadlightAmt;
      }
      shader.vertexShader =
        `varying vec3 vSnowNormalW;\nvarying float vSnowHeight;\n` +
        (enableLeafSss
          ? `uniform int uLampCount;\nuniform vec3 uLampPos[6];\nuniform vec3 uLampCol[6];\nuniform vec3 uCarPosW;\nuniform vec3 uCarFwdW;\nuniform float uHeadlightAmt;\nvarying vec3 vFoliageSss;\n`
          : '') +
        shader.vertexShader.replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>\nvec4 fw4 = modelMatrix * vec4(transformed, 1.0);\n#ifdef USE_INSTANCING\nfw4 = modelMatrix * instanceMatrix * vec4(transformed, 1.0);\nvSnowNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);\n#else\nvSnowNormalW = normalize(mat3(modelMatrix) * objectNormal);\n#endif\nvSnowHeight = position.y;\n` +
            (enableLeafSss
              ? `vec3 _fvd = normalize(cameraPosition - fw4.xyz);\nvec3 _sss = vec3(0.0);\nif (uLampCount > 0) {\n  vec3 _tl = uLampPos[0] - fw4.xyz;\n  float _d2 = dot(_tl, _tl) + 32.0;\n  float _bk = pow(clamp(dot(_fvd, -normalize(_tl)), 0.0, 1.0), 2.5);\n  _sss += uLampCol[0] * _bk * (28.0 / _d2) * 0.14;\n}\nif (uHeadlightAmt > 0.05) {\n  vec3 _tc = (uCarPosW + uCarFwdW * 1.6 + vec3(0.0, 0.7, 0.0)) - fw4.xyz;\n  float _cd = length(_tc);\n  if (_cd < 42.0) {\n    vec3 _cdir = _tc / max(0.1, _cd);\n    float _cone = smoothstep(0.55, 0.95, dot(-_cdir, uCarFwdW));\n    float _bh = pow(clamp(dot(_fvd, -_cdir), 0.0, 1.0), 2.2);\n    _sss += vec3(0.75, 0.88, 0.72) * _bh * _cone * (1.0 - _cd / 42.0) * 0.11 * uHeadlightAmt;\n  }\n}\nvFoliageSss = _sss * (1.0 - smoothstep(32.0, 92.0, length(cameraPosition - fw4.xyz)));\n`
              : '')
        );
      let frag =
        `uniform float uSnowAmount;\nvarying vec3 vSnowNormalW;\nvarying float vSnowHeight;\n` +
        (enableLeafSss ? `varying vec3 vFoliageSss;\n` : '') +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
           // Snow settles strictly on UP-FACING boughs (never abs() — prevents flat glowing lamp bounce on undersides!)
           float upFace = max(0.0, vSnowNormalW.y);
           float shadeH = 0.65 + 0.35 * smoothstep(0.0, 10.0, vSnowHeight);
           float snowCover = max(${baseFrost.toFixed(2)} * shadeH, smoothstep(${upBias.toFixed(2)}, 0.92, upFace)) * uSnowAmount;
           float underDark = mix(1.0, 0.62 + 0.38 * smoothstep(-0.3, 0.35, vSnowNormalW.y), uSnowAmount);
           diffuseColor.rgb = mix(diffuseColor.rgb * underDark, ${snowColorHex} * shadeH, clamp(snowCover * 0.72, 0.0, 0.78));`
        );
      if (enableLeafSss) {
        // Ultra-cheap vertex-interpolated foliage-only backlit translucency (zero fragment loop!)
        frag = frag.replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>\ntotalEmissiveRadiance += vFoliageSss * diffuseColor.rgb * (1.0 - uSnowAmount * 0.55);`
        );
      }
      shader.fragmentShader = frag;
    };
  }

  private initMaterialsAndGeometries(): void {
    this.buildSpruceGeometries();
    this.buildAlderGeometries();
    this.buildGrassClumpGeo();
    // Sculpted organic displaced mossy boulder geometry (replaces flat 12-face dodecahedron!)
    const boulder = new THREE.IcosahedronGeometry(0.56, 2);
    const bp = boulder.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < bp.count; i++) {
      const x = bp.getX(i), y = bp.getY(i), z = bp.getZ(i);
      const n1 = Math.sin(x * 3.9 + y * 2.7) * Math.cos(z * 3.3 + 0.6);
      const n2 = Math.sin(x * 8.1 - z * 6.4) * 0.5;
      const disp = 0.84 + n1 * 0.16 + n2 * 0.09;
      const flatBase = y < -0.22 ? 0.58 : 0.92;
      bp.setXYZ(i, x * disp * 1.15, y * disp * flatBase, z * disp);
    }
    boulder.computeVertexNormals();
    this.rockGeo = boulder;
    const rockPbr = createRockPbr();
    this.rockMat = new THREE.MeshStandardMaterial({
      map: rockPbr.map,
      roughnessMap: rockPbr.roughnessMap,
      normalMap: rockPbr.normalMap,
      normalScale: new THREE.Vector2(1.45, 1.45),
      color: 0xffffff, // varied per-instance!
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.08,
    });
    this.attachSnowShader(this.rockMat, 0.35);

    const asphalt = createAsphaltPbr();
    this.roadMat = new THREE.MeshPhysicalMaterial({
      map: asphalt.map,
      roughnessMap: asphalt.roughnessMap,
      normalMap: asphalt.normalMap,
      normalScale: new THREE.Vector2(1.24, 1.24),
      roughness: 1.0,
      metalness: 0.0,
      clearcoat: 0.0,
      envMapIntensity: 0.12,
    });

    // Inject matte gravel asphalt + DISTINCT SHARP-EDGED MIRROR PUDDLES (zero blurry plane wobble!)
    // + even ray-traced-style streetlamp pools + snow dusting + dynamic passing shadow sweep!
    this.roadMat.onBeforeCompile = (shader) => {
      shader.uniforms.uReflectionMap = this.worldUniforms.uReflectionMap;
      shader.uniforms.uTextureMatrix = this.worldUniforms.uTextureMatrix;
      shader.uniforms.uReflectionStrength = this.worldUniforms.uReflectionStrength;
      shader.uniforms.uRippleTime = this.worldUniforms.uRippleTime;
      shader.uniforms.uSnowAmount = this.worldUniforms.uSnowAmount;
      shader.uniforms.uLampCount = this.worldUniforms.uLampCount;
      shader.uniforms.uLampPos = this.worldUniforms.uLampPos;
      shader.uniforms.uLampCol = this.worldUniforms.uLampCol;
      shader.uniforms.uCarPosW = this.worldUniforms.uCarPosW;
      shader.uniforms.uCarFwdW = this.worldUniforms.uCarFwdW;
      shader.uniforms.uHeadlightAmt = this.worldUniforms.uHeadlightAmt;
      shader.uniforms.uShadowSweepPhase = this.worldUniforms.uShadowSweepPhase;

      shader.vertexShader = /* glsl */ `
        attribute float aPuddle;
        uniform mat4 uTextureMatrix;
        varying vec3 vWorldPosP;
        varying vec3 vNormalWP;
        varying vec4 vReflCoord;
        varying float vPuddleAttr;
      ` + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        /* glsl */ `
        #include <worldpos_vertex>
        vec4 wp4 = modelMatrix * vec4(transformed, 1.0);
        vWorldPosP = wp4.xyz;
        vNormalWP = normalize(mat3(modelMatrix) * objectNormal);
        vReflCoord = uTextureMatrix * wp4;
        vPuddleAttr = aPuddle;
        `
      );
      shader.fragmentShader = /* glsl */ `
        uniform sampler2D uReflectionMap;
        uniform float uReflectionStrength;
        uniform float uRippleTime;
        uniform float uSnowAmount;
        uniform int uLampCount;
        uniform vec3 uLampPos[6];
        uniform vec3 uLampCol[6];
        uniform vec3 uCarPosW;
        uniform vec3 uCarFwdW;
        uniform float uHeadlightAmt;
        uniform float uShadowSweepPhase;
        varying vec3 vWorldPosP;
        varying vec3 vNormalWP;
        varying vec4 vReflCoord;
        varying float vPuddleAttr;
        float hash21(vec2 p) { p = fract(p * vec2(234.34, 435.345)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
        float vNoise(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        float puddleFbm(vec2 p) { return vNoise(p) * 0.56 + vNoise(p * 2.15 + 11.3) * 0.30 + vNoise(p * 4.4 - 5.7) * 0.14; }
        // Organic scattered shallow rainwater puddles with selective edges (keeps damp macadam rough & readable!)
        float computePuddleMask(vec2 wp, float laneU, float attr, float wetActive) {
          if (wetActive < 0.05) return 0.0;
          float roadStay = smoothstep(0.11, 0.25, min(laneU, 1.0 - laneU));
          float macro = puddleFbm(wp * vec2(0.28, 0.17));
          float detail = vNoise(wp * 0.82 + 4.1) * 0.16;
          float field = macro + detail + attr * 0.09;
          return smoothstep(0.60, 0.79, field) * roadStay * wetActive;
        }
        // Subtle crisp raindrop ripple rings strictly inside puddles
        float puddleRipple(vec2 wp, float t) {
          vec2 uv = wp * 1.15;
          vec2 id = floor(uv);
          vec2 gv = fract(uv) - 0.5;
          float n = hash21(id);
          if (n < 0.68) return 0.0;
          float ph = fract(t * 0.92 + n * 7.3);
          vec2 c = (vec2(n, fract(n * 17.3)) - 0.5) * 0.45;
          float ring = smoothstep(0.036, 0.0, abs(length(gv - c) - ph * 0.36)) * (1.0 - ph);
          return ring;
        }
      ` + shader.fragmentShader;

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <color_fragment>',
        /* glsl */ `
        #include <color_fragment>
        float wetActC = clamp(uReflectionStrength * 2.5, 0.0, 1.0);
        float pMaskC = computePuddleMask(vWorldPosP.xz, vMapUv.x, vPuddleAttr, wetActC);
        // Dark wet meniscus ring + subtly darker submerged asphalt inside shallow puddle basins
        float pRaw = puddleFbm(vWorldPosP.xz * vec2(0.28, 0.17)) + vNoise(vWorldPosP.xz * 0.82 + 4.1) * 0.16 + vPuddleAttr * 0.11;
        float pDampRim = smoothstep(0.56, 0.68, pRaw) * wetActC * smoothstep(0.09, 0.23, min(vMapUv.x, 1.0 - vMapUv.x));
        diffuseColor.rgb *= mix(1.0, 0.78, pDampRim);
        diffuseColor.rgb *= mix(1.0, 0.66, pMaskC);

        // Snow dusting accumulated along gravel edges & patches across tarmac
        if (uSnowAmount > 0.01) {
          float sEdge = smoothstep(0.24, 0.0, min(vMapUv.x, 1.0 - vMapUv.x));
          float sPatch = puddleFbm(vWorldPosP.xz * 0.22);
          float snowMix = clamp((sEdge * 0.82 + smoothstep(0.56, 0.86, sPatch) * 0.38) * uSnowAmount, 0.0, 0.72);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.50, 0.62), snowMix);
        }
        `
      );

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <roughnessmap_fragment>',
        /* glsl */ `
        #include <roughnessmap_fragment>
        float wetActR = clamp(uReflectionStrength * 2.5, 0.0, 1.0);
        float pMaskRough = computePuddleMask(vWorldPosP.xz, vMapUv.x, vPuddleAttr, wetActR);
        // Keep tarmac diffuse outside puddles (0.54-0.96); shallow puddles drop smoothly to 0.048 (not flat chrome!)
        roughnessFactor = mix(roughnessFactor, 0.048, pMaskRough);
        `
      );

      // Flatten gravel bump/normal inside puddles so reflections are razor-flat mirror water!
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `
        #include <normal_fragment_maps>
        float wetActN = clamp(uReflectionStrength * 2.5, 0.0, 1.0);
        float pMaskN = computePuddleMask(vWorldPosP.xz, vMapUv.x, vPuddleAttr, wetActN);
        if (pMaskN > 0.01) {
          vec3 flatN = normalize((viewMatrix * vec4(vNormalWP, 0.0)).xyz);
          normal = normalize(mix(normal, flatN, pMaskN * 0.96));
        }
        `
      );

      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `
        #include <emissivemap_fragment>
        float wetActE = clamp(uReflectionStrength * 2.5, 0.0, 1.0);
        float pMaskE = computePuddleMask(vWorldPosP.xz, vMapUv.x, vPuddleAttr, wetActE);
        float rip = wetActE > 0.4 ? puddleRipple(vWorldPosP.xz, uRippleTime) : 0.0;
        vec3 nW = normalize(vNormalWP);
        vec3 viewDirW = normalize(cameraPosition - vWorldPosP);
        float fresnel = mix(0.18, 1.0, pow(1.0 - max(dot(nW, viewDirW), 0.0), 3.0));

        // 1. Even soft streetlamp pools illuminating the gritty gravel tarmac (no spherical white glare!)
        vec3 areaLight = vec3(0.0);
        vec3 puddleSpec = vec3(0.0);
        for (int i = 0; i < 6; i++) {
          if (i >= uLampCount) break;
          vec3 toL = uLampPos[i] - vWorldPosP;
          float dist2 = dot(toL, toL) + 175.0;
          float ndl = max(dot(nW, normalize(toL)), 0.0);
          float atten = (90.0 / dist2) * (0.45 + 0.55 * ndl);
          float horizSpread = exp(-dot(toL.xz, toL.xz) / 560.0);
          areaLight += uLampCol[i] * (atten * 0.068 + horizSpread * 0.014) * (diffuseColor.rgb * 1.35 + vec3(0.016));

          // Restrained damp tire-track shimmer (only faint anisotropic stretch, never washes out road grain!)
          vec3 hVec = normalize(normalize(toL) + viewDirW);
          float ndh = max(dot(nW, hVec), 0.0);
          float rutFocus = 1.0 - smoothstep(0.08, 0.44, abs(vMapUv.x - 0.5));
          puddleSpec += uLampCol[i] * pow(ndh, 64.0) * (135.0 / (dot(toL, toL) + 120.0)) * wetActE * (0.16 + 0.48 * rutFocus) * 0.11;
          // Clearer selective light reflection strictly inside shallow standing puddles
          if (pMaskE > 0.02) {
            puddleSpec += uLampCol[i] * pow(ndh, 230.0) * (220.0 / (dot(toL, toL) + 70.0)) * pMaskE * 0.92;
          }
        }

        // Subtle analytic dual-headlight glint inside shallow puddles (works even on Low preset with planar RT off!)
        if (pMaskE > 0.02 && uHeadlightAmt > 0.05) {
          vec3 relH = vWorldPosP - uCarPosW;
          float hFwd = dot(relH.xz, uCarFwdW.xz);
          float hSide = abs(dot(relH.xz, vec2(-uCarFwdW.z, uCarFwdW.x)));
          float beamMask = smoothstep(3.0, 8.5, hFwd) * (1.0 - smoothstep(16.0, 56.0, hFwd)) * (1.0 - smoothstep(1.0, 4.4, hSide));
          puddleSpec += vec3(0.95, 0.91, 0.82) * beamMask * pMaskE * (0.40 + 0.60 * fresnel) * 0.085 * uHeadlightAmt;
        }

        // 2. Subtle dynamic night passing shadow sweep moving forward across asphalt from overhead poles
        vec3 relCar = vWorldPosP - uCarPosW;
        float aheadDist = dot(relCar.xz, uCarFwdW.xz);
        float sideDist = length(relCar.xz - uCarFwdW.xz * aheadDist);
        float sweepMask = smoothstep(-2.0, 1.0, aheadDist) * (1.0 - smoothstep(14.0, 58.0, aheadDist)) * (1.0 - smoothstep(2.8, 8.6, sideDist));
        float shadowWave = 0.5 + 0.5 * sin(aheadDist * 0.25 - uShadowSweepPhase * 0.165);
        float shadowDip = mix(1.0, 0.68 + 0.32 * shadowWave, sweepMask * 0.65);

        // 3. Crisp physically-grounded wet-asphalt & puddle reflection (trees, sky, edges, lamps!)
        vec3 reflCol = vec3(0.0);
        if (pMaskE > 0.02) {
          vec2 reflUv = vReflCoord.xy / max(0.001, vReflCoord.w);
          reflUv += vec2(rip * 0.0032 + (normal.x * 0.007), rip * 0.0020 + (normal.y * 0.0045));
          if (reflUv.x >= 0.0 && reflUv.x <= 1.0 && reflUv.y >= 0.0 && reflUv.y <= 1.0) {
            vec3 r0 = texture2D(uReflectionMap, reflUv).rgb;
            vec3 r1 = texture2D(uReflectionMap, clamp(reflUv + vec2(0.0, 0.0045), 0.0, 1.0)).rgb;
            vec3 r2 = texture2D(uReflectionMap, clamp(reflUv - vec2(0.0, 0.0045), 0.0, 1.0)).rgb;
            vec3 rRaw = (r0 * 0.62 + (r1 + r2) * 0.19);
            reflCol = min(rRaw * vec3(0.96, 1.0, 1.06), vec3(1.42));
          }
          reflCol += vec3(0.24, 0.30, 0.38) * rip * 0.20;
        }
        // Subtle wet aggregate micro-sparkle catching headlights along damp tarmac!
        float wetGrain = vNoise(vWorldPosP.xz * 18.0);
        float glint = smoothstep(0.84, 0.99, wetGrain) * wetActE * (1.0 - pMaskE) * 0.09 * uHeadlightAmt;
        vec3 relG = vWorldPosP - uCarPosW;
        float gFwd = dot(relG.xz, uCarFwdW.xz);
        float gSide = abs(dot(relG.xz, vec2(-uCarFwdW.z, uCarFwdW.x)));
        float gCone = smoothstep(2.0, 7.0, gFwd) * (1.0 - smoothstep(14.0, 44.0, gFwd)) * (1.0 - smoothstep(1.2, 4.8, gSide));
        float reflWeight = pMaskE * fresnel * min(0.84, uReflectionStrength * 1.65);
        float distFade = 1.0 - smoothstep(65.0, 200.0, length(vViewPosition));
        totalEmissiveRadiance += (areaLight * shadowDip + puddleSpec + reflCol * reflWeight + vec3(0.88, 0.92, 0.98) * glint * gCone) * distFade;
        `
      );
    };

    const floorPbr = createForestFloorPbr();
    this.shoulderMat = new THREE.MeshStandardMaterial({
      map: floorPbr.map,
      roughnessMap: floorPbr.roughnessMap,
      normalMap: floorPbr.normalMap,
      normalScale: new THREE.Vector2(1.05, 1.05),
      roughness: 0.97,
      metalness: 0.0,
      envMapIntensity: 0.08,
    });
    // Shared soft even streetlamp pool + snow dusting on shoulder terrain (ZERO hard curb cutoff!)
    this.shoulderMat.onBeforeCompile = (shader) => {
      shader.uniforms.uSnowAmount = this.worldUniforms.uSnowAmount;
      shader.uniforms.uLampCount = this.worldUniforms.uLampCount;
      shader.uniforms.uLampPos = this.worldUniforms.uLampPos;
      shader.uniforms.uLampCol = this.worldUniforms.uLampCol;
      shader.vertexShader = `varying vec3 vSnowNormalW;\nvarying vec3 vWorldPosS;\n` + shader.vertexShader.replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>\nvec4 wps4 = modelMatrix * vec4(transformed, 1.0);\nvWorldPosS = wps4.xyz;\nvSnowNormalW = normalize(mat3(modelMatrix) * objectNormal);`
      );
      shader.fragmentShader = `uniform float uSnowAmount;\nuniform int uLampCount;\nuniform vec3 uLampPos[6];\nuniform vec3 uLampCol[6];\nvarying vec3 vSnowNormalW;\nvarying vec3 vWorldPosS;\n` + shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>\nfloat snowCover = smoothstep(0.28, 0.90, vSnowNormalW.y) * uSnowAmount;\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.50, 0.62), snowCover * 0.86);`
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>\nvec3 shPool = vec3(0.0);\nvec3 shN = normalize(vSnowNormalW);\nfor (int i = 0; i < 6; i++) { if (i >= uLampCount) break; vec3 toL = uLampPos[i] - vWorldPosS; float dist2 = dot(toL, toL) + 165.0; float ndl = max(dot(shN, normalize(toL)), 0.0); float horiz = exp(-dot(toL.xz, toL.xz) / 480.0); shPool += uLampCol[i] * ((85.0 / dist2) * (0.4 + 0.6 * ndl) * 0.072 + horiz * 0.016); }\ntotalEmissiveRadiance += shPool * (diffuseColor.rgb * 1.40 + vec3(0.018)) * (1.0 - smoothstep(42.0, 155.0, length(vViewPosition)));`
        );
    };

    const barkPbr = createBarkPbr();
    this.barkMat = new THREE.MeshStandardMaterial({
      map: barkPbr.map,
      roughnessMap: barkPbr.roughnessMap,
      normalMap: barkPbr.normalMap,
      normalScale: new THREE.Vector2(1.85, 1.85),
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.08,
    });
    this.birchBarkMat = new THREE.MeshStandardMaterial({
      map: barkPbr.map,
      roughnessMap: barkPbr.roughnessMap,
      normalMap: barkPbr.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      color: 0x9ea5ad,
      roughness: 0.92,
      metalness: 0.0,
      envMapIntensity: 0.09,
    });

    this.spruceMat = new THREE.MeshStandardMaterial({
      map: createSpruceBoughTexture(),
      color: 0xffffff, // Tinted per-instance via setColorAt!
      roughness: 0.96,
      metalness: 0.0,
      alphaTest: 0.45,
      envMapIntensity: 0.07,
      side: THREE.DoubleSide,
    });
    this.attachSnowShader(this.spruceMat, 0.56, 'vec3(0.28, 0.35, 0.46)', 0.0, true);

    // Remove bare low-poly inner cones that can poke through foliage in dark/compressed frames;
    // lush overlapping bough whorls already form a full organic silhouette!
    this.spruceCoreMat = new THREE.MeshStandardMaterial({
      color: 0x0b140d,
      roughness: 0.98,
      metalness: 0.0,
      envMapIntensity: 0.02,
      visible: false,
    });
    this.attachSnowShader(this.spruceCoreMat, 0.62, 'vec3(0.20, 0.26, 0.35)', 0.0, false);

    this.leafMat = new THREE.MeshStandardMaterial({
      map: createLeafClusterTexture(),
      color: 0xffffff, // Tinted per-instance!
      roughness: 0.96,
      metalness: 0.0,
      alphaTest: 0.46,
      envMapIntensity: 0.07,
      side: THREE.DoubleSide,
    });
    this.attachSnowShader(this.leafMat, 0.52, 'vec3(0.28, 0.35, 0.46)', 0.02, true);

    this.grassMat = new THREE.MeshStandardMaterial({
      map: createGrassClumpTexture(),
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      alphaTest: 0.48,
      envMapIntensity: 0.08,
      side: THREE.DoubleSide,
    });
    this.attachSnowShader(this.grassMat, -0.1, 'vec3(0.32, 0.39, 0.50)', 0.28);

    this.poleGeo = new THREE.CylinderGeometry(0.08, 0.13, 6.8, 8);
    this.poleGeo.translate(0, 3.4, 0);
    // Galvanized weathered steel pole material — DoubleSide ensures zero inverted-face culling in poles.glb!
    const galvPbr = createGalvanizedMetalPbr();
    galvPbr.map.repeat.set(2, 1);
    galvPbr.roughnessMap.repeat.set(2, 1);
    galvPbr.normalMap.repeat.set(2, 1);
    this.poleMat = new THREE.MeshStandardMaterial({
      map: galvPbr.map,
      roughnessMap: galvPbr.roughnessMap,
      normalMap: galvPbr.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      color: 0x768290,
      roughness: 0.48,
      metalness: 0.72,
      envMapIntensity: 0.62,
      side: THREE.DoubleSide,
    });
    // Corrugated galvanized steel W-beam highway railing + I-beam posts!
    this.guardrailWoodMat = new THREE.MeshStandardMaterial({
      map: galvPbr.map,
      roughnessMap: galvPbr.roughnessMap,
      normalMap: galvPbr.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65),
      color: 0x8d97a4,
      roughness: 0.44,
      metalness: 0.76,
      envMapIntensity: 0.62,
    });
    this.guardrailPostMat = new THREE.MeshStandardMaterial({
      map: galvPbr.map,
      normalMap: galvPbr.normalMap,
      color: 0x4b535d,
      roughness: 0.62,
      metalness: 0.68,
      envMapIntensity: 0.35,
    });
    // Glowing retroreflective highway railing chevron signs & cat's-eye reflectors!
    const glowChevTex = createGlowingChevronTexture();
    this.chevronMat = new THREE.MeshStandardMaterial({
      map: glowChevTex,
      emissiveMap: glowChevTex,
      emissive: new THREE.Color(0xffb436),
      emissiveIntensity: 1.85,
      roughness: 0.32,
      metalness: 0.14,
    });
    this.markerPostMat = new THREE.MeshStandardMaterial({ color: 0x24282e, roughness: 0.72, metalness: 0.25 });
    this.markerReflectorMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffb434).multiplyScalar(2.6) });
    this.wireMat = new THREE.LineBasicMaterial({ color: 0x2c3644, transparent: true, opacity: 0.65 });

    // Glowing HDR luminaire diffusers crossing bloom threshold cleanly (AC RainFX highway glow!)
    this.warmBulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffb44c).multiplyScalar(3.8), fog: false });
    this.coolBulbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xdceeff).multiplyScalar(3.4), fog: false });
    this.warmConeMat = this.createSoftFogConeMaterial(0xffab42, 0.072);
    this.coolConeMat = this.createSoftFogConeMaterial(0xc8def4, 0.058);

    // Sleek visible misty volumetric beam cone descending onto the wet highway
    this.coneGeo = new THREE.ConeGeometry(4.8, 7.2, 20, 1, true);
    this.coneGeo.translate(0, -3.6, 0);
    this.lampLensGeo = new THREE.BoxGeometry(0.56, 0.06, 0.28);
    this.postGeo = new THREE.BoxGeometry(0.08, 0.92, 0.08);
    this.postGeo.translate(0, 0.46, 0);
    this.signPostGeo = new THREE.BoxGeometry(0.06, 1.38, 0.06);
    this.catsEyeGeo = new THREE.BoxGeometry(0.04, 0.075, 0.24);
    const wb = new THREE.Shape();
    wb.moveTo(0.0, -0.15); wb.lineTo(0.055, -0.11); wb.lineTo(0.015, -0.04);
    wb.lineTo(0.06, 0.0); wb.lineTo(0.015, 0.04); wb.lineTo(0.055, 0.11); wb.lineTo(0.0, 0.15);
    wb.lineTo(-0.025, 0.15); wb.lineTo(0.025, 0.105); wb.lineTo(-0.015, 0.04);
    wb.lineTo(0.03, 0.0); wb.lineTo(-0.015, -0.04); wb.lineTo(0.025, -0.105); wb.lineTo(-0.025, -0.15);
    wb.closePath();
    this.wBeamUnitGeo = new THREE.ExtrudeGeometry(wb, { depth: 1.0, bevelEnabled: false });
    this.wBeamUnitGeo.translate(0, 0, -0.5);
    this.reflectorGeo = new THREE.PlaneGeometry(0.06, 0.16);
    this.chevronGeo = new THREE.PlaneGeometry(0.68, 0.68);
  }

  private initLightingAndSky(shadowMapSize: number): void {
    // Subtle cool-slate blue-hour forest ambient (deepened so cast shadows read crisply across asphalt & soil!)
    this.hemiLight = new THREE.HemisphereLight(0x46668d, 0x0b1016, 0.34);
    this.scene.add(this.hemiLight);

    // Car-tracking directional moonlight casting crisp non-boxy shadows for CAR + TREES + POLES + GUARDRAILS!
    this.moonLight = new THREE.DirectionalLight(0xc2dcf8, 1.56);
    this.moonLight.position.set(-14, 18, -10);
    this.moonLight.castShadow = this.shadowsEnabled;
    this.moonLight.shadow.mapSize.set(Math.min(2048, Math.max(1024, shadowMapSize)), Math.min(2048, Math.max(1024, shadowMapSize)));
    this.moonLight.shadow.camera.near = 2;
    this.moonLight.shadow.camera.far = 76;
    this.moonLight.shadow.camera.left = -24;
    this.moonLight.shadow.camera.right = 24;
    this.moonLight.shadow.camera.top = 24;
    this.moonLight.shadow.camera.bottom = -24;
    this.moonLight.shadow.bias = -0.00022;
    this.moonLight.shadow.normalBias = 0.018;
    this.moonLight.shadow.radius = 1.6;
    this.scene.add(this.moonLight, this.moonLight.target);

    // Tight-frustum dynamic streetlight shadow caster (sweeps crisply across wet road & trees!)
    this.lampShadowLight = new THREE.DirectionalLight(0xffb454, 2.85);
    this.lampShadowLight.castShadow = this.shadowsEnabled && this.shadowMode === 'dynamic';
    this.lampShadowLight.shadow.mapSize.set(Math.min(1024, shadowMapSize), Math.min(1024, shadowMapSize));
    this.lampShadowLight.shadow.camera.near = 1;
    this.lampShadowLight.shadow.camera.far = 42;
    this.lampShadowLight.shadow.camera.left = -14;
    this.lampShadowLight.shadow.camera.right = 14;
    this.lampShadowLight.shadow.camera.top = 14;
    this.lampShadowLight.shadow.camera.bottom = -14;
    this.lampShadowLight.shadow.bias = -0.00024;
    this.lampShadowLight.shadow.normalBias = 0.018;
    this.lampShadowLight.shadow.radius = 1.65;
    this.scene.add(this.lampShadowLight, this.lampShadowLight.target);

    const skyGeo = new THREE.SphereGeometry(360, 32, 18);
    const skyMat = new THREE.ShaderMaterial({
      uniforms: this.skyUniforms,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      vertexShader: /* glsl */ `varying vec3 vDir; void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uHorizonCol;
        uniform vec3 uZenithCol;
        uniform vec3 uCloudCol;
        uniform float uCloudStrength;
        uniform float uStarStrength;
        uniform float uMoonStrength;
        uniform float uTime;
        varying vec3 vDir;
        float hash31(vec3 p) {
          p = fract(p * 0.3183099 + 0.1);
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float hash21(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float noise2(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x),
            mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x),
            f.y
          );
        }
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 col = mix(uHorizonCol, uZenithCol, pow(h, 0.50));
          // Subtle horizon atmospheric scatter glow band matching fog seamlessly from all camera angles
          float hBand = exp(-abs(vDir.y) * 9.5);
          col += uHorizonCol * hBand * 0.30;

          // Crisp circular anti-aliased starfield strictly in clear weather
          if (uStarStrength > 0.01 && h > 0.06) {
            vec3 p = vDir * 145.0;
            vec3 cell = floor(p);
            vec3 f = fract(p) - 0.5;
            float n = hash31(cell);
            if (n > 0.992) {
              vec3 off = vec3(hash31(cell + 13.7), hash31(cell + 29.3), hash31(cell + 47.1)) - 0.5;
              float d = length(f - off * 0.42);
              float star = smoothstep(0.11, 0.015, d);
              float tw = 0.72 + 0.28 * sin(uTime * (1.8 + n * 4.2) + n * 99.0);
              col += vec3(0.80, 0.88, 1.0) * smoothstep(0.06, 0.24, h) * star * tw * uStarStrength * 0.92;
            }
          }

          // Moon disc & soft halo strictly in clear weather
          if (uMoonStrength > 0.01) {
            vec3 moonDir = normalize(vec3(-0.55, 0.68, -0.45));
            float md = max(dot(vDir, moonDir), 0.0);
            float disc = smoothstep(0.9986, 0.9993, md) * 0.95;
            float halo = (pow(md, 140.0) * 0.38 + pow(md, 9.0) * 0.075);
            col += vec3(0.76, 0.86, 1.0) * (disc + halo) * uMoonStrength;
          }

          // Cheap layered drifting cloud deck (distinct overcast/rain/snow/clear sky silhouettes!)
          if (uCloudStrength > 0.01 && h > 0.02) {
            vec2 cuv = vDir.xz / (h + 0.22);
            float c1 = noise2(cuv * 1.1 + vec2(uTime * 0.010, uTime * 0.004));
            float c2 = noise2(cuv * 2.4 - vec2(uTime * 0.006, -uTime * 0.009));
            float clouds = smoothstep(0.32, 0.84, c1 * 0.64 + c2 * 0.36);
            float cFade = smoothstep(0.02, 0.22, h) * (1.0 - smoothstep(0.80, 1.0, h) * 0.25);
            col = mix(col, uCloudCol, clouds * cFade * uCloudStrength);
          }

          // Distant conifer mountain ridge silhouette ringing horizon (zero abrupt edge or flat void!)
          float az = atan(vDir.x, vDir.z);
          float ridge = 0.048 + 0.032 * sin(az * 5.0 + 0.6) + 0.018 * sin(az * 13.0 - 0.8) + 0.008 * sin(az * 31.0);
          float ridgeMask = 1.0 - smoothstep(ridge - 0.008, ridge + 0.016, vDir.y);
          vec3 ridgeCol = uHorizonCol * 0.56;
          col = mix(col, ridgeCol, ridgeMask * 0.85);

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.skyMesh = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(this.skyMesh);

    // Physical inverse-square falloff (decay = 2) pooled 6 streetlights alternating #ff9e2c & #d8ebff
    for (let i = 0; i < 6; i++) {
      const l = new THREE.PointLight(0xff9e2c, 0, 44, 2.0);
      this.scene.add(l);
      this.pooledLights.push(l);
    }
  }

  private initRainSystem(count: number): void {
    const positions = new Float32Array(count * 4 * 3);
    const uvs = new Float32Array(count * 4 * 2);
    const seeds = new Float32Array(count * 4 * 4);
    const indices = new Uint32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const sx = (Math.random() - 0.5) * 44;
      const sy = Math.random() * 19;
      const sz = (Math.random() - 0.5) * 52;
      const spd = 0.78 + Math.random() * 0.48;
      for (let v = 0; v < 4; v++) {
        const vi = i * 4 + v;
        uvs[vi * 2] = v === 1 || v === 2 ? 1 : 0;
        uvs[vi * 2 + 1] = v >= 2 ? 1 : 0;
        seeds[vi * 4] = sx; seeds[vi * 4 + 1] = sy; seeds[vi * 4 + 2] = sz; seeds[vi * 4 + 3] = spd;
      }
      const bi = i * 4;
      indices.set([bi, bi + 1, bi + 2, bi, bi + 2, bi + 3], i * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: this.precipUniforms,
      transparent: true, depthWrite: false, blending: THREE.NormalBlending, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec4 aSeed;
        uniform float uTime, uRainFall, uHeadlightAmt;
        uniform vec3 uRainAdvect, uCarPos, uCarFwd, uCarVel, uWarmPos, uCoolPos;
        varying vec2 vUv;
        varying float vDistFade, vHeadScatter, vWarmScatter, vCoolScatter, vSpeedStretch, vLayerNear;
        void main() {
          vUv = uv;
          float layer = fract(aSeed.w * 7.31);
          vLayerNear = smoothstep(0.45, 0.92, layer);
          float fallSpd = aSeed.w * mix(0.78, 1.25, vLayerNear);
          float fallDist = uRainFall * fallSpd;
          vec3 box = mix(vec3(54.0, 22.0, 68.0), vec3(28.0, 14.0, 36.0), vLayerNear);
          // Dynamic crosswind shear gusting slightly across road
          float windX = sin(uTime * 0.45) * 2.4 + 1.8;
          vec3 local = aSeed.xyz - vec3(uRainAdvect.x + fallDist * (0.10 + windX * 0.03), fallDist, uRainAdvect.z);
          vec3 wrapped = mod(local + box * 0.5, box) - box * 0.5;
          vec3 worldBase = uCarPos + uCarFwd * mix(22.0, 9.0, vLayerNear) + vec3(wrapped.x, wrapped.y + 6.5, wrapped.z);

          vec3 rainWorldVel = vec3(-windX, -17.5 * fallSpd, -0.6);
          vec3 relVel = rainWorldVel - uCarVel;
          float relSpd = length(relVel);
          vec3 fallDir = relVel / max(0.001, relSpd);
          vec3 toCam = normalize(cameraPosition - worldBase);
          vec3 sideAxis = cross(fallDir, toCam);
          float sLen = length(sideAxis);
          sideAxis = sLen > 0.001 ? sideAxis / sLen : vec3(1.0, 0.0, 0.0);

          float streakLen = mix(0.68, 0.44, vLayerNear) + min(2.4, relSpd * mix(0.052, 0.036, vLayerNear));
          float streakW = mix(0.024, 0.017, vLayerNear);
          vSpeedStretch = clamp(length(uCarVel) / 35.0, 0.0, 1.0);
          vec3 wp = worldBase + sideAxis * ((uv.x - 0.5) * streakW) + fallDir * ((uv.y - 0.5) * streakLen);

          float camDist = length(wp - cameraPosition);
          vDistFade = smoothstep(1.6, 4.0, camDist) * (1.0 - smoothstep(26.0, 56.0, camDist));
          vec3 fromCar = wp - (uCarPos + vec3(0.0, 0.68, 0.0));
          float fcLen = max(0.001, length(fromCar));
          float inBeam = smoothstep(0.66, 0.94, dot(fromCar / fcLen, uCarFwd)) * (1.0 - smoothstep(7.0, 48.0, fcLen)) * smoothstep(3.2, -0.5, wp.y - (uCarPos.y + 3.5));
          vHeadScatter = inBeam * uHeadlightAmt;
          vWarmScatter = 1.0 - smoothstep(1.2, 16.0, length(wp - uWarmPos));
          vCoolScatter = 1.0 - smoothstep(1.2, 16.0, length(wp - uCoolPos));
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        varying float vDistFade, vHeadScatter, vWarmScatter, vCoolScatter, vSpeedStretch, vLayerNear;
        void main() {
          float shape = (1.0 - smoothstep(0.08, 0.5, abs(vUv.x - 0.5))) * smoothstep(0.0, 0.25, vUv.y) * smoothstep(1.0, 0.75, vUv.y);
          float lit = vHeadScatter * 1.10 + (vWarmScatter + vCoolScatter) * 0.65;
          vec3 baseCol = vec3(0.32, 0.42, 0.56);
          vec3 glintCol = vec3(0.98, 0.95, 0.88) * vHeadScatter * 0.82
                        + vec3(1.00, 0.72, 0.36) * vWarmScatter * 0.52
                        + vec3(0.80, 0.90, 1.00) * vCoolScatter * 0.44;
          vec3 col = baseCol + glintCol;
          float a = shape * vDistFade * mix(0.055, 0.095, vLayerNear) * (1.0 + lit * 3.8);
          gl_FragColor = vec4(col, clamp(a, 0.0, 0.44));
        }
      `,
    });
    this.rainMesh = new THREE.Mesh(geo, mat);
    this.rainMesh.frustumCulled = false;
    this.scene.add(this.rainMesh);
  }

  private initSnowSystem(count: number): void {
    const positions = new Float32Array(count * 4 * 3);
    const uvs = new Float32Array(count * 4 * 2);
    const seeds = new Float32Array(count * 4 * 4);
    const indices = new Uint32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const sx = (Math.random() - 0.5) * 44;
      const sy = Math.random() * 18;
      const sz = (Math.random() - 0.5) * 52;
      const spd = 0.6 + Math.random() * 0.8;
      for (let v = 0; v < 4; v++) {
        const vi = i * 4 + v;
        uvs[vi * 2] = v === 1 || v === 2 ? 1 : 0;
        uvs[vi * 2 + 1] = v >= 2 ? 1 : 0;
        seeds[vi * 4] = sx; seeds[vi * 4 + 1] = sy; seeds[vi * 4 + 2] = sz; seeds[vi * 4 + 3] = spd;
      }
      const bi = i * 4;
      indices.set([bi, bi + 1, bi + 2, bi, bi + 2, bi + 3], i * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: this.precipUniforms,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec4 aSeed; uniform float uTime, uHeadlightAmt; uniform vec3 uCarPos, uCarFwd, uCarVel, uWarmPos, uCoolPos;
        varying vec2 vUv; varying float vDistFade, vHeadScatter, vWarmScatter, vCoolScatter, vSpin, vFlakeKind;
        void main() {
          vUv = uv;
          vFlakeKind = fract(aSeed.w * 19.7);
          float t = uTime * (1.45 * aSeed.w);
          float flutterX = sin(t * 1.1 + aSeed.z * 0.7) * 1.8 + cos(t * 0.45 + aSeed.y) * 0.9;
          float flutterZ = cos(t * 0.9 + aSeed.x * 0.6) * 1.5;
          float windDrift = t * 1.35;
          float sx = mod(aSeed.x + flutterX - windDrift + 24.0, 48.0) - 24.0;
          float sy = mod(aSeed.y - t * 1.05, 19.0) - 0.8;
          float sz = mod(aSeed.z + flutterZ + uCarVel.z * 0.12 + 28.0, 56.0) - 28.0;
          vec3 worldBase = uCarPos + uCarFwd * 15.0 + vec3(sx, sy, sz);
          vec3 toCam = normalize(cameraPosition - worldBase);
          vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
          vec3 up = normalize(cross(toCam, right));
          float szF = 0.055 + vFlakeKind * 0.095;
          vSpin = t * (0.8 + vFlakeKind * 1.8) + aSeed.x * 5.0;
          vec2 cUv = uv - 0.5;
          vec2 rUv = vec2(cUv.x * cos(vSpin) - cUv.y * sin(vSpin), cUv.x * sin(vSpin) + cUv.y * cos(vSpin));
          vec3 wp = worldBase + right * (rUv.x * szF * 2.0) + up * (rUv.y * szF * 2.0);
          float camDist = length(wp - cameraPosition);
          vDistFade = smoothstep(1.6, 4.2, camDist) * (1.0 - smoothstep(24.0, 52.0, camDist));
          vec3 fromCar = wp - (uCarPos + vec3(0.0, 0.7, 0.0));
          float fcLen = max(0.01, length(fromCar));
          vHeadScatter = smoothstep(0.55, 0.94, dot(fromCar / fcLen, uCarFwd)) * (1.0 - smoothstep(6.0, 44.0, fcLen)) * uHeadlightAmt;
          vWarmScatter = 1.0 - smoothstep(2.0, 17.0, length(wp - uWarmPos));
          vCoolScatter = 1.0 - smoothstep(2.0, 17.0, length(wp - uCoolPos));
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vUv; varying float vDistFade, vHeadScatter, vWarmScatter, vCoolScatter, vSpin, vFlakeKind;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float r = length(p);
          if (r > 1.0) discard;
          // Distinct 6-point crystalline star flake for larger close flakes, soft fluffy core for distant flakes!
          float ang = atan(p.y, p.x);
          float star = 0.72 + 0.28 * pow(abs(cos(ang * 3.0)), 4.0);
          float mask = vFlakeKind > 0.45
            ? smoothstep(star, 0.14, r) * (0.65 + 0.35 * smoothstep(0.35, 0.0, r))
            : smoothstep(1.0, 0.20, r);
          vec3 col = vec3(0.82, 0.89, 0.98) * (0.38 + vHeadScatter * 0.72 + vCoolScatter * 0.42)
                   + vec3(1.00, 0.76, 0.44) * vWarmScatter * 0.55;
          float a = mask * vDistFade * (0.32 + vHeadScatter * 0.52 + (vWarmScatter + vCoolScatter) * 0.26);
          if (a < 0.015) discard;
          gl_FragColor = vec4(col, clamp(a, 0.0, 0.78));
        }
      `,
    });
    this.snowMesh = new THREE.Mesh(geo, mat);
    this.snowMesh.frustumCulled = false;
    this.scene.add(this.snowMesh);
  }

  private initMistSystem(count: number): void {
    const positions = new Float32Array(count * 4 * 3);
    const uvs = new Float32Array(count * 4 * 2);
    const seeds = new Float32Array(count * 4 * 4);
    const indices = new Uint32Array(count * 6);
    for (let i = 0; i < count; i++) {
      const sx = (Math.random() - 0.5) * 40;
      const sy = Math.random() * 6.5;
      const sz = (Math.random() - 0.5) * 48;
      const spd = 0.5 + Math.random() * 0.7;
      for (let v = 0; v < 4; v++) {
        const vi = i * 4 + v;
        uvs[vi * 2] = v === 1 || v === 2 ? 1 : 0;
        uvs[vi * 2 + 1] = v >= 2 ? 1 : 0;
        seeds[vi * 4] = sx; seeds[vi * 4 + 1] = sy; seeds[vi * 4 + 2] = sz; seeds[vi * 4 + 3] = spd;
      }
      const bi = i * 4;
      indices.set([bi, bi + 1, bi + 2, bi, bi + 2, bi + 3], i * 6);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));

    const mat = new THREE.ShaderMaterial({
      uniforms: { ...this.precipUniforms, uMistOpacity: { value: 0.028 } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec4 aSeed; uniform float uTime; uniform vec3 uCarPos, uCarFwd;
        varying vec2 vUv; varying float vFade;
        void main() {
          vUv = uv;
          float sx = mod(aSeed.x + uTime * aSeed.w * 0.45 + 20.0, 40.0) - 20.0;
          vec3 worldBase = uCarPos + uCarFwd * 16.0 + vec3(sx, aSeed.y * 0.65, aSeed.z);
          vec3 toCam = normalize(cameraPosition - worldBase);
          vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), toCam));
          vec3 up = normalize(cross(toCam, right));
          float sz = 4.8 + fract(aSeed.w * 7.1) * 3.8;
          vec3 wp = worldBase + right * ((uv.x - 0.5) * sz * 2.1) + up * ((uv.y - 0.5) * sz * 0.62);
          float camDist = length(wp - cameraPosition);
          vFade = smoothstep(4.0, 11.0, camDist) * (1.0 - smoothstep(28.0, 52.0, camDist));
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uMistOpacity;
        varying vec2 vUv; varying float vFade;
        void main() {
          float d = length((vUv - 0.5) * vec2(2.0, 2.0));
          float a = smoothstep(1.0, 0.08, d) * vFade * uMistOpacity;
          if (a < 0.002) discard;
          // Deep slate-blue midnight mist (never bright white daytime milk!)
          gl_FragColor = vec4(0.18, 0.24, 0.34, a);
        }
      `,
    });
    this.mistMesh = new THREE.Mesh(geo, mat);
    this.mistMesh.frustumCulled = false;
    this.scene.add(this.mistMesh);
  }

  public setWeather(mode: WeatherMode): void {
    this.weather = mode;
    this.rainMesh.visible = mode === 'rain';
    this.snowMesh.visible = mode === 'snow';
    this.mistMesh.visible = mode === 'foggy' || mode === 'rain' || mode === 'snow';
    const mistMat = this.mistMesh.material as THREE.ShaderMaterial;
    if (mistMat.uniforms?.uMistOpacity) {
      mistMat.uniforms.uMistOpacity.value = mode === 'foggy' ? 0.030 : mode === 'snow' ? 0.012 : mode === 'rain' ? 0.0055 : 0.0;
    }

    if (mode === 'rain') {
      this.worldUniforms.uReflectionStrength.value = 0.54;
      this.worldUniforms.uSnowAmount.value = 0.0;
      this.warmConeMat.uniforms.uOpacity.value = 0.078;
      this.coolConeMat.uniforms.uOpacity.value = 0.062;
      this.skyUniforms.uHorizonCol.value.setHex(0x132236);
      this.skyUniforms.uZenithCol.value.setHex(0x070f1b);
      this.skyUniforms.uCloudCol.value.setHex(0x1f3048);
      this.skyUniforms.uCloudStrength.value = 0.62;
      this.skyUniforms.uStarStrength.value = 0.0;
      this.skyUniforms.uMoonStrength.value = 0.0;
      this.hemiLight.color.setHex(0x486a92);
      this.hemiLight.groundColor.setHex(0x101822);
      this.hemiLight.intensity = 0.38;
      this.moonLight.color.setHex(0xb5d0f2);
      this.moonLight.intensity = 1.38;
    } else if (mode === 'foggy') {
      this.worldUniforms.uReflectionStrength.value = 0.16;
      this.worldUniforms.uSnowAmount.value = 0.0;
      this.warmConeMat.uniforms.uOpacity.value = 0.125;
      this.coolConeMat.uniforms.uOpacity.value = 0.100;
      this.skyUniforms.uHorizonCol.value.setHex(0x283546);
      this.skyUniforms.uZenithCol.value.setHex(0x16202c);
      this.skyUniforms.uCloudCol.value.setHex(0x3a4a5e);
      this.skyUniforms.uCloudStrength.value = 0.85;
      this.skyUniforms.uStarStrength.value = 0.0;
      this.skyUniforms.uMoonStrength.value = 0.0;
      this.hemiLight.color.setHex(0x56708c);
      this.hemiLight.groundColor.setHex(0x141a1e);
      this.hemiLight.intensity = 0.44;
      this.moonLight.color.setHex(0xaec2d8);
      this.moonLight.intensity = 0.78;
    } else if (mode === 'snow') {
      this.worldUniforms.uReflectionStrength.value = 0.0;
      this.worldUniforms.uSnowAmount.value = 0.84;
      this.warmConeMat.uniforms.uOpacity.value = 0.082;
      this.coolConeMat.uniforms.uOpacity.value = 0.068;
      this.skyUniforms.uHorizonCol.value.setHex(0x223247);
      this.skyUniforms.uZenithCol.value.setHex(0x101a2a);
      this.skyUniforms.uCloudCol.value.setHex(0x324660);
      this.skyUniforms.uCloudStrength.value = 0.76;
      this.skyUniforms.uStarStrength.value = 0.0;
      this.skyUniforms.uMoonStrength.value = 0.0;
      this.hemiLight.color.setHex(0x587396);
      this.hemiLight.groundColor.setHex(0x161d28);
      this.hemiLight.intensity = 0.38;
      this.moonLight.color.setHex(0xb8d0ec);
      this.moonLight.intensity = 1.02;
    } else {
      // clear blue-hour starry rally night — moon & crisp stars visible strictly here!
      this.worldUniforms.uReflectionStrength.value = 0.0;
      this.worldUniforms.uSnowAmount.value = 0.0;
      this.warmConeMat.uniforms.uOpacity.value = 0.042;
      this.coolConeMat.uniforms.uOpacity.value = 0.036;
      this.skyUniforms.uHorizonCol.value.setHex(0x16243a);
      this.skyUniforms.uZenithCol.value.setHex(0x050a14);
      this.skyUniforms.uCloudCol.value.setHex(0x142236);
      this.skyUniforms.uCloudStrength.value = 0.22;
      this.skyUniforms.uStarStrength.value = 1.0;
      this.skyUniforms.uMoonStrength.value = 0.94;
      this.hemiLight.color.setHex(0x46668f);
      this.hemiLight.groundColor.setHex(0x0c1112);
      this.hemiLight.intensity = 0.32;
      this.moonLight.color.setHex(0xbcd4f0);
      this.moonLight.intensity = 1.28;
    }
  }

  public setQuality(
    maxLights: number,
    treeDensity: number,
    reflectionScale: number,
    shadowsEnabled: boolean,
    shadowMode: 'ao' | 'dynamic' = 'dynamic',
    renderDistance = 320,
    rainCount = 2200
  ): void {
    this.maxLights = Math.min(6, maxLights);
    if (Math.abs(treeDensity - this.treeDensity) > 0.08) {
      this.treeDensity = treeDensity;
      this.reset();
    }
    this.shadowsEnabled = shadowsEnabled;
    this.shadowMode = shadowMode;
    this.useRichProps = treeDensity > 0.60;
    this.renderDistance = Math.max(150, Math.min(800, renderDistance));
    this.moonLight.castShadow = shadowsEnabled;
    this.lampShadowLight.castShadow = shadowsEnabled && shadowMode === 'dynamic';
    const nextMoonSz = treeDensity >= 0.90 ? 2048 : 1024;
    const nextLampSz = treeDensity >= 0.90 ? 1024 : 512;
    if (this.moonLight.shadow.mapSize.x !== nextMoonSz) {
      this.moonLight.shadow.mapSize.set(nextMoonSz, nextMoonSz);
      this.moonLight.shadow.map?.dispose();
      this.moonLight.shadow.map = null;
    }
    if (this.lampShadowLight.shadow.mapSize.x !== nextLampSz) {
      this.lampShadowLight.shadow.mapSize.set(nextLampSz, nextLampSz);
      this.lampShadowLight.shadow.map?.dispose();
      this.lampShadowLight.shadow.map = null;
    }
    this.activeRainCount = Math.max(400, Math.min(this.maxRainCount, Math.round(rainCount)));
    this.activeSprayMax = rainCount <= 1200 ? 24 : rainCount <= 2400 ? 44 : 64;
    if (this.rainMesh?.geometry) {
      this.rainMesh.geometry.setDrawRange(0, this.activeRainCount * 6);
    }
    if (Math.abs(reflectionScale - this.reflectionScale) > 0.02) {
      this.reflectionScale = reflectionScale;
      if (reflectionScale > 0.01) {
        this.reflectionRT.setSize(
          Math.max(128, Math.round(window.innerWidth * this.reflectionScale)),
          Math.max(128, Math.round(window.innerHeight * this.reflectionScale))
        );
      }
    }
  }

  public resizeReflection(w: number, h: number): void {
    this.reflectionRT.setSize(Math.max(128, Math.round(w * this.reflectionScale)), Math.max(128, Math.round(h * this.reflectionScale)));
  }

  public setAllChunksVisible(visible: boolean): void {
    for (const ch of this.chunks.values()) ch.group.visible = visible;
  }

  public setChunksVisibleNear(x: number, z: number, radius: number): void {
    const r2 = radius * radius;
    for (const ch of this.chunks.values()) {
      const dx = ch.center.x - x;
      const dz = ch.center.z - z;
      ch.group.visible = dx * dx + dz * dz <= (radius + ch.radius) * (radius + ch.radius) || dx * dx + dz * dz <= r2;
    }
  }

  public getReflectionTexture(): THREE.Texture {
    return this.reflectionRT.texture;
  }

  public cullChunksForCamera(cam: THREE.PerspectiveCamera): void {
    this.tmpProjScreen.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this.tmpFrustum.setFromProjectionMatrix(this.tmpProjScreen);
    this.tmpCamFwd.set(0, 0, -1).applyQuaternion(cam.quaternion);

    for (const ch of this.chunks.values()) {
      this.tmpToChunk.subVectors(ch.center, cam.position);
      const dist = this.tmpToChunk.length();
      const fwdDot = this.tmpToChunk.dot(this.tmpCamFwd);
      if (dist < 60) {
        ch.group.visible = true;
      } else if (fwdDot < -22) {
        ch.group.visible = false;
      } else {
        this.tmpSphere.set(ch.center, ch.radius);
        ch.group.visible = this.tmpFrustum.intersectsSphere(this.tmpSphere);
      }
    }
  }

  public shouldRenderReflection(): boolean {
    if (this.reflectionScale < 0.02 || this.worldUniforms.uReflectionStrength.value < 0.04) return false;
    if (!this.reflSeeded) return true;
    const reflStride = this.reflectionScale <= 0.36 ? 3 : 2;
    return (this.reflTick + 1) % reflStride === 0;
  }

  public renderRoadReflection(
    renderer: THREE.WebGLRenderer,
    mainCam: THREE.PerspectiveCamera,
    roadY: number,
    hideObj?: THREE.Object3D
  ): boolean {
    if (this.reflectionScale < 0.02 || this.worldUniforms.uReflectionStrength.value < 0.04) return false;
    if (this.reflSeeded) {
      const reflStride = this.reflectionScale <= 0.36 ? 3 : 2;
      if (++this.reflTick % reflStride !== 0) return false;
    }
    this.reflSeeded = true;
    this.reflectionCamera.fov = mainCam.fov;
    this.reflectionCamera.aspect = mainCam.aspect;
    this.reflectionCamera.near = mainCam.near;
    this.reflectionCamera.far = mainCam.far;
    this.reflectionCamera.updateProjectionMatrix();
    this.reflectionCamera.position.set(mainCam.position.x, 2 * roadY - mainCam.position.y, mainCam.position.z);
    this.tmpLookDir.set(0, 0, -1).applyQuaternion(mainCam.quaternion);
    this.tmpTarget.copy(mainCam.position).add(this.tmpLookDir);
    this.tmpTarget.y = 2 * roadY - this.tmpTarget.y;
    this.reflectionCamera.up.set(0, 1, 0);
    this.reflectionCamera.lookAt(this.tmpTarget);
    this.reflectionCamera.updateMatrixWorld(true);

    this.textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.textureMatrix.multiply(this.reflectionCamera.projectionMatrix);
    this.textureMatrix.multiply(this.reflectionCamera.matrixWorldInverse);
    this.worldUniforms.uTextureMatrix.value.copy(this.textureMatrix);

    this.hiddenRoadBuf.length = 0;
    for (const ch of this.chunks.values()) {
      if (!ch.group.visible) continue;
      if (ch.roadMesh.visible) { ch.roadMesh.visible = false; this.hiddenRoadBuf.push(ch.roadMesh); }
    }
    const prevRain = this.rainMesh.visible;
    const prevSnow = this.snowMesh.visible;
    const prevMist = this.mistMesh.visible;
    const prevHide = hideObj ? hideObj.visible : false;
    this.rainMesh.visible = false;
    this.snowMesh.visible = false;
    this.mistMesh.visible = false;
    if (hideObj) hideObj.visible = false;
    const prevTarget = renderer.getRenderTarget();
    const prevAuto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    renderer.setRenderTarget(this.reflectionRT);
    renderer.render(this.scene, this.reflectionCamera);
    renderer.setRenderTarget(prevTarget);
    renderer.shadowMap.autoUpdate = prevAuto;
    this.rainMesh.visible = prevRain;
    this.snowMesh.visible = prevSnow;
    this.mistMesh.visible = prevMist;
    if (hideObj) hideObj.visible = prevHide;
    for (let i = 0; i < this.hiddenRoadBuf.length; i++) this.hiddenRoadBuf[i].visible = true;
    return true;
  }

  public reset(): void {
    for (const chunk of this.chunks.values()) this.disposeChunk(chunk);
    this.chunks.clear();
    this.activeLamps = [];
  }

  private buildChunk(track: TrackGenerator, index: number): WorldChunk {
    const s0 = index * CHUNK_LEN;
    const s1 = s0 + CHUNK_LEN;
    const group = new THREE.Group();
    const obstacles: RoadsideObstacle[] = [];

    // 1. Road ribbon + wide smoothly-rolling textured forest terrain (ZERO flat black boundary walls!)
    const segs = 24, latDivs = 4;
    const rPos: number[] = [], rUv: number[] = [], rPud: number[] = [], rIdx: number[] = [];
    const tPos: number[] = [], tUv: number[] = [], tIdx: number[] = [];
    const halfW = ROAD_HALF_WIDTH;
    const midW = TERRAIN_MID_W;
    const farW = TERRAIN_FAR_W; // Wide gentle rolling mossy hills blending straight into fog!

    for (let i = 0; i <= segs; i++) {
      const s = s0 + (i / segs) * CHUNK_LEN;
      const sp = track.sampleAtS(s);
      const v = s * 0.168, bs = Math.sin(sp.bank);
      for (let j = 0; j <= latDivs; j++) {
        const u = j / latDivs, lat = (u - 0.5) * 2 * halfW;
        rPos.push(sp.x + sp.rx * lat, sp.y + lat * bs + (1 - (lat / halfW) ** 2) * 0.028, sp.z + sp.rz * lat);
        rUv.push(u, v); rPud.push(sp.puddle);
      }
      if (i < segs) {
        const row = latDivs + 1;
        for (let j = 0; j < latDivs; j++) {
          const a = i * row + j;
          rIdx.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
        }
      }

      // 8-vertex smooth lateral terrain slice matching physics.ts getTerrainHeightOffset() 1:1 on ALL curves!
      const { farWL, farWR, midWL, midWR } = getClampedTerrainWidths(sp.curvature);
      const edgeW = ROAD_HALF_WIDTH - 0.18;
      const shWL = Math.min(midWL - 0.4, edgeW + (midWL - edgeW) * 0.45);
      const shWR = Math.min(midWR - 0.4, edgeW + (midWR - edgeW) * 0.45);

      const yEdgeL = -halfW * bs + getTerrainHeightOffset(s, edgeW, -1, sp.curvature);
      const yShL = getTerrainHeightOffset(s, shWL, -1, sp.curvature);
      const yMidL = getTerrainHeightOffset(s, midWL, -1, sp.curvature);
      const yFarL = getTerrainHeightOffset(s, farWL, -1, sp.curvature);
      const yEdgeR = halfW * bs + getTerrainHeightOffset(s, edgeW, 1, sp.curvature);
      const yShR = getTerrainHeightOffset(s, shWR, 1, sp.curvature);
      const yMidR = getTerrainHeightOffset(s, midWR, 1, sp.curvature);
      const yFarR = getTerrainHeightOffset(s, farWR, 1, sp.curvature);

      // farL, midL, shL, edgeL, edgeR, shR, midR, farR
      tPos.push(
        sp.x - sp.rx * farWL, sp.y + yFarL, sp.z - sp.rz * farWL,
        sp.x - sp.rx * midWL, sp.y + yMidL, sp.z - sp.rz * midWL,
        sp.x - sp.rx * shWL, sp.y + yShL, sp.z - sp.rz * shWL,
        sp.x - sp.rx * edgeW, sp.y + yEdgeL, sp.z - sp.rz * edgeW,
        sp.x + sp.rx * edgeW, sp.y + yEdgeR, sp.z + sp.rz * edgeW,
        sp.x + sp.rx * shWR, sp.y + yShR, sp.z + sp.rz * shWR,
        sp.x + sp.rx * midWR, sp.y + yMidR, sp.z + sp.rz * midWR,
        sp.x + sp.rx * farWR, sp.y + yFarR, sp.z + sp.rz * farWR
      );
      tUv.push(
        0.0, v * 0.78,
        2.6, v * 0.78,
        4.1, v * 0.78,
        5.1, v * 0.78,
        6.5, v * 0.78,
        7.5, v * 0.78,
        9.0, v * 0.78,
        11.6, v * 0.78
      );
      if (i < segs) {
        const ti = i * 8;
        tIdx.push(
          ti, ti + 1, ti + 8, ti + 1, ti + 9, ti + 8,
          ti + 1, ti + 2, ti + 9, ti + 2, ti + 10, ti + 9,
          ti + 2, ti + 3, ti + 10, ti + 3, ti + 11, ti + 10,
          ti + 4, ti + 5, ti + 12, ti + 5, ti + 13, ti + 12,
          ti + 5, ti + 6, ti + 13, ti + 6, ti + 14, ti + 13,
          ti + 6, ti + 7, ti + 14, ti + 7, ti + 15, ti + 14
        );
      }
    }

    const rGeo = new THREE.BufferGeometry();
    rGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
    rGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
    rGeo.setAttribute('aPuddle', new THREE.Float32BufferAttribute(rPud, 1));
    rGeo.setIndex(rIdx); rGeo.computeVertexNormals();
    const roadMesh = new THREE.Mesh(rGeo, this.roadMat);
    roadMesh.name = '__road_mesh__';
    roadMesh.receiveShadow = true;
    group.add(roadMesh);

    const tGeo = new THREE.BufferGeometry();
    tGeo.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
    tGeo.setAttribute('uv', new THREE.Float32BufferAttribute(tUv, 2));
    tGeo.setIndex(tIdx); tGeo.computeVertexNormals();
    const terrMesh = new THREE.Mesh(tGeo, this.shoulderMat);
    terrMesh.receiveShadow = true;
    group.add(terrMesh);

    // 2. Varied Multi-Species Boreal Forest (Norway Spruce + Tall Scots Pine + Alder + Silver Birch + Young Fir Saplings!)
    const trees = track.getTreesInRange(s0, s1, this.treeDensity * 0.94);
    if (trees.length > 0) {
      const spruces = trees.filter((t) => t.variant === 0);
      const boreals = trees.filter((t) => t.variant === 1);
      const alders = trees.filter((t) => t.variant === 2);
      const birches = trees.filter((t) => t.variant === 3);

      const spruceTints = [0x4f755a, 0x426658, 0x5c7c57, 0x3f604e, 0x4a6b5f];
      const leafTints = [0x506e4d, 0x5f7247, 0x436146, 0x695e42];
      const barkTints = [0x928070, 0x7e6d61, 0x99897b, 0x73665e];

      const addSpruce = (list: typeof trees) => {
        if (list.length === 0) return;
        const tIM = new THREE.InstancedMesh(this.spruceTrunkGeo, this.barkMat, list.length);
        const cIM = new THREE.InstancedMesh(this.spruceCoreGeo, this.spruceCoreMat, list.length);
        const fIM = new THREE.InstancedMesh(this.spruceFoliageGeo, this.spruceMat, list.length);
        tIM.castShadow = this.shadowsEnabled;
        fIM.castShadow = false;
        fIM.receiveShadow = true;
        list.forEach((t, i) => {
          this.tmpDummy.position.set(t.x, t.y - 0.15, t.z);
          this.tmpDummy.rotation.set(Math.sin(t.id * 1.3) * 0.04, t.rotY, Math.cos(t.id * 0.9) * 0.04);
          const sc = t.scale * (0.86 + (t.id % 4) * 0.09);
          this.tmpDummy.scale.set(sc * (0.9 + (t.id % 3) * 0.08), sc * (0.88 + (t.id % 5) * 0.07), sc * (0.9 + ((t.id + 1) % 3) * 0.08));
          this.tmpDummy.updateMatrix();
          tIM.setMatrixAt(i, this.tmpDummy.matrix);
          cIM.setMatrixAt(i, this.tmpDummy.matrix);
          fIM.setMatrixAt(i, this.tmpDummy.matrix);
          this.tmpColor.setHex(spruceTints[t.id % spruceTints.length]);
          fIM.setColorAt(i, this.tmpColor);
          this.tmpColor.setHex(barkTints[t.id % barkTints.length]);
          tIM.setColorAt(i, this.tmpColor);
        });
        tIM.instanceMatrix.needsUpdate = true;
        if (tIM.instanceColor) tIM.instanceColor.needsUpdate = true;
        cIM.instanceMatrix.needsUpdate = true;
        fIM.instanceMatrix.needsUpdate = true;
        if (fIM.instanceColor) fIM.instanceColor.needsUpdate = true;
        group.add(tIM, cIM, fIM);
      };

      const addBorealPine = (list: typeof trees) => {
        if (list.length === 0) return;
        const tIM = new THREE.InstancedMesh(this.borealTrunkGeo, this.barkMat, list.length);
        const fIM = new THREE.InstancedMesh(this.borealFoliageGeo, this.spruceMat, list.length);
        tIM.castShadow = this.shadowsEnabled;
        fIM.castShadow = false;
        fIM.receiveShadow = true;
        list.forEach((t, i) => {
          this.tmpDummy.position.set(t.x, t.y - 0.16, t.z);
          this.tmpDummy.rotation.set(Math.sin(t.id * 2.1) * 0.055, t.rotY + 1.1, Math.cos(t.id * 1.7) * 0.05);
          const sc = t.scale * (0.85 + (t.id % 5) * 0.08);
          this.tmpDummy.scale.set(sc * 0.94, sc * (0.94 + (t.id % 4) * 0.09), sc * 0.94);
          this.tmpDummy.updateMatrix();
          tIM.setMatrixAt(i, this.tmpDummy.matrix);
          fIM.setMatrixAt(i, this.tmpDummy.matrix);
          this.tmpColor.setHex(spruceTints[(t.id + 2) % spruceTints.length]);
          fIM.setColorAt(i, this.tmpColor);
          this.tmpColor.setHex(barkTints[(t.id + 1) % barkTints.length]);
          tIM.setColorAt(i, this.tmpColor);
        });
        tIM.instanceMatrix.needsUpdate = true;
        if (tIM.instanceColor) tIM.instanceColor.needsUpdate = true;
        fIM.instanceMatrix.needsUpdate = true;
        if (fIM.instanceColor) fIM.instanceColor.needsUpdate = true;
        group.add(tIM, fIM);
      };

      const addBroadleaf = (list: typeof trees, bark: THREE.Material) => {
        if (list.length === 0) return;
        const tIM = new THREE.InstancedMesh(this.alderTrunkGeo, bark, list.length);
        const fIM = new THREE.InstancedMesh(this.alderFoliageGeo, this.leafMat, list.length);
        tIM.castShadow = this.shadowsEnabled;
        fIM.castShadow = false;
        fIM.receiveShadow = true;
        list.forEach((t, i) => {
          this.tmpDummy.position.set(t.x, t.y - 0.12, t.z);
          this.tmpDummy.rotation.set(Math.sin(t.id * 1.4) * 0.04, t.rotY, Math.cos(t.id * 0.8) * 0.03);
          const sc = t.scale * (0.84 + (t.id % 4) * 0.09);
          this.tmpDummy.scale.set(sc * (0.92 + (t.id % 3) * 0.07), sc * (0.88 + (t.id % 4) * 0.08), sc);
          this.tmpDummy.updateMatrix();
          tIM.setMatrixAt(i, this.tmpDummy.matrix);
          fIM.setMatrixAt(i, this.tmpDummy.matrix);
          this.tmpColor.setHex(leafTints[t.id % leafTints.length]);
          fIM.setColorAt(i, this.tmpColor);
        });
        tIM.instanceMatrix.needsUpdate = true;
        fIM.instanceMatrix.needsUpdate = true;
        if (fIM.instanceColor) fIM.instanceColor.needsUpdate = true;
        group.add(tIM, fIM);
      };

      addSpruce(spruces);
      addBorealPine(boreals);
      addBroadleaf(alders, this.barkMat);
      addBroadleaf(birches, this.birchBarkMat);

      trees.forEach((t, ti) => {
        const sp = track.sampleAtS(s0 + (ti / trees.length) * CHUNK_LEN);
        if (Math.hypot(t.x - sp.x, t.z - sp.z) < ROAD_HALF_WIDTH + 9.2) {
          obstacles.push({ id: t.id, x: t.x, y: t.y, z: t.z, radius: t.trunkRadius, kind: 'tree' });
        }
      });
    }

    // 3. Roadside shrubs, sedge grass tufts & mossy rocks seated accurately on shared terrain elevation!
    const shrubCount = 26;
    const sim = new THREE.InstancedMesh(this.shrubGeo, this.leafMat, shrubCount);
    for (let k = 0; k < shrubCount; k++) {
      const s = s0 + ((k + 0.4) / shrubCount) * CHUNK_LEN;
      const sp = track.sampleAtS(s);
      const side: -1 | 1 = k % 2 === 0 ? -1 : 1;
      const dist = ROAD_HALF_WIDTH + 2.9 + ((k * 3.17) % 8.4);
      const gy = sp.y + getTerrainHeightOffset(s, dist, side, sp.curvature);
      this.tmpDummy.position.set(sp.x + sp.rx * side * dist, gy - 0.08, sp.z + sp.rz * side * dist);
      this.tmpDummy.rotation.set(0, k * 1.87, 0);
      const sc = 0.85 + ((k * 0.37) % 0.85);
      this.tmpDummy.scale.set(sc, sc * 0.9, sc);
      this.tmpDummy.updateMatrix();
      sim.setMatrixAt(k, this.tmpDummy.matrix);
      this.tmpColor.setHex(k % 3 === 0 ? 0x455f42 : 0x526a48);
      sim.setColorAt(k, this.tmpColor);
    }
    sim.instanceMatrix.needsUpdate = true;
    if (sim.instanceColor) sim.instanceColor.needsUpdate = true;
    group.add(sim);

    const grassCount = 76;
    const gim = new THREE.InstancedMesh(this.grassClumpGeo, this.grassMat, grassCount);
    for (let g = 0; g < grassCount; g++) {
      const s = s0 + ((g + 0.3) / grassCount) * CHUNK_LEN;
      const sp = track.sampleAtS(s);
      const side: -1 | 1 = g % 2 === 0 ? -1 : 1;
      const dist = ROAD_HALF_WIDTH + 0.36 + ((g * 1.93) % 6.2);
      const gy = sp.y + getTerrainHeightOffset(s, dist, side, sp.curvature);
      this.tmpDummy.position.set(sp.x + sp.rx * side * dist, gy - 0.05, sp.z + sp.rz * side * dist);
      this.tmpDummy.rotation.set(0, g * 2.39, 0);
      const sc = 0.85 + ((g * 0.47) % 1.05);
      this.tmpDummy.scale.set(sc, sc * (0.72 + ((g * 0.31) % 0.5)), sc);
      this.tmpDummy.updateMatrix();
      gim.setMatrixAt(g, this.tmpDummy.matrix);
      this.tmpColor.setHex(g % 3 === 0 ? 0x5c7552 : g % 3 === 1 ? 0x6a7d5c : 0x526950);
      gim.setColorAt(g, this.tmpColor);
    }
    gim.instanceMatrix.needsUpdate = true;
    if (gim.instanceColor) gim.instanceColor.needsUpdate = true;
    group.add(gim);

    const rockCount = 6;
    if (this.useRichProps && this.phRockVariants.length > 0) {
      // Real optimized Poly Haven CC0 mossy photogrammetry boulders (instanced per variant; receiveShadow only for fast shadow pass!)
      const activeRocks = this.treeDensity >= 0.90 ? 6 : 4;
      this.phRockVariants.forEach((rv, vi) => {
        const subsetCount = Math.ceil((activeRocks - vi) / this.phRockVariants.length);
        if (subsetCount <= 0) return;
        const rim = new THREE.InstancedMesh(rv.geo, rv.mat, subsetCount);
        rim.receiveShadow = true;
        rim.castShadow = false;
        let k = 0;
        for (let r = vi; r < activeRocks; r += this.phRockVariants.length) {
          const s = s0 + ((r + 0.5) / activeRocks) * CHUNK_LEN;
          const sp = track.sampleAtS(s);
          const side: -1 | 1 = r % 2 === 0 ? -1 : 1;
          const dist = ROAD_HALF_WIDTH + 3.0 + ((r * 2.7) % 4.4);
          const gy = sp.y + getTerrainHeightOffset(s, dist, side, sp.curvature);
          const sc = 0.42 + (r % 3) * 0.14;
          this.tmpDummy.position.set(sp.x + sp.rx * side * dist, gy - rv.yMin * sc * 0.65 - 0.06, sp.z + sp.rz * side * dist);
          this.tmpDummy.rotation.set(0, r * 1.9 + index * 0.7, 0);
          this.tmpDummy.scale.set(sc * 1.08, sc * 0.88, sc);
          this.tmpDummy.updateMatrix();
          rim.setMatrixAt(k++, this.tmpDummy.matrix);
        }
        rim.instanceMatrix.needsUpdate = true;
        group.add(rim);
      });
    } else {
      const rockTints = [0x6e757d, 0x5c6266, 0x69645e, 0x58625e];
      const rim = new THREE.InstancedMesh(this.rockGeo, this.rockMat, rockCount);
      for (let r = 0; r < rockCount; r++) {
        const s = s0 + ((r + 0.5) / rockCount) * CHUNK_LEN;
        const sp = track.sampleAtS(s);
        const side: -1 | 1 = r % 2 === 0 ? -1 : 1;
        const dist = ROAD_HALF_WIDTH + 2.8 + ((r * 2.7) % 4.0);
        const gy = sp.y + getTerrainHeightOffset(s, dist, side, sp.curvature);
        this.tmpDummy.position.set(sp.x + sp.rx * side * dist, gy - 0.02, sp.z + sp.rz * side * dist);
        this.tmpDummy.rotation.set(r * 0.7, r * 1.9, r * 0.4);
        this.tmpDummy.scale.set(1.2 + (r % 3) * 0.4, 0.55 + (r % 2) * 0.25, 1.0 + (r % 2) * 0.5);
        this.tmpDummy.updateMatrix();
        rim.setMatrixAt(r, this.tmpDummy.matrix);
        this.tmpColor.setHex(rockTints[r % rockTints.length]);
        rim.setColorAt(r, this.tmpColor);
      }
      rim.instanceMatrix.needsUpdate = true;
      if (rim.instanceColor) rim.instanceColor.needsUpdate = true;
      group.add(rim);
    }

    // Sparse Poly Haven CC0 weathered tree stumps framing forest edges on Medium/High/Ultra presets
    if (this.useRichProps && this.phStumpGeo && this.phStumpMat && (Math.abs(index) % 2 === 0)) {
      const stumpCount = 2;
      const stim = new THREE.InstancedMesh(this.phStumpGeo, this.phStumpMat, stumpCount);
      stim.castShadow = this.shadowsEnabled && this.treeDensity >= 0.78;
      stim.receiveShadow = true;
      for (let st = 0; st < stumpCount; st++) {
        const s = s0 + (st === 0 ? 0.28 : 0.74) * CHUNK_LEN;
        const sp = track.sampleAtS(s);
        const side: -1 | 1 = (index + st) % 2 === 0 ? -1 : 1;
        const dist = ROAD_HALF_WIDTH + 4.4 + (st * 2.1);
        const gy = sp.y + getTerrainHeightOffset(s, dist, side, sp.curvature);
        const sc = 0.72 + ((Math.abs(index) + st) % 3) * 0.14;
        this.tmpDummy.position.set(sp.x + sp.rx * side * dist, gy - this.phStumpYMin * sc * 0.4 - 0.04, sp.z + sp.rz * side * dist);
        this.tmpDummy.rotation.set(0, index * 1.4 + st * 2.1, 0);
        this.tmpDummy.scale.setScalar(sc);
        this.tmpDummy.updateMatrix();
        stim.setMatrixAt(st, this.tmpDummy.matrix);
      }
      stim.instanceMatrix.needsUpdate = true;
      group.add(stim);
    }

    // Poly Haven CC0 fallen mossy dead tree trunks lying naturally alongside woodland verges
    if (this.useRichProps && this.phDeadLogGeo && this.phDeadLogMat && (Math.abs(index) % 2 === 1)) {
      const logCount = 2;
      const lim = new THREE.InstancedMesh(this.phDeadLogGeo, this.phDeadLogMat, logCount);
      lim.castShadow = this.shadowsEnabled && this.treeDensity >= 0.78;
      lim.receiveShadow = true;
      for (let lg = 0; lg < logCount; lg++) {
        const s = s0 + (lg === 0 ? 0.34 : 0.80) * CHUNK_LEN;
        const sp = track.sampleAtS(s);
        const side: -1 | 1 = (index + lg) % 2 === 0 ? 1 : -1;
        const dist = ROAD_HALF_WIDTH + 5.2 + lg * 2.4;
        const gy = sp.y + getTerrainHeightOffset(s, dist, side, sp.curvature);
        const sc = 0.92 + ((Math.abs(index) + lg) % 3) * 0.24;
        this.tmpDummy.position.set(sp.x + sp.rx * side * dist, gy - this.phDeadLogYMin * sc - 0.04, sp.z + sp.rz * side * dist);
        this.tmpDummy.rotation.set(0, sp.heading + 0.5 + lg * 1.1, 0.04 * side);
        this.tmpDummy.scale.setScalar(sc);
        this.tmpDummy.updateMatrix();
        lim.setMatrixAt(lg, this.tmpDummy.matrix);
      }
      lim.instanceMatrix.needsUpdate = true;
      group.add(lim);
    }

    // Poly Haven CC0 young fir saplings filling mid-story conifer edge (High/Ultra + Balanced)
    if (this.useRichProps && this.phSaplingParts.length > 0) {
      const sapCount = this.treeDensity >= 0.90 ? 5 : 3;
      const sapMats: THREE.Matrix4[] = [];
      for (let sf = 0; sf < sapCount; sf++) {
        const s = s0 + ((sf + 0.5) / sapCount) * CHUNK_LEN;
        const sp = track.sampleAtS(s);
        const side: -1 | 1 = (sf + index) % 2 === 0 ? -1 : 1;
        const dist = ROAD_HALF_WIDTH + 3.6 + ((sf * 3.7 + index * 1.3) % 5.8);
        const gy = sp.y + getTerrainHeightOffset(s, dist, side, sp.curvature);
        const sc = 1.9 + ((sf + Math.abs(index)) % 4) * 0.55;
        this.tmpDummy.position.set(sp.x + sp.rx * side * dist, gy - this.phSaplingYMin * sc - 0.05, sp.z + sp.rz * side * dist);
        this.tmpDummy.rotation.set(Math.sin(sf + index) * 0.03, sf * 2.1 + index * 0.9, 0);
        this.tmpDummy.scale.set(sc * 0.95, sc * (0.9 + (sf % 3) * 0.14), sc * 0.95);
        this.tmpDummy.updateMatrix();
        sapMats.push(this.tmpDummy.matrix.clone());
      }
      for (const part of this.phSaplingParts) {
        const simP = new THREE.InstancedMesh(part.geo, part.mat, sapMats.length);
        simP.castShadow = false;
        simP.receiveShadow = true;
        for (let i = 0; i < sapMats.length; i++) simP.setMatrixAt(i, sapMats[i]);
        simP.instanceMatrix.needsUpdate = true;
        group.add(simP);
      }
    }

    // 4. Globally-aligned curve delineator posts, shared-geo W-beam guardrails, concrete hairpin barriers, instanced tabs & chevrons!
    const catsEyeMatrices: THREE.Matrix4[] = [];
    const barrierMatrices: THREE.Matrix4[] = [];
    const firstGuardS = Math.ceil(s0 / 14) * 14;
    for (let s = firstGuardS; s < s1; s += 14) {
      const sp = track.sampleAtS(s);
      if (Math.abs(sp.curvature) < 0.0040) continue;
      const outSide: -1 | 1 = sp.curvature > 0 ? 1 : -1;
      const guardDist = ROAD_HALF_WIDTH + 0.68;
      const px = sp.x + sp.rx * outSide * guardDist, pz = sp.z + sp.rz * outSide * guardDist;
      const gy = sp.y + getTerrainHeightOffset(s, guardDist, outSide, sp.curvature);
      const post = new THREE.Mesh(this.postGeo, this.guardrailPostMat);
      post.position.set(px, gy - 0.04, pz); post.rotation.y = sp.heading; post.castShadow = this.shadowsEnabled; group.add(post);
      const refl = new THREE.Mesh(this.reflectorGeo, this.markerReflectorMat);
      refl.position.set(px - sp.tx * 0.045, gy + 0.72, pz - sp.tz * 0.045); refl.rotation.y = sp.heading; group.add(refl);
      if (Math.abs(sp.curvature) > 0.009 && Math.abs(Math.floor(s)) % 28 < 14) {
        // Glowing retroreflective directional chevron signboard facing the driver!
        const sign = new THREE.Mesh(this.chevronGeo, this.chevronMat);
        sign.position.set(px + sp.rx * outSide * 0.48, gy + 1.05, pz + sp.rz * outSide * 0.48);
        sign.rotation.y = sp.heading + (outSide > 0 ? -0.14 : 0.14);
        sign.scale.x = outSide > 0 ? -1 : 1;
        sign.castShadow = this.shadowsEnabled;
        const sPost = new THREE.Mesh(this.signPostGeo, this.guardrailPostMat);
        sPost.position.set(sign.position.x, gy + 0.65, sign.position.z);
        sPost.castShadow = this.shadowsEnabled;
        group.add(sign, sPost);
        obstacles.push({ id: Math.round(s * 10) + 700000, x: sign.position.x, y: gy, z: sign.position.z, radius: 0.34, kind: 'rail' });
      }
      if (Math.abs(sp.curvature) > 0.0072) {
        const sp2 = track.sampleAtS(s + 14);
        const out2: -1 | 1 = sp2.curvature > 0 ? 1 : -1;
        if (out2 === outSide) {
          const p2x = sp2.x + sp2.rx * outSide * guardDist, p2z = sp2.z + sp2.rz * outSide * guardDist;
          const gy2 = sp2.y + getTerrainHeightOffset(s + 14, guardDist, outSide, sp2.curvature);
          const spanLen = Math.hypot(p2x - px, p2z - pz);
          // Reuse shared unit W-beam ExtrudeGeometry scaled along Z (zero per-chunk geometry allocation!)
          const beam = new THREE.Mesh(this.wBeamUnitGeo, this.guardrailWoodMat);
          beam.position.set((px + p2x) * 0.5, (gy + gy2) * 0.5 + 0.58, (pz + p2z) * 0.5);
          beam.lookAt(p2x, gy2 + 0.58, p2z);
          beam.scale.set(1, 1, spanLen);
          beam.castShadow = this.shadowsEnabled;
          beam.receiveShadow = true;
          group.add(beam);

          // Dense solid guardrail collision barrier segments (zero phasing through W-beam at any speed!)
          const collSegs = Math.max(6, Math.ceil(spanLen / 1.7));
          for (let ci = 0; ci <= collSegs; ci++) {
            const f = ci / collSegs;
            obstacles.push({
              id: Math.round(s * 100) + ci + 500000,
              x: px + (p2x - px) * f,
              y: gy + (gy2 - gy) * f,
              z: pz + (p2z - pz) * f,
              radius: 0.34,
              kind: 'rail',
            });
          }

          // Collect glowing amber retroreflective cat's-eye marker tabs for single instanced draw call!
          for (const f of [0.22, 0.50, 0.78]) {
            const rx = px + (p2x - px) * f;
            const rz = pz + (p2z - pz) * f;
            const ry = gy + (gy2 - gy) * f + 0.59;
            this.tmpDummy.position.set(rx - sp.rx * outSide * 0.035, ry, rz - sp.rz * outSide * 0.035);
            this.tmpDummy.rotation.set(0, sp.heading, 0);
            this.tmpDummy.scale.setScalar(1);
            this.tmpDummy.updateMatrix();
            catsEyeMatrices.push(this.tmpDummy.matrix.clone());
          }
        }
      }
      // Selective Poly Haven concrete Jersey barriers protecting steep hairpin outer apexes!
      if (this.useRichProps && this.phBarrierGeo && this.phBarrierMat && Math.abs(sp.curvature) > 0.0112) {
        const bx = sp.x + sp.rx * outSide * (ROAD_HALF_WIDTH + 1.05);
        const bz = sp.z + sp.rz * outSide * (ROAD_HALF_WIDTH + 1.05);
        const bgy = sp.y + getTerrainHeightOffset(s, ROAD_HALF_WIDTH + 1.05, outSide, sp.curvature);
        this.tmpDummy.position.set(bx, bgy - this.phBarrierYMin - 0.03, bz);
        this.tmpDummy.rotation.set(0, sp.heading + Math.PI * 0.5, 0);
        this.tmpDummy.scale.set(1.0, 0.86, 1.0);
        this.tmpDummy.updateMatrix();
        barrierMatrices.push(this.tmpDummy.matrix.clone());
        obstacles.push({ id: Math.round(s * 10) + 900000, x: bx, y: bgy, z: bz, radius: 0.65, kind: 'rail' });
      }
    }
    if (catsEyeMatrices.length > 0) {
      const ceIM = new THREE.InstancedMesh(this.catsEyeGeo, this.markerReflectorMat, catsEyeMatrices.length);
      for (let i = 0; i < catsEyeMatrices.length; i++) ceIM.setMatrixAt(i, catsEyeMatrices[i]);
      ceIM.instanceMatrix.needsUpdate = true;
      group.add(ceIM);
    }
    if (barrierMatrices.length > 0 && this.phBarrierGeo && this.phBarrierMat) {
      const bIM = new THREE.InstancedMesh(this.phBarrierGeo, this.phBarrierMat, barrierMatrices.length);
      bIM.castShadow = this.shadowsEnabled;
      bIM.receiveShadow = true;
      for (let i = 0; i < barrierMatrices.length; i++) bIM.setMatrixAt(i, barrierMatrices[i]);
      bIM.instanceMatrix.needsUpdate = true;
      group.add(bIM);
    }

    // 5. Properly centered `poles.glb` streetlights with recessed luminaire diffuser + wide fog wash curtain (NO dot sprites!)
    const lamps = track.getLampsInRange(s0, s1);
    const wireLamps = track.getLampsInRange(s0, s1 + 42);
    if (lamps.length > 0) {
      const poleIM = new THREE.InstancedMesh(this.poleGeo, this.poleMat, lamps.length);
      poleIM.frustumCulled = false;
      poleIM.receiveShadow = true;
      const poleDist = ROAD_HALF_WIDTH + 0.90;
      lamps.forEach((lp, i) => {
        const sp = track.sampleAtS(lp.s);
        const baseY = sp.y + getTerrainHeightOffset(lp.s, poleDist, lp.side, sp.curvature) - 0.18;
        // Single_arm base is centered at (0,0,0), arm extends along -X!
        const rotY = lp.heading + (lp.side < 0 ? Math.PI : 0);
        this.tmpDummy.position.set(lp.poleX, baseY, lp.poleZ);
        this.tmpDummy.rotation.set(0, rotY, 0);
        this.tmpDummy.scale.setScalar(1);
        this.tmpDummy.updateMatrix();
        poleIM.setMatrixAt(i, this.tmpDummy.matrix);

        const cosR = Math.cos(rotY);
        const sinR = Math.sin(rotY);
        const tipX = lp.poleX + this.poleArmTip.x * cosR + this.poleArmTip.z * sinR;
        const tipZ = lp.poleZ - this.poleArmTip.x * sinR + this.poleArmTip.z * cosR;
        const tipY = baseY + this.poleArmTip.y;
        lp.x = tipX;
        lp.y = tipY;
        lp.z = tipZ;

        const lens = new THREE.Mesh(this.lampLensGeo, lp.warm ? this.warmBulbMat : this.coolBulbMat);
        lens.position.set(tipX, tipY - 0.03, tipZ);
        lens.rotation.y = rotY;
        const cone = new THREE.Mesh(this.coneGeo, lp.warm ? this.warmConeMat : this.coolConeMat);
        cone.position.set(tipX, tipY - 0.05, tipZ);
        group.add(lens, cone);

        obstacles.push({ id: 100000 + Math.round(lp.s * 10) + (lp.side > 0 ? 1 : 0), x: lp.poleX, y: baseY, z: lp.poleZ, radius: 0.24, kind: 'pole' });
      });
      poleIM.instanceMatrix.needsUpdate = true;
      poleIM.castShadow = this.shadowsEnabled;
      group.add(poleIM);

      // Connect powerline wires seamlessly across chunk boundaries — ONLY between consecutive lamps on the SAME side!
      for (let i = 0; i < wireLamps.length - 1; i++) {
        const a = wireLamps[i];
        const b = wireLamps[i + 1];
        if (a.s < s0 || a.s >= s1) continue;
        if (a.side !== b.side) continue;
        const spa = track.sampleAtS(a.s);
        const spb = track.sampleAtS(b.s);
        const ya = spa.y + getTerrainHeightOffset(a.s, poleDist, a.side, spa.curvature) - 0.18 + this.poleHeight - 0.35;
        const yb = spb.y + getTerrainHeightOffset(b.s, poleDist, b.side, spb.curvature) - 0.18 + this.poleHeight - 0.35;
        const wGeo = new THREE.BufferGeometry().setFromPoints([
          new THREE.Vector3(a.poleX, ya, a.poleZ),
          new THREE.Vector3((a.poleX + b.poleX) * 0.5, (ya + yb) * 0.5 - 0.55, (a.poleZ + b.poleZ) * 0.5),
          new THREE.Vector3(b.poleX, yb, b.poleZ),
        ]);
        group.add(new THREE.Line(wGeo, this.wireMat));
      }
    }

    if (track.mode === 'sprint' && s0 <= SPRINT_DISTANCE_M && s1 >= SPRINT_DISTANCE_M) {
      const fsp = track.sampleAtS(SPRINT_DISTANCE_M);
      const arch = new THREE.Group(); arch.position.set(fsp.x, fsp.y, fsp.z); arch.rotation.y = fsp.heading;
      const legGeo = new THREE.BoxGeometry(0.3, 5.4, 0.3);
      const l1 = new THREE.Mesh(legGeo, this.poleMat); l1.position.set(-(ROAD_HALF_WIDTH + 0.65), 2.7, 0);
      const l2 = new THREE.Mesh(legGeo, this.poleMat); l2.position.set(ROAD_HALF_WIDTH + 0.65, 2.7, 0);
      const bar = new THREE.Mesh(new THREE.BoxGeometry((ROAD_HALF_WIDTH + 0.85) * 2, 0.88, 0.36), this.markerPostMat); bar.position.set(0, 5.1, 0);
      const strip = new THREE.Mesh(new THREE.BoxGeometry(ROAD_HALF_WIDTH * 1.9, 0.14, 0.4), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffaa33).multiplyScalar(1.9) })); strip.position.set(0, 4.74, 0);
      arch.add(l1, l2, bar, strip); group.add(arch);
    }

    const mid = track.sampleAtS((s0 + s1) * 0.5);
    const center = new THREE.Vector3(mid.x, mid.y + 4, mid.z);
    this.scene.add(group);
    return { index, s0, s1, group, roadMesh, center, radius: CHUNK_LEN * 1.0 + farW * 0.5, lamps, obstacles };
  }

  private disposeChunk(chunk: WorldChunk): void {
    this.scene.remove(chunk.group);
    const shared = new Set<THREE.BufferGeometry>([
      this.poleGeo, this.spruceTrunkGeo, this.spruceFoliageGeo, this.spruceCoreGeo,
      this.borealTrunkGeo, this.borealFoliageGeo,
      this.alderTrunkGeo, this.alderFoliageGeo, this.shrubGeo, this.grassClumpGeo,
      this.rockGeo, this.coneGeo, this.lampLensGeo,
      this.postGeo, this.signPostGeo, this.catsEyeGeo, this.wBeamUnitGeo,
      this.reflectorGeo, this.chevronGeo,
      ...this.phRockVariants.map((rv) => rv.geo),
      ...this.phSaplingParts.map((sp) => sp.geo),
    ]);
    if (this.phStumpGeo) shared.add(this.phStumpGeo);
    if (this.phDeadLogGeo) shared.add(this.phDeadLogGeo);
    if (this.phBarrierGeo) shared.add(this.phBarrierGeo);
    chunk.group.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.InstancedMesh || obj instanceof THREE.Line) {
        if (!shared.has(obj.geometry)) obj.geometry.dispose();
      }
    });
  }

  /**
   * Computes local cockpit overhead passing-lamp light/shadow sweep vectors from actual nearest world lamps!
   */
  public getLampSweepSample(carX: number, carY: number, carZ: number, carHeading: number): LampSweepSample {
    const out = this.sweepSampleOut;
    out.warmWeight = 0;
    out.coolWeight = 0;
    if (this.sortedLampsBuf.length === 0) return out;

    const cosH = Math.cos(carHeading);
    const sinH = Math.sin(carHeading);
    for (let i = 0; i < Math.min(6, this.sortedLampsBuf.length); i++) {
      const lp = this.sortedLampsBuf[i];
      const dx = lp.x - carX;
      const dz = lp.z - carZ;
      const dist = Math.hypot(dx, dz);
      const w = Math.max(0, 1 - dist / 26);
      if (w <= 0) continue;
      // Rotate world offset into cockpit local frame
      const lx = dx * cosH - dz * sinH;
      const lz = dx * sinH + dz * cosH;
      if (lp.warm && w > out.warmWeight) {
        out.warmWeight = w * w;
        out.warmLocal.set(Math.max(-1.8, Math.min(1.8, lx * 0.45)), 1.48, Math.max(-1.8, Math.min(1.2, lz * 0.28)));
      }
      if (!lp.warm && w > out.coolWeight) {
        out.coolWeight = w * w;
        out.coolLocal.set(Math.max(-1.8, Math.min(1.8, lx * 0.45)), 1.48, Math.max(-1.8, Math.min(1.2, lz * 0.28)));
      }
    }
    return out;
  }

  public update(
    dt: number,
    track: TrackGenerator,
    currentS: number,
    carX: number,
    carY: number,
    carZ: number,
    carHeading: number,
    speedMs: number,
    inPuddle: boolean,
    isDrifting: boolean,
    surfaceTag: 'road' | 'shoulder' | 'offroad' = 'road',
    brakeAmt = 0,
    wheelPatches?: Array<{ x: number; y: number; z: number; side: -1 | 1; isFront: boolean; radius: number; slipRatio: number }>
  ): void {
    this.worldUniforms.uRippleTime.value += dt;
    this.skyUniforms.uTime.value = this.worldUniforms.uRippleTime.value;
    this.skyMesh.position.set(carX, carY, carZ);

    const fwdX = -Math.sin(carHeading), fwdZ = -Math.cos(carHeading);
    this.worldUniforms.uCarPosW.value.set(carX, carY, carZ);
    this.worldUniforms.uCarFwdW.value.set(fwdX, 0, fwdZ);
    this.worldUniforms.uShadowSweepPhase.value = currentS;

    // Move tight directional moonlight shadow frustum squarely over the car (crisp still shadow!)
    this.moonLight.position.set(carX - 10, carY + 18, carZ - 8);
    this.moonLight.target.position.set(carX, carY, carZ);
    this.moonLight.target.updateMatrixWorld();

    // Endless streaming radius driven directly by Render Distance setting (150m..800m)!
    const chunksAhead = Math.max(3, Math.min(16, Math.ceil(this.renderDistance / CHUNK_LEN)));
    const safeS = Math.max(0, currentS);
    const curChunk = Math.floor(safeS / CHUNK_LEN);
    track.ensureLength((curChunk + chunksAhead + 3) * CHUNK_LEN);

    let dirty = false;
    let builtThisFrame = 0;
    const missingImmediate = !this.chunks.has(curChunk) || !this.chunks.has(curChunk + 1) || !this.chunks.has(curChunk + 2) || !this.chunks.has(curChunk + 3);
    const isInitialSeed = this.chunks.size === 0 || missingImmediate;

    for (let c = curChunk - 2; c <= curChunk + chunksAhead; c++) {
      if (!this.chunks.has(c)) {
        if (isInitialSeed || builtThisFrame < 2) {
          this.chunks.set(c, this.buildChunk(track, c));
          dirty = true;
          builtThisFrame++;
        }
      }
    }
    for (const [idx, ch] of this.chunks) {
      if (idx < curChunk - 3 || idx > curChunk + chunksAhead + 2) {
        this.disposeChunk(ch);
        this.chunks.delete(idx);
        dirty = true;
      }
    }
    if (dirty) {
      const obsBuf: RoadsideObstacle[] = [];
      const lampBuf: LampPostSpec[] = [];
      for (const ch of this.chunks.values()) {
        for (let i = 0; i < ch.obstacles.length; i++) obsBuf.push(ch.obstacles[i]);
        for (let i = 0; i < ch.lamps.length; i++) lampBuf.push(ch.lamps[i]);
      }
      track.obstacles = obsBuf;
      this.activeLamps = lampBuf;
    }

    if (this.activeLamps.length > 0) {
      this.sortedLampsBuf.length = 0;
      for (let i = 0; i < this.activeLamps.length; i++) this.sortedLampsBuf.push(this.activeLamps[i]);
      this.sortedLampsBuf.sort((a, b) => ((a.x - carX) ** 2 + (a.z - carZ) ** 2) - ((b.x - carX) ** 2 + (b.z - carZ) ** 2));

      let nw: LampPostSpec | undefined;
      let nc: LampPostSpec | undefined;
      let bestShadowLamp: LampPostSpec | undefined;
      let bestShadowD = Infinity;

      const shCount = Math.min(MAX_SHADER_LAMPS, this.sortedLampsBuf.length);
      this.worldUniforms.uLampCount.value = shCount;

      for (let i = 0; i < this.sortedLampsBuf.length; i++) {
        const lp = this.sortedLampsBuf[i];
        if (!nw && lp.warm) nw = lp;
        if (!nc && !lp.warm) nc = lp;
        if (i < shCount) {
          this.worldUniforms.uLampPos.value[i].set(lp.x, lp.y, lp.z);
          this.worldUniforms.uLampCol.value[i].setHex(lp.warm ? 0xffae4e : 0xcce2fa);
        }
        // Pick closest streetlamp slightly behind or overhead so its shadow of the car sweeps FAST forward!
        const relAlong = (lp.x - carX) * fwdX + (lp.z - carZ) * fwdZ;
        if (relAlong < 6 && relAlong > -34) {
          const d = Math.abs(relAlong + 6);
          if (d < bestShadowD) { bestShadowD = d; bestShadowLamp = lp; }
        }
      }

      if (bestShadowLamp && this.shadowsEnabled && this.shadowMode === 'dynamic') {
        const dx = bestShadowLamp.x - carX;
        const dy = Math.max(4.5, bestShadowLamp.y - carY);
        const dz = bestShadowLamp.z - carZ;
        const inv = 1 / Math.max(0.001, Math.hypot(dx, dy, dz));
        this.lampShadowLight.position.set(carX + dx * inv * 13, carY + dy * inv * 13, carZ + dz * inv * 13);
        this.lampShadowLight.target.position.set(carX, carY, carZ);
        this.lampShadowLight.target.updateMatrixWorld();
        this.lampShadowLight.color.setHex(bestShadowLamp.warm ? 0xffa638 : 0xd8ebff);
        const dH = Math.hypot(dx, dz);
        const fade = Math.max(0.25, 1 - dH / 34);
        this.lampShadowLight.intensity = 1.90 * (0.38 + 0.62 * fade);
      } else {
        this.lampShadowLight.intensity = 0.45;
      }

      if (nw) this.precipUniforms.uWarmPos.value.set(nw.x, nw.y - 0.4, nw.z);
      if (nc) this.precipUniforms.uCoolPos.value.set(nc.x, nc.y - 0.4, nc.z);
      for (let i = 0; i < this.pooledLights.length; i++) {
        const l = this.pooledLights[i];
        if (i < this.maxLights && i < this.sortedLampsBuf.length) {
          const lp = this.sortedLampsBuf[i];
          l.position.set(lp.x, lp.y - 0.55, lp.z);
          l.color.setHex(lp.warm ? 0xff9e2c : 0xd8ebff);
          l.intensity = lp.warm ? 24.0 : 22.0;
        } else l.intensity = 0;
      }
    }

    this.rainFallTime += dt * 16.5;
    this.precipUniforms.uTime.value = this.worldUniforms.uRippleTime.value;
    this.precipUniforms.uRainFall.value = this.rainFallTime;
    this.precipUniforms.uRainAdvect.value.set(carX, carY, carZ);
    this.precipUniforms.uCarPos.value.set(carX, carY, carZ);
    this.precipUniforms.uCarFwd.value.set(fwdX, 0, fwdZ);
    this.precipUniforms.uCarVel.value.set(fwdX * speedMs, 0, fwdZ * speedMs);

    this.skidCooldown -= dt;
    const leaveTracks = isDrifting || inPuddle || this.weather === 'snow' || brakeAmt > 0.72;
    if (leaveTracks && speedMs > 5 && this.skidCooldown <= 0) {
      this.skidCooldown = 0.042;
      const rgtX = Math.cos(carHeading), rgtZ = -Math.sin(carHeading);
      for (const side of [-0.835, 0.835]) {
        this.tmpSkidDummy.position.set(carX - fwdX * 1.35 + rgtX * side, carY + 0.025, carZ - fwdZ * 1.35 + rgtZ * side);
        this.tmpSkidDummy.rotation.set(0, carHeading, 0);
        this.tmpSkidDummy.scale.set(1, 1, Math.min(2.2, 0.9 + speedMs * 0.05));
        this.tmpSkidDummy.updateMatrix();
        this.skidIM.setMatrixAt(this.skidHead, this.tmpSkidDummy.matrix);
        this.skidHead = (this.skidHead + 1) % this.maxSkids;
      }
      this.skidIM.instanceMatrix.needsUpdate = true;
    }

    // Update zero-GC flying gravel, off-road soil & soft wet tire-spray plumes from actual wheel contact patches!
    this.updateDebrisParticles(dt, carX, carY, carZ, carHeading, speedMs, inPuddle, isDrifting, surfaceTag, brakeAmt);
    this.updateTireSpray(dt, carX, carY, carZ, carHeading, speedMs, inPuddle, wheelPatches);
  }

  private updateTireSpray(
    dt: number,
    carX: number,
    carY: number,
    carZ: number,
    carHeading: number,
    speedMs: number,
    inPuddle: boolean,
    wheelPatches?: Array<{ x: number; y: number; z: number; side: -1 | 1; isFront: boolean; radius: number; slipRatio: number }>
  ): void {
    const wetActive = this.weather === 'rain' || this.weather === 'foggy' || inPuddle;
    const snowActive = this.weather === 'snow';
    const fwdX = -Math.sin(carHeading), fwdZ = -Math.cos(carHeading);
    const rgtX = Math.cos(carHeading), rgtZ = -Math.sin(carHeading);
    const wetness = this.weather === 'clear' ? 0.0 : this.weather === 'foggy' ? 0.35 : inPuddle ? 1.0 : 0.72;
    const rate = (wetActive || snowActive) && speedMs > 3.0 && wetness > 0.05
      ? (inPuddle ? 44 : wetActive ? 26 : 24) * wetness * Math.min(1.85, speedMs / 12)
      : 0;
    this.sprayEmitAcc += dt * rate;
    const spMat = this.sprayIM.material as THREE.MeshBasicMaterial;
    spMat.color.setHex(snowActive ? 0xcad6e4 : 0x8e9cac);
    spMat.opacity = snowActive ? 0.24 : (inPuddle ? 0.22 : 0.16);

    const hasPatches = Boolean(wheelPatches && wheelPatches.length >= 4);
    while (this.sprayEmitAcc >= 1.0 && this.activeSprayMax > 0) {
      this.sprayEmitAcc -= 1.0;
      const i = this.sprayHead;
      this.sprayHead = (this.sprayHead + 1) % this.activeSprayMax;
      // Bias strongly to rear wheels; include light front-wheel mist at speed in puddles!
      const useFront = hasPatches && inPuddle && speedMs > 12 && Math.random() < 0.22;
      let ox: number, oy: number, oz: number, side: number, slipBoost = 0;
      if (hasPatches && wheelPatches) {
        const pickIdx = useFront ? (Math.random() < 0.5 ? 0 : 1) : (Math.random() < 0.5 ? 2 : 3);
        const wp = wheelPatches[pickIdx];
        side = wp.side;
        slipBoost = Math.min(0.6, wp.slipRatio * 0.8);
        ox = wp.x - fwdX * (wp.radius * 0.95) + rgtX * (side * 0.08) + (Math.random() - 0.5) * 0.14;
        oy = wp.y + 0.08 + Math.random() * 0.12;
        oz = wp.z - fwdZ * (wp.radius * 0.95) + rgtZ * (side * 0.08) + (Math.random() - 0.5) * 0.14;
      } else {
        side = Math.random() < 0.5 ? -0.84 : 0.84;
        ox = carX + rgtX * side - fwdX * 1.72 + (Math.random() - 0.5) * 0.18;
        oy = carY + 0.08 + Math.random() * 0.12;
        oz = carZ + rgtZ * side - fwdZ * 1.72 + (Math.random() - 0.5) * 0.18;
      }
      this.sprayPos[i * 3] = ox;
      this.sprayPos[i * 3 + 1] = oy;
      this.sprayPos[i * 3 + 2] = oz;
      const back = 2.8 + speedMs * (0.24 + slipBoost * 0.2) + Math.random() * 1.6;
      const spreadOut = side * (0.35 + Math.random() * 0.65);
      this.sprayVel[i * 3] = -fwdX * back + rgtX * spreadOut;
      this.sprayVel[i * 3 + 1] = (inPuddle ? 1.15 : snowActive ? 0.78 : 0.56) + Math.random() * 0.62;
      this.sprayVel[i * 3 + 2] = -fwdZ * back + rgtZ * spreadOut;
      this.sprayLife[i] = 0.28 + Math.random() * (inPuddle ? 0.34 : 0.24);
      this.sprayScale[i] = (useFront ? 0.42 : inPuddle ? 0.68 : snowActive ? 0.58 : 0.46) + Math.random() * 0.36;
    }

    let dirty = false;
    for (let i = 0; i < this.maxSpray; i++) {
      if (this.sprayLife[i] <= 0) continue;
      dirty = true;
      this.sprayLife[i] -= dt;
      if (this.sprayLife[i] <= 0) {
        this.tmpDummy.position.set(0, -100, 0);
        this.tmpDummy.scale.setScalar(0);
      } else {
        this.sprayPos[i * 3] += this.sprayVel[i * 3] * dt;
        this.sprayPos[i * 3 + 1] += this.sprayVel[i * 3 + 1] * dt;
        this.sprayPos[i * 3 + 2] += this.sprayVel[i * 3 + 2] * dt;
        this.sprayVel[i * 3 + 1] *= Math.exp(-3.4 * dt);
        const fade = Math.min(1, this.sprayLife[i] * 3.1);
        const expand = 1.0 + (1.0 - fade) * 1.05;
        this.tmpDummy.position.set(this.sprayPos[i * 3], this.sprayPos[i * 3 + 1], this.sprayPos[i * 3 + 2]);
        this.tmpDummy.rotation.set(-0.22, carHeading + (i % 7) * 0.42, (i % 5) * 0.62);
        this.tmpDummy.scale.set(this.sprayScale[i] * expand * (0.9 + (i % 3) * 0.22), this.sprayScale[i] * expand * 0.85, 1);
      }
      this.tmpDummy.updateMatrix();
      this.sprayIM.setMatrixAt(i, this.tmpDummy.matrix);
    }
    if (dirty) this.sprayIM.instanceMatrix.needsUpdate = true;
  }

  private updateDebrisParticles(
    dt: number,
    carX: number,
    carY: number,
    carZ: number,
    carHeading: number,
    speedMs: number,
    inPuddle: boolean,
    isDrifting: boolean,
    surfaceTag: 'road' | 'shoulder' | 'offroad',
    brakeAmt: number
  ): void {
    const fwdX = -Math.sin(carHeading), fwdZ = -Math.cos(carHeading);
    const rgtX = Math.cos(carHeading), rgtZ = -Math.sin(carHeading);

    // On rain asphalt, only sparse crushed grit chips fly (mist spray comes cleanly from sprayIM!)
    const baseRate = surfaceTag === 'offroad' ? 95 : surfaceTag === 'shoulder' ? 68 : inPuddle ? 4 : 6;
    const activity = Math.min(1.6, Math.max(0, (speedMs - 2.0) / 14.0) + (isDrifting ? 0.65 : 0) + (brakeAmt > 0.35 && speedMs > 6 ? 0.45 : 0));
    this.debrisEmitAcc += dt * baseRate * activity;
    let colorDirty = false;
    while (this.debrisEmitAcc >= 1.0 && speedMs > 2.0) {
      this.debrisEmitAcc -= 1.0;
      const i = this.debrisHead;
      this.debrisHead = (this.debrisHead + 1) % this.maxDebris;
      const wheelIdx = Math.random() < 0.72 ? (Math.random() < 0.5 ? 2 : 3) : (Math.random() < 0.5 ? 0 : 1);
      const sx = wheelIdx % 2 === 0 ? -0.82 : 0.82;
      const sz = wheelIdx < 2 ? -1.28 : 1.32;
      const px = carX + rgtX * sx + fwdX * sz + (Math.random() - 0.5) * 0.22;
      const py = carY + 0.08 + Math.random() * 0.06;
      const pz = carZ + rgtZ * sx + fwdZ * sz + (Math.random() - 0.5) * 0.22;

      const kick = 2.6 + speedMs * 0.22 + Math.random() * 2.4;
      const lift = surfaceTag === 'offroad' ? 1.8 + Math.random() * 2.6 : inPuddle ? 1.6 + Math.random() * 2.1 : 0.9 + Math.random() * 1.4;
      const sideSpread = (Math.random() - 0.5) * (surfaceTag === 'offroad' ? 2.6 : 1.4);

      this.debrisPos[i * 3] = px;
      this.debrisPos[i * 3 + 1] = py;
      this.debrisPos[i * 3 + 2] = pz;
      this.debrisVel[i * 3] = -fwdX * kick + rgtX * sideSpread;
      this.debrisVel[i * 3 + 1] = lift;
      this.debrisVel[i * 3 + 2] = -fwdZ * kick + rgtZ * sideSpread;
      this.debrisLife[i] = 0.28 + Math.random() * (surfaceTag === 'offroad' ? 0.52 : 0.34);

      if (inPuddle) {
        this.debrisScale[i] = 0.75 + Math.random() * 0.85;
        this.tmpColor.setHex(Math.random() < 0.5 ? 0x62748a : 0x4b5c72);
      } else if (surfaceTag === 'offroad') {
        this.debrisScale[i] = 0.95 + Math.random() * 1.45;
        this.tmpColor.setHex(Math.random() < 0.55 ? 0x4c3624 : 0x38281a);
      } else if (surfaceTag === 'shoulder') {
        this.debrisScale[i] = 0.70 + Math.random() * 0.95;
        this.tmpColor.setHex(Math.random() < 0.5 ? 0x5c4c3b : 0x4a4a4c);
      } else {
        // Road crushed wet-granite gravel grit!
        this.debrisScale[i] = 0.45 + Math.random() * 0.55;
        this.tmpColor.setHex(Math.random() < 0.5 ? 0x4b4e54 : 0x2e3136);
      }
      this.debrisIM.setColorAt(i, this.tmpColor);
      colorDirty = true;
    }
    if (colorDirty && this.debrisIM.instanceColor) {
      this.debrisIM.instanceColor.needsUpdate = true;
    }

    let matDirty = false;
    for (let i = 0; i < this.maxDebris; i++) {
      if (this.debrisLife[i] <= 0) continue;
      matDirty = true;
      this.debrisLife[i] -= dt;
      if (this.debrisLife[i] <= 0) {
        this.tmpDummy.position.set(0, -100, 0);
        this.tmpDummy.scale.setScalar(0);
      } else {
        this.debrisVel[i * 3 + 1] -= 9.8 * dt;
        this.debrisPos[i * 3] += this.debrisVel[i * 3] * dt;
        this.debrisPos[i * 3 + 1] += this.debrisVel[i * 3 + 1] * dt;
        this.debrisPos[i * 3 + 2] += this.debrisVel[i * 3 + 2] * dt;
        const fade = Math.min(1, this.debrisLife[i] * 3.8);
        this.tmpDummy.position.set(this.debrisPos[i * 3], this.debrisPos[i * 3 + 1], this.debrisPos[i * 3 + 2]);
        this.tmpDummy.rotation.set(this.debrisLife[i] * 9, this.debrisLife[i] * 6, 0);
        this.tmpDummy.scale.setScalar(this.debrisScale[i] * fade);
      }
      this.tmpDummy.updateMatrix();
      this.debrisIM.setMatrixAt(i, this.tmpDummy.matrix);
    }
    if (matDirty) this.debrisIM.instanceMatrix.needsUpdate = true;
  }

  public dispose(): void {
    this.reset();
    this.reflectionRT.dispose();
    const sharedGeos: Array<THREE.BufferGeometry | null | undefined> = [
      this.poleGeo, this.spruceTrunkGeo, this.spruceFoliageGeo, this.spruceCoreGeo,
      this.borealTrunkGeo, this.borealFoliageGeo,
      this.alderTrunkGeo, this.alderFoliageGeo, this.shrubGeo, this.grassClumpGeo,
      this.rockGeo, this.coneGeo, this.lampLensGeo,
      this.postGeo, this.signPostGeo, this.catsEyeGeo, this.wBeamUnitGeo,
      this.reflectorGeo, this.chevronGeo,
      this.phStumpGeo, this.phDeadLogGeo, this.phBarrierGeo,
      ...this.phRockVariants.map((rv) => rv.geo),
      ...this.phSaplingParts.map((sp) => sp.geo),
      this.rainMesh?.geometry, this.snowMesh?.geometry, this.mistMesh?.geometry,
      this.skidIM?.geometry, this.debrisIM?.geometry, this.sprayIM?.geometry,
      this.skyMesh?.geometry,
    ];
    for (const g of sharedGeos) g?.dispose();

    const sharedMats: Array<THREE.Material | null | undefined> = [
      this.roadMat, this.shoulderMat, this.barkMat, this.birchBarkMat,
      this.spruceMat, this.spruceCoreMat, this.leafMat, this.grassMat, this.rockMat,
      this.poleMat, this.guardrailWoodMat, this.guardrailPostMat, this.chevronMat,
      this.markerPostMat, this.markerReflectorMat, this.warmBulbMat, this.coolBulbMat,
      this.warmConeMat, this.coolConeMat, this.wireMat,
      this.phStumpMat, this.phDeadLogMat, this.phBarrierMat,
      ...this.phRockVariants.map((rv) => rv.mat),
      ...this.phSaplingParts.map((sp) => sp.mat),
      this.rainMesh?.material as THREE.Material,
      this.snowMesh?.material as THREE.Material,
      this.mistMesh?.material as THREE.Material,
      this.skidIM?.material as THREE.Material,
      this.debrisIM?.material as THREE.Material,
      this.sprayIM?.material as THREE.Material,
      this.skyMesh?.material as THREE.Material,
    ];
    for (const m of sharedMats) {
      if (!m) continue;
      const std = m as THREE.MeshStandardMaterial;
      std.map?.dispose(); std.normalMap?.dispose(); std.roughnessMap?.dispose(); std.emissiveMap?.dispose();
      m.dispose();
    }

    this.scene.remove(this.rainMesh);
    this.scene.remove(this.snowMesh);
    this.scene.remove(this.mistMesh);
    this.scene.remove(this.skidIM);
    this.scene.remove(this.debrisIM);
    this.scene.remove(this.sprayIM);
    this.scene.remove(this.skyMesh);
    this.scene.remove(this.lampShadowLight);
    this.scene.remove(this.lampShadowLight.target);
    this.scene.remove(this.moonLight);
    this.scene.remove(this.moonLight.target);
    this.scene.remove(this.hemiLight);
    for (const l of this.pooledLights) this.scene.remove(l);
  }
}
