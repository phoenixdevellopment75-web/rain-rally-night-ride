import * as THREE from 'three';
import type { BlinkerMode, PaintFinish, TuningConfig, WeatherMode } from '../types';
import { DEFAULT_TUNING } from '../types';
import {
  createAlcantaraPbr,
  createBrushedAluTexture,
  createCarbonFiberPbr,
  createClothWeavePbr,
  createCorvetteEmblemTexture,
  createLeatherPbr,
  createPlasticGrainPbr,
} from '../world/textures';
import { CORVETTE_CONFIG } from './carModel';
import type { PhysicsState } from './physics';

export interface LampSweepSample {
  warmLocal: THREE.Vector3;
  warmWeight: number;
  coolLocal: THREE.Vector3;
  coolWeight: number;
}

function finishToCockpitPaint(finish: PaintFinish): {
  metalness: number; roughness: number; clearcoat: number; clearcoatRoughness: number; envMapIntensity: number;
} {
  switch (finish) {
    case 'gloss': return { metalness: 0.10, roughness: 0.22, clearcoat: 0.9, clearcoatRoughness: 0.07, envMapIntensity: 0.72 };
    case 'matte': return { metalness: 0.06, roughness: 0.82, clearcoat: 0.0, clearcoatRoughness: 0.6, envMapIntensity: 0.22 };
    case 'satin': return { metalness: 0.36, roughness: 0.48, clearcoat: 0.16, clearcoatRoughness: 0.38, envMapIntensity: 0.48 };
    case 'pearl': return { metalness: 0.40, roughness: 0.28, clearcoat: 0.82, clearcoatRoughness: 0.10, envMapIntensity: 0.68 };
    case 'chrome': return { metalness: 0.96, roughness: 0.09, clearcoat: 0.6, clearcoatRoughness: 0.05, envMapIntensity: 0.90 };
    default: return { metalness: 0.76, roughness: 0.22, clearcoat: 0.86, clearcoatRoughness: 0.06, envMapIntensity: 0.68 };
  }
}

/**
 * Showroom-grade fully sealed Tuatara/hypercar-inspired cockpit paired 1:1 with the real aligned
 * Corvette C7 Stingray hood & front fenders (carModel.cockpitHoodGroup):
 * - Completely sealed cabin tub (floorpan, tall firewall, side rocker sills, kick panels, rear bulkhead & parcel shelf)
 *   — ZERO road leaks visible from any camera yaw/pitch!
 * - BOTH sculpted sports bucket seats (driver left & passenger right) with curved bolsters, ribbed Alcantara inserts,
 *   harness pass-through wings, headrests & slide rails!
 * - Full-size 37.2 cm GT D-shaped steering wheel (R = 0.186 m) with contoured 9:15 thumb grips,
 *   convex teardrop airbag hub, wide beveled brushed-titanium spokes & column paddles
 * - Twin-pod overhanging arched leather/carbon binnacle housing real uploaded VDO RPM & Heritage Speedometer dials,
 *   center vertical OLED telemetry screen, shift-light bar & Turbo / Temp / Fuel auxiliary mini-pods
 * - Redesigned OEM-inspired brushed-titanium & piano-glass head unit (768x384 VFD/OLED UI, presets, EQ waveform,
 *   physical backlit micro-buttons & dual knurled rotary dials with halo rings!)
 * - Exposed machined H-pattern gated manual gear shifter + recessed pull-up handbrake lever
 * - Contoured ExtrudeGeometry door cards (speaker grilles, switch pods, padded armrests, metal pulls, ambient LED strips)
 * - Overhead dome/map console with subtle amber pin-lights & receiveShadow enabled across cabin surfaces
 *   so passing streetlights & moonlight sweep real light and shadows across the cockpit!
 */
export class CockpitRig {
  public readonly root = new THREE.Group();
  private readonly driverX = CORVETTE_CONFIG.steeringWheelAnchor.x; // -0.387m

  private wheelPivot = new THREE.Group();
  private paddleLeft!: THREE.Mesh;
  private paddleRight!: THREE.Mesh;
  private shifterPivot = new THREE.Group();
  private handbrakePivot = new THREE.Group();
  private turnStalkPivot = new THREE.Group();
  private wiperStalkPivot = new THREE.Group();
  private throttlePedalPivot = new THREE.Group();
  private brakePedalPivot = new THREE.Group();
  private clutchPedalPivot = new THREE.Group();

  // Real analog gauge needles & backlit materials (from Gauges+Collection.zip)
  private rpmNeedle = new THREE.Group();
  private spdNeedle = new THREE.Group();
  private turboNeedle = new THREE.Group();
  private tempNeedle = new THREE.Group();
  private fuelNeedle = new THREE.Group();
  private gaugeFaceMats: THREE.MeshStandardMaterial[] = [];
  private gaugeTextures: THREE.Texture[] = [];
  private shiftLeds: THREE.MeshBasicMaterial[] = [];
  private shiftSmoothRpm = 820;
  private boostSmooth = 0.15;

  // Center vertical OLED telemetry screen
  private clusterCanvas: HTMLCanvasElement;
  private clusterCtx: CanvasRenderingContext2D;
  private clusterTex: THREE.CanvasTexture;
  private lastClusterKey = '';

  // High-res OEM VFD/OLED audio head unit
  private retroCanvas: HTMLCanvasElement;
  private retroCtx: CanvasRenderingContext2D;
  private retroTex: THREE.CanvasTexture;
  private lastRetroStamp = -1;

  // Swaying spruce charm
  private charmPivot = new THREE.Group();
  private charmAngle = 0;
  private charmVel = 0;

  // Wipers & glass rain shaders
  private wiperLeftPivot = new THREE.Group();
  private wiperRightPivot = new THREE.Group();
  public wiperPhase = 0;
  private wiperAngle = 0;
  private prevWiperAngle = 0;
  private wetTrailL = 1.0;
  private wetTrailR = 1.0;
  private wsFlowUp = 0;
  private wsFlowDown = 0;
  private sideFlowBack = 0;
  private sideFlowDown = 0;
  private shiftPaddleTimer = 0;
  private shiftPaddleSide = 1;
  private weather: WeatherMode = 'rain';

  // Cockpit lighting rig
  private sweepWarmLight!: THREE.PointLight;
  private sweepCoolLight!: THREE.PointLight;
  private clusterBounceLight!: THREE.PointLight;
  private consoleLight!: THREE.PointLight;
  private mapPinLight!: THREE.PointLight;
  private ambientFill!: THREE.HemisphereLight;
  private moonRimDir!: THREE.DirectionalLight;

  // Painted mirror shells (synced to car tuning!)
  private paintMat!: THREE.MeshPhysicalMaterial;
  private ambientStripMat!: THREE.MeshBasicMaterial;

  // Live mirrors
  private rearRT: THREE.WebGLRenderTarget;
  private sideRT: THREE.WebGLRenderTarget;
  private rightSideRT: THREE.WebGLRenderTarget;
  private mirrorCam = new THREE.PerspectiveCamera(40, 2.8, 0.25, 160);
  private sideMirrorCam = new THREE.PerspectiveCamera(46, 1.55, 0.25, 140);
  private mirrorRoundRobin = 0;

  private emblemTex: THREE.CanvasTexture;

  private glassUniforms = {
    uTime: { value: 0 },
    uSpeed: { value: 0 },
    uFlowUp: { value: 0 },
    uFlowDown: { value: 0 },
    uClearTrailL: { value: 0 },
    uClearTrailR: { value: 0 },
    uWiperAng: { value: 0 },
    uRainAmt: { value: 1.0 },
    uFogAmt: { value: 0.0 },
    uSnowAmt: { value: 0.0 },
    uWarmTint: { value: 0.35 },
    uCoolTint: { value: 0.25 },
  };
  private sideGlassUniforms = {
    uTime: { value: 0 },
    uSpeed: { value: 0 },
    uFlowBack: { value: 0 },
    uFlowDown: { value: 0 },
    uRainAmt: { value: 1.0 },
    uFogAmt: { value: 0.0 },
    uSnowAmt: { value: 0.0 },
    uWarmTint: { value: 0.35 },
    uCoolTint: { value: 0.25 },
  };

  // Rich tactile PBR materials
  private leatherMat!: THREE.MeshStandardMaterial;
  private alcantaraMat!: THREE.MeshStandardMaterial;
  private clothMat!: THREE.MeshStandardMaterial;
  private carbonMat!: THREE.MeshStandardMaterial;
  private plasticMat!: THREE.MeshStandardMaterial;
  private pianoBlackMat!: THREE.MeshPhysicalMaterial;
  private brushedAluMat!: THREE.MeshStandardMaterial;
  private darkMetalMat!: THREE.MeshStandardMaterial;
  private chromeMat!: THREE.MeshStandardMaterial;
  private speakerMeshMat!: THREE.MeshStandardMaterial;
  private stitchMat!: THREE.MeshBasicMaterial;
  private redAccentMat!: THREE.MeshStandardMaterial;
  private glassMat!: THREE.MeshPhysicalMaterial;

