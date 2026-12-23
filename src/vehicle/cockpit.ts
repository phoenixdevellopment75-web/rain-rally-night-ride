import * as THREE from 'three';
import type { BlinkerMode, WeatherMode } from '../types';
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

/**
 * Assetto Corsa-grade sculpted Corvette C7 Stingray cockpit:
 * - Double-cowl stitched-leather dash, woven carbon-fiber waterfall, Alcantara pillars & glare shield
 * - Sculpted flat-bottom C7 motorsport steering wheel (Alcantara/leather grip, carbon spokes, crossed-flags emblem, animated paddles)
 * - Retro 80s/90s DIN Cassette/VFD stereo player in right-bottom-middle of cockpit view with animated reels & spectrum EQ
 * - Layered night interior lighting + dynamic passing-streetlamp light/shadow sweep across dash & wheel
 * - Immersive refractive rain/snow/fog droplet shaders on curved WINDSHIELD + LEFT & RIGHT SIDE WINDOWS!
 * - Animated gear shifter gate, turn/wiper stalks, swaying charm, speed-reactive wipers & OLED shift lights
 */
export class CockpitRig {
  public readonly root = new THREE.Group();
  private wheelPivot = new THREE.Group();
  private paddleLeft!: THREE.Mesh;
  private paddleRight!: THREE.Mesh;
  private shifterPivot = new THREE.Group();
  private bootFolds: THREE.Mesh[] = [];
  private turnStalkPivot = new THREE.Group();
  private wiperStalkPivot = new THREE.Group();
  private throttlePedalPivot = new THREE.Group();
  private brakePedalPivot = new THREE.Group();
  private clutchPedalPivot = new THREE.Group();

  private clusterCanvas: HTMLCanvasElement;
  private clusterCtx: CanvasRenderingContext2D;
  private clusterTex: THREE.CanvasTexture;
  private lastClusterKey = '';

  private retroCanvas: HTMLCanvasElement;
  private retroCtx: CanvasRenderingContext2D;
  private retroTex: THREE.CanvasTexture;
  private lastRetroStamp = -1;
  private reelLeft!: THREE.Group;
  private reelRight!: THREE.Group;
  private retroLight!: THREE.PointLight;

  private charmPivot = new THREE.Group();
  private charmAngle = 0;
  private charmVel = 0;

  private wiperLeftPivot = new THREE.Group();
  private wiperRightPivot = new THREE.Group();
  public wiperPhase = 0;
  private wiperAngle = 0;
  private prevWiperAngle = 0;
  private wetTrailL = 1.0;
  private wetTrailR = 1.0;
  private shiftPaddleTimer = 0;
  private shiftPaddleSide = 1;
  private weather: WeatherMode = 'rain';

  private sweepWarmLight!: THREE.PointLight;
  private sweepCoolLight!: THREE.PointLight;
  private clusterBounceLight!: THREE.PointLight;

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
  private wsFlowUp = 0;
  private wsFlowDown = 0;
  private sideFlowBack = 0;
  private sideFlowDown = 0;

  private rearRT: THREE.WebGLRenderTarget;
  private sideRT: THREE.WebGLRenderTarget;
  private rightSideRT: THREE.WebGLRenderTarget;
  private mirrorCam = new THREE.PerspectiveCamera(48, 2.5, 0.25, 160);
  private sideMirrorCam = new THREE.PerspectiveCamera(44, 1.45, 0.25, 145);
  private mirrorRoundRobin = 0;

  private leatherMat!: THREE.MeshStandardMaterial;
  private alcantaraMat!: THREE.MeshStandardMaterial;
  private clothMat!: THREE.MeshStandardMaterial;
  private carbonMat!: THREE.MeshStandardMaterial;
  private plasticMat!: THREE.MeshStandardMaterial;
  private aluMat!: THREE.MeshStandardMaterial;
  private stitchMat!: THREE.MeshStandardMaterial;
  private ledRedMat!: THREE.MeshBasicMaterial;
  private emblemTex!: THREE.CanvasTexture;

  private readonly driverX = CORVETTE_CONFIG.steeringWheelAnchor.x; // -0.387m