  constructor(mirrorSize = 160) {
    this.rearRT = new THREE.WebGLRenderTarget(Math.round(mirrorSize * 1.45), Math.round(mirrorSize * 0.52), {
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    this.sideRT = new THREE.WebGLRenderTarget(mirrorSize, Math.round(mirrorSize * 0.66), {
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });
    this.rightSideRT = new THREE.WebGLRenderTarget(mirrorSize, Math.round(mirrorSize * 0.66), {
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    });

    this.clusterCanvas = document.createElement('canvas');
    this.clusterCanvas.width = 384;
    this.clusterCanvas.height = 512;
    this.clusterCtx = this.clusterCanvas.getContext('2d')!;
    this.clusterTex = new THREE.CanvasTexture(this.clusterCanvas);
    this.clusterTex.colorSpace = THREE.SRGBColorSpace;
    this.clusterTex.anisotropy = 4;

    this.retroCanvas = document.createElement('canvas');
    this.retroCanvas.width = 768;
    this.retroCanvas.height = 384;
    this.retroCtx = this.retroCanvas.getContext('2d')!;
    this.retroTex = new THREE.CanvasTexture(this.retroCanvas);
    this.retroTex.colorSpace = THREE.SRGBColorSpace;
    this.retroTex.anisotropy = 8;

    this.emblemTex = createCorvetteEmblemTexture();

    this.initMaterials();
    this.buildSealedTubAndDualSeats();
    this.buildSculptedDashboard();
    this.buildBinnacleAndGauges();
    this.buildWaterfallAndHeadUnit();
    this.buildDoorCardsAndOverhead();
    this.buildPedalBox();
    this.buildFullSizeGTWheelAndStalks();
    this.buildCanopyGlassAndWipers();
    this.buildMirrorsAndCharm();
    this.buildCabinLights();
    this.enableShadowReception();
    this.applyTuning(DEFAULT_TUNING);
  }

  private createSpeakerGrilleTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas'); c.width = 128; c.height = 128;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#181b20';
    ctx.fillRect(0, 0, 128, 128);
    ctx.fillStyle = '#07090b';
    for (let y = 4; y < 128; y += 8) {
      for (let x = ((y / 8) % 2) * 4 + 4; x < 128; x += 8) {
        ctx.beginPath(); ctx.arc(x, y, 2.3, 0, Math.PI * 2); ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 2);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  private initMaterials(): void {
    const leather = createLeatherPbr();
    leather.map.repeat.set(3, 3);
    leather.normalMap.repeat.set(3, 3);
    leather.roughnessMap.repeat.set(3, 3);

    const alcantara = createAlcantaraPbr();
    alcantara.map.repeat.set(4, 4);
    alcantara.normalMap.repeat.set(4, 4);

    const cloth = createClothWeavePbr();
    cloth.map.repeat.set(7, 7);
    cloth.normalMap.repeat.set(7, 7);
    cloth.roughnessMap.repeat.set(7, 7);

    const carbon = createCarbonFiberPbr();
    carbon.map.repeat.set(7, 7);
    carbon.normalMap.repeat.set(7, 7);
    carbon.roughnessMap.repeat.set(7, 7);

    const plastic = createPlasticGrainPbr();
    plastic.map.repeat.set(4, 4);
    plastic.normalMap.repeat.set(4, 4);

    const aluTex = createBrushedAluTexture();
    aluTex.repeat.set(2, 2);

    this.leatherMat = new THREE.MeshStandardMaterial({
      map: leather.map, normalMap: leather.normalMap, roughnessMap: leather.roughnessMap,
      normalScale: new THREE.Vector2(0.24, 0.24), color: 0x1e2127, roughness: 0.84, metalness: 0.03, envMapIntensity: 0.22,
    });
    this.alcantaraMat = new THREE.MeshStandardMaterial({
      map: alcantara.map, normalMap: alcantara.normalMap,
      normalScale: new THREE.Vector2(0.65, 0.65), color: 0x191b20, roughness: 0.96, metalness: 0.0, envMapIntensity: 0.09,
    });
    this.clothMat = new THREE.MeshStandardMaterial({
      map: cloth.map, normalMap: cloth.normalMap, roughnessMap: cloth.roughnessMap,
      normalScale: new THREE.Vector2(0.75, 0.75), color: 0x20242c, roughness: 0.94, metalness: 0.0, envMapIntensity: 0.11,
    });
    this.carbonMat = new THREE.MeshStandardMaterial({
      map: carbon.map, normalMap: carbon.normalMap, roughnessMap: carbon.roughnessMap,
      normalScale: new THREE.Vector2(0.18, 0.18), color: 0x262a32, roughness: 0.68, metalness: 0.20, envMapIntensity: 0.18,
    });
    this.plasticMat = new THREE.MeshStandardMaterial({
      map: plastic.map, normalMap: plastic.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32), color: 0x171a20, roughness: 0.82, metalness: 0.05, envMapIntensity: 0.14,
    });
    this.pianoBlackMat = new THREE.MeshPhysicalMaterial({
      color: 0x090b0f, roughness: 0.14, metalness: 0.08, clearcoat: 1.0, clearcoatRoughness: 0.08, envMapIntensity: 0.55,
    });
    this.brushedAluMat = new THREE.MeshStandardMaterial({
      map: aluTex, color: 0x9aa4b2, roughness: 0.32, metalness: 0.88, envMapIntensity: 0.65,
    });
    this.darkMetalMat = new THREE.MeshStandardMaterial({
      color: 0x13161b, roughness: 0.44, metalness: 0.72, envMapIntensity: 0.32,
    });
    this.chromeMat = new THREE.MeshStandardMaterial({
      color: 0xd4dde8, roughness: 0.12, metalness: 0.96, envMapIntensity: 0.88,
    });
    this.speakerMeshMat = new THREE.MeshStandardMaterial({
      map: this.createSpeakerGrilleTexture(), roughness: 0.58, metalness: 0.62, envMapIntensity: 0.28,
    });
    this.stitchMat = new THREE.MeshBasicMaterial({ color: 0xe64d36 });
    this.redAccentMat = new THREE.MeshStandardMaterial({
      color: 0xd93a28, roughness: 0.48, metalness: 0.10, envMapIntensity: 0.28,
    });
    this.ambientStripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0x5da4ff).multiplyScalar(1.3) });
    this.paintMat = new THREE.MeshPhysicalMaterial({
      color: 0x8f1a1f, roughness: 0.22, metalness: 0.76, clearcoat: 0.86, clearcoatRoughness: 0.06, envMapIntensity: 0.72,
    });
    this.glassMat = new THREE.MeshPhysicalMaterial({
      color: 0xaec6df, transparent: true, opacity: 0.08, roughness: 0.08, metalness: 0.0,
      depthWrite: false, envMapIntensity: 0.20,
    });
  }

  public applyTuning(tuning: TuningConfig): void {
    const fp = finishToCockpitPaint(tuning.carFinish);
    this.paintMat.color.set(tuning.carColor);
    this.paintMat.metalness = fp.metalness;
    this.paintMat.roughness = fp.roughness;
    this.paintMat.clearcoat = fp.clearcoat;
    this.paintMat.clearcoatRoughness = fp.clearcoatRoughness;
    this.paintMat.envMapIntensity = fp.envMapIntensity;
    this.paintMat.needsUpdate = true;
  }

  private enableShadowReception(): void {
    // Allow moonlight & passing streetlamp shadows to sweep visibly across interior dash, wheel, seats & console!
    this.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material !== this.glassMat) {
        const m = obj.material as THREE.Material;
        if (!m.transparent) obj.receiveShadow = true;
      }
    });
  }

  /**
   * 100% hermetically sealed cockpit tub (zero road leaks from ANY camera yaw/pitch!)
   * + BOTH sculpted sports bucket seats (driver left & passenger right)!
   */
  private buildSealedTubAndDualSeats(): void {
    // Wide solid lower carpet floorpan spanning past outer door sills & firewall-to-trunk!
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.08, 2.25), this.alcantaraMat);
    floor.position.set(0, 0.24, -0.02);
    this.root.add(floor);

    // Tall sealed front firewall bulkhead extending up under cowl & past A-pillar feet (blocks ALL road ahead!)
    const firewall = new THREE.Mesh(new THREE.BoxGeometry(1.94, 0.78, 0.12), this.plasticMat);
    firewall.position.set(0, 0.56, -0.84);
    this.root.add(firewall);

    // Under-dash continuous cowl sealing tray tucked cleanly BELOW real Corvette hood line!
    const cowlShelf = new THREE.Mesh(new THREE.BoxGeometry(1.88, 0.06, 0.42), this.plasticMat);
    cowlShelf.position.set(0, 0.742, -0.78);
    this.root.add(cowlShelf);

    // Solid outer lower rocker tubs & footwell kick panels on BOTH sides (closes door-bottom & A-pillar gaps!)
    for (const side of [-1, 1] as const) {
      const rocker = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.36, 2.15), this.plasticMat);
      rocker.position.set(side * 0.85, 0.38, 0.0);
      // Lower kick panel tucked cleanly BELOW the contoured Alcantara window sill (zero protruding box!)
      const kick = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.44, 0.46), this.plasticMat);
      kick.position.set(side * 0.82, 0.50, -0.66);
      const sillOuter = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.46, 1.98), this.alcantaraMat);
      sillOuter.position.set(side * 0.87, 0.48, 0.08);
      this.root.add(rocker, kick, sillOuter);
    }

    // Sealed rear bulkhead & parcel shelf closing rear cabin completely
    const rearWall = new THREE.Mesh(new THREE.BoxGeometry(1.94, 1.12, 0.14), this.alcantaraMat);
    rearWall.position.set(0, 0.78, 0.90);
    const parcelShelf = new THREE.Mesh(new THREE.BoxGeometry(1.86, 0.08, 0.36), this.alcantaraMat);
    parcelShelf.position.set(0, 0.90, 0.76);
    this.root.add(rearWall, parcelShelf);

    // Subtle contoured rubber floor mats under driver & passenger footwells
    for (const side of [-1, 1] as const) {
      const mat = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.012, 0.68), this.plasticMat);
      mat.position.set(side * 0.39, 0.286, -0.34);
      this.root.add(mat);
    }

    // Smooth organic sculpted sports bucket seats (driver left & passenger right — bevelled ExtrudeGeometry, NO boxes!)
    const buildBucketSeat = (sx: number) => {
      const seatGrp = new THREE.Group();
      seatGrp.position.set(sx, 0.30, 0.22);

      // Brushed-alloy slide rails bolted to floorpan
      for (const rs of [-0.17, 0.17]) {
        const rail = new THREE.Mesh(new THREE.CylinderGeometry(0.015, 0.015, 0.54, 10), this.brushedAluMat);
        rail.rotation.x = Math.PI / 2;
        rail.position.set(rs, 0.016, -0.02);
        seatGrp.add(rail);
      }

      // Curved seat base pan (smooth rounded bevel profile)
      const baseSh = new THREE.Shape();
      baseSh.moveTo(-0.19, -0.04); baseSh.quadraticCurveTo(0, -0.06, 0.19, -0.04);
      baseSh.quadraticCurveTo(0.22, 0.03, 0.19, 0.07);
      baseSh.quadraticCurveTo(0, 0.055, -0.19, 0.07);
      baseSh.quadraticCurveTo(-0.22, 0.03, -0.19, -0.04);
      const baseGeo = new THREE.ExtrudeGeometry(baseSh, { depth: 0.44, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.018, bevelSegments: 4, curveSegments: 16 });
      baseGeo.translate(0, 0, -0.22);
      const cushion = new THREE.Mesh(baseGeo, this.leatherMat);
      cushion.position.set(0, 0.095, -0.04);
      cushion.rotation.x = -0.10;
      seatGrp.add(cushion);

      // Ribbed Alcantara center seat insert pads
      for (let r = 0; r < 4; r++) {
        const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 0.25, 10), this.clothMat);
        rib.rotation.z = Math.PI / 2;
        rib.scale.set(0.45, 1, 1);
        rib.position.set(0, 0.156 - r * 0.009, -0.18 + r * 0.09);
        seatGrp.add(rib);
      }

      // Unified reclining racing shell backrest (+rotation.x reclines +Y cleanly backward toward +Z!)
      const seatBackGrp = new THREE.Group();
      seatBackGrp.position.set(0, 0.12, 0.15);
      seatBackGrp.rotation.x = 0.20;

      const bkSh = new THREE.Shape();
      bkSh.moveTo(-0.20, 0.0);
      bkSh.quadraticCurveTo(-0.23, 0.20, -0.20, 0.40);
      bkSh.quadraticCurveTo(-0.21, 0.50, -0.13, 0.58);
      bkSh.quadraticCurveTo(-0.10, 0.64, -0.095, 0.74);
      bkSh.quadraticCurveTo(0, 0.80, 0.095, 0.74);
      bkSh.quadraticCurveTo(0.10, 0.64, 0.13, 0.58);
      bkSh.quadraticCurveTo(0.21, 0.50, 0.20, 0.40);
      bkSh.quadraticCurveTo(0.23, 0.20, 0.20, 0.0);
      bkSh.closePath();
      const bkGeo = new THREE.ExtrudeGeometry(bkSh, { depth: 0.065, bevelEnabled: true, bevelThickness: 0.026, bevelSize: 0.015, bevelSegments: 4, curveSegments: 18 });
      bkGeo.translate(0, 0, -0.032);
      seatBackGrp.add(new THREE.Mesh(bkGeo, this.leatherMat));

      // Soft Alcantara ribbed spine pads flush on front face of backrest
      for (let r = 0; r < 5; r++) {
        const rib = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.026, 0.24, 10), this.alcantaraMat);
        rib.rotation.z = Math.PI / 2;
        rib.scale.set(0.45, 1, 1);
        rib.position.set(0, 0.12 + r * 0.090, -0.048);
        seatBackGrp.add(rib);
      }

      // Smooth rounded side bolsters hugging BOTH flanks of backrest (zero gaps!)
      for (const s of [-1, 1] as const) {
        const bPts = [
          new THREE.Vector3(s * 0.215, 0.04, -0.04),
          new THREE.Vector3(s * 0.228, 0.24, -0.06),
          new THREE.Vector3(s * 0.215, 0.46, -0.05),
          new THREE.Vector3(s * 0.165, 0.58, -0.03),
        ];
        seatBackGrp.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bPts), 18, 0.042, 12, false), this.leatherMat));

        // Base cushion lower thigh bolsters
        const cPts = [
          new THREE.Vector3(s * 0.220, 0.11, -0.22),
          new THREE.Vector3(s * 0.228, 0.13, 0.0),
          new THREE.Vector3(s * 0.218, 0.13, 0.16),
        ];
        seatGrp.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(cPts), 12, 0.042, 10, false), this.leatherMat));
      }

      // Sculpted headrest pillow & brushed-alloy harness bezel attached directly to seatBackGrp!
      const headPad = new THREE.Mesh(new THREE.SphereGeometry(0.088, 16, 12), this.clothMat);
      headPad.scale.set(1.08, 0.85, 0.36);
      headPad.position.set(0, 0.695, -0.048);
      const harnessRing = new THREE.Mesh(new THREE.TorusGeometry(0.042, 0.007, 8, 22), this.brushedAluMat);
      harnessRing.scale.set(1.55, 0.50, 1.0);
      harnessRing.position.set(0, 0.565, -0.056);
      seatBackGrp.add(headPad, harnessRing);

      seatGrp.add(seatBackGrp);

      this.root.add(seatGrp);
    };

    buildBucketSeat(this.driverX);
    buildBucketSeat(-this.driverX); // Passenger RIGHT seat!
  }

  /**
   * Sculpted boomerang dashboard wing wrapping seamlessly side-to-side into door cards + lower knee bolsters
   * + twin 7-vane louvered defroster vents!
   */
  private buildSculptedDashboard(): void {
    // Smooth wide wraparound parabolic upper dash deck (reaches flush out to x = ±0.86 & forward under windshield!)
    const deckGeo = new THREE.BoxGeometry(1.74, 0.12, 0.64, 30, 2, 10);
    const dp = deckGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < dp.count; i++) {
      const x = dp.getX(i);
      const y = dp.getY(i);
      const z = dp.getZ(i);
      const ax = Math.abs(x) / 0.87;
      const zn = (z + 0.32) / 0.64;
      const bowZ = -0.18 * (1 - ax * ax);
      const archY = Math.cos(ax * Math.PI * 0.46) * 0.032;
      const frontSlope = -(1 - zn) * 0.038;
      const bevelLip = zn > 0.85 && y < 0 ? 0.025 : 0;
      dp.setXYZ(i, x, y + archY + frontSlope + bevelLip, z + bowZ);
    }
    deckGeo.computeVertexNormals();
    const upperDeck = new THREE.Mesh(deckGeo, this.alcantaraMat);
    upperDeck.position.set(0, 0.728, -0.58);
    this.root.add(upperDeck);

    // Sculpted lower leather fascia beam & contoured knee bolsters closing dash straight into firewall!
    const fasciaGeo = new THREE.BoxGeometry(1.72, 0.28, 0.34, 28, 4, 2);
    const fp = fasciaGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < fp.count; i++) {
      const x = fp.getX(i);
      const ax = Math.abs(x) / 0.86;
      fp.setZ(i, fp.getZ(i) - 0.11 * (1 - ax * ax));
    }
    fasciaGeo.computeVertexNormals();
    const fascia = new THREE.Mesh(fasciaGeo, this.leatherMat);
    fascia.position.set(0, 0.605, -0.55);
    this.root.add(fascia);

    // Padded contoured lower knee bolsters on driver & passenger sides (beveled rounded profile, no sharp boxes!)
    const bolSh = new THREE.Shape();
    bolSh.moveTo(-0.28, -0.072);
    bolSh.quadraticCurveTo(0, -0.088, 0.28, -0.072);
    bolSh.quadraticCurveTo(0.31, 0, 0.28, 0.072);
    bolSh.quadraticCurveTo(0, 0.088, -0.28, 0.072);
    bolSh.quadraticCurveTo(-0.31, 0, -0.28, -0.072);
    const bolGeo = new THREE.ExtrudeGeometry(bolSh, {
      depth: 0.22, bevelEnabled: true, bevelThickness: 0.028, bevelSize: 0.016, bevelSegments: 4, curveSegments: 16,
    });
    bolGeo.translate(0, 0, -0.11);
    for (const side of [-1, 1] as const) {
      const bolster = new THREE.Mesh(bolGeo, this.leatherMat);
      bolster.position.set(side * 0.44, 0.495, -0.56);
      bolster.rotation.x = 0.26;
      this.root.add(bolster);
    }

    // Subtle crisp ice-blue ambient fiber strip tracing left & right dashboard wings
    for (const side of [-1, 1] as const) {
      const pts: THREE.Vector3[] = [];
      const x0 = side < 0 ? -0.80 : -0.09;
      const x1 = side < 0 ? -0.66 : 0.80;
      for (let i = 0; i <= 14; i++) {
        const x = THREE.MathUtils.lerp(x0, x1, i / 14);
        const t = x / 0.80;
        const z = -0.40 - 0.11 * (1 - t * t);
        const y = 0.728 + Math.cos(Math.abs(t) * Math.PI * 0.46) * 0.022;
        pts.push(new THREE.Vector3(x, y, z));
      }
      this.root.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 18, 0.0028, 6, false), this.ambientStripMat));
    }

    // Twin sculpted corner 7-vane louvered defroster vents (beveled rounded bezels!)
    const cvSh = new THREE.Shape();
    cvSh.moveTo(-0.056, -0.105);
    cvSh.quadraticCurveTo(0, -0.128, 0.056, -0.105);
    cvSh.quadraticCurveTo(0.068, 0, 0.056, 0.105);
    cvSh.quadraticCurveTo(0, 0.128, -0.056, 0.105);
    cvSh.quadraticCurveTo(-0.068, 0, -0.056, -0.105);
    const cvGeo = new THREE.ExtrudeGeometry(cvSh, {
      depth: 0.016, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.005, bevelSegments: 3, curveSegments: 14,
    });
    cvGeo.rotateX(Math.PI / 2);
    for (const side of [-1, 1] as const) {
      const ventGrp = new THREE.Group();
      ventGrp.position.set(side * 0.68, 0.785, -0.50);
      ventGrp.rotation.y = side * -0.26;
      ventGrp.rotation.x = 0.10;
      const surround = new THREE.Mesh(cvGeo, this.brushedAluMat);
      surround.position.y = 0.004;
      ventGrp.add(surround);
      const recess = new THREE.Mesh(new THREE.BoxGeometry(0.098, 0.016, 0.215), this.darkMetalMat);
      recess.position.y = 0.004;
      ventGrp.add(recess);
      for (let v = 0; v < 7; v++) {
        const slat = new THREE.Mesh(new THREE.CylinderGeometry(0.0032, 0.0032, 0.092, 6), this.brushedAluMat);
        slat.rotation.z = Math.PI / 2;
        slat.scale.set(1.0, 1.0, 2.2);
        slat.position.set(0, 0.011, -0.084 + v * 0.028);
        slat.rotation.x = 0.42;
        ventGrp.add(slat);
      }
      this.root.add(ventGrp);
    }

    // Passenger-side sculpted curved matte carbon wing inlay + contoured brushed-alloy trim bar & grab bow
    const pSh = new THREE.Shape();
    pSh.moveTo(-0.26, -0.036);
    pSh.quadraticCurveTo(-0.04, -0.052, 0.25, -0.028);
    pSh.quadraticCurveTo(0.28, 0.008, 0.24, 0.042);
    pSh.quadraticCurveTo(0.02, 0.054, -0.25, 0.034);
    pSh.quadraticCurveTo(-0.28, 0.0, -0.26, -0.036);
    const pGeo = new THREE.ExtrudeGeometry(pSh, {
      depth: 0.016, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.004, bevelSegments: 3, curveSegments: 16,
    });
    const pInlay = new THREE.Mesh(pGeo, this.carbonMat);
    pInlay.position.set(0.45, 0.692, -0.415);
    pInlay.rotation.y = -0.16;
    const pRailPts = [
      new THREE.Vector3(0.20, 0.728, -0.436),
      new THREE.Vector3(0.44, 0.742, -0.398),
      new THREE.Vector3(0.68, 0.728, -0.362),
    ];
    const pLine = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pRailPts), 16, 0.0048, 8, false),
      this.brushedAluMat
    );
    const grabPts = [
      new THREE.Vector3(0.22, 0.630, -0.405),
      new THREE.Vector3(0.28, 0.650, -0.362),
      new THREE.Vector3(0.56, 0.648, -0.324),
      new THREE.Vector3(0.64, 0.625, -0.358),
    ];
    const pGrab = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(grabPts), 16, 0.012, 10, false),
      this.leatherMat
    );
    this.root.add(pInlay, pLine, pGrab);
  }

  /**
   * Wide overhanging arched leather/carbon instrument binnacle featuring:
   * - Real uploaded VDO RPM (rpm.png) & Heritage Racing Speedometer (speedometer.png) dials + live 3D needles
   * - Center vertical OLED telemetry screen & shift-light LED bar
   * - Flanking Turbo Bar, Motometer °C & Fuel auxiliary mini-pods
   */
  private buildBinnacleAndGauges(): void {
    const loader = new THREE.TextureLoader();
    const loadDial = (file: string): THREE.Texture => {
      const tex = loader.load(`./textures/gauges/${file}`);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      this.gaugeTextures.push(tex);
      return tex;
    };
    const rpmTex = loadDial('rpm.png');
    const spdTex = loadDial('speedometer.png');
    const turboTex = loadDial('turbo.png');
    const tempTex = loadDial('temp.png');
    const fuelTex = loadDial('fuel.png');

    // Arched wide beveled binnacle cowl cleanly seated above upperDeck
    const hoodShape = new THREE.Shape();
    hoodShape.moveTo(-0.272, -0.095);
    hoodShape.lineTo(-0.256, 0.072);
    hoodShape.quadraticCurveTo(-0.226, 0.150, 0, 0.158);
    hoodShape.quadraticCurveTo(0.226, 0.150, 0.256, 0.072);
    hoodShape.lineTo(0.272, -0.095);
    hoodShape.lineTo(0.244, -0.095);
    hoodShape.lineTo(0.230, 0.064);
    hoodShape.quadraticCurveTo(0.204, 0.128, 0, 0.136);
    hoodShape.quadraticCurveTo(-0.204, 0.128, -0.230, 0.064);
    hoodShape.lineTo(-0.244, -0.095);
    hoodShape.closePath();

    const hoodGeo = new THREE.ExtrudeGeometry(hoodShape, {
      depth: 0.26, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.008, bevelSegments: 4, curveSegments: 24,
    });
    const hp = hoodGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < hp.count; i++) {
      const z = hp.getZ(i);
      const t = Math.max(0, Math.min(1, z / 0.26));
      hp.setX(i, hp.getX(i) * (0.90 + t * 0.10));
      hp.setY(i, hp.getY(i) * (0.92 + t * 0.08) - (1 - t) * 0.014);
    }
    hoodGeo.computeVertexNormals();
    const binnacle = new THREE.Mesh(hoodGeo, this.leatherMat);
    binnacle.position.set(this.driverX, 0.858, -0.75);
    this.root.add(binnacle);

    // Red stitch tracing driver-facing inner lip
    const lipPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 22; i++) {
      const a = Math.PI * (0.08 + (i / 22) * 0.84);
      lipPts.push(new THREE.Vector3(this.driverX + Math.cos(a) * 0.244, 0.864 + Math.sin(a) * 0.142, -0.482));
    }
    this.root.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(lipPts), 24, 0.0018, 5, false), this.stitchMat));

    // Contour-matched arched satin carbon backing plate
    const backShape = new THREE.Shape();
    backShape.moveTo(-0.246, -0.095);
    backShape.lineTo(-0.230, 0.062);
    backShape.quadraticCurveTo(-0.202, 0.126, 0, 0.134);
    backShape.quadraticCurveTo(0.202, 0.126, 0.230, 0.062);
    backShape.lineTo(0.246, -0.095);
    backShape.closePath();
    const backPlate = new THREE.Mesh(new THREE.ShapeGeometry(backShape, 24), this.carbonMat);
    backPlate.position.set(this.driverX, 0.858, -0.580);
    this.root.add(backPlate);

    // Top recessed HUD projector vent pocket
    const hudPocket = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.014, 0.056), this.darkMetalMat);
    hudPocket.position.set(this.driverX, 1.006, -0.62);
    hudPocket.rotation.x = 0.06;
    this.root.add(hudPocket);

    const buildAnalogGauge = (
      x: number, y: number, z: number, radius: number, tex: THREE.Texture, needlePivot: THREE.Group, yaw = 0
    ) => {
      const grp = new THREE.Group();
      grp.position.set(x, y, z);
      grp.rotation.y = yaw;
      const tunnel = new THREE.Mesh(
        new THREE.CylinderGeometry(radius * 1.09, radius * 1.05, 0.036, 36, 1, true),
        this.brushedAluMat
      );
      tunnel.rotation.x = Math.PI / 2;
      tunnel.position.z = 0.012;
      tunnel.material.side = THREE.DoubleSide;
      const bezelLip = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.07, radius * 0.058, 12, 36), this.brushedAluMat);
      bezelLip.position.z = 0.030;
      const faceMat = new THREE.MeshStandardMaterial({
        map: tex, emissiveMap: tex, color: 0xd4e0f0, emissive: new THREE.Color(0xa6c8f5),
        emissiveIntensity: 0.90, roughness: 0.65, metalness: 0.0,
      });
      this.gaugeFaceMats.push(faceMat);
      const face = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.99, 36), faceMat);
      face.position.z = 0.002;

      needlePivot.position.set(0, 0, 0.009);
      const nSh = new THREE.Shape();
      nSh.moveTo(-radius * 0.042, -radius * 0.16);
      nSh.lineTo(radius * 0.042, -radius * 0.16);
      nSh.lineTo(radius * 0.014, radius * 0.80);
      nSh.lineTo(-radius * 0.014, radius * 0.80);
      nSh.closePath();
      needlePivot.add(new THREE.Mesh(new THREE.ShapeGeometry(nSh), new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3e1f).multiplyScalar(1.9) })));
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.11, radius * 0.13, 0.012, 16), this.darkMetalMat);
      cap.rotation.x = Math.PI / 2; cap.position.z = 0.004;
      const capRing = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.11, 0.0014, 6, 16), this.brushedAluMat);
      capRing.position.z = 0.009;
      needlePivot.add(cap, capRing);

      const cover = new THREE.Mesh(new THREE.CircleGeometry(radius * 1.01, 28), this.glassMat);
      cover.position.z = 0.024;
      grp.add(tunnel, bezelLip, face, needlePivot, cover);
      this.root.add(grp);
    };

    buildAnalogGauge(this.driverX - 0.132, 0.870, -0.558, 0.072, rpmTex, this.rpmNeedle, 0.06);
    buildAnalogGauge(this.driverX + 0.132, 0.870, -0.558, 0.072, spdTex, this.spdNeedle, -0.06);

    const oled = new THREE.Mesh(new THREE.PlaneGeometry(0.088, 0.120), new THREE.MeshBasicMaterial({ map: this.clusterTex }));
    oled.position.set(this.driverX, 0.872, -0.560);
    const oledFrame = new THREE.Mesh(new THREE.BoxGeometry(0.098, 0.128, 0.008), this.brushedAluMat);
    oledFrame.position.set(this.driverX, 0.872, -0.565);
    this.root.add(oled, oledFrame);

    for (let i = 0; i < 9; i++) {
      const mat = new THREE.MeshBasicMaterial({ color: i < 4 ? 0x2de06d : i < 7 ? 0xffae26 : 0xff2820 });
      this.shiftLeds.push(mat);
      const dot = new THREE.Mesh(new THREE.BoxGeometry(0.0085, 0.0045, 0.004), mat);
      dot.position.set(this.driverX - 0.044 + i * 0.011, 0.948, -0.554);
      this.root.add(dot);
    }

    buildAnalogGauge(this.driverX - 0.285, 0.818, -0.515, 0.036, turboTex, this.turboNeedle, 0.30);
    buildAnalogGauge(this.driverX + 0.275, 0.822, -0.506, 0.032, tempTex, this.tempNeedle, -0.26);
    buildAnalogGauge(this.driverX + 0.332, 0.806, -0.484, 0.026, fuelTex, this.fuelNeedle, -0.34);
  }

  /**
   * Sculpted sweeping waterfall center tunnel + OEM-style brushed-titanium & piano-glass radio head unit
   * (768x384 VFD/OLED display, preset buttons, backlit tactile switches & dual knurled halo knobs!)
   * + Exposed machined aluminum H-pattern gated manual gear shifter + recessed pull-up handbrake!
   */
  private buildWaterfallAndHeadUnit(): void {
    const spineProf = new THREE.Shape();
    spineProf.moveTo(-0.92, 0.24);
    spineProf.lineTo(-0.92, 0.72);
    spineProf.quadraticCurveTo(-0.66, 0.84, -0.48, 0.79);
    spineProf.quadraticCurveTo(-0.39, 0.69, -0.33, 0.59);
    spineProf.lineTo(0.84, 0.56); // extends cleanly back to rear bulkhead (zero gap!)
    spineProf.lineTo(0.88, 0.24);
    spineProf.closePath();

    const spineGeo = new THREE.ExtrudeGeometry(spineProf, {
      depth: 0.24, bevelEnabled: true, bevelThickness: 0.028, bevelSize: 0.018, bevelSegments: 4, curveSegments: 22,
    });
    spineGeo.translate(0, 0, -0.12);
    spineGeo.rotateY(Math.PI / 2);
    spineGeo.rotateY(Math.PI);
    const spine = new THREE.Mesh(spineGeo, this.leatherMat);
    spine.position.set(0.02, 0, 0);
    this.root.add(spine);

    const deckCarbon = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.012, 0.88), this.carbonMat);
    deckCarbon.position.set(0.02, 0.596, 0.16);
    deckCarbon.rotation.x = 0.032;
    this.root.add(deckCarbon);

    // Padded contoured center armrest console lid behind handbrake (rounded bevel pillow!)
    const lidSh = new THREE.Shape();
    lidSh.moveTo(-0.095, -0.15);
    lidSh.quadraticCurveTo(0, -0.175, 0.095, -0.15);
    lidSh.quadraticCurveTo(0.118, 0, 0.095, 0.15);
    lidSh.quadraticCurveTo(0, 0.175, -0.095, 0.15);
    lidSh.quadraticCurveTo(-0.118, 0, -0.095, -0.15);
    const lidGeo = new THREE.ExtrudeGeometry(lidSh, {
      depth: 0.052, bevelEnabled: true, bevelThickness: 0.022, bevelSize: 0.012, bevelSegments: 4, curveSegments: 16,
    });
    lidGeo.rotateX(Math.PI / 2);
    const armLid = new THREE.Mesh(lidGeo, this.leatherMat);
    armLid.position.set(0.02, 0.658, 0.42);
    this.root.add(armLid);

    for (const s of [-1, 1] as const) {
      const trim = new THREE.Mesh(new THREE.BoxGeometry(0.008, 0.016, 0.86), this.brushedAluMat);
      trim.position.set(0.02 + s * 0.132, 0.594, 0.14);
      trim.rotation.x = 0.032;
      this.root.add(trim);
    }

    // Crown sculpted stadium-shaped 5-vane brushed-aluminum AC vent
    const acVent = new THREE.Group();
    acVent.position.set(0.02, 0.822, -0.50);
    acVent.rotation.x = 0.34;
    acVent.rotation.y = -0.08;
    const acSh = new THREE.Shape();
    acSh.moveTo(-0.072, -0.026);
    acSh.quadraticCurveTo(0, -0.032, 0.072, -0.026);
    acSh.quadraticCurveTo(0.094, 0, 0.072, 0.026);
    acSh.quadraticCurveTo(0, 0.032, -0.072, 0.026);
    acSh.quadraticCurveTo(-0.094, 0, -0.072, -0.026);
    const acBezel = new THREE.ExtrudeGeometry(acSh, {
      depth: 0.018, bevelEnabled: true, bevelThickness: 0.006, bevelSize: 0.005, bevelSegments: 4, curveSegments: 14,
    });
    acBezel.translate(0, 0, -0.008);
    acVent.add(new THREE.Mesh(acBezel, this.brushedAluMat));
    acVent.add(new THREE.Mesh(new THREE.BoxGeometry(0.158, 0.044, 0.022), this.darkMetalMat));
    for (let v = 0; v < 5; v++) {
      const vane = new THREE.Mesh(new THREE.CylinderGeometry(0.0028, 0.0028, 0.148, 6), this.brushedAluMat);
      vane.rotation.z = Math.PI / 2;
      vane.scale.set(1.0, 1.0, 2.4);
      vane.position.set(0, -0.016 + v * 0.008, 0.014);
      vane.rotation.x = 0.25;
      acVent.add(vane);
    }
    this.root.add(acVent);

    // ===== REDESIGNED OEM BRUSHED-TITANIUM & PIANO-GLASS HEAD UNIT =====
    const radioGrp = new THREE.Group();
    radioGrp.position.set(0.02, 0.720, -0.298);
    radioGrp.rotation.x = -0.36;
    radioGrp.rotation.y = -0.20;

    // Chamfered rounded-corner brushed-titanium chassis + glossy piano-black bezel
    const roundedRect = (hw: number, hh: number, r: number): THREE.Shape => {
      const sh = new THREE.Shape();
      sh.moveTo(-hw + r, -hh);
      sh.lineTo(hw - r, -hh); sh.quadraticCurveTo(hw, -hh, hw, -hh + r);
      sh.lineTo(hw, hh - r); sh.quadraticCurveTo(hw, hh, hw - r, hh);
      sh.lineTo(-hw + r, hh); sh.quadraticCurveTo(-hw, hh, -hw, hh - r);
      sh.lineTo(-hw, -hh + r); sh.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
      return sh;
    };
    const rFrameGeo = new THREE.ExtrudeGeometry(roundedRect(0.128, 0.072, 0.014), {
      depth: 0.018, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.004, bevelSegments: 4, curveSegments: 12,
    });
    rFrameGeo.translate(0, 0, -0.016);
    const rHousingGeo = new THREE.ExtrudeGeometry(roundedRect(0.121, 0.066, 0.010), {
      depth: 0.024, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.003, bevelSegments: 3, curveSegments: 12,
    });
    rHousingGeo.translate(0, 0, -0.006);
    const rFrame = new THREE.Mesh(rFrameGeo, this.brushedAluMat);
    const rHousing = new THREE.Mesh(rHousingGeo, this.pianoBlackMat);
    const rScreen = new THREE.Mesh(
      new THREE.PlaneGeometry(0.214, 0.098),
      new THREE.MeshBasicMaterial({ map: this.retroTex })
    );
    rScreen.position.set(0, 0.012, 0.0225);
    const rGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.220, 0.102), this.glassMat);
    rGlass.position.set(0, 0.012, 0.0245);

    // Dual machined knurled rotary knobs with soft ice-blue/amber illuminated halo rings!
    for (const [kx, col] of [[-0.088, 0x62b4ff], [0.088, 0xffae44]] as const) {
      const kRing = new THREE.Mesh(new THREE.TorusGeometry(0.0135, 0.0014, 8, 24), new THREE.MeshBasicMaterial({ color: col }));
      kRing.position.set(kx, -0.048, 0.0225);
      const knob = new THREE.Mesh(new THREE.CylinderGeometry(0.0115, 0.0125, 0.018, 20), this.brushedAluMat);
      knob.rotation.x = Math.PI / 2;
      knob.position.set(kx, -0.048, 0.0285);
      const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.009, 0.009, 0.004, 16), this.darkMetalMat);
      cap.rotation.x = Math.PI / 2;
      cap.position.set(kx, -0.048, 0.0375);
      radioGrp.add(kRing, knob, cap);
    }

    // 6 physical tactile rounded micro-buttons along lower bezel with backlit hairline indicator pips!
    const btnGeo = new THREE.ExtrudeGeometry(roundedRect(0.008, 0.0055, 0.0022), {
      depth: 0.006, bevelEnabled: true, bevelThickness: 0.0015, bevelSize: 0.001, bevelSegments: 2,
    });
    for (let b = 0; b < 6; b++) {
      const bx = -0.055 + b * 0.022;
      const btn = new THREE.Mesh(btnGeo, this.darkMetalMat);
      btn.position.set(bx, -0.049, 0.021);
      const pip = new THREE.Mesh(
        new THREE.BoxGeometry(0.008, 0.0022, 0.002),
        new THREE.MeshBasicMaterial({ color: b === 0 ? 0xff4c38 : b === 2 ? 0x6fe8d8 : 0xd4e2f5 })
      );
      pip.position.set(bx, -0.045, 0.0285);
      radioGrp.add(btn, pip);
    }

    radioGrp.add(rFrame, rHousing, rScreen, rGlass);
    this.root.add(radioGrp);

    // ===== EXPOSED MACHINED ALUMINUM H-PATTERN GATED MANUAL SHIFTER =====
    const gateGrp = new THREE.Group();
    gateGrp.position.set(0.02, 0.614, -0.158);
    gateGrp.rotation.x = 0.032;

    gateGrp.add(new THREE.Mesh(new THREE.BoxGeometry(0.122, 0.014, 0.146), this.brushedAluMat));
    const plateRim = new THREE.Mesh(new THREE.BoxGeometry(0.134, 0.008, 0.160), this.darkMetalMat);
    plateRim.position.y = -0.003;
    const slotFloor = new THREE.Mesh(new THREE.PlaneGeometry(0.094, 0.106), new THREE.MeshBasicMaterial({ color: 0x050608 }));
    slotFloor.rotation.x = -Math.PI / 2;
    slotFloor.position.y = 0.008;
    gateGrp.add(plateRim, slotFloor);

    for (const fx of [-0.042, -0.021, 0.0, 0.021, 0.042]) {
      const fTop = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.005, 0.042), this.chromeMat);
      fTop.position.set(fx, 0.010, -0.029);
      const fBot = new THREE.Mesh(new THREE.BoxGeometry(0.006, 0.005, 0.042), this.chromeMat);
      fBot.position.set(fx, 0.010, 0.029);
      gateGrp.add(fTop, fBot);
    }
    for (const [bx, bz] of [[-0.050, -0.060], [0.050, -0.060], [-0.050, 0.060], [0.050, 0.060]]) {
      const bolt = new THREE.Mesh(new THREE.CylinderGeometry(0.0032, 0.0032, 0.004, 6), this.darkMetalMat);
      bolt.position.set(bx, 0.0085, bz);
      gateGrp.add(bolt);
    }

    this.shifterPivot.position.set(0, -0.02, 0);
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.0055, 0.0065, 0.148, 14), this.chromeMat);
    stalk.position.y = 0.074;
    const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.0115, 0.007, 0.018, 16), this.brushedAluMat);
    collar.position.y = 0.135;
    const knobPts = [
      new THREE.Vector2(0.001, 0.0), new THREE.Vector2(0.012, 0.006),
      new THREE.Vector2(0.019, 0.028), new THREE.Vector2(0.023, 0.048),
      new THREE.Vector2(0.019, 0.064), new THREE.Vector2(0.009, 0.072),
      new THREE.Vector2(0.001, 0.074),
    ];
    const knobMesh = new THREE.Mesh(new THREE.LatheGeometry(knobPts, 24), this.leatherMat);
    knobMesh.position.y = 0.138;
    const knobCap = new THREE.Mesh(new THREE.CircleGeometry(0.0125, 18), this.brushedAluMat);
    knobCap.rotation.x = -Math.PI / 2; knobCap.position.y = 0.2125;
    const ringRed = new THREE.Mesh(new THREE.TorusGeometry(0.0145, 0.0022, 8, 20), this.redAccentMat);
    ringRed.rotation.x = Math.PI / 2; ringRed.position.y = 0.144;
    this.shifterPivot.add(stalk, collar, knobMesh, knobCap, ringRed);
    gateGrp.add(this.shifterPivot);
    this.root.add(gateGrp);

    // Recessed pull-up handbrake lever
    const hbWell = new THREE.Group();
    hbWell.position.set(0.02, 0.602, 0.088);
    hbWell.rotation.x = 0.032;
    const hbTrim = new THREE.Mesh(new THREE.BoxGeometry(0.070, 0.010, 0.22), this.brushedAluMat);
    const hbSlot = new THREE.Mesh(new THREE.PlaneGeometry(0.046, 0.192), new THREE.MeshBasicMaterial({ color: 0x050608 }));
    hbSlot.rotation.x = -Math.PI / 2; hbSlot.position.y = 0.006;
    hbWell.add(hbTrim, hbSlot);

    this.handbrakePivot.position.set(0, 0, 0.08);
    const hbArm = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.018, 0.115), this.darkMetalMat);
    hbArm.position.set(0, 0.018, -0.055);
    const hbGrip = new THREE.Mesh(new THREE.CylinderGeometry(0.0155, 0.0145, 0.112, 14), this.leatherMat);
    hbGrip.rotation.x = Math.PI / 2; hbGrip.position.set(0, 0.026, -0.105);
    const hbBtn = new THREE.Mesh(new THREE.CylinderGeometry(0.0068, 0.0068, 0.014, 12), this.chromeMat);
    hbBtn.rotation.x = Math.PI / 2; hbBtn.position.set(0, 0.026, -0.165);
    this.handbrakePivot.add(hbArm, hbGrip, hbBtn);
    hbWell.add(this.handbrakePivot);
    this.root.add(hbWell);
  }

  /**
   * Sculpted contoured door cards (speaker grilles, switch pods, padded armrests, metal pulls, ambient LED strips),
   * A/B pillars, roof header & overhead dome/map console!
   */
  private buildDoorCardsAndOverhead(): void {
    // Reusable contoured door panel, carbon blade & armrest bevel profiles
    const dCarbonSh = new THREE.Shape();
    dCarbonSh.moveTo(-0.48, -0.044);
    dCarbonSh.quadraticCurveTo(-0.12, -0.072, 0.44, -0.032);
    dCarbonSh.quadraticCurveTo(0.49, 0.020, 0.43, 0.058);
    dCarbonSh.quadraticCurveTo(0.05, 0.068, -0.46, 0.042);
    dCarbonSh.quadraticCurveTo(-0.50, 0.0, -0.48, -0.044);
    const dCarbonGeo = new THREE.ExtrudeGeometry(dCarbonSh, {
      depth: 0.020, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 3, curveSegments: 16,
    });
    dCarbonGeo.translate(0, 0, -0.01);

    const armSh = new THREE.Shape();
    armSh.moveTo(-0.36, -0.026);
    armSh.quadraticCurveTo(0, -0.036, 0.36, -0.024);
    armSh.quadraticCurveTo(0.41, 0, 0.37, 0.028);
    armSh.quadraticCurveTo(0, 0.038, -0.37, 0.026);
    armSh.quadraticCurveTo(-0.41, 0, -0.36, -0.026);
    const armGeo = new THREE.ExtrudeGeometry(armSh, {
      depth: 0.076, bevelEnabled: true, bevelThickness: 0.018, bevelSize: 0.012, bevelSegments: 4, curveSegments: 16,
    });
    armGeo.translate(0, 0, -0.038);

    for (const side of [-1, 1] as const) {
      const card = new THREE.Group();

      // Main sealed door panel tucked strictly below the curved Alcantara sill shoulder
      const door = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.52, 1.56), this.leatherMat);
      door.position.set(side * 0.805, 0.54, 0.12);
      card.add(door);

      // Sweeping contoured Alcantara upper window sill shoulder (rounded tube bevel instead of box!)
      const sillPts = [
        new THREE.Vector3(side * 0.772, 0.840, -0.64),
        new THREE.Vector3(side * 0.768, 0.868, -0.18),
        new THREE.Vector3(side * 0.772, 0.880, 0.34),
        new THREE.Vector3(side * 0.780, 0.876, 0.86),
      ];
      const sill = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(sillPts), 22, 0.056, 12, false), this.alcantaraMat);
      sill.scale.set(1.18, 0.78, 1.0);
      card.add(sill);

      // Contoured satin-carbon trim swoosh + flowing ambient LED fiber tube
      const dCarbon = new THREE.Mesh(dCarbonGeo, this.carbonMat);
      dCarbon.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      dCarbon.position.set(side * 0.752, 0.735, 0.06);
      const stripPts = [
        new THREE.Vector3(side * 0.738, 0.782, -0.46),
        new THREE.Vector3(side * 0.736, 0.804, -0.02),
        new THREE.Vector3(side * 0.739, 0.812, 0.52),
      ];
      const dStrip = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stripPts), 16, 0.0028, 6, false), this.ambientStripMat);

      // Sculpted padded leather armrest with curved red contrast stitch seam
      const armrest = new THREE.Mesh(armGeo, this.leatherMat);
      armrest.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      armrest.position.set(side * 0.728, 0.602, 0.14);
      const stPts = [
        new THREE.Vector3(side * 0.684, 0.630, -0.20),
        new THREE.Vector3(side * 0.682, 0.634, 0.14),
        new THREE.Vector3(side * 0.686, 0.629, 0.48),
      ];
      const armStitch = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stPts), 14, 0.0018, 5, false), this.stitchMat);

      // Recessed angled window-switch pod with glowing tiny white pips
      const swPod = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.018, 0.128), this.pianoBlackMat);
      swPod.position.set(side * 0.715, 0.638, -0.06);
      swPod.rotation.x = 0.08;
      for (const swz of [-0.032, 0.0, 0.032]) {
        const pip = new THREE.Mesh(new THREE.BoxGeometry(0.010, 0.004, 0.014), new THREE.MeshBasicMaterial({ color: 0xaad4ff }));
        pip.position.set(side * 0.715, 0.650, -0.06 + swz);
        card.add(pip);
      }

      // Ergonomic curved brushed-titanium door pull loop + recessed bezel + circular speaker grille!
      const pullBezel = new THREE.Mesh(new THREE.TorusGeometry(0.048, 0.008, 8, 22), this.darkMetalMat);
      pullBezel.rotation.y = Math.PI / 2;
      pullBezel.scale.set(1.55, 0.56, 1.0);
      pullBezel.position.set(side * 0.742, 0.766, -0.10);
      const pullPts = [
        new THREE.Vector3(side * 0.744, 0.768, -0.165),
        new THREE.Vector3(side * 0.716, 0.768, -0.132),
        new THREE.Vector3(side * 0.718, 0.768, -0.056),
        new THREE.Vector3(side * 0.744, 0.768, -0.038),
      ];
      const pull = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pullPts), 14, 0.0095, 10, false), this.brushedAluMat);
      const spkRing = new THREE.Mesh(new THREE.TorusGeometry(0.092, 0.008, 10, 28), this.brushedAluMat);
      spkRing.rotation.y = Math.PI / 2;
      spkRing.position.set(side * 0.748, 0.455, -0.26);
      const spkFace = new THREE.Mesh(new THREE.CircleGeometry(0.090, 28), this.speakerMeshMat);
      spkFace.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      spkFace.position.set(side * 0.747, 0.455, -0.26);

      card.add(dCarbon, dStrip, armrest, armStitch, swPod, pullBezel, pull, spkRing, spkFace);

      // Raked Alcantara A-pillar aligned cleanly forward with the sloped windshield edge!
      const apPts = [
        new THREE.Vector3(side * 0.805, 0.785, -0.80),
        new THREE.Vector3(side * 0.758, 1.015, -0.50),
        new THREE.Vector3(side * 0.700, 1.215, -0.22),
        new THREE.Vector3(side * 0.642, 1.268, 0.18),
      ];
      card.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(apPts), 18, 0.036, 10, false), this.alcantaraMat));

      // B-pillar & quarter panel sealing rear corners
      const bp = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.56, 0.22), this.alcantaraMat);
      bp.position.set(side * 0.76, 1.06, 0.78);
      bp.rotation.z = side * 0.22;
      const rail = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.055, 0.96), this.alcantaraMat);
      rail.position.set(side * 0.66, 1.262, 0.36);
      card.add(bp, rail);

      this.root.add(card);
    }

    // Full sealed roof headliner, contoured sun visors & sculpted overhead dome/map console
    const header = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.068, 0.98), this.alcantaraMat);
    header.position.set(0, 1.275, 0.42);
    header.rotation.x = -0.04;
    const visStrip = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.048, 0.20), this.alcantaraMat);
    visStrip.position.set(0, 1.228, -0.02);
    visStrip.rotation.x = 0.22;
    this.root.add(header, visStrip);

    // Sculpted beveled overhead dome console with amber map pin-lights & toggle pods
    const ovhSh = new THREE.Shape();
    ovhSh.moveTo(-0.088, -0.056);
    ovhSh.quadraticCurveTo(0, -0.072, 0.088, -0.056);
    ovhSh.quadraticCurveTo(0.106, 0, 0.082, 0.056);
    ovhSh.quadraticCurveTo(0, 0.068, -0.082, 0.056);
    ovhSh.quadraticCurveTo(-0.106, 0, -0.088, -0.056);
    const ovhGeo = new THREE.ExtrudeGeometry(ovhSh, {
      depth: 0.024, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 4, curveSegments: 14,
    });
    ovhGeo.rotateX(Math.PI / 2);
    const ovh = new THREE.Mesh(ovhGeo, this.plasticMat);
    ovh.position.set(0, 1.248, 0.06);
    this.root.add(ovh);
    for (const lx of [-0.042, 0.042]) {
      const bezel = new THREE.Mesh(new THREE.TorusGeometry(0.010, 0.0022, 8, 16), this.brushedAluMat);
      bezel.rotation.x = Math.PI / 2;
      bezel.position.set(lx, 1.216, 0.05);
      const pin = new THREE.Mesh(new THREE.CircleGeometry(0.0085, 14), new THREE.MeshBasicMaterial({ color: 0xffbe68 }));
      pin.rotation.x = Math.PI / 2;
      pin.position.set(lx, 1.2155, 0.05);
      this.root.add(bezel, pin);
    }

    // Clean recessed exterior wiper cowl seal sitting strictly below real Corvette hood crest
    const cowlSeal = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.052, 0.18), this.plasticMat);
    cowlSeal.position.set(0, 0.752, -0.74);
    this.root.add(cowlSeal);
  }

  private buildPedalBox(): void {
    const deadPedal = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.19, 0.014), this.brushedAluMat);
    deadPedal.position.set(this.driverX - 0.195, 0.42, -0.68);
    deadPedal.rotation.x = -0.45;
    this.root.add(deadPedal);

    const makePedal = (pivot: THREE.Group, x: number, w: number, h: number, floorMounted: boolean) => {
      pivot.position.set(x, floorMounted ? 0.29 : 0.56, floorMounted ? -0.64 : -0.68);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.014, floorMounted ? 0.15 : 0.19, 0.014), this.darkMetalMat);
      arm.position.set(0, floorMounted ? 0.075 : -0.095, 0.02);
      const pad = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.012), this.brushedAluMat);
      pad.position.set(0, floorMounted ? 0.12 : -0.175, 0.036);
      pad.rotation.x = floorMounted ? -0.32 : -0.42;
      for (let r = 0; r < 3; r++) {
        const g = new THREE.Mesh(new THREE.BoxGeometry(w * 0.72, 0.006, 0.005), this.darkMetalMat);
        g.position.set(0, (r - 1) * h * 0.28, 0.007);
        pad.add(g);
      }
      pivot.add(arm, pad);
      this.root.add(pivot);
    };
    makePedal(this.clutchPedalPivot, this.driverX - 0.105, 0.048, 0.072, false);
    makePedal(this.brakePedalPivot, this.driverX - 0.012, 0.068, 0.066, false);
    makePedal(this.throttlePedalPivot, this.driverX + 0.092, 0.046, 0.128, true);
  }

  /**
   * Full-size realistic GT flat-bottom D-shaped steering wheel (37.2 cm diameter, R = 0.186 m!)
   * with thick contoured grip, 9:15 thumb rests, convex teardrop hub, wide chamfered spokes & metal paddles!
   */
  private buildFullSizeGTWheelAndStalks(): void {
    this.wheelPivot.position.set(this.driverX, 0.692, -0.295);
    this.wheelPivot.rotation.x = -0.30;

    const R = 0.186;
    const pts: THREE.Vector3[] = [];
    const segs = 56;
    for (let i = 0; i < segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      const x = Math.cos(a) * R;
      let y = Math.sin(a) * R;
      // Flat bottom motorsport arc
      if (y < -R * 0.76) y = -R * 0.76 + (y + R * 0.76) * 0.20;
      pts.push(new THREE.Vector3(x, y, 0));
    }
    const rim = new THREE.Mesh(
      new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, true), 72, 0.0215, 16, true),
      this.clothMat
    );
    this.wheelPivot.add(rim);

    // Crisp matte crimson 12 o'clock centering stripe (won't blow out under bounce light!)
    const stripeMat = new THREE.MeshStandardMaterial({ color: 0xb82418, roughness: 0.78, metalness: 0.02, envMapIntensity: 0.12 });
    const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.0224, 0.0224, 0.024, 14), stripeMat);
    stripe.rotation.z = Math.PI / 2;
    stripe.position.set(0, R, 0);
    this.wheelPivot.add(stripe);

    const innerPts = pts.map((p) => new THREE.Vector3(p.x * 0.905, p.y * 0.905, 0.015));
    this.wheelPivot.add(
      new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(innerPts, true), 52, 0.0015, 6, true), this.stitchMat)
    );

    // Bigger sculpted convex teardrop center airbag hub
    const hubShape = new THREE.Shape();
    hubShape.moveTo(0, -0.080);
    hubShape.quadraticCurveTo(0.068, -0.062, 0.080, 0.015);
    hubShape.quadraticCurveTo(0.070, 0.070, 0, 0.074);
    hubShape.quadraticCurveTo(-0.070, 0.070, -0.080, 0.015);
    hubShape.quadraticCurveTo(-0.068, -0.062, 0, -0.080);
    const hubGeo = new THREE.ExtrudeGeometry(hubShape, {
      depth: 0.042, bevelEnabled: true, bevelThickness: 0.016, bevelSize: 0.010, bevelSegments: 4, curveSegments: 20,
    });
    hubGeo.translate(0, 0, -0.026);
    this.wheelPivot.add(new THREE.Mesh(hubGeo, this.leatherMat));

    const badgeRing = new THREE.Mesh(new THREE.TorusGeometry(0.030, 0.0026, 8, 28), this.brushedAluMat);
    badgeRing.position.set(0, 0.004, 0.033);
    const badge = new THREE.Mesh(
      new THREE.CircleGeometry(0.028, 24),
      new THREE.MeshBasicMaterial({ map: this.emblemTex, transparent: true })
    );
    badge.position.set(0, 0.004, 0.0345);
    this.wheelPivot.add(badgeRing, badge);

    // 3 sculpted tapered GT spokes (beveled ExtrudeGeometry!) + satin carbon inserts & shift paddles
    const makeSideSpoke = (side: -1 | 1): THREE.Mesh => {
      const sp = new THREE.Shape();
      sp.moveTo(0, -0.026);
      sp.quadraticCurveTo(side * 0.062, -0.022, side * 0.128, -0.015);
      sp.quadraticCurveTo(side * 0.136, 0, side * 0.128, 0.017);
      sp.quadraticCurveTo(side * 0.060, 0.026, 0, 0.028);
      sp.closePath();
      const g = new THREE.ExtrudeGeometry(sp, {
        depth: 0.016, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.003, bevelSegments: 3, curveSegments: 10,
      });
      g.translate(0, 0, -0.008);
      const m = new THREE.Mesh(g, this.brushedAluMat);
      m.position.set(side * 0.056, 0.002, -0.006);
      m.rotation.z = side * 0.07;
      const pad = new THREE.Mesh(new THREE.BoxGeometry(0.052, 0.022, 0.005), this.carbonMat);
      pad.position.set(side * 0.064, 0, 0.011);
      m.add(pad);
      return m;
    };
    const spokeLeft = makeSideSpoke(-1);
    const spokeRight = makeSideSpoke(1);
    const botSh = new THREE.Shape();
    botSh.moveTo(-0.042, 0.024);
    botSh.quadraticCurveTo(-0.032, -0.044, -0.026, -0.092);
    botSh.quadraticCurveTo(0, -0.100, 0.026, -0.092);
    botSh.quadraticCurveTo(0.032, -0.044, 0.042, 0.024);
    botSh.closePath();
    const botGeo = new THREE.ExtrudeGeometry(botSh, {
      depth: 0.016, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.003, bevelSegments: 3, curveSegments: 10,
    });
    botGeo.translate(0, 0, -0.008);
    const spokeBottom = new THREE.Mesh(botGeo, this.brushedAluMat);
    spokeBottom.position.set(0, -0.056, -0.006);
    const botCut = new THREE.Mesh(new THREE.BoxGeometry(0.020, 0.048, 0.022), this.darkMetalMat);
    botCut.position.set(0, -0.040, 0);
    spokeBottom.add(botCut);

    const dotL = new THREE.Mesh(new THREE.CircleGeometry(0.0042, 10), new THREE.MeshBasicMaterial({ color: 0xffb347 }));
    dotL.position.set(-0.118, 0.002, 0.011);
    const dotR = new THREE.Mesh(new THREE.CircleGeometry(0.0042, 10), new THREE.MeshBasicMaterial({ color: 0x70b8ff }));
    dotR.position.set(0.118, 0.002, 0.011);
    this.wheelPivot.add(spokeLeft, spokeRight, spokeBottom, dotL, dotR);

    const mkPaddle = (side: -1 | 1): THREE.Mesh => {
      const ps = new THREE.Shape();
      ps.moveTo(0, -0.034);
      ps.quadraticCurveTo(side * 0.026, -0.036, side * 0.032, 0.042);
      ps.quadraticCurveTo(side * 0.016, 0.056, 0, 0.042);
      ps.closePath();
      const pg = new THREE.ExtrudeGeometry(ps, {
        depth: 0.005, bevelEnabled: true, bevelThickness: 0.0018, bevelSize: 0.0015, bevelSegments: 2,
      });
      const m = new THREE.Mesh(pg, this.brushedAluMat);
      m.position.set(side * 0.094, 0.012, -0.032);
      return m;
    };
    this.paddleLeft = mkPaddle(-1);
    this.paddleRight = mkPaddle(1);
    this.wheelPivot.add(this.paddleLeft, this.paddleRight);
    this.root.add(this.wheelPivot);

    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.054, 0.066, 0.28, 16), this.plasticMat);
    col.rotation.x = Math.PI / 2 - 0.30;
    col.position.set(this.driverX, 0.672, -0.440);
    this.root.add(col);

    const mkStalk = (pivot: THREE.Group, xOff: number, dir: -1 | 1) => {
      pivot.position.set(this.driverX + xOff, 0.708, -0.362);
      const stPts = [
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(dir * 0.042, 0.008, 0.004),
        new THREE.Vector3(dir * 0.096, 0.016, 0.012),
      ];
      const rod = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(stPts), 12, 0.0075, 10, false), this.darkMetalMat);
      const collar = new THREE.Mesh(new THREE.CylinderGeometry(0.0105, 0.0115, 0.022, 14), this.brushedAluMat);
      collar.rotation.z = dir * -Math.PI * 0.44;
      collar.position.set(dir * 0.088, 0.014, 0.011);
      const tip = new THREE.Mesh(new THREE.SphereGeometry(0.0102, 12, 8), this.darkMetalMat);
      tip.scale.set(1.2, 0.92, 0.92);
      tip.position.set(dir * 0.102, 0.016, 0.012);
      pivot.add(rod, collar, tip);
      this.root.add(pivot);
    };
    mkStalk(this.turnStalkPivot, -0.054, -1);
    mkStalk(this.wiperStalkPivot, 0.054, 1);
  }

  private buildCanopyGlassAndWipers(): void {
    const dropletFrag = (isSide: boolean) => /* glsl */ `
      uniform float uTime;
      uniform float uSpeed;
      uniform float ${isSide ? 'uFlowBack' : 'uFlowUp'};
      uniform float uFlowDown;
      ${isSide ? '' : 'uniform float uClearTrailL;\nuniform float uClearTrailR;\nuniform float uWiperAng;'}
      uniform float uRainAmt;
      uniform float uFogAmt;
      uniform float uSnowAmt;
      uniform float uWarmTint;
      uniform float uCoolTint;
      varying vec2 vUv;

      float hash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      void main() {
        vec2 uv = vUv;
        float speedT = clamp(uSpeed / 120.0, 0.0, 1.0);
        float alpha = 0.0;
        vec3 col = vec3(0.0);

        ${isSide ? `
          float streakFlow = uFlowBack;
          vec2 gUv = vec2(uv.x * 20.0 - streakFlow * 1.4, uv.y * 14.0 + uFlowDown * 0.35);
          vec2 id = floor(gUv);
          vec2 f = fract(gUv) - 0.5;
          float n = hash21(id);
          if (n > 0.77) {
            vec2 off = (vec2(hash21(id + 3.1), hash21(id + 7.4)) - 0.5) * 0.44;
            vec2 d = f - off;
            d.x *= 1.0 / (1.0 + speedT * 2.4);
            float r = length(d);
            float bead = smoothstep(0.064, 0.006, r);
            float glint = smoothstep(0.022, 0.004, length(d - vec2(-0.012, -0.016)));
            alpha = max(alpha, (bead * 0.14 + glint * 0.22) * uRainAmt);
            vec3 lc = mix(vec3(0.68, 0.80, 0.96), vec3(1.0, 0.76, 0.46), uWarmTint * 0.6);
            col += lc * (bead * 0.34 + glint * 0.68);
          }
          alpha += uFogAmt * 0.06 * smoothstep(0.0, 0.45, 1.0 - uv.y);
          col += vec3(0.56, 0.66, 0.76) * uFogAmt * 0.10;
        ` : `
          vec2 pL = uv - vec2(0.13, 0.08);
          vec2 pR = uv - vec2(0.53, 0.06);
          float aL = atan(pL.x, pL.y);
          float aR = atan(pR.x, pR.y);
          float inArcL = step(-0.18, aL) * step(aL, 1.50) * step(0.12, length(pL)) * step(length(pL), 0.90);
          float inArcR = step(-0.18, aR) * step(aR, 1.50) * step(0.12, length(pR)) * step(length(pR), 0.86);
          float clearMask = clamp(max(inArcL * uClearTrailL, inArcR * uClearTrailR), 0.0, 0.94);

          vec2 cell = vec2(uv.x * 28.0, uv.y * 16.0 - uFlowUp * 0.35 + uFlowDown * 0.30);
          vec2 id = floor(cell);
          vec2 f = fract(cell) - 0.5;
          float rnd = hash21(id);
          if (rnd > 0.81) {
            vec2 off = (vec2(hash21(id + 2.3), hash21(id + 5.7)) - 0.5) * 0.48;
            vec2 d = f - off;
            d.y *= 1.0 / (1.0 + speedT * 2.1);
            float r = length(d);
            float bead = smoothstep(0.060, 0.008, r);
            float glint = smoothstep(0.020, 0.004, length(d - vec2(0.0, -0.014)));
            float vis = (1.0 - clearMask * 0.92) * uRainAmt;
            alpha += (bead * 0.12 + glint * 0.22) * vis;
            vec3 lampCol = mix(vec3(0.70, 0.84, 0.98), vec3(1.0, 0.76, 0.45), uWarmTint * 0.6);
            col += lampCol * (bead * 0.34 + glint * 0.70) * vis;
          }
          float mist = uFogAmt * 0.08 + uRainAmt * 0.04 * smoothstep(0.45, 0.95, abs(uv.x - 0.5) * 2.0);
          alpha += mist * (1.0 - clearMask * 0.82);
          col += vec3(0.54, 0.64, 0.78) * mist * 0.85;
          if (uSnowAmt > 0.05) {
            vec2 sc = vec2(uv.x * 20.0, uv.y * 12.0 + uFlowDown * 0.45);
            vec2 sid = floor(sc);
            if (hash21(sid + 17.0) > 0.88) {
              float sr = length(fract(sc) - 0.5);
              float flk = smoothstep(0.10, 0.02, sr) * (1.0 - clearMask * 0.92) * uSnowAmt;
              alpha += flk * 0.36;
              col += vec3(0.86, 0.92, 1.0) * flk * 0.72;
            }
          }
        `}
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.54));
      }
    `;

    const wsVert = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

    // Positioned strictly FORWARD of the dashboard binnacle (z=-0.75) & matching the real A-pillar rake!
    const wsGeo = new THREE.PlaneGeometry(1.62, 0.78, 20, 6);
    const wp = wsGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < wp.count; i++) {
      const ax = Math.abs(wp.getX(i)) / 0.81;
      wp.setZ(i, -0.068 * (1 - ax * ax));
    }
    wsGeo.computeVertexNormals();
    const wsFrame = new THREE.Group();
    wsFrame.position.set(0, 1.045, -0.545);
    wsFrame.rotation.x = 0.94;
    const wsMesh = new THREE.Mesh(wsGeo, new THREE.ShaderMaterial({
      uniforms: this.glassUniforms, vertexShader: wsVert, fragmentShader: dropletFrag(false),
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    }));
    wsFrame.add(wsMesh);

    const sideMat = new THREE.ShaderMaterial({
      uniforms: this.sideGlassUniforms, vertexShader: wsVert, fragmentShader: dropletFrag(true),
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    for (const side of [-1, 1] as const) {
      const sm = new THREE.Mesh(new THREE.PlaneGeometry(1.32, 0.40), sideMat);
      sm.position.set(side * 0.742, 1.06, 0.24);
      sm.rotation.y = side * Math.PI * 0.5;
      sm.rotation.z = side * -0.22;
      this.root.add(sm);
    }

    // Sleek full-size articulated tandem aeroblade wipers anchored along the LOWER exterior cowl
    // (clearly visible above the hood & strictly OUTSIDE the dashboard binnacle!)
    const rubberMat = new THREE.MeshStandardMaterial({ color: 0x0b0d10, roughness: 0.88, metalness: 0.05 });
    const mkWiper = (pivot: THREE.Group, x: number, y: number, armLen: number, bladeLen: number) => {
      const zSurf = -0.068 * (1 - Math.min(1, (Math.abs(x) / 0.81) ** 2)) - 0.012;
      pivot.position.set(x, y, zSurf);

      // Pivot mounting boot cap & hex nut
      const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.019, 0.024, 14), this.darkMetalMat);
      boot.rotation.x = Math.PI / 2;
      boot.position.z = -0.006;
      const nut = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.028, 6), this.brushedAluMat);
      nut.rotation.x = Math.PI / 2;
      nut.position.z = -0.008;

      // Slim tapered wiper arm
      const armPts = [
        new THREE.Vector3(0, 0.008, -0.008),
        new THREE.Vector3(0.005, armLen * 0.46, -0.013),
        new THREE.Vector3(0.010, armLen * 0.94, -0.005),
      ];
      const arm = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(armPts), 12, 0.0046, 8, false), this.darkMetalMat);
      const clasp = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.032, 0.012), this.darkMetalMat);
      clasp.position.set(0.010, armLen, -0.006);

      // Contoured aero spoiler blade + rubber squeegee hugging glass curvature
      const bladeMidY = armLen + bladeLen * 0.14;
      const bPts = [
        new THREE.Vector3(0.010, bladeMidY - bladeLen * 0.50, 0.003),
        new THREE.Vector3(0.013, bladeMidY, -0.006),
        new THREE.Vector3(0.010, bladeMidY + bladeLen * 0.50, 0.003),
      ];
      const spoiler = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(bPts), 16, 0.0056, 8, false), this.darkMetalMat);
      spoiler.scale.set(0.85, 1.0, 1.35);
      const squeegee = new THREE.Mesh(new THREE.BoxGeometry(0.004, bladeLen * 0.98, 0.009), rubberMat);
      squeegee.position.set(0.012, bladeMidY, 0.003);
      const tipCapA = new THREE.Mesh(new THREE.SphereGeometry(0.006, 8, 8), this.darkMetalMat);
      tipCapA.position.set(0.010, bladeMidY - bladeLen * 0.50, 0.002);
      const tipCapB = tipCapA.clone();
      tipCapB.position.set(0.010, bladeMidY + bladeLen * 0.50, 0.002);

      pivot.add(boot, nut, arm, clasp, spoiler, squeegee, tipCapA, tipCapB);
      wsFrame.add(pivot);
    };
    mkWiper(this.wiperLeftPivot, -0.58, -0.34, 0.30, 0.48);
    mkWiper(this.wiperRightPivot, 0.06, -0.35, 0.28, 0.46);
    this.root.add(wsFrame);
  }

  private buildMirrorsAndCharm(): void {
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.007, 0.072, 10), this.darkMetalMat);
    stem.position.set(0, 1.202, -0.02); stem.rotation.x = 0.28;
    const housing = new THREE.Mesh(new THREE.BoxGeometry(0.205, 0.056, 0.024), this.darkMetalMat);
    housing.position.set(0, 1.158, 0.005);
    const rMirror = new THREE.Mesh(new THREE.PlaneGeometry(0.188, 0.044), new THREE.MeshBasicMaterial({ map: this.rearRT.texture }));
    rMirror.position.set(0, 1.158, 0.018);
    this.root.add(stem, housing, rMirror);

    this.charmPivot.position.set(0, 1.128, 0.008);
    const str = new THREE.Mesh(new THREE.CylinderGeometry(0.0012, 0.0012, 0.064, 6), this.brushedAluMat);
    str.position.y = -0.032;
    const treeShape = new THREE.Shape();
    treeShape.moveTo(0, 0);
    treeShape.lineTo(0.015, -0.022); treeShape.lineTo(0.007, -0.022);
    treeShape.lineTo(0.020, -0.046); treeShape.lineTo(0.009, -0.046);
    treeShape.lineTo(0.024, -0.072); treeShape.lineTo(-0.024, -0.072);
    treeShape.lineTo(-0.009, -0.046); treeShape.lineTo(-0.020, -0.046);
    treeShape.lineTo(-0.007, -0.022); treeShape.lineTo(-0.015, -0.022);
    treeShape.closePath();
    const charm = new THREE.Mesh(
      new THREE.ShapeGeometry(treeShape),
      new THREE.MeshStandardMaterial({ color: 0x204d2c, roughness: 0.85, side: THREE.DoubleSide })
    );
    charm.position.y = -0.064;
    this.charmPivot.add(str, charm);
    this.root.add(this.charmPivot);

    for (const [idx, side] of ([-1, 1] as const).entries()) {
      const pod = new THREE.Group();
      pod.position.set(side * 0.90, 0.925, -0.18);
      pod.rotation.y = side * -0.22;
      const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.028, 0.052), this.darkMetalMat);
      stalk.position.set(side * -0.09, -0.026, 0);
      stalk.rotation.z = side * 0.24;

      const mShape = new THREE.Shape();
      mShape.moveTo(-0.072 * side, -0.044);
      mShape.quadraticCurveTo(0.065 * side, -0.050, 0.090 * side, -0.008);
      mShape.quadraticCurveTo(0.088 * side, 0.044, -0.045 * side, 0.048);
      mShape.quadraticCurveTo(-0.090 * side, 0.042, -0.088 * side, -0.010);
      mShape.closePath();
      const shellGeo = new THREE.ExtrudeGeometry(mShape, {
        depth: 0.062, bevelEnabled: true, bevelThickness: 0.014, bevelSize: 0.008, bevelSegments: 3, curveSegments: 16,
      });
      shellGeo.translate(0, 0, -0.036);
      const shell = new THREE.Mesh(shellGeo, this.paintMat);

      const gShape = new THREE.Shape();
      gShape.moveTo(-0.062 * side, -0.036);
      gShape.quadraticCurveTo(0.055 * side, -0.041, 0.078 * side, -0.006);
      gShape.quadraticCurveTo(0.076 * side, 0.036, -0.038 * side, 0.039);
      gShape.quadraticCurveTo(-0.078 * side, 0.034, -0.076 * side, -0.008);
      gShape.closePath();
      const gGeo = new THREE.ShapeGeometry(gShape, 18);
      const gp = gGeo.attributes.position as THREE.BufferAttribute;
      const uvs: number[] = [];
      for (let i = 0; i < gp.count; i++) uvs.push((gp.getX(i) + 0.085) / 0.175, (gp.getY(i) + 0.045) / 0.092);
      gGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      const mirrorGlass = new THREE.Mesh(gGeo, new THREE.MeshBasicMaterial({ map: idx === 0 ? this.sideRT.texture : this.rightSideRT.texture }));
      mirrorGlass.position.set(0, 0, 0.041);
      pod.add(stalk, shell, mirrorGlass);
      this.root.add(pod);
    }
  }

  public attachRealGlass(
    _windshieldGeo: THREE.BufferGeometry | null,
    _sideLeftGeo: THREE.BufferGeometry | null,
    _sideRightGeo: THREE.BufferGeometry | null,
    _mirrorLeftGeo: THREE.BufferGeometry | null = null,
    _mirrorRightGeo: THREE.BufferGeometry | null = null
  ): void {
    // Independent cockpit uses its own sealed canopy & aero mirror geometry while real Corvette hood aligns via carModel!
  }

  private buildCabinLights(): void {
    this.clusterBounceLight = new THREE.PointLight(0x8ec4ff, 0.36, 1.45, 1.9);
    this.clusterBounceLight.position.set(this.driverX, 0.88, -0.34);

    this.consoleLight = new THREE.PointLight(0xffb45c, 0.48, 1.45, 1.9);
    this.consoleLight.position.set(0.02, 0.84, -0.14);

    // Overhead warm subtle dome map-light pool washing both seats & H-gate shifter
    this.mapPinLight = new THREE.PointLight(0xffd092, 0.34, 1.85, 2.0);
    this.mapPinLight.position.set(0.0, 1.18, 0.05);

    this.moonRimDir = new THREE.DirectionalLight(0x8eb8e8, 0.52);
    this.moonRimDir.position.set(-0.9, 1.7, -1.2);

    this.ambientFill = new THREE.HemisphereLight(0x5c7aa2, 0x0d1219, 0.36);

    this.sweepWarmLight = new THREE.PointLight(0xffa43c, 0, 6.8, 1.8);
    this.sweepWarmLight.position.set(0.3, 1.4, -0.8);
    this.sweepCoolLight = new THREE.PointLight(0xc2ddff, 0, 6.8, 1.8);
    this.sweepCoolLight.position.set(0.3, 1.4, -0.8);

    this.root.add(
      this.clusterBounceLight,
      this.consoleLight,
      this.mapPinLight,
      this.moonRimDir,
      this.ambientFill,
      this.sweepWarmLight,
      this.sweepCoolLight
    );
  }

  public setWeather(mode: WeatherMode): void {
    this.weather = mode;
    const rain = mode === 'rain' ? 1.0 : mode === 'foggy' ? 0.12 : 0.0;
    const fog = mode === 'foggy' ? 1.0 : mode === 'rain' ? 0.14 : 0.0;
    const snow = mode === 'snow' ? 1.0 : 0.0;
    this.glassUniforms.uRainAmt.value = rain;
    this.glassUniforms.uFogAmt.value = fog;
    this.glassUniforms.uSnowAmt.value = snow;
    this.sideGlassUniforms.uRainAmt.value = rain;
    this.sideGlassUniforms.uFogAmt.value = fog;
    this.sideGlassUniforms.uSnowAmt.value = snow;
  }

  public setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  private drawCluster(state: PhysicsState, lightsOn: boolean, highBeams: boolean, blinker: BlinkerMode, blinkerOn: boolean): void {
    const key = `${Math.round(state.speedKmh)}|${state.gear}|${lightsOn}|${highBeams}|${blinker}|${blinkerOn}|${state.absActive}|${state.tcsActive}|${this.weather}|${Math.round(state.latG * 10)}|${Math.round(state.longG * 10)}`;
    if (key === this.lastClusterKey) return;
    this.lastClusterKey = key;

    const ctx = this.clusterCtx;
    const w = this.clusterCanvas.width, h = this.clusterCanvas.height;
    ctx.fillStyle = '#070a0f'; ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(130, 175, 225, 0.28)'; ctx.lineWidth = 4; ctx.strokeRect(8, 8, w - 16, h - 16);

    const leftOn = blinkerOn && (blinker === 'left' || blinker === 'hazard');
    const rightOn = blinkerOn && (blinker === 'right' || blinker === 'hazard');
    ctx.font = 'bold 34px "JetBrains Mono", monospace'; ctx.textAlign = 'center';
    ctx.fillStyle = leftOn ? '#36ef7b' : 'rgba(60,80,100,0.28)'; ctx.fillText('◀', 64, 58);
    ctx.fillStyle = rightOn ? '#36ef7b' : 'rgba(60,80,100,0.28)'; ctx.fillText('▶', w - 64, 58);

    ctx.font = 'bold 20px "JetBrains Mono", monospace';
    ctx.fillStyle = lightsOn ? '#43d87a' : 'rgba(90,110,130,0.3)'; ctx.fillText('LOW', 150, 52);
    ctx.fillStyle = highBeams ? '#5cb0ff' : 'rgba(90,110,130,0.3)'; ctx.fillText('HIGH', 238, 52);

    ctx.font = '600 132px "JetBrains Mono", monospace';
    ctx.fillStyle = state.gear === -1 ? '#ff9f38' : '#f2a44c';
    ctx.fillText(state.gear === -1 ? 'R' : `M${state.gear}`, w / 2, 206);

    ctx.font = '300 72px "JetBrains Mono", monospace';
    ctx.fillStyle = '#eef4ff';
    ctx.fillText(`${Math.round(Math.max(0, state.speedKmh))}`, w / 2, 294);
    ctx.font = '500 18px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(180,200,224,0.65)'; ctx.fillText('KM / H', w / 2, 322);

    const gx = w / 2, gy = 392, gr = 42;
    ctx.strokeStyle = 'rgba(120,160,205,0.32)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(gx, gy, gr, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(gx - gr, gy); ctx.lineTo(gx + gr, gy); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(gx, gy - gr); ctx.lineTo(gx, gy + gr); ctx.stroke();
    const dx = Math.max(-1, Math.min(1, state.latG / 1.4)) * gr * 0.85;
    const dy = Math.max(-1, Math.min(1, state.longG / 1.4)) * gr * 0.85;
    ctx.fillStyle = '#ff5738';
    ctx.beginPath(); ctx.arc(gx + dx, gy + dy, 7, 0, Math.PI * 2); ctx.fill();

    ctx.font = '600 19px "JetBrains Mono", monospace';
    ctx.fillStyle = state.absActive ? '#ffb638' : 'rgba(100,120,140,0.32)'; ctx.fillText('ABS', 74, 474);
    ctx.fillStyle = state.tcsActive ? '#ffb638' : 'rgba(100,120,140,0.32)'; ctx.fillText('TCS', w - 74, 474);
    ctx.fillStyle = '#8cc4ff'; ctx.fillText(`${this.weather.toUpperCase()} +4°`, w / 2, 474);

    this.clusterTex.needsUpdate = true;
  }

  /**
   * High-resolution 768x384 OEM OLED/VFD Head Unit UI with station preset pills,
   * live track artist/title, stereo clock, peak-hold spectrum EQ & frequency scale!
   */
  public drawRetroPlayer(trackName: string, playing: boolean, timeSec: number, speedKmh: number): void {
    const stamp = Math.floor(timeSec * 10);
    if (stamp === this.lastRetroStamp) return;
    this.lastRetroStamp = stamp;

    const ctx = this.retroCtx;
    const w = this.retroCanvas.width, h = this.retroCanvas.height;

    // Deep glossy OLED gradient backdrop
    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#0a0f18');
    bg.addColorStop(1, '#06080d');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);

    // Top thin status bar + frequency preset pills
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    ctx.fillRect(0, 0, w, 58);
    ctx.font = '600 22px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    const presets = ['104.7', '98.3', '101.5', 'USB'];
    presets.forEach((p, idx) => {
      const active = playing ? idx === 3 : idx === 0;
      const px = 22 + idx * 112;
      ctx.fillStyle = active ? 'rgba(93, 232, 214, 0.18)' : 'rgba(255,255,255,0.04)';
      ctx.fillRect(px, 12, 98, 34);
      ctx.strokeStyle = active ? '#5de8d6' : 'rgba(255,255,255,0.12)';
      ctx.lineWidth = 2;
      ctx.strokeRect(px, 12, 98, 34);
      ctx.fillStyle = active ? '#8df7e8' : 'rgba(180,198,220,0.58)';
      ctx.fillText(p, px + 14, 37);
    });

    ctx.textAlign = 'right';
    ctx.fillStyle = '#f2a44c';
    ctx.fillText('ST · +4°', w - 122, 37);
    const mm = String(Math.floor(timeSec / 60) % 60).padStart(2, '0');
    const ss = String(Math.floor(timeSec) % 60).padStart(2, '0');
    ctx.fillStyle = '#d6e4f8';
    ctx.fillText(`${mm}:${ss}`, w - 24, 37);

    // Main title & subtitle
    const title = (trackName && !trackName.includes('--')) ? trackName : 'NIGHTLINE +4° FM';
    ctx.textAlign = 'left';
    ctx.font = '600 46px "JetBrains Mono", monospace';
    ctx.fillStyle = '#7bf5e2';
    ctx.fillText(title.slice(0, 19), 26, 128);
    ctx.font = '500 22px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(242, 164, 76, 0.85)';
    ctx.fillText(playing ? 'NOW PLAYING · HI-FI STEREO' : 'NIGHT DRIVE BROADCAST · RDS', 26, 164);

    // Smooth dual-tone peak-hold spectrum EQ bars
    const bars = 32;
    const barBase = 294;
    for (let i = 0; i < bars; i++) {
      const amp = playing
        ? 0.22 + 0.75 * Math.abs(Math.sin(timeSec * 6.8 + i * 0.62) * Math.cos(timeSec * 2.9 + i * 0.28))
        : 0.14 + 0.22 * Math.abs(Math.sin(timeSec * 2.4 + i * 0.42 + speedKmh * 0.02));
      const bh = Math.round(amp * 92);
      const bx = 26 + i * 22.5;
      const g = ctx.createLinearGradient(0, barBase, 0, barBase - 94);
      g.addColorStop(0, '#36cfc2');
      g.addColorStop(0.68, '#7af5e2');
      g.addColorStop(1, '#ff9c3b');
      ctx.fillStyle = g;
      ctx.fillRect(bx, barBase - bh, 15, bh);
      // Floating peak cap
      ctx.fillStyle = amp > 0.72 ? '#ffae4c' : '#d2fff8';
      ctx.fillRect(bx, barBase - bh - 6, 15, 3);
    }

    // Bottom radio dial scale bar
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(26, 326, w - 52, 2);
    ctx.font = '500 18px "JetBrains Mono", monospace';
    ctx.fillStyle = 'rgba(180,200,224,0.48)';
    for (let k = 0; k < 6; k++) {
      ctx.fillText(`${88 + k * 4}`, 28 + k * 130, 358);
    }
    // Luminous amber tuning needle indicator
    const needleX = 28 + ((playing ? 0.84 : 0.42) * (w - 84));
    ctx.fillStyle = '#ff9c3b';
    ctx.fillRect(needleX, 316, 4, 22);

    this.retroTex.needsUpdate = true;
  }

  public update(
    dt: number,
    timeSec: number,
    state: PhysicsState,
    wipersOn: boolean,
    lightsOn: boolean,
    highBeams: boolean,
    blinker: BlinkerMode,
    blinkerOn: boolean,
    stereoText: string,
    stereoPlaying: boolean,
    lampSweep?: LampSweepSample,
    throttleInput = 0,
    brakeInput = 0,
    handbrakeHeld = false
  ): void {
    this.root.position.set(state.x, state.y + (state.heaveOffset ?? 0), state.z);
    this.root.rotation.set(state.pitch, state.heading, state.roll);

    const faceEmit = lightsOn ? (highBeams ? 1.05 : 0.88) : 0.28;
    for (let i = 0; i < this.gaugeFaceMats.length; i++) this.gaugeFaceMats[i].emissiveIntensity = faceEmit;

    // Live analog needles mapped accurately to uploaded PNG dial scales
    this.shiftSmoothRpm += (state.rpm - this.shiftSmoothRpm) * Math.min(1, dt * 16);
    const rpmK = Math.max(0, Math.min(10, this.shiftSmoothRpm / 1000));
    this.rpmNeedle.rotation.z = (-0.60 - rpmK * 0.165) * Math.PI;

    const spdClamped = Math.max(0, Math.min(200, state.speedKmh));
    this.spdNeedle.rotation.z = (0.77 - (spdClamped / 200) * 1.54) * Math.PI;

    const targetBoost = Math.max(0.15, Math.min(3.8, 0.25 + throttleInput * (state.rpm / state.maxRpm) * 3.1));
    this.boostSmooth += (targetBoost - this.boostSmooth) * Math.min(1, dt * 8);
    this.turboNeedle.rotation.z = (1.0 - (this.boostSmooth / 4.0) * 1.48) * Math.PI;

    const tempC = 88 + Math.min(18, state.speedKmh * 0.08 + Math.sin(timeSec * 0.35) * 1.4);
    this.tempNeedle.rotation.z = (0.34 - ((tempC - 40) / 80) * 0.68) * Math.PI;

    const fuel01 = Math.max(0.24, 0.84 - state.distanceM * 0.00003);
    this.fuelNeedle.rotation.z = (0.33 - fuel01 * 0.66) * Math.PI;

    const rpmPct = (state.rpm - 3200) / Math.max(1000, state.maxRpm - 3200);
    const flash = Math.sin(timeSec * 28) > 0;
    for (let i = 0; i < this.shiftLeds.length; i++) {
      const lit = rpmPct > i / this.shiftLeds.length && (rpmPct < 0.94 || flash);
      this.shiftLeds[i].color.setHex(lit ? (i < 4 ? 0x35ef7a : i < 7 ? 0xffae26 : 0xff2820) : 0x12161c);
    }

    this.throttlePedalPivot.rotation.x = -throttleInput * 0.26;
    this.brakePedalPivot.rotation.x = -brakeInput * 0.22;
    this.clutchPedalPivot.rotation.x = -(state.shiftPulse > 0.2 ? 0.24 : 0);

    const surfaceFeel = state.surfaceTag === 'offroad' ? 0.010 : state.surfaceTag === 'shoulder' ? 0.003 : 0;
    const roadJitter = surfaceFeel * Math.min(1, state.speedKmh / 65) * Math.sin(timeSec * 12.0);
    this.wheelPivot.rotation.z = state.steerAngle * 3.15 + roadJitter;

    if (state.shiftPulse > 0.75) {
      this.shiftPaddleTimer = 0.16;
      this.shiftPaddleSide = state.shiftDir >= 0 ? 1 : -1;
    }
    this.shiftPaddleTimer = Math.max(0, this.shiftPaddleTimer - dt);
    const padAng = (this.shiftPaddleTimer / 0.16) * 0.22;
    this.paddleRight.rotation.y = this.shiftPaddleSide > 0 ? -padAng : 0;
    this.paddleLeft.rotation.y = this.shiftPaddleSide < 0 ? padAng : 0;

    let gx = 0, gz = 0;
    if (state.gear === -1) { gx = 0.24; gz = 0.20; }
    else if (state.gear === 1) { gx = 0.09; gz = -0.20; }
    else if (state.gear === 2) { gx = 0.09; gz = 0.20; }
    else if (state.gear === 3) { gx = -0.09; gz = -0.20; }
    else if (state.gear === 4) { gx = -0.09; gz = 0.20; }
    else if (state.gear === 5) { gx = -0.24; gz = -0.20; }
    else if (state.gear === 6) { gx = -0.24; gz = 0.20; }
    this.shifterPivot.rotation.z += (gx - this.shifterPivot.rotation.z) * Math.min(1, dt * 16);
    this.shifterPivot.rotation.x += (gz - this.shifterPivot.rotation.x) * Math.min(1, dt * 16);

    const hbTarget = handbrakeHeld ? -0.44 : 0;
    this.handbrakePivot.rotation.x += (hbTarget - this.handbrakePivot.rotation.x) * Math.min(1, dt * 16);

    const tTarget = blinker === 'left' ? 0.22 : blinker === 'right' ? -0.22 : 0;
    this.turnStalkPivot.rotation.z += (tTarget - this.turnStalkPivot.rotation.z) * Math.min(1, dt * 16);
    this.turnStalkPivot.rotation.y += ((highBeams ? 0.16 : 0) - this.turnStalkPivot.rotation.y) * Math.min(1, dt * 16);
    this.wiperStalkPivot.rotation.z += ((wipersOn ? 0.18 : 0) - this.wiperStalkPivot.rotation.z) * Math.min(1, dt * 16);

    const targetAng = Math.max(-0.42, Math.min(0.42, state.latG * 0.26 + roadJitter * 1.8));
    this.charmVel += ((targetAng - this.charmAngle) * 32.0 - this.charmVel * 4.8) * dt;
    this.charmAngle += this.charmVel * dt;
    this.charmPivot.rotation.z = this.charmAngle;
    this.charmPivot.rotation.x = Math.max(-0.22, Math.min(0.22, state.longG * 0.14));

    const activeRain = this.weather === 'rain' || this.weather === 'snow';
    if (wipersOn && activeRain) {
      const rate = this.weather === 'snow' ? 3.2 : 4.2 + Math.min(1.6, state.speedKmh / 95);
      this.wiperPhase += dt * rate;
      const sweep = (Math.sin(this.wiperPhase) * 0.5 + 0.5) * 1.92;
      this.prevWiperAngle = this.wiperAngle;
      this.wiperAngle += (sweep - this.wiperAngle) * Math.min(1, dt * 16);
      this.wetTrailL = Math.max(0.58, this.wetTrailL - dt * 0.18);
      this.wetTrailR = Math.max(0.58, this.wetTrailR - dt * 0.18);
      if (Math.abs(this.wiperAngle - this.prevWiperAngle) > 0.01 && this.wiperAngle > 0.25 && this.wiperAngle < 1.6) {
        this.wetTrailL = 1.0; this.wetTrailR = 1.0;
      }
    } else if (wipersOn) {
      this.wiperAngle *= Math.exp(-8 * dt);
      this.wetTrailL = Math.max(0.4, this.wetTrailL - dt * 0.1);
      this.wetTrailR = Math.max(0.4, this.wetTrailR - dt * 0.1);
    } else {
      this.wiperAngle *= Math.exp(-9 * dt);
      this.wetTrailL = Math.max(0, this.wetTrailL - dt * 0.24);
      this.wetTrailR = Math.max(0, this.wetTrailR - dt * 0.24);
    }
    // Tandem rest parked horizontally along lower cowl (-1.42 rad -> sweeps cleanly up across glass!)
    this.wiperLeftPivot.rotation.z = -1.42 + this.wiperAngle * 0.72;
    this.wiperRightPivot.rotation.z = -1.44 + this.wiperAngle * 0.72;

    if (lampSweep) {
      this.sweepWarmLight.position.copy(lampSweep.warmLocal);
      this.sweepWarmLight.intensity = lampSweep.warmWeight * 1.55;
      this.sweepCoolLight.position.copy(lampSweep.coolLocal);
      this.sweepCoolLight.intensity = lampSweep.coolWeight * 1.25;
      this.glassUniforms.uWarmTint.value = Math.min(1.0, lampSweep.warmWeight * 0.85);
      this.glassUniforms.uCoolTint.value = Math.min(1.0, lampSweep.coolWeight * 0.85);
      this.sideGlassUniforms.uWarmTint.value = this.glassUniforms.uWarmTint.value;
      this.sideGlassUniforms.uCoolTint.value = this.glassUniforms.uCoolTint.value;
    }

    const spdKmh = Math.max(0, state.speedKmh);
    const windRate = Math.max(0, (spdKmh - 10) / 55);
    this.wsFlowDown += dt * 0.38;
    this.wsFlowUp += dt * (0.25 + windRate * 2.15);
    this.sideFlowDown += dt * 0.42;
    this.sideFlowBack += dt * (0.08 + windRate * 2.65);

    this.glassUniforms.uTime.value = timeSec;
    this.glassUniforms.uSpeed.value = spdKmh;
    this.glassUniforms.uFlowUp.value = this.wsFlowUp;
    this.glassUniforms.uFlowDown.value = this.wsFlowDown;
    this.glassUniforms.uClearTrailL.value = this.wetTrailL;
    this.glassUniforms.uClearTrailR.value = this.wetTrailR;
    this.glassUniforms.uWiperAng.value = this.wiperAngle;

    this.sideGlassUniforms.uTime.value = timeSec;
    this.sideGlassUniforms.uSpeed.value = spdKmh;
    this.sideGlassUniforms.uFlowBack.value = this.sideFlowBack;
    this.sideGlassUniforms.uFlowDown.value = this.sideFlowDown;

    this.drawCluster(state, lightsOn, highBeams, blinker, blinkerOn);
    this.drawRetroPlayer(stereoText, stereoPlaying, timeSec, state.speedKmh);
  }

  public renderMirrors(renderer: THREE.WebGLRenderer, scene: THREE.Scene, state: PhysicsState): void {
    if (!this.root.visible) return;
    const prevTarget = renderer.getRenderTarget();
    this.root.visible = false;
    const fwdX = -Math.sin(state.heading), fwdZ = -Math.cos(state.heading);
    const rgtX = Math.cos(state.heading), rgtZ = -Math.sin(state.heading);

    const slot = this.mirrorRoundRobin % 3;
    this.mirrorRoundRobin++;
    if (slot === 0) {
      this.mirrorCam.position.set(state.x - fwdX * 0.15, state.y + 1.16, state.z - fwdZ * 0.15);
      this.mirrorCam.lookAt(state.x - fwdX * 30, state.y + 1.06, state.z - fwdZ * 30);
      renderer.setRenderTarget(this.rearRT);
      renderer.render(scene, this.mirrorCam);
    } else if (slot === 1) {
      this.sideMirrorCam.position.set(state.x - rgtX * 1.02, state.y + 0.92, state.z - rgtZ * 1.02);
      this.sideMirrorCam.lookAt(state.x - fwdX * 26 - rgtX * 4.2, state.y + 0.86, state.z - fwdZ * 26 - rgtZ * 4.2);
      renderer.setRenderTarget(this.sideRT);
      renderer.render(scene, this.sideMirrorCam);
    } else {
      this.sideMirrorCam.position.set(state.x + rgtX * 1.02, state.y + 0.92, state.z + rgtZ * 1.02);
      this.sideMirrorCam.lookAt(state.x - fwdX * 26 + rgtX * 4.2, state.y + 0.86, state.z - fwdZ * 26 + rgtZ * 4.2);
      renderer.setRenderTarget(this.rightSideRT);
      renderer.render(scene, this.sideMirrorCam);
    }

    this.root.visible = true;
    renderer.setRenderTarget(prevTarget);
  }

  public dispose(): void {
    this.rearRT.dispose();
    this.sideRT.dispose();
    this.rightSideRT.dispose();
    this.clusterTex.dispose();
    this.retroTex.dispose();
    this.emblemTex.dispose();
    for (const t of this.gaugeTextures) t.dispose();
  }
}