  constructor(mirrorSize = 224) {
    const leatherPbr = createLeatherPbr();
    leatherPbr.map.repeat.set(5, 3);
    leatherPbr.roughnessMap.repeat.set(5, 3);
    leatherPbr.normalMap.repeat.set(5, 3);

    const alcantaraPbr = createAlcantaraPbr();
    alcantaraPbr.map.repeat.set(7, 5);
    alcantaraPbr.roughnessMap.repeat.set(7, 5);
    alcantaraPbr.normalMap.repeat.set(7, 5);

    const clothPbr = createClothWeavePbr();
    clothPbr.map.repeat.set(10, 10);
    clothPbr.roughnessMap.repeat.set(10, 10);
    clothPbr.normalMap.repeat.set(10, 10);

    const carbonPbr = createCarbonFiberPbr();
    carbonPbr.map.repeat.set(8, 8);
    carbonPbr.roughnessMap.repeat.set(8, 8);
    carbonPbr.normalMap.repeat.set(8, 8);

    const plasticPbr = createPlasticGrainPbr();
    plasticPbr.map.repeat.set(6, 6);
    plasticPbr.roughnessMap.repeat.set(6, 6);
    plasticPbr.normalMap.repeat.set(6, 6);

    this.leatherMat = new THREE.MeshStandardMaterial({
      map: leatherPbr.map,
      roughnessMap: leatherPbr.roughnessMap,
      normalMap: leatherPbr.normalMap,
      normalScale: new THREE.Vector2(0.55, 0.55),
      color: 0x262a31,
      roughness: 0.90,
      metalness: 0.0,
      envMapIntensity: 0.11,
    });
    this.alcantaraMat = new THREE.MeshStandardMaterial({
      map: alcantaraPbr.map,
      roughnessMap: alcantaraPbr.roughnessMap,
      normalMap: alcantaraPbr.normalMap,
      normalScale: new THREE.Vector2(0.88, 0.88),
      color: 0x262b33,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.08,
    });
    this.clothMat = new THREE.MeshStandardMaterial({
      map: clothPbr.map,
      roughnessMap: clothPbr.roughnessMap,
      normalMap: clothPbr.normalMap,
      normalScale: new THREE.Vector2(0.95, 0.95),
      color: 0x2d323b,
      roughness: 0.94,
      metalness: 0.0,
      envMapIntensity: 0.07,
    });
    this.carbonMat = new THREE.MeshStandardMaterial({
      map: carbonPbr.map,
      roughnessMap: carbonPbr.roughnessMap,
      normalMap: carbonPbr.normalMap,
      normalScale: new THREE.Vector2(0.32, 0.32),
      color: 0x3b424d,
      roughness: 0.64,
      metalness: 0.08,
      envMapIntensity: 0.16,
    });
    this.plasticMat = new THREE.MeshStandardMaterial({
      map: plasticPbr.map,
      roughnessMap: plasticPbr.roughnessMap,
      normalMap: plasticPbr.normalMap,
      normalScale: new THREE.Vector2(0.45, 0.45),
      color: 0x20242b,
      roughness: 0.84,
      metalness: 0.02,
      envMapIntensity: 0.12,
    });
    const aluTex = createBrushedAluTexture();
    this.aluMat = new THREE.MeshStandardMaterial({
      map: aluTex,
      color: 0x767f8b,
      roughness: 0.44,
      metalness: 0.72,
      envMapIntensity: 0.38,
    });
    this.stitchMat = new THREE.MeshStandardMaterial({
      color: 0xb82422,
      roughness: 0.65,
      metalness: 0.05,
    });
    this.ledRedMat = new THREE.MeshBasicMaterial({ color: 0x6e1412 });
    this.emblemTex = createCorvetteEmblemTexture();

    this.rearRT = new THREE.WebGLRenderTarget(mirrorSize, Math.round(mirrorSize * 0.4), { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.sideRT = new THREE.WebGLRenderTarget(Math.round(mirrorSize * 0.75), Math.round(mirrorSize * 0.52), { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.rightSideRT = new THREE.WebGLRenderTarget(Math.round(mirrorSize * 0.75), Math.round(mirrorSize * 0.52), { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });

    this.clusterCanvas = document.createElement('canvas');
    this.clusterCanvas.width = 1024;
    this.clusterCanvas.height = 384;
    this.clusterCtx = this.clusterCanvas.getContext('2d')!;
    this.clusterTex = new THREE.CanvasTexture(this.clusterCanvas);
    this.clusterTex.colorSpace = THREE.SRGBColorSpace;
    this.clusterTex.anisotropy = 4;

    this.retroCanvas = document.createElement('canvas');
    this.retroCanvas.width = 512;
    this.retroCanvas.height = 192;
    this.retroCtx = this.retroCanvas.getContext('2d')!;
    this.retroTex = new THREE.CanvasTexture(this.retroCanvas);
    this.retroTex.colorSpace = THREE.SRGBColorSpace;
    this.retroTex.anisotropy = 4;

    this.root.rotation.order = 'YXZ';
    this.buildSculptedDashAndTub();
    this.buildFootwellAndPedals();
    this.buildInstrumentBinnacle();
    this.buildSculptedConsoleAndRetroPlayer();
    this.buildPillarsHeaderAndDoors();
    this.buildSteeringWheel();
    this.buildMirrorsAndCharm();
    this.buildWipersAndGlass();
    this.buildCabinLights();
  }

  /**
   * Sculpted wall-to-wall Corvette C7 double-cowl dashboard, Alcantara glare shield,
   * curved aluminum wrap trim spine, real double-stitching tubes & recessed angled air vents.
   */
  private buildSculptedDashAndTub(): void {
    // Organic sculpted dashboard cross-section extruded across full cabin width x=[-0.80, +0.80]
    const dashShape = new THREE.Shape();
    dashShape.moveTo(-0.79, 0.76);
    dashShape.quadraticCurveTo(-0.74, 0.818, -0.56, 0.822);
    dashShape.quadraticCurveTo(-0.46, 0.826, -0.405, 0.790);
    dashShape.quadraticCurveTo(-0.375, 0.762, -0.405, 0.700);
    dashShape.quadraticCurveTo(-0.435, 0.610, -0.470, 0.545);
    dashShape.lineTo(-0.62, 0.355);
    dashShape.lineTo(-0.79, 0.355);
    dashShape.closePath();

    const dashGeo = new THREE.ExtrudeGeometry(dashShape, {
      depth: 1.54,
      bevelEnabled: true,
      bevelThickness: 0.022,
      bevelSize: 0.016,
      bevelSegments: 3,
      curveSegments: 16,
    });
    dashGeo.translate(0, 0, -0.77);
    dashGeo.rotateY(-Math.PI / 2);
    this.root.add(new THREE.Mesh(dashGeo, this.leatherMat));

    // Upper anti-glare matte Alcantara deck pad matching windshield rake seamlessly to hood cowl
    const glarePad = new THREE.Mesh(
      new THREE.CylinderGeometry(0.19, 0.19, 1.52, 14, 1, false, 0, Math.PI),
      this.alcantaraMat
    );
    glarePad.rotation.z = Math.PI / 2;
    glarePad.scale.set(0.14, 1, 1.25);
    glarePad.position.set(0, 0.822, -0.60);
    this.root.add(glarePad);

    // Lower woven-cloth knee bolsters wrapping under both dash sides
    const leftKnee = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.18, 0.06), this.clothMat);
    leftKnee.position.set(this.driverX, 0.56, -0.45);
    leftKnee.rotation.x = 0.28;
    const rightKnee = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.18, 0.06), this.clothMat);
    rightKnee.position.set(0.39, 0.56, -0.45);
    rightKnee.rotation.x = 0.28;
    this.root.add(leftKnee, rightKnee);

    // Sculpted crimson double-stitching cord hugging the rounded leading dash brow
    const stitchPts = [
      new THREE.Vector3(-0.75, 0.812, -0.44),
      new THREE.Vector3(-0.56, 0.824, -0.445),
      new THREE.Vector3(-0.18, 0.824, -0.445),
      new THREE.Vector3(0.08, 0.812, -0.455),
      new THREE.Vector3(0.45, 0.806, -0.455),
      new THREE.Vector3(0.75, 0.802, -0.445),
    ];
    const stitchCurve = new THREE.CatmullRomCurve3(stitchPts);
    this.root.add(new THREE.Mesh(new THREE.TubeGeometry(stitchCurve, 28, 0.0028, 6, false), this.stitchMat));

    // Curved C7 brushed-aluminum wrap trim sweeping from left door into center stack
    const wrapCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.75, 0.745, -0.37),
      new THREE.Vector3(-0.62, 0.752, -0.405),
      new THREE.Vector3(-0.22, 0.758, -0.41),
      new THREE.Vector3(-0.12, 0.742, -0.40),
    ]);
    this.root.add(new THREE.Mesh(new THREE.TubeGeometry(wrapCurve, 22, 0.0085, 8, false), this.aluMat));

    // Passenger carbon inlay strip & slim sculpted passenger air vents
    const passInlay = new THREE.Mesh(new THREE.BoxGeometry(0.48, 0.036, 0.018), this.carbonMat);
    passInlay.position.set(0.48, 0.768, -0.402);
    passInlay.rotation.y = -0.06;
    this.root.add(passInlay);

    const buildVent = (vx: number, vy: number, vz: number, ry: number) => {
      const vg = new THREE.Group();
      vg.position.set(vx, vy, vz);
      vg.rotation.y = ry;
      const frameShape = new THREE.Shape();
      const hw = 0.056, hh = 0.025, r = 0.012;
      frameShape.moveTo(-hw + r, -hh); frameShape.lineTo(hw - r, -hh); frameShape.quadraticCurveTo(hw, -hh, hw, -hh + r);
      frameShape.lineTo(hw, hh - r); frameShape.quadraticCurveTo(hw, hh, hw - r, hh);
      frameShape.lineTo(-hw + r, hh); frameShape.quadraticCurveTo(-hw, hh, -hw, hh - r);
      frameShape.lineTo(-hw, -hh + r); frameShape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
      const bezel = new THREE.Mesh(new THREE.ExtrudeGeometry(frameShape, { depth: 0.018, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.003, bevelSegments: 2 }), this.plasticMat);
      vg.add(bezel);
      for (let s = -1; s <= 1; s++) {
        const slat = new THREE.Mesh(new THREE.BoxGeometry(0.092, 0.0036, 0.012), this.aluMat);
        slat.position.set(0, s * 0.011, 0.018);
        vg.add(slat);
      }
      const trim = new THREE.Mesh(new THREE.TorusGeometry(0.007, 0.002, 6, 12), this.aluMat);
      trim.position.set(0, 0, 0.023);
      vg.add(trim);
      this.root.add(vg);
    };
    buildVent(-0.64, 0.742, -0.406, 0.14);
    buildVent(0.32, 0.750, -0.408, -0.10);
    buildVent(0.62, 0.742, -0.405, -0.16);

    // Sculpted carpet floor sealing bottom cabin + subtle aluminum dead pedal / pedals
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(1.62, 1.42), this.alcantaraMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0.352, -0.06);
    this.root.add(floor);
  }

  /**
   * Sculpted seamless leather instrument binnacle arching cleanly out of the dash deck
   * with recessed matte bevel, crisp anti-glare OLED cluster & tinted cover glass.
   */
  private buildInstrumentBinnacle(): void {
    const hoodShape = new THREE.Shape();
    hoodShape.moveTo(-0.222, -0.042);
    hoodShape.lineTo(-0.214, 0.015);
    hoodShape.quadraticCurveTo(-0.188, 0.130, 0, 0.140);
    hoodShape.quadraticCurveTo(0.188, 0.130, 0.214, 0.015);
    hoodShape.lineTo(0.222, -0.042);
    hoodShape.lineTo(0.198, -0.042);
    hoodShape.lineTo(0.196, 0.012);
    hoodShape.quadraticCurveTo(0.172, 0.114, 0, 0.122);
    hoodShape.quadraticCurveTo(-0.172, 0.114, -0.196, 0.012);
    hoodShape.lineTo(-0.198, -0.042);
    hoodShape.closePath();

    const hoodGeo = new THREE.ExtrudeGeometry(hoodShape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelThickness: 0.010,
      bevelSize: 0.005,
      bevelSegments: 3,
      curveSegments: 24,
    });
    const hood = new THREE.Mesh(hoodGeo, this.leatherMat);
    hood.position.set(this.driverX, 0.854, -0.59);
    this.root.add(hood);

    // Subtle red eyebrow stitching following the top curve of the binnacle lip
    const archStitchPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 14; i++) {
      const a = Math.PI - (i / 14) * Math.PI;
      archStitchPts.push(new THREE.Vector3(this.driverX + Math.cos(a) * 0.205, 0.860 + Math.sin(a) * 0.130, -0.425));
    }
    this.root.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(archStitchPts), 24, 0.0018, 6, false), this.stitchMat));

    // Solid dark recessed backing inside binnacle
    const backShape = new THREE.Shape().absellipse(0, 0, 0.198, 0.122, 0, Math.PI, false, 0);
    const backing = new THREE.Mesh(new THREE.ShapeGeometry(backShape, 32), this.plasticMat);
    backing.position.set(this.driverX, 0.856, -0.565);
    this.root.add(backing);

    // Wide crisp arched OLED cluster strictly inside the sculpted binnacle arch
    const screenShape = new THREE.Shape();
    screenShape.absellipse(0, 0, 0.194, 0.118, 0, Math.PI, false, 0);
    const screenGeo = new THREE.ShapeGeometry(screenShape, 36);
    const pos = screenGeo.attributes.position as THREE.BufferAttribute;
    const uv = screenGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      uv.setXY(i, (pos.getX(i) + 0.194) / (0.194 * 2), pos.getY(i) / 0.118);
    }
    const screen = new THREE.Mesh(screenGeo, new THREE.MeshBasicMaterial({ map: this.clusterTex }));
    screen.position.set(this.driverX, 0.864, -0.478);
    screen.rotation.x = -0.06;
    this.root.add(screen);

    // Non-reflective anti-glare cover tint over cluster (avoids ghost rearGlow red specular dot!)
    const glassMat = new THREE.MeshBasicMaterial({
      color: 0xaab8cc,
      transparent: true,
      opacity: 0.04,
      depthWrite: false,
    });
    const covGlass = new THREE.Mesh(screenGeo.clone(), glassMat);
    covGlass.position.set(this.driverX, 0.864, -0.472);
    covGlass.rotation.x = -0.06;
    this.root.add(covGlass);
  }

  private drawCluster(state: PhysicsState, lightsOn: boolean, highBeams: boolean, blinker: BlinkerMode, blinkerOn: boolean): void {
    const key = `${Math.round(state.speedKmh)}|${Math.round(state.rpm / 50)}|${state.gear}|${lightsOn}|${highBeams}|${blinker}|${blinkerOn}|${state.absActive}|${state.tcsActive}|${this.weather}|${Math.round(state.latG * 10)}`;
    if (key === this.lastClusterKey) return;
    this.lastClusterKey = key;

    const ctx = this.clusterCtx;
    const w = 1024, h = 384;
    ctx.fillStyle = '#080b10';
    ctx.fillRect(0, 0, w, h);

    // Subtle carbon-grid motorsport OLED texture backing
    ctx.strokeStyle = 'rgba(255,255,255,0.025)';
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 32) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y < h; y += 32) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }

    const drawArrow = (x: number, y: number, dir: -1 | 1, active: boolean) => {
      ctx.fillStyle = active ? '#28e86e' : '#1e2630';
      ctx.beginPath();
      ctx.moveTo(x + dir * 24, y);
      ctx.lineTo(x - dir * 6, y - 18);
      ctx.lineTo(x - dir * 6, y - 8);
      ctx.lineTo(x - dir * 24, y - 8);
      ctx.lineTo(x - dir * 24, y + 8);
      ctx.lineTo(x - dir * 6, y + 8);
      ctx.lineTo(x - dir * 6, y + 18);
      ctx.closePath();
      ctx.fill();
    };
    drawArrow(270, 122, -1, blinkerOn && (blinker === 'left' || blinker === 'hazard'));
    drawArrow(754, 122, 1, blinkerOn && (blinker === 'right' || blinker === 'hazard'));

    // F1-style shift LED bar curving along top inside arch
    const rpmFrac = Math.max(0, Math.min(1, state.rpm / state.maxRpm));
    const shiftLeds = 10;
    for (let i = 0; i < shiftLeds; i++) {
      const f = i / (shiftLeds - 1);
      const sx = 394 + i * 26;
      const lit = rpmFrac > 0.62 + f * 0.34;
      const col = i < 4 ? '#28d868' : i < 7 ? '#f5a524' : '#ff3026';
      ctx.fillStyle = lit ? col : '#181e26';
      ctx.beginPath();
      ctx.arc(sx, 48 + Math.abs(f - 0.5) * 14, 5.5, 0, Math.PI * 2);
      ctx.fill();
    }

    ctx.font = '600 17px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillStyle = lightsOn ? '#28e06a' : '#2a323e'; ctx.fillText('LIGHTS', 368, 86);
    ctx.fillStyle = highBeams ? '#58a6ff' : '#2a323e'; ctx.fillText('HIGH', 462, 86);
    ctx.fillStyle = state.absActive ? '#ffaa33' : '#2a323e'; ctx.fillText('ABS', 556, 86);
    ctx.fillStyle = state.tcsActive ? '#ffaa33' : '#2a323e'; ctx.fillText('TCS', 650, 86);

    // Segmented arc tachometer
    const cx = w / 2, cy = 236, r = 128;
    const totalTicks = 30;
    for (let i = 0; i < totalTicks; i++) {
      const f = i / (totalTicks - 1);
      const a = Math.PI * 0.85 + f * Math.PI * 1.30;
      const lit = f <= rpmFrac;
      ctx.strokeStyle = !lit ? '#1c222c' : f > 0.86 ? '#ff3328' : f > 0.68 ? '#f5a524' : '#dfe7f0';
      ctx.lineWidth = lit ? 11 : 8;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 18), cy + Math.sin(a) * (r - 18));
      ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      ctx.stroke();
    }

    ctx.fillStyle = '#f2f6fa';
    ctx.font = '300 96px "Inter", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(Math.round(state.speedKmh)), cx, cy - 12);
    ctx.fillStyle = '#7b8796';
    ctx.font = '600 16px "JetBrains Mono", monospace';
    ctx.fillText('KM/H', cx, cy + 44);
    ctx.fillStyle = rpmFrac > 0.88 ? '#ff4236' : '#f5a524';
    ctx.font = '700 30px "JetBrains Mono", monospace';
    ctx.fillText(state.gear === -1 ? 'R' : state.gear === 0 ? 'N' : `M${state.gear}`, cx, cy + 88);

    const drawMini = (x: number, y: number, label: string, val: string, frac: number, col: string) => {
      ctx.textAlign = 'left';
      ctx.fillStyle = '#738090'; ctx.font = '600 14px "JetBrains Mono", monospace';
      ctx.fillText(label, x, y);
      ctx.fillStyle = '#e4eaf0'; ctx.font = '600 24px "JetBrains Mono", monospace';
      ctx.fillText(val, x, y + 28);
      ctx.fillStyle = '#1a212b'; ctx.fillRect(x, y + 44, 148, 6);
      ctx.fillStyle = col; ctx.fillRect(x, y + 44, 148 * frac, 6);
    };
    drawMini(146, 194, 'OIL TEMP', '92°C', 0.66, '#f5a524');
    drawMini(112, 290, 'WX / TEMP', `${this.weather.toUpperCase()} ${this.weather === 'snow' ? '-2°' : '+4°'}`, 0.72, '#58a6ff');

    // Live friction-circle G-force radar on right
    const gx = 824, gy = 250, gr = 46;
    ctx.strokeStyle = '#24303e';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(gx, gy, gr, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.arc(gx, gy, gr * 0.5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(gx - gr, gy); ctx.lineTo(gx + gr, gy); ctx.moveTo(gx, gy - gr); ctx.lineTo(gx, gy + gr); ctx.stroke();
    const dx = Math.max(-1, Math.min(1, state.latG / 1.4)) * gr * 0.85;
    const dy = Math.max(-1, Math.min(1, state.longG / 1.4)) * gr * 0.85;
    ctx.fillStyle = '#e0622f';
    ctx.beginPath(); ctx.arc(gx - dx, gy + dy, 4.5, 0, Math.PI * 2); ctx.fill();
    ctx.textAlign = 'center';
    ctx.fillStyle = '#738090'; ctx.font = '600 14px "JetBrains Mono", monospace';
    ctx.fillText(`G ${Math.hypot(state.latG, state.longG).toFixed(2)}`, gx, gy + gr + 22);

    this.clusterTex.needsUpdate = true;
  }

  /**
   * Sculpted C7 center console tunnel + carbon-fiber passenger grab handle +
   * PROMINENT RETRO 80s/90s DIN CASSETTE / VFD STEREO PLAYER mounted in the right-bottom-middle of cockpit view!
   */
  private buildSculptedConsoleAndRetroPlayer(): void {
    // Tapered extruded leather tunnel (no boxy slabs!)
    const tunShape = new THREE.Shape();
    tunShape.moveTo(-0.145, 0.35);
    tunShape.lineTo(-0.125, 0.675);
    tunShape.quadraticCurveTo(-0.115, 0.705, -0.085, 0.708);
    tunShape.lineTo(0.085, 0.708);
    tunShape.quadraticCurveTo(0.115, 0.705, 0.125, 0.675);
    tunShape.lineTo(0.145, 0.35);
    tunShape.closePath();
    const tunGeo = new THREE.ExtrudeGeometry(tunShape, {
      depth: 1.08,
      bevelEnabled: true,
      bevelThickness: 0.015,
      bevelSize: 0.01,
      bevelSegments: 2,
    });
    tunGeo.translate(0, 0, -0.54);
    const tunnel = new THREE.Mesh(tunGeo, this.leatherMat);
    tunnel.position.set(0.0, 0, -0.02);
    this.root.add(tunnel);

    // Carbon-fiber upper waterfall deck plate
    const plateShape = new THREE.Shape();
    plateShape.moveTo(-0.105, -0.44);
    plateShape.lineTo(0.105, -0.44);
    plateShape.quadraticCurveTo(0.118, 0.0, 0.098, 0.44);
    plateShape.lineTo(-0.098, 0.44);
    plateShape.quadraticCurveTo(-0.118, 0.0, -0.105, -0.44);
    const plateGeo = new THREE.ExtrudeGeometry(plateShape, { depth: 0.014, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 2 });
    plateGeo.rotateX(-Math.PI / 2);
    const plate = new THREE.Mesh(plateGeo, this.carbonMat);
    plate.position.set(0, 0.715, 0.0);
    this.root.add(plate);

    // Iconic C7 sculpted passenger grab bar curving down right edge of console
    const grabCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0.118, 0.71, -0.40),
      new THREE.Vector3(0.132, 0.755, -0.28),
      new THREE.Vector3(0.128, 0.728, -0.10),
      new THREE.Vector3(0.118, 0.708, 0.02),
    ]);
    this.root.add(new THREE.Mesh(new THREE.TubeGeometry(grabCurve, 18, 0.014, 10, false), this.leatherMat));

    // ===== Sculpted Integrated Retro DIN Cassette / VFD Stereo Player (Flush on Console — ZERO Dash Clipping!) =====
    const retro = new THREE.Group();
    retro.position.set(0.014, 0.778, -0.292);
    retro.rotation.set(-0.26, -0.22, 0);

    // Beveled cloth/leather center-stack cradle seated cleanly atop waterfall deck (zero penetration into curved dash!)
    const podShape = new THREE.Shape();
    const pw = 0.132, ph = 0.072, pr = 0.016;
    podShape.moveTo(-pw + pr, -ph);
    podShape.lineTo(pw - pr, -ph);
    podShape.quadraticCurveTo(pw, -ph, pw, -ph + pr);
    podShape.lineTo(pw, ph - pr);
    podShape.quadraticCurveTo(pw, ph, pw - pr, ph);
    podShape.lineTo(-pw + pr, ph);
    podShape.quadraticCurveTo(-pw, ph, -pw, ph - pr);
    podShape.lineTo(-pw, -ph + pr);
    podShape.quadraticCurveTo(-pw, -ph, -pw + pr, -ph);
    const podGeo = new THREE.ExtrudeGeometry(podShape, {
      depth: 0.095,
      bevelEnabled: true,
      bevelThickness: 0.009,
      bevelSize: 0.007,
      bevelSegments: 3,
      curveSegments: 10,
    });
    const pod = new THREE.Mesh(podGeo, this.leatherMat);
    pod.position.set(0, 0, -0.095);
    retro.add(pod);

    // Lower cloth console cradle skirt anchoring radio smoothly into waterfall plate
    const cradleBase = new THREE.Mesh(new THREE.BoxGeometry(0.244, 0.068, 0.115), this.clothMat);
    cradleBase.position.set(0, -0.082, -0.048);
    retro.add(cradleBase);

    // Subtle dual-zone HVAC rotary dials + backlit micro-rockers below radio bezel
    const hvacKnobMat = new THREE.MeshStandardMaterial({ color: 0x242a34, roughness: 0.44, metalness: 0.62 });
    for (const side of [-1, 1]) {
      const hk = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.014, 0.014, 18), hvacKnobMat);
      hk.rotation.x = Math.PI / 2;
      hk.position.set(side * 0.078, -0.090, 0.006);
      const hr = new THREE.Mesh(
        new THREE.TorusGeometry(0.0145, 0.0012, 6, 18),
        new THREE.MeshBasicMaterial({ color: side < 0 ? 0x4ca6e8 : 0xe0603a })
      );
      hr.position.set(side * 0.078, -0.090, 0.002);
      retro.add(hk, hr);
    }
    for (let k = -1; k <= 1; k++) {
      const sw = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.010, 0.008), hvacKnobMat);
      sw.position.set(k * 0.026, -0.090, 0.006);
      retro.add(sw);
    }

    // Dark anodized brushed fascia bezel + slim satin metallic surround
    const fasciaMat = new THREE.MeshStandardMaterial({ color: 0x16191f, roughness: 0.62, metalness: 0.35, envMapIntensity: 0.35 });
    const darkKnobMat = new THREE.MeshStandardMaterial({ color: 0x20252e, roughness: 0.50, metalness: 0.55, envMapIntensity: 0.45 });
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(0.252, 0.130, 0.014), fasciaMat);
    bezel.position.set(0, 0, 0.008);
    const rim = new THREE.Mesh(new THREE.BoxGeometry(0.258, 0.136, 0.006), this.plasticMat);
    rim.position.set(0, 0, 0.002);
    retro.add(rim, bezel);

    // Glowing phosphor retro amber/teal VFD matrix display (top half of DIN deck)
    const vfd = new THREE.Mesh(
      new THREE.PlaneGeometry(0.228, 0.064),
      new THREE.MeshBasicMaterial({ map: this.retroTex })
    );
    vfd.position.set(0, 0.025, 0.016);
    retro.add(vfd);

    // Recessed matte smoked cassette tape bay window with realistic dark bronze spools
    const bayRecess = new THREE.Mesh(
      new THREE.BoxGeometry(0.114, 0.034, 0.006),
      new THREE.MeshStandardMaterial({ color: 0x090b0f, roughness: 0.55, metalness: 0.25 })
    );
    bayRecess.position.set(-0.012, -0.030, 0.015);
    const doorLip = new THREE.Mesh(new THREE.BoxGeometry(0.120, 0.003, 0.006), fasciaMat);
    doorLip.position.set(-0.012, -0.011, 0.018);
    retro.add(bayRecess, doorLip);

    const buildReel = (rx: number) => {
      const rg = new THREE.Group();
      rg.position.set(rx, -0.030, 0.0185);
      const tapeRing = new THREE.Mesh(new THREE.RingGeometry(0.006, 0.012, 14), new THREE.MeshBasicMaterial({ color: 0x261d17 }));
      const hub = new THREE.Mesh(new THREE.RingGeometry(0.003, 0.006, 10), new THREE.MeshBasicMaterial({ color: 0x6e5c45 }));
      rg.add(tapeRing, hub);
      for (let t = 0; t < 3; t++) {
        const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.0014, 0.012, 0.001), new THREE.MeshBasicMaterial({ color: 0x8a765c }));
        spoke.rotation.z = (t / 3) * Math.PI;
        rg.add(spoke);
      }
      return rg;
    };
    this.reelLeft = buildReel(-0.036);
    this.reelRight = buildReel(0.012);
    retro.add(this.reelLeft, this.reelRight);

    // Smoked acrylic cassette window glass over reels
    const tapeGlass = new THREE.Mesh(
      new THREE.PlaneGeometry(0.110, 0.030),
      new THREE.MeshBasicMaterial({ color: 0x10161e, transparent: true, opacity: 0.42, depthWrite: false })
    );
    tapeGlass.position.set(-0.012, -0.030, 0.0195);
    retro.add(tapeGlass);

    // Dark anodized tactile transport buttons + matte knurled rotary knobs with subtle amber/teal back-lit rings
    for (let i = 0; i < 4; i++) {
      const btn = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.010, 0.010), darkKnobMat);
      btn.position.set(-0.042 + i * 0.022, -0.055, 0.016);
      retro.add(btn);
    }
    const volKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.0155, 0.017, 0.018, 20), darkKnobMat);
    volKnob.rotation.x = Math.PI / 2;
    volKnob.position.set(-0.098, -0.032, 0.019);
    const tuneKnob = new THREE.Mesh(new THREE.CylinderGeometry(0.0155, 0.017, 0.018, 20), darkKnobMat);
    tuneKnob.rotation.x = Math.PI / 2;
    tuneKnob.position.set(0.096, -0.032, 0.019);
    const volTick = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.008, 0.002), new THREE.MeshBasicMaterial({ color: 0xdc9638 }));
    volTick.position.set(-0.098, -0.025, 0.029);
    const tuneTick = new THREE.Mesh(new THREE.BoxGeometry(0.0022, 0.008, 0.002), new THREE.MeshBasicMaterial({ color: 0x3ebea8 }));
    tuneTick.position.set(0.096, -0.025, 0.029);
    const volRing = new THREE.Mesh(new THREE.TorusGeometry(0.0175, 0.0012, 6, 20), new THREE.MeshBasicMaterial({ color: 0xb87a2c }));
    volRing.position.set(-0.098, -0.032, 0.0155);
    const tuneRing = new THREE.Mesh(new THREE.TorusGeometry(0.0175, 0.0012, 6, 20), new THREE.MeshBasicMaterial({ color: 0x2e9c8c }));
    tuneRing.position.set(0.096, -0.032, 0.0155);
    retro.add(volKnob, tuneKnob, volTick, tuneTick, volRing, tuneRing);

    // Subtle crimson ENGINE START/STOP push button tucked neatly left of fascia bezel
    const startBezel = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.014, 0.008, 16), darkKnobMat);
    startBezel.rotation.x = Math.PI / 2;
    startBezel.position.set(-0.128, 0.050, 0.014);
    const startCap = new THREE.Mesh(new THREE.CircleGeometry(0.010, 16), new THREE.MeshBasicMaterial({ color: 0xaa241c }));
    startCap.position.set(-0.128, 0.050, 0.019);
    retro.add(startBezel, startCap);

    this.root.add(retro);

    // ===== Sculpted Corvette C7 Short-Throw 6-Speed + R Shifter & Knurled Drive-Mode Dial =====
    const sX = 0.0;
    const sZ = -0.155;
    const baseY = 0.722;

    // 1. Chamfered brushed-aluminum shift-gate surround bezel + dark recessed collar plate
    const bezShape = new THREE.Shape();
    const bw = 0.062, bl = 0.072, br = 0.020;
    bezShape.moveTo(-bw + br, -bl); bezShape.lineTo(bw - br, -bl); bezShape.quadraticCurveTo(bw, -bl, bw, -bl + br);
    bezShape.lineTo(bw, bl - br); bezShape.quadraticCurveTo(bw, bl, bw - br, bl);
    bezShape.lineTo(-bw + br, bl); bezShape.quadraticCurveTo(-bw, bl, -bw, bl - br);
    bezShape.lineTo(-bw, -bl + br); bezShape.quadraticCurveTo(-bw, -bl, -bw + br, -bl);
    const hole = new THREE.Path();
    const hw2 = 0.047, hl2 = 0.056, hr2 = 0.015;
    hole.moveTo(-hw2 + hr2, -hl2); hole.lineTo(hw2 - hr2, -hl2); hole.quadraticCurveTo(hw2, -hl2, hw2, -hl2 + hr2);
    hole.lineTo(hw2, hl2 - hr2); hole.quadraticCurveTo(hw2, hl2, hw2 - hr2, hl2);
    hole.lineTo(-hw2 + hr2, hl2); hole.quadraticCurveTo(-hw2, hl2, -hw2, hl2 - hr2);
    hole.lineTo(-hw2, -hl2 + hr2); hole.quadraticCurveTo(-hw2, -hl2, -hw2 + hr2, -hl2);
    bezShape.holes.push(hole);
    const bezGeo = new THREE.ExtrudeGeometry(bezShape, { depth: 0.008, bevelEnabled: true, bevelThickness: 0.0025, bevelSize: 0.0025, bevelSegments: 2 });
    bezGeo.rotateX(-Math.PI / 2);
    const bezelMesh = new THREE.Mesh(bezGeo, this.aluMat);
    bezelMesh.position.set(sX, baseY, sZ);
    this.root.add(bezelMesh);

    const wellBack = new THREE.Mesh(new THREE.BoxGeometry(0.102, 0.008, 0.120), this.plasticMat);
    wellBack.position.set(sX, baseY + 0.001, sZ);
    this.root.add(wellBack);

    // Subtle recessed crimson ambient accent ring inside shift surround
    const glowRim = new THREE.Mesh(
      new THREE.RingGeometry(0.046, 0.049, 28),
      new THREE.MeshBasicMaterial({ color: 0x992420, side: THREE.DoubleSide })
    );
    glowRim.rotation.x = -Math.PI / 2;
    glowRim.scale.set(0.95, 1.15, 1);
    glowRim.position.set(sX, baseY + 0.007, sZ);
    this.root.add(glowRim);

    // 2. Multi-fold pleated stitched leather boot (follows shifter tilt cleanly — NEVER clips shaft!)
    this.bootFolds = [];
    const foldCount = 6;
    for (let i = 0; i < foldCount; i++) {
      const f = i / (foldCount - 1);
      const outerR = THREE.MathUtils.lerp(0.048, 0.0155, f);
      const ringGeo = new THREE.TorusGeometry(outerR, 0.0105 - f * 0.0032, 10, 20);
      ringGeo.rotateX(Math.PI / 2);
      const foldMesh = new THREE.Mesh(ringGeo, this.leatherMat);
      foldMesh.scale.set(0.92, 0.85, 1.08);
      foldMesh.position.set(sX, baseY + 0.010 + f * 0.056, sZ);
      this.root.add(foldMesh);
      this.bootFolds.push(foldMesh);
    }

    // 3. Sculpted short-throw shifter pivot, satin shaft, reverse lockout collar & engraved H-gate knob!
    this.shifterPivot.position.set(sX, baseY + 0.008, sZ);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.0068, 0.0082, 0.088, 14), this.aluMat);
    shaft.position.set(0, 0.048, 0);
    const lockoutCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.0145, 0.0135, 0.014, 18), this.stitchMat);
    lockoutCollar.position.set(0, 0.072, 0);

    // Sculpted Lathe ergonomic automotive shift knob (tapered neck -> rounded palm crown)
    const knobPts = [
      new THREE.Vector2(0.009, 0.0),
      new THREE.Vector2(0.014, 0.008),
      new THREE.Vector2(0.022, 0.022),
      new THREE.Vector2(0.025, 0.036),
      new THREE.Vector2(0.022, 0.048),
      new THREE.Vector2(0.015, 0.053),
      new THREE.Vector2(0.0, 0.054),
    ];
    const knobGeo = new THREE.LatheGeometry(knobPts, 24);
    const knob = new THREE.Mesh(knobGeo, this.leatherMat);
    knob.scale.set(0.96, 1.0, 1.12);
    knob.position.set(0, 0.076, 0);

    // Brushed aluminum collar trim ring circling the upper knob crown
    const crownBezel = new THREE.Mesh(new THREE.TorusGeometry(0.0155, 0.0018, 8, 22), this.aluMat);
    crownBezel.rotation.x = Math.PI / 2;
    crownBezel.position.set(0, 0.128, 0);

    // High-contrast engraved H-gate shift medallion CanvasTexture (`R 1 3 5 / 2 4 6`)
    const sc = document.createElement('canvas');
    sc.width = 128; sc.height = 128;
    const sctx = sc.getContext('2d')!;
    sctx.fillStyle = '#12151a';
    sctx.beginPath(); sctx.arc(64, 64, 62, 0, Math.PI * 2); sctx.fill();
    sctx.strokeStyle = '#c8d2dc'; sctx.lineWidth = 4;
    // H-pattern rails
    sctx.beginPath();
    sctx.moveTo(30, 34); sctx.lineTo(30, 94);
    sctx.moveTo(54, 34); sctx.lineTo(54, 94);
    sctx.moveTo(78, 34); sctx.lineTo(78, 94);
    sctx.moveTo(100, 34); sctx.lineTo(100, 64);
    sctx.moveTo(30, 64); sctx.lineTo(100, 64);
    sctx.stroke();
    sctx.font = '700 18px "JetBrains Mono", monospace';
    sctx.textAlign = 'center'; sctx.textBaseline = 'middle';
    sctx.fillStyle = '#e8eef5';
    sctx.fillText('1', 30, 22); sctx.fillText('3', 54, 22); sctx.fillText('5', 78, 22);
    sctx.fillText('2', 30, 108); sctx.fillText('4', 54, 108); sctx.fillText('6', 78, 108);
    sctx.fillStyle = '#e04238'; sctx.fillText('R', 100, 22);
    const shiftCapTex = new THREE.CanvasTexture(sc);
    shiftCapTex.colorSpace = THREE.SRGBColorSpace;
    const knobCap = new THREE.Mesh(
      new THREE.CircleGeometry(0.015, 22),
      new THREE.MeshBasicMaterial({ map: shiftCapTex })
    );
    knobCap.rotation.x = -Math.PI / 2;
    knobCap.position.set(0, 0.1305, 0);
    this.shifterPivot.add(shaft, lockoutCollar, knob, crownBezel, knobCap);

    // Knurled metallic Corvette drive-mode rotary dial behind shifter with backlit amber ring
    const modeDial = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.027, 0.018, 28), this.aluMat);
    modeDial.position.set(0.0, 0.731, -0.018);
    const modeRing = new THREE.Mesh(
      new THREE.RingGeometry(0.027, 0.030, 28),
      new THREE.MeshBasicMaterial({ color: 0xdf882a, side: THREE.DoubleSide })
    );
    modeRing.rotation.x = -Math.PI / 2;
    modeRing.position.set(0.0, 0.7235, -0.018);
    const modeTop = new THREE.Mesh(new THREE.CircleGeometry(0.020, 24), this.plasticMat);
    modeTop.rotation.x = -Math.PI / 2;
    modeTop.position.set(0.0, 0.741, -0.018);
    this.root.add(this.shifterPivot, modeDial, modeRing, modeTop);
  }

  /**
   * Sculpted recessed driver footwell carpet mat, dead-pedal footrest &
   * live-animated forged-arm Clutch, Brake & organ-style Throttle pedals!
   */
  private buildFootwellAndPedals(): void {
    const fwMat = new THREE.Mesh(new THREE.BoxGeometry(1.48, 0.025, 0.56), this.clothMat);
    fwMat.position.set(0.0, 0.355, -0.50);
    this.root.add(fwMat);

    // Dead-pedal aluminum footrest on outer left sill
    const deadPedal = new THREE.Mesh(new THREE.BoxGeometry(0.070, 0.16, 0.012), this.aluMat);
    deadPedal.position.set(this.driverX - 0.195, 0.44, -0.66);
    deadPedal.rotation.x = -0.52;
    this.root.add(deadPedal);

    const rubberPadMat = new THREE.MeshStandardMaterial({ color: 0x15171c, roughness: 0.92, metalness: 0.05 });
    const makePedal = (pivot: THREE.Group, px: number, pw: number, ph: number, isOrgan = false) => {
      pivot.position.set(px, isOrgan ? 0.368 : 0.565, isOrgan ? -0.645 : -0.635);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.012, isOrgan ? 0.14 : 0.145, 0.014), this.plasticMat);
      arm.position.set(0, isOrgan ? 0.07 : -0.075, isOrgan ? 0.020 : 0.022);
      arm.rotation.x = isOrgan ? -0.35 : 0.32;
      const plate = new THREE.Mesh(new THREE.BoxGeometry(pw, ph, 0.008), this.aluMat);
      plate.position.set(0, isOrgan ? 0.095 : -0.142, isOrgan ? 0.045 : 0.046);
      plate.rotation.x = -0.45;
      // Anti-slip rubber grip strips across brushed aluminum pedal pad
      for (let r = -1; r <= 1; r++) {
        const grip = new THREE.Mesh(new THREE.BoxGeometry(pw * 0.72, 0.009, 0.010), rubberPadMat);
        grip.position.set(0, (isOrgan ? 0.095 : -0.142) + r * (ph * 0.25), (isOrgan ? 0.048 : 0.049) + r * 0.008);
        grip.rotation.x = -0.45;
        pivot.add(grip);
      }
      pivot.add(arm, plate);
      this.root.add(pivot);
    };

    makePedal(this.clutchPedalPivot, this.driverX - 0.105, 0.048, 0.068, false);
    makePedal(this.brakePedalPivot, this.driverX - 0.012, 0.068, 0.062, false);
    makePedal(this.throttlePedalPivot, this.driverX + 0.092, 0.044, 0.118, true);
  }

  public drawRetroPlayer(trackName: string, playing: boolean, timeSec: number, speedKmh: number): void {
    const step = Math.floor(timeSec * 12);
    if (step === this.lastRetroStamp) return;
    this.lastRetroStamp = step;

    const ctx = this.retroCtx;
    const w = 512, h = 192;
    ctx.fillStyle = '#070b0d';
    ctx.fillRect(0, 0, w, h);

    // Faint scanline phosphor backing
    ctx.fillStyle = 'rgba(66, 224, 200, 0.04)';
    for (let y = 0; y < h; y += 6) ctx.fillRect(0, y, w, 2);

    ctx.strokeStyle = '#1d3230';
    ctx.lineWidth = 4;
    ctx.strokeRect(4, 4, w - 8, h - 8);

    // Top status strip
    ctx.font = '700 20px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillStyle = '#f5a524';
    ctx.fillText(playing ? '▶ TAPE / USB' : 'FM 104.7 · ST', 18, 34);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#42e0c8';
    const totalSec = 4 * 60 + 12 + Math.floor(timeSec);
    const mins = Math.floor(totalSec / 60) % 60;
    const secs = totalSec % 60;
    ctx.fillText(`${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`, w - 18, 34);

    // Scrolling retro LCD/VFD track title
    ctx.textAlign = 'left';
    ctx.font = '700 32px "JetBrains Mono", monospace';
    ctx.fillStyle = '#fff0cb';
    const clean = (trackName && trackName !== '--FRONT USB--' ? trackName : 'NIGHTLINE +4° FM').toUpperCase();
    ctx.fillText(clean.slice(0, 17), 18, 84);

    // Animated retro phosphor spectrum analyzer bars
    const bars = 24;
    const bw = (w - 40) / bars;
    for (let i = 0; i < bars; i++) {
      const energy = playing ? 0.85 : 0.34 + Math.min(0.45, speedKmh * 0.003);
      const val =
        (0.32 +
          Math.abs(Math.sin(timeSec * (4.5 + i * 0.27) + i * 1.1)) * 0.45 +
          Math.abs(Math.cos(timeSec * (2.8 + i * 0.19))) * 0.23) *
        energy;
      const segs = Math.max(1, Math.min(7, Math.round(val * 7)));
      for (let s = 0; s < segs; s++) {
        ctx.fillStyle = s >= 6 ? '#ff4a36' : s >= 4 ? '#f5a524' : '#42e0c8';
        ctx.fillRect(20 + i * bw, h - 22 - s * 11, bw - 5, 7);
      }
    }

    this.retroTex.needsUpdate = true;
  }

  /**
   * Sculpted curved Alcantara A-pillars, tight roof header, contoured door cards with metallic speaker grilles
   * & subtle ambient crimson door LED light strips!
   */
  private buildPillarsHeaderAndDoors(): void {
    const buildSide = (side: -1 | 1) => {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(side * 0.77, 0.81, -0.76),
        new THREE.Vector3(side * 0.72, 1.035, -0.37),
        new THREE.Vector3(side * 0.625, 1.185, 0.04),
      ]);
      this.root.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 16, 0.026, 10, false), this.alcantaraMat));

      // Contoured extruded door card shape with woven cloth upper insert!
      const dShape = new THREE.Shape();
      dShape.moveTo(-0.56, 0.35);
      dShape.lineTo(0.60, 0.35);
      dShape.lineTo(0.60, 0.81);
      dShape.quadraticCurveTo(0.15, 0.825, -0.56, 0.79);
      dShape.closePath();
      const dGeo = new THREE.ExtrudeGeometry(dShape, { depth: 0.055, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.008, bevelSegments: 2 });
      dGeo.rotateY(Math.PI / 2);
      const door = new THREE.Mesh(dGeo, this.leatherMat);
      door.position.set(side * 0.77 - (side > 0 ? 0.0 : 0.055), 0, -0.02);
      this.root.add(door);

      // Woven herringbone cloth upper door insert panel
      const insert = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.14, 0.84), this.clothMat);
      insert.position.set(side * 0.728, 0.705, -0.02);
      this.root.add(insert);

      // Padded Alcantara armrest + aluminum door pull + ambient crimson LED strip
      const armrest = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.042, 0.62), this.alcantaraMat);
      armrest.position.set(side * 0.72, 0.635, -0.05);
      const handle = new THREE.Mesh(new THREE.BoxGeometry(0.020, 0.018, 0.16), this.aluMat);
      handle.position.set(side * 0.715, 0.735, -0.22);
      const ledStrip = new THREE.Mesh(new THREE.BoxGeometry(0.0025, 0.0022, 0.72), this.ledRedMat);
      ledStrip.position.set(side * 0.735, 0.768, -0.04);

      // Metallic Bose speaker grille bezel on lower forward door card
      const spkRing = new THREE.Mesh(new THREE.TorusGeometry(0.088, 0.008, 8, 24), this.aluMat);
      spkRing.rotation.y = Math.PI / 2;
      spkRing.position.set(side * 0.712, 0.50, -0.32);
      const spkCore = new THREE.Mesh(new THREE.CircleGeometry(0.084, 24), this.plasticMat);
      spkCore.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
      spkCore.position.set(side * 0.711, 0.50, -0.32);
      this.root.add(armrest, handle, ledStrip, spkRing, spkCore);
    };
    buildSide(-1);
    buildSide(1);

    // Subtle contoured Alcantara roof header rail tucked neatly against real Corvette roof edge
    const headerPts = [
      new THREE.Vector3(-0.625, 1.195, 0.02),
      new THREE.Vector3(0.0, 1.215, 0.00),
      new THREE.Vector3(0.625, 1.195, 0.02),
    ];
    this.root.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(headerPts), 16, 0.024, 8, false), this.alcantaraMat));
  }

  /**
   * Realistic sculpted Corvette C7 flat-bottom motorsport steering wheel:
   * - Ergonomic variable-thickness D-shape rim (leather top/bottom + Alcantara 9/3 grips + red 12 o'clock marker)
   * - Tapered carbon-fiber & brushed aluminum Y-spokes + illuminated thumb buttons
   * - Sculpted trapezoidal airbag pad with crossed-flags Corvette metallic emblem
   * - Animated curved aluminum paddle shifters (+ / -) & stalks
   */
  private buildSteeringWheel(): void {
    // True-scale Corvette C7 motorsport wheel (~348mm diameter) seated low enough to keep OLED cluster crystal-clear!
    this.wheelPivot.position.set(this.driverX, 0.716, -0.320);
    this.wheelPivot.rotation.x = -0.30;
    this.root.add(this.wheelPivot);

    // Tapered leather-wrapped steering column shroud anchored smoothly into dash firewall
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.068, 0.27, 20), this.plasticMat);
    col.rotation.x = Math.PI / 2 - 0.30;
    col.position.set(this.driverX, 0.690, -0.448);
    this.root.add(col);

    // Animated left turn-signal & right wiper stalks scaled cleanly to full-size wheel
    this.turnStalkPivot.position.set(this.driverX - 0.048, 0.724, -0.382);
    const tStem = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.0095, 0.128, 10), this.plasticMat);
    tStem.rotation.z = Math.PI / 2;
    tStem.position.set(-0.066, 0, 0);
    const tTip = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.0095, 0.028, 12), this.aluMat);
    tTip.rotation.z = Math.PI / 2;
    tTip.position.set(-0.124, 0, 0);
    this.turnStalkPivot.add(tStem, tTip);

    this.wiperStalkPivot.position.set(this.driverX + 0.048, 0.724, -0.382);
    const wStem = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.0095, 0.128, 10), this.plasticMat);
    wStem.rotation.z = Math.PI / 2;
    wStem.position.set(0.066, 0, 0);
    const wTip = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.0095, 0.028, 12), this.aluMat);
    wTip.rotation.z = Math.PI / 2;
    wTip.position.set(0.124, 0, 0);
    this.wiperStalkPivot.add(wStem, wTip);
    this.root.add(this.turnStalkPivot, this.wiperStalkPivot);

    // Full-scale ergonomic D-shape rim (radius 0.174m -> 34.8cm authentic sports-car diameter!)
    const r = 0.174;
    const makeRimPts = (a0: number, a1: number, segs: number): THREE.Vector3[] => {
      const pts: THREE.Vector3[] = [];
      for (let i = 0; i <= segs; i++) {
        const a = a0 + (i / segs) * (a1 - a0);
        const py = Math.sin(a) * r;
        const px = Math.cos(a) * r;
        const flatY = py < -0.140 ? -0.140 : py;
        const dishZ = Math.abs(Math.sin(a)) < 0.45 ? 0.007 : 0;
        pts.push(new THREE.Vector3(px, flatY, dishZ));
      }
      return pts;
    };

    const fullPts = makeRimPts(0, Math.PI * 2, 56);
    const fullCurve = new THREE.CatmullRomCurve3(fullPts.slice(0, -1), true);
    this.wheelPivot.add(new THREE.Mesh(new THREE.TubeGeometry(fullCurve, 64, 0.0168, 16, true), this.leatherMat));

    // Thickened woven cloth / Alcantara 9-and-3 motorsport grip bolsters
    const rightGrip = new THREE.CatmullRomCurve3(makeRimPts(-0.46, 0.56, 14));
    const leftGrip = new THREE.CatmullRomCurve3(makeRimPts(Math.PI - 0.56, Math.PI + 0.46, 14));
    this.wheelPivot.add(new THREE.Mesh(new THREE.TubeGeometry(rightGrip, 18, 0.0198, 14, false), this.clothMat));
    this.wheelPivot.add(new THREE.Mesh(new THREE.TubeGeometry(leftGrip, 18, 0.0198, 14, false), this.clothMat));

    // Motorsport crimson 12-o'clock centering stripe
    const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.0182, 0.0182, 0.015, 16), this.stitchMat);
    stripe.rotation.z = Math.PI / 2;
    stripe.position.set(0, r, 0);
    this.wheelPivot.add(stripe);

    // Sculpted inner red contrast stitch ring
    const innerStitchPts = fullPts.slice(0, -1).map((p) => new THREE.Vector3(p.x * 0.90, p.y * 0.90, p.z + 0.005));
    this.wheelPivot.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(innerStitchPts, true), 56, 0.0019, 6, true), this.stitchMat));

    // Full-scale sculpted carbon-fiber & brushed-aluminum Y-spokes
    const makeSpoke = (pts: [number, number][], mat: THREE.Material, z = -0.007, depth = 0.014) => {
      const s = new THREE.Shape();
      s.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]);
      s.closePath();
      const g = new THREE.ExtrudeGeometry(s, { depth, bevelEnabled: true, bevelThickness: 0.0035, bevelSize: 0.0025, bevelSegments: 2 });
      const m = new THREE.Mesh(g, mat);
      m.position.z = z;
      return m;
    };
    this.wheelPivot.add(makeSpoke([[-0.165, -0.008], [-0.048, -0.028], [-0.054, 0.015], [-0.165, 0.022]], this.carbonMat));
    this.wheelPivot.add(makeSpoke([[0.165, -0.008], [0.048, -0.028], [0.054, 0.015], [0.165, 0.022]], this.carbonMat));
    this.wheelPivot.add(makeSpoke([[-0.028, -0.042], [0.028, -0.042], [0.022, -0.136], [-0.022, -0.136]], this.aluMat));
    for (const s of [-1, 1]) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.088, 0.006, 0.017), this.aluMat);
      blade.position.set(s * 0.104, -0.012, 0.005);
      const btn = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.017, 0.009), this.plasticMat);
      btn.position.set(s * 0.094, 0.008, 0.009);
      const dot = new THREE.Mesh(new THREE.CircleGeometry(0.003, 8), new THREE.MeshBasicMaterial({ color: s < 0 ? 0xf5a524 : 0x58a6ff }));
      dot.position.set(s * 0.094, 0.008, 0.0145);
      this.wheelPivot.add(blade, btn, dot);
    }

    // Full-scale curved brushed-aluminum paddle shifters
    const mkPaddle = (side: -1 | 1) => {
      const ps = new THREE.Shape();
      ps.moveTo(0, -0.030);
      ps.lineTo(side * 0.030, -0.022);
      ps.quadraticCurveTo(side * 0.040, 0.026, side * 0.026, 0.068);
      ps.lineTo(0, 0.056);
      ps.closePath();
      const m = new THREE.Mesh(new THREE.ExtrudeGeometry(ps, { depth: 0.006, bevelEnabled: true, bevelThickness: 0.0018, bevelSize: 0.0018, bevelSegments: 2 }), this.aluMat);
      m.position.set(side * 0.082, 0.012, -0.026);
      return m;
    };
    this.paddleLeft = mkPaddle(-1);
    this.paddleRight = mkPaddle(1);
    this.wheelPivot.add(this.paddleLeft, this.paddleRight);

    // Full-scale trapezoidal leather airbag center pad + Corvette crossed-flags metallic emblem
    const hubShape = new THREE.Shape();
    hubShape.moveTo(-0.056, -0.040);
    hubShape.quadraticCurveTo(-0.064, 0.010, -0.054, 0.048);
    hubShape.quadraticCurveTo(0, 0.058, 0.054, 0.048);
    hubShape.quadraticCurveTo(0.064, 0.010, 0.056, -0.040);
    hubShape.quadraticCurveTo(0, -0.056, -0.056, -0.040);
    const hub = new THREE.Mesh(
      new THREE.ExtrudeGeometry(hubShape, { depth: 0.030, bevelEnabled: true, bevelThickness: 0.009, bevelSize: 0.007, bevelSegments: 3 }),
      this.leatherMat
    );
    hub.position.z = -0.014;
    const emblem = new THREE.Mesh(new THREE.CircleGeometry(0.023, 28), new THREE.MeshBasicMaterial({ map: this.emblemTex, transparent: true }));
    emblem.position.set(0, 0.003, 0.026);
    this.wheelPivot.add(hub, emblem);
  }

  private buildMirrorsAndCharm(): void {
    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.006, 0.048, 8), this.plasticMat);
    stem.position.set(0.0, 1.198, -0.088);
    stem.rotation.x = 0.45;
    const rearHousing = new THREE.Mesh(new THREE.BoxGeometry(0.185, 0.046, 0.018), this.plasticMat);
    rearHousing.position.set(0.0, 1.178, -0.098);
    const rearGlass = new THREE.Mesh(new THREE.PlaneGeometry(0.172, 0.036), new THREE.MeshBasicMaterial({ map: this.rearRT.texture }));
    rearGlass.position.set(0.0, 1.178, -0.088);
    rearGlass.scale.x = -1;
    this.root.add(stem, rearHousing, rearGlass);

    // Subtle swaying spruce freshener hanging beneath rearview mirror
    this.charmPivot.position.set(0.0, 1.152, -0.096);
    const stringMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.0014, 0.0014, 0.055, 4), new THREE.MeshBasicMaterial({ color: 0x454c56 }));
    stringMesh.position.y = -0.027;
    const s = new THREE.Shape();
    s.moveTo(0, 0); s.lineTo(0.014, -0.018); s.lineTo(0.006, -0.018); s.lineTo(0.019, -0.038); s.lineTo(0.008, -0.038);
    s.lineTo(0.022, -0.058); s.lineTo(0.005, -0.058); s.lineTo(0.005, -0.068); s.lineTo(-0.005, -0.068); s.lineTo(-0.005, -0.058);
    s.lineTo(-0.022, -0.058); s.lineTo(-0.008, -0.038); s.lineTo(-0.019, -0.038); s.lineTo(-0.006, -0.018); s.lineTo(-0.014, -0.018); s.closePath();
    const charm = new THREE.Mesh(new THREE.ShapeGeometry(s), new THREE.MeshStandardMaterial({ color: 0x223b28, roughness: 0.9, side: THREE.DoubleSide }));
    charm.position.y = -0.055;
    this.charmPivot.add(stringMesh, charm);
    this.root.add(this.charmPivot);

    // Tuck live reflection glass cleanly onto the Corvette's real exterior side mirrors (zero duplicate boxy stalks!)
    const buildSideMirror = (side: -1 | 1, tex: THREE.Texture) => {
      const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.145, 0.078), new THREE.MeshBasicMaterial({ map: tex }));
      glass.position.set(side * 0.98, 0.90, -0.08);
      glass.rotation.y = side * -0.22;
      glass.scale.x = -1;
      this.root.add(glass);
    };
    buildSideMirror(-1, this.sideRT.texture);
    buildSideMirror(1, this.rightSideRT.texture);
  }

  /**
   * Curved windshield + LEFT & RIGHT side windows with Assetto Corsa CSP RainFX-inspired
   * refractive rivulets, convex clinging beads, wiper-swept clearing trails, fog condensation & snow frost!
   */
  private buildWipersAndGlass(): void {
    const dz = 0.02 - -0.76; // +0.78
    const dy = 1.195 - 0.81; // +0.385
    const glassLen = Math.hypot(dz, dy);
    const rakeAngle = Math.atan2(dz, dy);

    const buildWiper = (pivot: THREE.Group, px: number) => {
      // Nest spinning pivot inside raked parent so wipers sweep FLAT along the windshield plane!
      const rakeGroup = new THREE.Group();
      rakeGroup.position.set(px, 0.818, -0.74);
      rakeGroup.rotation.x = rakeAngle;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(0.30, 0.007, 0.007), this.plasticMat);
      arm.position.set(-0.15, 0.015, 0);
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.008, 0.009), this.plasticMat);
      blade.position.set(-0.33, 0.017, 0.005);
      pivot.add(arm, blade);
      rakeGroup.add(pivot);
      this.root.add(rakeGroup);
    };
    buildWiper(this.wiperLeftPivot, -0.06);
    buildWiper(this.wiperRightPivot, 0.44);

    // Slightly convex curved windshield geometry matching Corvette C7 wrap
    const wGeo = new THREE.PlaneGeometry(1.48, glassLen, 16, 4);
    const wp = wGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < wp.count; i++) {
      const lx = wp.getX(i);
      wp.setZ(i, -(lx * lx) * 0.095);
    }
    wGeo.computeVertexNormals();

    const frontGlassMat = new THREE.ShaderMaterial({
      uniforms: this.glassUniforms,
      transparent: true,
      depthWrite: false,
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uTime, uSpeed, uFlowUp, uFlowDown, uClearTrailL, uClearTrailR, uWiperAng;
        uniform float uRainAmt, uFogAmt, uSnowAmt, uWarmTint, uCoolTint;
        varying vec2 vUv;

        float hash21(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.53);
          return fract(p.x * p.y);
        }

        // Speed-integrated physical raindrop rivulets (ZERO time*speed teleporting!)
        // When slow -> drops slide DOWN via uFlowDown; when fast -> airflow pushes UP & OUTWARD via uFlowUp!
        vec4 dropLayer(vec2 uv, vec2 scale, float flowShift, float density, float seed, float speedFrac) {
          // Slight aerodynamic fan outward from lower windshield center when moving fast
          vec2 fanUv = uv;
          fanUv.x = (uv.x - 0.5) * (1.0 - uv.y * 0.14 * speedFrac) + 0.5;
          vec2 st = fanUv * scale;
          float colId = floor(st.x);
          float colRand = hash21(vec2(colId, seed));
          // Stuttery surface-tension pulsing so beads feel alive without random jumping
          float stick = sin(flowShift * 0.9 + colRand * 19.0) * 0.08;
          st.y -= flowShift * (0.55 + colRand * 0.65) + stick + colRand * 11.7;
          vec2 id = floor(st);
          vec2 gv = fract(st) - 0.5;
          float n = hash21(id + vec2(colId * 0.17, seed));
          float n2 = hash21(id * 1.9 + seed + 19.1);
          float meander = sin(st.y * 0.72 + n * 16.0) * 0.12;
          vec2 pos = vec2((n - 0.5) * 0.54 + meander, (n2 - 0.5) * 0.44);
          // Elongate bead slightly with airflow speed
          float stretchY = mix(0.86, 0.46, speedFrac);
          float sz = 0.052 + n2 * 0.038;
          vec2 d = (gv - pos) * vec2(1.0, stretchY);
          float r = length(d);
          float present = step(1.0 - density, n);
          float bead = smoothstep(sz, sz * 0.42, r) * present;
          float rimDark = smoothstep(sz * 1.15, sz * 0.68, r) * (1.0 - smoothstep(sz * 0.68, sz * 0.30, r)) * present;
          // Crisp tiny upper-edge lens specular glint (catches headlights/streetlamps only!)
          float spec = smoothstep(sz * 0.34, 0.0, length(d - vec2(-sz * 0.18, sz * 0.24))) * bead;
          // Delicate thin wet trail strictly behind moving droplets
          float trailW = smoothstep(sz * 0.30, sz * 0.05, abs(gv.x - pos.x));
          float dirSign = speedFrac > 0.22 ? -1.0 : 1.0;
          float ty = (gv.y - pos.y) * dirSign;
          float trailLen = mix(0.32, 0.64, speedFrac);
          float trail = trailW * smoothstep(0.0, 0.03, ty) * smoothstep(trailLen, 0.04, ty) * step(0.55, n2) * present * 0.38;
          return vec4(bead, spec, trail, rimDark);
        }

        // Clinging static micro-beads with organic dark refractive meniscus rim
        vec3 microBeads(vec2 uv, float scale, float seed) {
          vec2 st = uv * vec2(scale * 1.65, scale);
          vec2 id = floor(st);
          vec2 gv = fract(st) - 0.5;
          float n = hash21(id + seed);
          float n2 = hash21(id * 2.3 + seed + 7.1);
          vec2 p = vec2((n - 0.5) * 0.72, (n2 - 0.5) * 0.72);
          float sz = 0.032 + fract(n * 37.3) * 0.042;
          float r = length(gv - p);
          float present = step(0.56, n2);
          float b = smoothstep(sz, sz * 0.38, r) * present;
          float rim = smoothstep(sz * 1.18, sz * 0.70, r) * (1.0 - smoothstep(sz * 0.70, sz * 0.30, r)) * present;
          float sp = smoothstep(sz * 0.38, 0.0, length(gv - p - vec2(-sz * 0.16, sz * 0.22))) * b;
          return vec3(b, sp, rim);
        }

        void main() {
          float speedFrac = clamp((uSpeed - 12.0) / 105.0, 0.0, 1.0);
          float flowShift = mix(-uFlowDown, uFlowUp, smoothstep(0.0, 0.28, speedFrac));
          vec2 pL = vec2((vUv.x - 0.459) * 1.95, vUv.y - 0.02);
          vec2 pR = vec2((vUv.x - 0.797) * 1.95, vUv.y - 0.02);
          float rL = length(pL), rR = length(pR);
          float angL = atan(max(0.0, pL.y), -pL.x);
          float angR = atan(max(0.0, pR.y), -pR.x);
          float sweepArcL = step(0.06, rL) * step(rL, 0.86) * step(0.0, pL.y);
          float sweepArcR = step(0.06, rR) * step(rR, 0.86) * step(0.0, pR.y);
          float behindBladeL = smoothstep(0.02, 0.48, uWiperAng - angL) + smoothstep(0.28, 0.0, abs(uWiperAng - angL)) * 0.6;
          float behindBladeR = smoothstep(0.02, 0.48, uWiperAng - angR) + smoothstep(0.28, 0.0, abs(uWiperAng - angR)) * 0.6;
          float cleared = max(sweepArcL * max(uClearTrailL * 0.82, clamp(behindBladeL, 0.0, 1.0) * step(0.05, uClearTrailL)),
                              sweepArcR * max(uClearTrailR * 0.82, clamp(behindBladeR, 0.0, 1.0) * step(0.05, uClearTrailR)));

          vec3 col = vec3(0.0);
          float alpha = 0.0;
          float feather = smoothstep(0.0, 0.06, vUv.x) * smoothstep(1.0, 0.94, vUv.x) * smoothstep(0.0, 0.04, vUv.y) * smoothstep(1.0, 0.92, vUv.y);
          vec3 lampLight = vec3(0.24, 0.30, 0.40) + vec3(0.85, 0.52, 0.22) * uWarmTint * 0.65 + vec3(0.56, 0.70, 0.90) * uCoolTint * 0.50;

          if (uRainAmt > 0.01) {
            vec4 d1 = dropLayer(vUv, vec2(30.0, 14.0), flowShift * 1.15, 0.40, 17.3, speedFrac);
            vec4 d2 = dropLayer(vUv + vec2(0.37, 0.19), vec2(50.0, 22.0), flowShift * 0.78, 0.34, 43.1, speedFrac);
            vec3 mb1 = microBeads(vUv, 52.0, 11.3);
            vec3 mb2 = microBeads(vUv + vec2(0.23, 0.17), 82.0, 29.7);
            float body = d1.x * 0.45 + d2.x * 0.38 + mb1.x * 0.28 + mb2.x * 0.22 + d1.z + d2.z * 0.6;
            float darkRim = d1.w * 0.85 + d2.w * 0.70 + mb1.z * 0.45 + mb2.z * 0.35;
            float spec = d1.y * 1.15 + d2.y * 0.90 + mb1.y * 0.70 + mb2.y * 0.52;
            float wetKeep = mix(1.0, 0.08, cleared);
            // Dark refractive outer meniscus + crisp pinpoint highlight + passing streetlamp veiling haze (AC RainFX style!)
            float veilHaze = (0.045 + 0.095 * (uWarmTint + uCoolTint) * 0.5) * mix(1.0, 0.14, cleared);
            vec3 dropCol = mix(vec3(0.03, 0.04, 0.06), lampLight * 0.48, clamp(body * 0.65, 0.0, 1.0)) + lampLight * spec * 1.65;
            col += dropCol + lampLight * veilHaze * 0.55;
            alpha += (darkRim * 0.30 + body * 0.14 + spec * 0.36 + veilHaze * 0.45) * wetKeep * uRainAmt;
          }

          if (uFogAmt > 0.01) {
            float edgeDist = length((vUv - vec2(0.46, 0.45)) * vec2(1.20, 1.35));
            float edgeCond = smoothstep(0.42, 0.98, edgeDist);
            vec3 mb = microBeads(vUv, 68.0, 41.2);
            float fogMask = mix(1.0, 0.08, cleared) * (0.14 + edgeCond * 0.86);
            col += lampLight * (0.12 + mb.y * 0.32);
            alpha += (0.04 + edgeCond * 0.10 + mb.x * 0.04) * fogMask * uFogAmt;
          }

          if (uSnowAmt > 0.01) {
            float frostEdge = smoothstep(0.50, 1.02, length((vUv - vec2(0.48, 0.45)) * vec2(1.18, 1.42)));
            vec3 f1 = microBeads(vUv + vec2(0.0, uFlowDown * 0.06), 34.0, 51.2);
            float fKeep = mix(1.0, 0.10, cleared);
            col += vec3(0.40, 0.48, 0.60) * (0.50 + frostEdge * 0.28) + lampLight * 0.20;
            alpha += (f1.x * 0.20 + frostEdge * 0.16) * fKeep * uSnowAmt;
          }

          gl_FragColor = vec4(col, clamp(alpha * feather, 0.0, 0.46));
        }
      `,
    });

    const frontGlass = new THREE.Mesh(wGeo, frontGlassMat);
    frontGlass.position.set(0, (0.81 + 1.195) * 0.5, (-0.76 + 0.02) * 0.5);
    frontGlass.rotation.x = rakeAngle;
    this.root.add(frontGlass);

    // ===== LEFT & RIGHT SIDE WINDOW RAIN / SNOW / FOG SHADER GLASS (inward tumblehome + true backward airflow!) =====
    const makeSideMat = (flowDir: number) =>
      new THREE.ShaderMaterial({
        uniforms: {
          uTime: this.sideGlassUniforms.uTime,
          uSpeed: this.sideGlassUniforms.uSpeed,
          uFlowBack: this.sideGlassUniforms.uFlowBack,
          uFlowDown: this.sideGlassUniforms.uFlowDown,
          uRainAmt: this.sideGlassUniforms.uRainAmt,
          uFogAmt: this.sideGlassUniforms.uFogAmt,
          uSnowAmt: this.sideGlassUniforms.uSnowAmt,
          uWarmTint: this.sideGlassUniforms.uWarmTint,
          uCoolTint: this.sideGlassUniforms.uCoolTint,
          uFlowDir: { value: flowDir },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: /* glsl */ `
          uniform float uTime, uSpeed, uFlowBack, uFlowDown, uRainAmt, uFogAmt, uSnowAmt, uWarmTint, uCoolTint, uFlowDir;
          varying vec2 vUv;
          float hash21(vec2 p) {
            p = fract(p * vec2(127.1, 311.7));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }
          // Integrated airflow along side windows — zero time*speed jumping!
          vec3 sideDrops(vec2 uv, vec2 scale, float speedMul, float seed, float density) {
            float drift = clamp(uSpeed / 55.0, 0.0, 1.6);
            vec2 st = vec2(
              uv.x * scale.x + uFlowDir * uFlowBack * speedMul,
              uv.y * scale.y + uFlowDown * (0.45 + 0.55 * (1.0 - min(1.0, drift)))
            );
            float rowId = floor(st.y);
            float rowOff = hash21(vec2(rowId, seed));
            st.x += rowOff * 7.3;
            vec2 id = floor(st);
            vec2 gv = fract(st) - 0.5;
            float n = hash21(id + seed);
            float n2 = hash21(id * 2.1 + seed + 3.7);
            vec2 p = vec2((n - 0.5) * 0.65, (n2 - 0.5) * 0.72 + sin(st.x * 0.4 + n * 12.0) * 0.06);
            float stretch = mix(1.0, 0.34, clamp(drift * 0.62, 0.0, 1.0));
            vec2 d = (gv - p) * vec2(stretch, 1.32);
            float sz = 0.044 + n2 * 0.036;
            float present = step(1.0 - density, n);
            float bead = smoothstep(sz, sz * 0.38, length(d)) * present;
            float rim = smoothstep(sz * 1.18, sz * 0.66, length(d)) * (1.0 - smoothstep(sz * 0.66, sz * 0.30, length(d))) * present;
            float spec = smoothstep(sz * 0.40, 0.0, length(d - vec2(0.0, sz * 0.22))) * bead;
            return vec3(bead, spec, rim);
          }
          void main() {
            float feather = smoothstep(0.0, 0.08, vUv.x) * smoothstep(1.0, 0.92, vUv.x) * smoothstep(0.0, 0.08, vUv.y) * smoothstep(1.0, 0.90, vUv.y);
            vec3 lampLight = vec3(0.24, 0.32, 0.44) + vec3(0.85, 0.52, 0.22) * uWarmTint * 0.62 + vec3(0.56, 0.70, 0.90) * uCoolTint * 0.48;
            vec3 col = vec3(0.0);
            float alpha = 0.0;

            if (uRainAmt > 0.01) {
              vec3 d1 = sideDrops(vUv, vec2(14.0, 13.0), 1.45, 5.1, 0.34);
              vec3 d2 = sideDrops(vUv + vec2(0.29, 0.41), vec2(26.0, 22.0), 0.70, 17.8, 0.28);
              vec3 st = sideDrops(vUv + vec2(0.11, 0.63), vec2(44.0, 34.0), 0.14, 31.4, 0.22);
              float body = d1.x * 0.48 + d2.x * 0.38 + st.x * 0.25;
              float rim = d1.z * 0.75 + d2.z * 0.55 + st.z * 0.35;
              float spec = d1.y * 1.05 + d2.y * 0.78 + st.y * 0.48;
              col += mix(vec3(0.03, 0.04, 0.06), lampLight * 0.42, clamp(body, 0.0, 1.0)) + lampLight * spec * 1.35;
              alpha += (rim * 0.24 + body * 0.14 + spec * 0.28) * uRainAmt;
            }
            if (uFogAmt > 0.01) {
              float border = smoothstep(0.36, 0.96, abs(vUv.y - 0.5) * 2.0);
              col += lampLight * 0.18;
              alpha += (0.03 + border * 0.08) * uFogAmt;
            }
            if (uSnowAmt > 0.01) {
              vec3 f = sideDrops(vUv, vec2(20.0, 16.0), 0.50, 63.1, 0.22);
              col += vec3(0.42, 0.50, 0.64) * 0.70;
              alpha += (f.x * 0.18 + 0.04) * uSnowAmt;
            }
            gl_FragColor = vec4(col, clamp(alpha * feather, 0.0, 0.40));
          }
        `,
      });

    for (const side of [-1, 1] as const) {
      const sg = new THREE.Mesh(new THREE.PlaneGeometry(1.18, 0.35), makeSideMat(side < 0 ? 1.0 : -1.0));
      sg.position.set(side * 0.745, 0.985, 0.08);
      sg.rotation.order = 'YXZ';
      sg.rotation.y = side * -Math.PI / 2;
      sg.rotation.x = 0.22; // With YXZ order & inward +Z normal, +0.22 tucks top neatly INWARD following C7 tumblehome!
      this.root.add(sg);
    }
  }

  private buildCabinLights(): void {
    // Subtle cool-blue instrument bounce glow onto steering wheel rim, shifter & A-pillars
    this.clusterBounceLight = new THREE.PointLight(0x8ec2ff, 0.35, 1.4, 2.0);
    this.clusterBounceLight.position.set(this.driverX, 0.90, -0.30);

    // Restrained warm amber VFD stereo glow onto anodized knobs & leather stack
    this.retroLight = new THREE.PointLight(0xf09c36, 0.06, 0.65, 2.2);
    this.retroLight.position.set(0.02, 0.76, -0.22);

    // Deep moody AC-style night cabin fill (dark charcoal interior contrasted against passing lamps!)
    const ambientFill = new THREE.HemisphereLight(0x4c6688, 0x06070a, 0.20);

    // Strong warm/cool overhead streetlamp sweep pouring across stitched dash, wheel & hood
    this.sweepWarmLight = new THREE.PointLight(0xffa43c, 0, 6.2, 1.9);
    this.sweepWarmLight.position.set(0.3, 1.4, -0.8);
    this.sweepCoolLight = new THREE.PointLight(0xc2ddff, 0, 6.2, 1.9);
    this.sweepCoolLight.position.set(0.3, 1.4, -0.8);

    this.root.add(this.clusterBounceLight, this.retroLight, ambientFill, this.sweepWarmLight, this.sweepCoolLight);
  }

  public setWeather(mode: WeatherMode): void {
    this.weather = mode;
    const rain = mode === 'rain' ? 1.0 : mode === 'foggy' ? 0.12 : 0.0;
    const fog = mode === 'foggy' ? 1.0 : mode === 'rain' ? 0.15 : 0.0;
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
    brakeInput = 0
  ): void {
    // 1:1 exact lock with Corvette exterior bodyGroup — ZERO cockpit displacement during pitch/roll/heave!
    this.root.position.set(state.x, state.y + (state.heaveOffset ?? 0), state.z);
    this.root.rotation.set(state.pitch, state.heading, state.roll);

    // Live animated forged-arm pedals (throttle, brake & automatic shift clutch!)
    this.throttlePedalPivot.rotation.x = -throttleInput * 0.28;
    this.brakePedalPivot.rotation.x = -brakeInput * 0.22;
    this.clutchPedalPivot.rotation.x = -(state.shiftPulse > 0.2 ? 0.26 : 0);

    // Rock-solid smooth steering wheel rotation (gentle offroad feel only, zero high-frequency buzz!)
    const surfaceFeel = state.surfaceTag === 'offroad' ? 0.012 : state.surfaceTag === 'shoulder' ? 0.004 : 0;
    const roadJitter = surfaceFeel * Math.min(1, state.speedKmh / 65) * Math.sin(timeSec * 13.0);
    this.wheelPivot.rotation.z = state.steerAngle * 3.15 + roadJitter;

    // Animated gear-shift paddle pull & physical 6-speed + R shifter gate movement!
    if (state.shiftPulse > 0.75) {
      this.shiftPaddleTimer = 0.18;
      this.shiftPaddleSide = state.shiftDir >= 0 ? 1 : -1;
    }
    this.shiftPaddleTimer = Math.max(0, this.shiftPaddleTimer - dt);
    const padAng = (this.shiftPaddleTimer / 0.18) * 0.24;
    this.paddleRight.rotation.y = this.shiftPaddleSide > 0 ? -padAng : 0;
    this.paddleLeft.rotation.y = this.shiftPaddleSide < 0 ? padAng : 0;

    // Real H-gate shifter tilt per gear (-1=R, 1..6) + smooth pleated leather boot tracking!
    let gx = 0, gz = 0;
    if (state.gear === -1) { gx = 0.16; gz = 0.16; }
    else if (state.gear === 1) { gx = -0.14; gz = -0.16; }
    else if (state.gear === 2) { gx = -0.14; gz = 0.16; }
    else if (state.gear === 3) { gx = 0.0; gz = -0.16; }
    else if (state.gear === 4) { gx = 0.0; gz = 0.16; }
    else if (state.gear === 5) { gx = 0.14; gz = -0.16; }
    else if (state.gear === 6) { gx = 0.14; gz = 0.16; }
    this.shifterPivot.rotation.z += (gx - this.shifterPivot.rotation.z) * Math.min(1, dt * 14);
    this.shifterPivot.rotation.x += (gz - this.shifterPivot.rotation.x) * Math.min(1, dt * 14);
    for (let i = 0; i < this.bootFolds.length; i++) {
      const f = i / Math.max(1, this.bootFolds.length - 1);
      const lift = f * 0.056;
      const offX = -Math.sin(this.shifterPivot.rotation.z) * lift;
      const offZ = Math.sin(this.shifterPivot.rotation.x) * lift;
      this.bootFolds[i].position.x = offX;
      this.bootFolds[i].position.z = -0.155 + offZ;
      this.bootFolds[i].rotation.z = this.shifterPivot.rotation.z * f * 0.72;
      this.bootFolds[i].rotation.x = this.shifterPivot.rotation.x * f * 0.72;
    }

    // Stalks click physically when blinkers/wipers/high-beams toggle!
    const tTarget = blinker === 'left' ? 0.22 : blinker === 'right' ? -0.22 : 0;
    this.turnStalkPivot.rotation.z += (tTarget - this.turnStalkPivot.rotation.z) * Math.min(1, dt * 16);
    this.turnStalkPivot.rotation.y += ((highBeams ? 0.16 : 0) - this.turnStalkPivot.rotation.y) * Math.min(1, dt * 16);
    this.wiperStalkPivot.rotation.z += ((wipersOn ? 0.18 : 0) - this.wiperStalkPivot.rotation.z) * Math.min(1, dt * 16);

    // Dynamic swaying spruce freshener reacting to real latG, longG & road bumps
    const targetAng = Math.max(-0.58, Math.min(0.58, state.latG * 0.38 + roadJitter * 2.5));
    this.charmVel += ((targetAng - this.charmAngle) * 28.0 - this.charmVel * 4.0) * dt;
    this.charmAngle += this.charmVel * dt;
    this.charmPivot.rotation.z = this.charmAngle;
    this.charmPivot.rotation.x = Math.max(-0.34, Math.min(0.34, state.longG * 0.22));

    // Speed-reactive wipers with crisp refill trail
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
        this.wetTrailL = 1.0;
        this.wetTrailR = 1.0;
      }
    } else if (wipersOn) {
      // Gentle intermittent wipe in fog/clear
      this.wiperAngle *= Math.exp(-8 * dt);
      this.wetTrailL = Math.max(0.4, this.wetTrailL - dt * 0.1);
      this.wetTrailR = Math.max(0.4, this.wetTrailR - dt * 0.1);
    } else {
      this.wiperAngle *= Math.exp(-9 * dt);
      this.wetTrailL = Math.max(0, this.wetTrailL - dt * 0.24);
      this.wetTrailR = Math.max(0, this.wetTrailR - dt * 0.24);
    }
    this.wiperLeftPivot.rotation.z = -this.wiperAngle;
    this.wiperRightPivot.rotation.z = -this.wiperAngle;

    // Spin retro cassette tape reels smoothly whenever stereo is active (gentle standby creep if FM mode)
    const reelRate = stereoPlaying ? 2.8 : 0.45;
    this.reelLeft.rotation.z -= dt * reelRate;
    this.reelRight.rotation.z -= dt * reelRate * 0.92;
    this.retroLight.intensity = 0.025 + Math.sin(timeSec * 8.0) * (stereoPlaying ? 0.006 : 0.002);

    // Passing overhead streetlamp dynamic sweep light inside cockpit!
    if (lampSweep) {
      this.sweepWarmLight.position.copy(lampSweep.warmLocal);
      this.sweepWarmLight.intensity = lampSweep.warmWeight * 1.18;
      this.sweepCoolLight.position.copy(lampSweep.coolLocal);
      this.sweepCoolLight.intensity = lampSweep.coolWeight * 0.96;
      this.glassUniforms.uWarmTint.value = Math.min(1.0, lampSweep.warmWeight * 0.85);
      this.glassUniforms.uCoolTint.value = Math.min(1.0, lampSweep.coolWeight * 0.85);
      this.sideGlassUniforms.uWarmTint.value = this.glassUniforms.uWarmTint.value;
      this.sideGlassUniforms.uCoolTint.value = this.glassUniforms.uCoolTint.value;
    }

    // Smooth speed-integrated flow offsets for glass droplets (ZERO teleporting when speed changes!)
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
      // Rotate rearview mirror offset into car's local heading frame (never drifts sideways on turns!)
      this.mirrorCam.position.set(state.x - fwdX * 0.15, state.y + 1.16, state.z - fwdZ * 0.15);
      this.mirrorCam.lookAt(state.x - fwdX * 30, state.y + 1.06, state.z - fwdZ * 30);
      renderer.setRenderTarget(this.rearRT);
      renderer.render(scene, this.mirrorCam);
    } else if (slot === 1) {
      this.sideMirrorCam.position.set(state.x - rgtX * 1.05, state.y + 0.90, state.z - rgtZ * 1.05);
      this.sideMirrorCam.lookAt(state.x - fwdX * 26 - rgtX * 4.2, state.y + 0.86, state.z - fwdZ * 26 - rgtZ * 4.2);
      renderer.setRenderTarget(this.sideRT);
      renderer.render(scene, this.sideMirrorCam);
    } else {
      this.sideMirrorCam.position.set(state.x + rgtX * 1.05, state.y + 0.90, state.z + rgtZ * 1.05);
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
  }
}
