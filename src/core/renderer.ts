import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { GraphicsSettings, QualityPreset, WeatherMode } from '../types';

/**
 * Assetto Corsa CSP/Pure-inspired Linear HDR post pass (runs BEFORE OutputPass / ACES tone mapping):
 * - Velocity-reactive 8-tap radial + steering-yaw motion blur
 * - Subtle optical lens radial chromatic aberration (center razor-sharp, delicate fringe near edges)
 * - Depth-aware contact Ambient Occlusion + soft multi-bounce indirect GI tint
 * - Subtle optical barrel distortion
 * (Perceptual contrast S-curve & 35mm film grain run AFTER OutputPass so shadows are never crushed!)
 */
const AssettoLinearPostShader = {
  uniforms: {
    tDiffuse: { value: null },
    tDepth: { value: null },
    uNear: { value: 0.08 },
    uFar: { value: 390.0 },
    uResolution: { value: new THREE.Vector2(1280, 720) },
    uBlurStrength: { value: 0 },
    uSteerBlur: { value: 0 },
    uChromaStrength: { value: 0.0011 },
    uBarrel: { value: 0.008 },
    uAoStrength: { value: 0.28 },
    uGiStrength: { value: 0.14 },
    uPrevViewProj: { value: new THREE.Matrix4() },
    uInvViewProj: { value: new THREE.Matrix4() },
    uProtectDepth: { value: 2.4 },
    uMotionBlurAmt: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    #include <packing>
    uniform sampler2D tDiffuse;
    uniform sampler2D tDepth;
    uniform float uNear;
    uniform float uFar;
    uniform vec2 uResolution;
    uniform float uBlurStrength;
    uniform float uSteerBlur;
    uniform float uChromaStrength;
    uniform float uBarrel;
    uniform float uAoStrength;
    uniform float uGiStrength;
    uniform mat4 uPrevViewProj;
    uniform mat4 uInvViewProj;
    uniform float uProtectDepth;
    uniform float uMotionBlurAmt;
    varying vec2 vUv;

    float linearDepth(vec2 uv) {
      float z = texture2D(tDepth, uv).x;
      float viewZ = perspectiveDepthToViewZ(z, uNear, uFar);
      return -viewZ;
    }

    vec2 barrelDistort(vec2 uv, float k) {
      vec2 c = uv - 0.5;
      return 0.5 + c * (1.0 + k * dot(c, c));
    }

    void main() {
      vec2 dUv = clamp(barrelDistort(vUv, uBarrel), 0.001, 0.999);
      vec2 radial = dUv - vec2(0.5, 0.46);
      float rLen = length(radial);

      // Subtle optical lens radial Chromatic Aberration (center stays razor-sharp, delicate natural fringe at edges)
      vec2 caOff = radial * (uChromaStrength * smoothstep(0.14, 0.78, rLen));
      vec3 col;
      col.r = texture2D(tDiffuse, clamp(dUv + caOff, 0.001, 0.999)).r;
      col.g = texture2D(tDiffuse, dUv).g;
      col.b = texture2D(tDiffuse, clamp(dUv - caOff, 0.001, 0.999)).b;

      // Subtle optical Depth of Field (DoF): softens ONLY far horizon (>115m) so road, car & trees stay razor-sharp!
      float cdCenter = linearDepth(dUv);
      float farDof = smoothstep(115.0, 260.0, cdCenter);
      if (farDof > 0.02) {
        vec2 dofPx = (1.15 * farDof) / max(vec2(1.0), uResolution);
        vec3 dofAcc = col * 0.44;
        dofAcc += texture2D(tDiffuse, clamp(dUv + vec2(dofPx.x, 0.0), 0.001, 0.999)).rgb * 0.14;
        dofAcc += texture2D(tDiffuse, clamp(dUv - vec2(dofPx.x, 0.0), 0.001, 0.999)).rgb * 0.14;
        dofAcc += texture2D(tDiffuse, clamp(dUv + vec2(0.0, dofPx.y), 0.001, 0.999)).rgb * 0.14;
        dofAcc += texture2D(tDiffuse, clamp(dUv - vec2(0.0, dofPx.y), 0.001, 0.999)).rgb * 0.14;
        col = mix(col, dofAcc, farDof * 0.42);
      }

      // Photographic 12-tap interleaved-gradient-dithered centered shutter motion blur:
      // Real 3D camera-velocity reprojection + subtle peripheral radial streak, ZERO ghosting/banding!
      float centerZ = texture2D(tDepth, dUv).x;
      vec2 velUv = vec2(0.0);
      if (uMotionBlurAmt > 0.005 && centerZ < 0.99999) {
        vec4 clipPos = vec4(dUv * 2.0 - 1.0, centerZ * 2.0 - 1.0, 1.0);
        vec4 worldPos = uInvViewProj * clipPos;
        worldPos /= max(0.0001, worldPos.w);
        vec4 prevClip = uPrevViewProj * worldPos;
        vec2 prevUv = (prevClip.xy / max(0.0001, prevClip.w)) * 0.5 + 0.5;
        vec2 camVel = (dUv - prevUv) * uMotionBlurAmt;
        // Perceptual peripheral focus weighting: vanishing center stays razor sharp, edges streak naturally!
        float edgeMask = smoothstep(0.14, 0.72, rLen);
        float protect = uProtectDepth > 0.1 ? smoothstep(uProtectDepth, uProtectDepth + 2.4, cdCenter) : 1.0;
        velUv = (camVel * (0.55 + edgeMask * 0.75) + radial * (uBlurStrength * edgeMask) + vec2(uSteerBlur * 0.85, 0.0)) * protect;
        float vLen = length(velUv);
        if (vLen > 0.056) velUv *= 0.056 / vLen;
      }
      if (length(velUv) > 0.0004) {
        // Interleaved gradient noise breaks discrete tap stepping into smooth optical film streaks!
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        vec3 acc = vec3(0.0);
        float ws = 0.0;
        for (int i = 0; i < 12; i++) {
          float t = ((float(i) + 0.5 + jitter * 0.85) / 12.0) - 0.5;
          float w = 1.0 - abs(t) * 0.85;
          vec2 sUv = clamp(dUv + velUv * t, 0.001, 0.999);
          vec3 sCol;
          sCol.r = texture2D(tDiffuse, clamp(sUv + caOff * 0.30, 0.001, 0.999)).r;
          sCol.g = texture2D(tDiffuse, sUv).g;
          sCol.b = texture2D(tDiffuse, clamp(sUv - caOff * 0.30, 0.001, 0.999)).b;
          acc += sCol * w;
          ws += w;
        }
        col = acc / max(0.0001, ws);
      }

      // Depth-aware contact Ambient Occlusion + soft multi-bounce indirect GI approximation
      if (uAoStrength > 0.01 || uGiStrength > 0.01) {
        float cd = linearDepth(dUv);
        if (cd < 110.0) {
          float radPx = clamp(22.0 / max(1.2, cd * 0.45), 2.2, 14.0);
          vec2 px = radPx / max(vec2(1.0), uResolution);
          float occ = 0.0;
          vec3 bounce = vec3(0.0);
          vec2 offs[4];
          offs[0] = vec2(1.0, 0.2);
          offs[1] = vec2(-0.2, 1.0);
          offs[2] = vec2(-1.0, -0.2);
          offs[3] = vec2(0.2, -1.0);
          for (int i = 0; i < 4; i++) {
            vec2 sUv = clamp(dUv + offs[i] * px * (i == 3 ? 1.65 : 1.0), 0.001, 0.999);
            float sd = linearDepth(sUv);
            float dz = cd - sd;
            float range = smoothstep(2.6, 0.08, abs(dz));
            if (dz > 0.03) occ += range * smoothstep(0.03, 0.85, dz);
            vec3 sc = texture2D(tDiffuse, sUv).rgb;
            float lum = dot(sc, vec3(0.2126, 0.7152, 0.0722));
            bounce += sc * smoothstep(0.22, 1.25, lum) * range;
          }
          float distFade = 1.0 - smoothstep(32.0, 108.0, cd);
          float ao = 1.0 - clamp((occ / 4.0) * uAoStrength * 1.25, 0.0, 0.40) * distFade;
          col *= ao;
          col += (bounce / 4.0) * uGiStrength * 0.24 * distFade;
        }
      }

      gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
    }
  `,
};

/**
 * Post-tonemap sRGB Film Finish pass (runs AFTER OutputPass & SMAAPass!):
 * - Gentle shadow-preserving S-curve around perceptual mid-gray (keeps night trees & leather rich!)
 * - Subtle cool-shadow / warm-highlight midnight film grade
 * - Photorealistic animated 35mm Kodak Vision3 luminance-weighted film grain in sRGB space
 * - Restrained cinema edge vignette
 */
const AssettoFilmFinishShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uGrainStrength: { value: 0.012 },
    uContrast: { value: 1.04 },
    uSaturation: { value: 0.96 },
    uVignette: { value: 0.075 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform float uGrainStrength;
    uniform float uContrast;
    uniform float uSaturation;
    uniform float uVignette;
    varying vec2 vUv;

    float grainHash(vec2 p) {
      vec3 p3 = fract(vec3(p.xyx) * 0.1031);
      p3 += dot(p3, p3.yzx + 33.33);
      return fract((p3.x + p3.y) * p3.z);
    }

    void main() {
      vec3 col = texture2D(tDiffuse, vUv).rgb;

      // Shadow-preserving perceptual S-curve (never crushes dark night scenes to pure #000!)
      vec3 toe = col * col * (3.0 - 2.0 * col);
      col = mix(col, toe, clamp((uContrast - 1.0) * 1.45, 0.0, 0.35));

      // Subtle cool-shadow / warm-highlight midnight film balance
      float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col += mix(vec3(-0.003, 0.003, 0.009), vec3(0.009, 0.004, -0.003), smoothstep(0.20, 0.82, luma)) * 0.50;
      col = mix(vec3(luma), col, uSaturation);

      // Authentic 35mm sensor film grain in perceptual sRGB space (fine organic micro-texture, NOT harsh static snow!)
      if (uGrainStrength > 0.0005) {
        vec2 gCoord = floor(gl_FragCoord.xy) + vec2(fract(uTime * 19.37) * 517.0, fract(uTime * 31.13) * 389.0);
        float gMono = (grainHash(gCoord) + grainHash(gCoord + 17.3) - 1.0); // smooth triangular PDF
        float gR = grainHash(gCoord + 41.1) - 0.5;
        float gB = grainHash(gCoord + 83.7) - 0.5;
        float midMask = 0.25 + 0.75 * smoothstep(0.01, 0.22, luma) * (1.0 - smoothstep(0.65, 1.0, luma) * 0.65);
        col += (vec3(gMono) * 0.86 + vec3(gR, 0.0, gB) * 0.16) * uGrainStrength * midMask;
      }

      vec2 vd = vUv - 0.5;
      vd.x *= 1.12;
      col *= 1.0 - smoothstep(0.32, 0.98, dot(vd, vd) * 1.42) * uVignette;
      gl_FragColor = vec4(clamp(col, vec3(0.0), vec3(1.0)), 1.0);
    }
  `,
};

export interface PresetProfile {
  shadowMapSize: number;
  shadowsEnabled: boolean;
  bloomEnabled: boolean;
  bloomStrength: number;
  aoEnabled: boolean;
  smaaEnabled: boolean;
  motionBlurEnabled: boolean;
  maxLights: number;
  rainCount: number;
  treeDensity: number;
  mirrorSize: number;
  roadReflectionScale: number;
  maxDpr: number;
}

export const QUALITY_PROFILES: Record<QualityPreset, PresetProfile> = {
  low: {
    shadowMapSize: 512,
    shadowsEnabled: false,
    bloomEnabled: false,
    bloomStrength: 0,
    aoEnabled: false,
    smaaEnabled: false,
    motionBlurEnabled: false,
    maxLights: 1,
    rainCount: 800,
    treeDensity: 0.48,
    mirrorSize: 128,
    roadReflectionScale: 0.0,
    maxDpr: 1.0,
  },
  medium: {
    shadowMapSize: 1024,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.08,
    aoEnabled: true,
    smaaEnabled: true,
    motionBlurEnabled: true,
    maxLights: 2,
    rainCount: 1500,
    treeDensity: 0.72,
    mirrorSize: 160,
    roadReflectionScale: 0.30,
    maxDpr: 1.25,
  },
  high: {
    shadowMapSize: 1024,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.10,
    aoEnabled: true,
    smaaEnabled: true,
    motionBlurEnabled: true,
    maxLights: 3,
    rainCount: 2200,
    treeDensity: 0.90,
    mirrorSize: 224,
    roadReflectionScale: 0.42,
    maxDpr: 1.5,
  },
  ultra: {
    shadowMapSize: 2048,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.11,
    aoEnabled: true,
    smaaEnabled: true,
    motionBlurEnabled: true,
    maxLights: 4,
    rainCount: 2800,
    treeDensity: 1.0,
    mirrorSize: 256,
    roadReflectionScale: 0.50,
    maxDpr: 2.0,
  },
};

export class GameRenderer {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public composer: EffectComposer | null = null;
  private depthTex: THREE.DepthTexture;
  private bloomPass: UnrealBloomPass | null = null;
  private smaaPass: SMAAPass | null = null;
  private gradePass: ShaderPass | null = null;
  private filmPass: ShaderPass | null = null;
  private profile: PresetProfile;
  private settings: GraphicsSettings;
  private renderSize = { width: 1280, height: 720 };
  private blurSmooth = 0;
  private steerBlurSmooth = 0;
  private elapsedSec = 0;
  private probeRT: THREE.WebGLCubeRenderTarget;
  private probeCam: THREE.CubeCamera;
  private probeFace = 0;
  private probeTick = 0;
  private probeSeeded = false;
  public lastProbeRan = false;
  private pmremRT: THREE.WebGLRenderTarget | null = null;
  private readonly prevViewProj = new THREE.Matrix4();
  private readonly currViewProj = new THREE.Matrix4();
  private readonly invViewProj = new THREE.Matrix4();
  private hasPrevMat = false;

  constructor(canvas: HTMLCanvasElement, settings: GraphicsSettings) {
    this.settings = { ...settings };
    this.profile = QUALITY_PROFILES[settings.preset];

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // ACESFilmicToneMapping (exposure 1.1) — crisp midnight Assetto Corsa contrast without flat white blowout!
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = settings.nightShadowMode === 'dynamic' && this.profile.shadowsEnabled;
    this.renderer.shadowMap.autoUpdate = false; // Update shadow maps strictly once per main camera frame (never inside reflections!)
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x04070d);
    this.scene.fog = new THREE.FogExp2(0x04070d, 0.0105);

    this.camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.08, Math.max(220, settings.renderDistance + 80));
    this.depthTex = new THREE.DepthTexture(1, 1);
    this.depthTex.format = THREE.DepthFormat;
    this.depthTex.type = THREE.UnsignedIntType;

    this.buildProceduralNightPMREM();
    // Lightweight real-time environment reflection probe (64x64 HalfFloat CubeCamera, updates 1 face round-robin without re-rendering shadows!)
    this.probeRT = new THREE.WebGLCubeRenderTarget(64, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.probeCam = new THREE.CubeCamera(0.4, 150, this.probeRT);
    this.setupComposer();
    this.resize(window.innerWidth, window.innerHeight);

    // Recover procedural canvas textures & PMREM cleanly if the OS/GPU ever resets the WebGL context
    canvas.addEventListener('webglcontextrestored', () => {
      this.buildProceduralNightPMREM();
      this.scene.traverse((obj) => {
        const mats = (obj as THREE.Mesh).material;
        if (!mats) return;
        const arr = Array.isArray(mats) ? mats : [mats];
        for (const m of arr) {
          const std = m as THREE.MeshStandardMaterial;
          if (std.map) std.map.needsUpdate = true;
          if (std.normalMap) std.normalMap.needsUpdate = true;
          if (std.roughnessMap) std.roughnessMap.needsUpdate = true;
          if (std.metalnessMap) std.metalnessMap.needsUpdate = true;
          if (std.emissiveMap) std.emissiveMap.needsUpdate = true;
          if (std.alphaMap) std.alphaMap.needsUpdate = true;
          m.needsUpdate = true;
        }
      });
    });
  }

  /**
   * True procedural HDRI Equirectangular sky map (16-bit HalfFloatType -> PMREM)
   * combining starry twilight dome, glowing silver-blue horizon haze, soft overcast cloud deck,
   * conifer treeline horizon band, and moon halo + warm/cool sodium highway light lobes!
   */
  private buildProceduralNightPMREM(): void {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    const w = 256, h = 128;
    const data = new Uint16Array(w * h * 4);
    const toH = THREE.DataUtils.toHalfFloat;
    const oneH = toH(1.0);
    const moonDirX = -0.55, moonDirY = 0.72, moonDirZ = -0.42;
    const mLen = Math.hypot(moonDirX, moonDirY, moonDirZ);
    const mx = moonDirX / mLen, my = moonDirY / mLen, mz = moonDirZ / mLen;

    for (let y = 0; y < h; y++) {
      const v = (y + 0.5) / h;
      const theta = (1 - v) * Math.PI; // 0 = zenith (+Y), PI = nadir (-Y)
      const sinT = Math.sin(theta);
      const dy = Math.cos(theta);
      for (let x = 0; x < w; x++) {
        const u = (x + 0.5) / w;
        const phi = u * Math.PI * 2;
        const dx = Math.cos(phi) * sinT;
        const dz = Math.sin(phi) * sinT;

        let r = 0.032, g = 0.038, b = 0.048; // dark wet forest bounce below horizon
        if (dy > -0.08) {
          const hy = Math.max(0, dy);
          const grad = Math.pow(hy, 0.52);
          // Cool twilight indigo-slate horizon -> crisp midnight zenith
          let sr = 0.19 * (1 - grad) + 0.035 * grad;
          let sg = 0.25 * (1 - grad) + 0.068 * grad;
          let sb = 0.35 * (1 - grad) + 0.135 * grad;

          // Soft procedural high-altitude overcast cloud streaks catching moonlight
          const cloud = Math.sin(dx * 5.2 + dz * 4.1) * Math.cos(dz * 6.8 - dx * 3.3) * 0.5 + 0.5;
          const cBoost = Math.pow(cloud, 2.2) * Math.pow(hy, 0.4) * (1 - hy * 0.55) * 0.16;
          sr += cBoost * 0.72; sg += cBoost * 0.84; sb += cBoost * 1.0;

          // Distant conifer forest treeline silhouette ringing horizon
          const treeH = 0.075 + 0.05 * Math.sin(phi * 9.0) + 0.025 * Math.cos(phi * 23.0);
          if (dy < treeH + 0.06) {
            const fm = Math.max(0, Math.min(1, (treeH + 0.06 - dy) / 0.08));
            sr = sr * (1 - fm * 0.86) + 0.028 * (fm * 0.86);
            sg = sg * (1 - fm * 0.86) + 0.038 * (fm * 0.86);
            sb = sb * (1 - fm * 0.86) + 0.046 * (fm * 0.86);
          }

          // True HDR moonlight corona (> 1.0 energy for crisp wet-road & clearcoat speculars!)
          const md = Math.max(0, dx * mx + dy * my + dz * mz);
          const halo = Math.pow(md, 6.0) * 0.32 + Math.pow(md, 48.0) * 1.85;
          sr += halo * 0.78; sg += halo * 0.90; sb += halo * 1.12;

          // Subtle highway warm-sodium & cool-LED horizon bounce lobes
          const lobeWarm = Math.pow(Math.max(0, Math.cos(phi - 0.65)), 16.0) * Math.exp(-Math.pow((dy - 0.14) / 0.10, 2.0));
          const lobeCool = Math.pow(Math.max(0, Math.cos(phi + 1.85)), 18.0) * Math.exp(-Math.pow((dy - 0.14) / 0.10, 2.0));
          sr += lobeWarm * 1.15 + lobeCool * 0.55;
          sg += lobeWarm * 0.72 + lobeCool * 0.72;
          sb += lobeWarm * 0.30 + lobeCool * 0.95;

          const mixH = Math.max(0, Math.min(1, (dy + 0.08) / 0.11));
          r = r * (1 - mixH) + sr * mixH;
          g = g * (1 - mixH) + sg * mixH;
          b = b * (1 - mixH) + sb * mixH;
        }

        const o = (y * w + x) * 4;
        data[o] = toH(r);
        data[o + 1] = toH(g);
        data[o + 2] = toH(b);
        data[o + 3] = oneH;
      }
    }
    const hdriTex = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.HalfFloatType);
    hdriTex.mapping = THREE.EquirectangularReflectionMapping;
    hdriTex.colorSpace = THREE.LinearSRGBColorSpace;
    hdriTex.needsUpdate = true;

    const rt = pmrem.fromEquirectangular(hdriTex);
    this.pmremRT?.dispose();
    this.pmremRT = rt;
    this.scene.environment = rt.texture;
    hdriTex.dispose();
    pmrem.dispose();
  }

  public getDynamicProbeTexture(): THREE.CubeTexture {
    return this.probeRT.texture;
  }

  public shouldUpdateProbe(): boolean {
    if (this.profile.roadReflectionScale <= 0 || this.settings.roadReflectionScale <= 0) return false;
    if (!this.probeSeeded) return true;
    const stride = this.settings.preset === 'medium' ? 10 : this.settings.preset === 'high' ? 6 : 4;
    return (this.probeTick + 1) % stride === 0;
  }

  /**
   * Lightweight real-time reflection probe update:
   * - Seeds ALL 6 cube faces once on init so car paint never reflects black faces
   * - Afterwards renders 1 face round-robin (every 10th frame on Balanced, 6th on Quality, 4th on Ultra)
   * - Never triggers shadow-map re-renders!
   */
  public updateEnvironmentProbe(x: number, y: number, z: number, hideA?: THREE.Object3D, hideB?: THREE.Object3D): boolean {
    this.lastProbeRan = false;
    if (this.profile.roadReflectionScale <= 0 || this.settings.roadReflectionScale <= 0) return false;
    if (this.probeSeeded) {
      const stride = this.settings.preset === 'medium' ? 10 : this.settings.preset === 'high' ? 6 : 4;
      if (++this.probeTick % stride !== 0) return false;
    }
    this.lastProbeRan = true;
    const prevTarget = this.renderer.getRenderTarget();
    const prevAuto = this.renderer.shadowMap.autoUpdate;
    this.renderer.shadowMap.autoUpdate = false;
    const prevA = hideA ? hideA.visible : false;
    const prevB = hideB ? hideB.visible : false;
    if (hideA) hideA.visible = false;
    if (hideB) hideB.visible = false;

    this.probeCam.position.set(x, y + 1.05, z);
    this.probeCam.updateMatrixWorld(true);
    if (!this.probeSeeded) {
      this.probeCam.update(this.renderer, this.scene);
      this.probeSeeded = true;
      this.probeFace = 0;
    } else {
      const faceCam = this.probeCam.children[this.probeFace] as THREE.PerspectiveCamera | undefined;
      if (faceCam) {
        this.renderer.setRenderTarget(this.probeRT, this.probeFace);
        this.renderer.render(this.scene, faceCam);
        this.probeFace = (this.probeFace + 1) % 6;
      }
    }

    if (hideA) hideA.visible = prevA;
    if (hideB) hideB.visible = prevB;
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.shadowMap.autoUpdate = prevAuto;
    return true;
  }

  private setupComposer(): void {
    this.composer?.dispose();
    const w = Math.max(1, Math.floor(window.innerWidth * this.settings.renderScale));
    const h = Math.max(1, Math.floor(window.innerHeight * this.settings.renderScale));

    const rt = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthTexture: this.depthTex,
    });

    const composer = new EffectComposer(this.renderer, rt);
    if (!composer.renderTarget2.depthTexture || composer.renderTarget2.depthTexture === rt.depthTexture) {
      const depthTex2 = new THREE.DepthTexture(w, h);
      depthTex2.format = THREE.DepthFormat;
      depthTex2.type = THREE.UnsignedIntType;
      composer.renderTarget2.depthTexture = depthTex2;
    }
    composer.addPass(new RenderPass(this.scene, this.camera));

    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(Math.max(1, Math.floor(w * 0.5)), Math.max(1, Math.floor(h * 0.5))),
      this.settings.bloomEnabled ? this.profile.bloomStrength : 0,
      0.22,
      2.20
    );
    bloomPass.enabled = this.settings.bloomEnabled;
    composer.addPass(bloomPass);

    const gradePass = new ShaderPass(AssettoLinearPostShader);
    gradePass.uniforms.tDepth.value = this.depthTex;
    gradePass.uniforms.uNear.value = this.camera.near;
    gradePass.uniforms.uFar.value = this.camera.far;
    gradePass.uniforms.uBarrel.value = this.settings.lensDistortionEnabled ? 0.004 : 0.0;
    gradePass.uniforms.uAoStrength.value = this.profile.aoEnabled ? 0.24 : 0;
    gradePass.uniforms.uGiStrength.value = this.profile.aoEnabled ? 0.10 : 0;
    const origGradeRender = gradePass.render.bind(gradePass);
    gradePass.render = (r, writeBuf, readBuf, dt, maskActive) => {
      if (readBuf.depthTexture) {
        gradePass.uniforms.tDepth.value = readBuf.depthTexture;
      }
      origGradeRender(r, writeBuf, readBuf, dt, maskActive);
    };
    composer.addPass(gradePass);

    composer.addPass(new OutputPass());

    const smaaPass = new SMAAPass();
    smaaPass.enabled = this.profile.smaaEnabled && this.settings.aa !== 'off';
    composer.addPass(smaaPass);

    const filmPass = new ShaderPass(AssettoFilmFinishShader);
    composer.addPass(filmPass);

    this.composer = composer;
    this.bloomPass = bloomPass;
    this.gradePass = gradePass;
    this.smaaPass = smaaPass;
    this.filmPass = filmPass;
  }

  public getProfile(): PresetProfile {
    return this.profile;
  }

  public setWeather(mode: WeatherMode): void {
    const fog = this.scene.fog as THREE.FogExp2;
    if (mode === 'foggy') {
      // Luminous misty alpine blue-grey fog (never a pitch-black horror void!)
      this.scene.background = new THREE.Color(0x2e3c4c);
      fog.color.setHex(0x2e3c4c);
      fog.density = 0.0170;
      this.renderer.toneMappingExposure = 1.06;
      if (this.filmPass) {
        this.filmPass.uniforms.uContrast.value = 1.02;
        this.filmPass.uniforms.uSaturation.value = 0.86;
        this.filmPass.uniforms.uGrainStrength.value = 0.013;
      }
    } else if (mode === 'snow') {
      // Crisp silver-blue Nordic winter twilight mist
      this.scene.background = new THREE.Color(0x263447);
      fog.color.setHex(0x263447);
      fog.density = 0.0108;
      this.renderer.toneMappingExposure = 0.96;
      if (this.filmPass) {
        this.filmPass.uniforms.uContrast.value = 1.04;
        this.filmPass.uniforms.uSaturation.value = 0.90;
        this.filmPass.uniforms.uGrainStrength.value = 0.012;
      }
    } else if (mode === 'clear') {
      // Clear starry blue-hour night with layered distant forest depth
      this.scene.background = new THREE.Color(0x162235);
      fog.color.setHex(0x162235);
      fog.density = 0.0056;
      this.renderer.toneMappingExposure = 1.10;
      if (this.filmPass) {
        this.filmPass.uniforms.uContrast.value = 1.04;
        this.filmPass.uniforms.uSaturation.value = 0.98;
        this.filmPass.uniforms.uGrainStrength.value = 0.010;
      }
    } else {
      // Richer cool-indigo midnight forest atmosphere — layered pines read crisply 120m+ ahead without black void!
      this.scene.background = new THREE.Color(0x0d1828);
      fog.color.setHex(0x0d1828);
      const distScale = 320 / Math.max(150, Math.min(800, this.settings.renderDistance));
      fog.density = 0.0072 * distScale;
      this.renderer.toneMappingExposure = 1.16;
      if (this.filmPass) {
        this.filmPass.uniforms.uContrast.value = 1.07;
        this.filmPass.uniforms.uSaturation.value = 1.00;
        this.filmPass.uniforms.uGrainStrength.value = 0.007;
      }
    }
  }

  public applySettings(settings: GraphicsSettings, weather: WeatherMode = 'rain'): void {
    this.settings = { ...settings };
    this.profile = QUALITY_PROFILES[settings.preset];
    this.renderer.shadowMap.enabled = settings.nightShadowMode === 'dynamic' && this.profile.shadowsEnabled;
    this.camera.far = Math.max(220, settings.renderDistance + 80);
    this.camera.updateProjectionMatrix();
    if (this.bloomPass) {
      this.bloomPass.enabled = settings.bloomEnabled && this.profile.bloomEnabled;
      this.bloomPass.strength = this.profile.bloomStrength;
    }
    if (this.gradePass) {
      this.gradePass.enabled = this.profile.aoEnabled || this.profile.motionBlurEnabled || settings.lensDistortionEnabled;
      this.gradePass.uniforms.uFar.value = this.camera.far;
      this.gradePass.uniforms.uBarrel.value = settings.lensDistortionEnabled ? 0.004 : 0.0;
      this.gradePass.uniforms.uAoStrength.value = this.profile.aoEnabled ? 0.24 : 0;
      this.gradePass.uniforms.uGiStrength.value = this.profile.aoEnabled ? 0.10 : 0;
    }
    if (this.smaaPass) {
      this.smaaPass.enabled = this.profile.smaaEnabled && settings.aa !== 'off';
    }
    this.setWeather(weather);
    this.resize(window.innerWidth, window.innerHeight);
  }

  public resize(viewportW: number, viewportH: number): void {
    const scale = Math.max(0.5, Math.min(1.0, this.settings.renderScale));
    const dpr = Math.min(window.devicePixelRatio || 1, this.profile.maxDpr);
    const effRatio = Math.max(0.5, dpr * scale);
    this.camera.aspect = viewportW / Math.max(1, viewportH);
    this.camera.updateProjectionMatrix();

    this.renderer.setPixelRatio(effRatio);
    this.renderer.setSize(viewportW, viewportH, false);
    this.renderSize = {
      width: Math.max(1, Math.round(viewportW * effRatio)),
      height: Math.max(1, Math.round(viewportH * effRatio)),
    };

    if (this.composer) {
      this.composer.setPixelRatio(effRatio);
      this.composer.setSize(viewportW, viewportH);
    }
    if (this.bloomPass) {
      this.bloomPass.resolution.set(
        Math.max(1, Math.floor(this.renderSize.width * 0.5)),
        Math.max(1, Math.floor(this.renderSize.height * 0.5))
      );
    }
    if (this.gradePass) {
      this.gradePass.uniforms.uResolution.value.set(this.renderSize.width, this.renderSize.height);
    }
  }

  public render(speedKmh = 0, steerAngle = 0, dt = 0.016, protectDepth = 0): void {
    this.elapsedSec += dt;
    this.camera.updateMatrixWorld();
    this.currViewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    this.invViewProj.copy(this.currViewProj).invert();
    if (!this.hasPrevMat) {
      this.prevViewProj.copy(this.currViewProj);
      this.hasPrevMat = true;
    }

    if (this.gradePass) {
      const spdT = Math.max(0, Math.min(1, (speedKmh - 22) / 168));
      const mbOn = this.profile.motionBlurEnabled && protectDepth > 0;
      const targetBlur = mbOn ? spdT * spdT * 0.022 : 0;
      const targetSteer = mbOn ? steerAngle * spdT * 0.008 : 0;
      this.blurSmooth += (targetBlur - this.blurSmooth) * 0.20;
      this.steerBlurSmooth += (targetSteer - this.steerBlurSmooth) * 0.22;
      this.gradePass.uniforms.uBlurStrength.value = this.blurSmooth;
      this.gradePass.uniforms.uSteerBlur.value = this.steerBlurSmooth;
      this.gradePass.uniforms.uPrevViewProj.value.copy(this.prevViewProj);
      this.gradePass.uniforms.uInvViewProj.value.copy(this.invViewProj);
      this.gradePass.uniforms.uProtectDepth.value = protectDepth;
      this.gradePass.uniforms.uMotionBlurAmt.value = mbOn ? spdT * 0.56 : 0;
      // Conservative delicate optical CA preserving sharp lane lines & wet aggregate
      this.gradePass.uniforms.uChromaStrength.value = (this.settings.lensDistortionEnabled ? 0.00052 : 0.00028) + spdT * 0.00024;
    }
    if (this.filmPass) {
      this.filmPass.uniforms.uTime.value = this.elapsedSec;
    }
    // Refresh shadow maps strictly once per main camera render pass (zero duplicate passes inside probe/planar!)
    if (this.renderer.shadowMap.enabled) {
      this.renderer.shadowMap.needsUpdate = true;
    }
    const hasActivePost =
      this.settings.postFxEnabled &&
      ((this.settings.bloomEnabled && this.profile.bloomEnabled) ||
        this.profile.aoEnabled ||
        (this.profile.smaaEnabled && this.settings.aa !== 'off') ||
        this.profile.motionBlurEnabled ||
        this.settings.lensDistortionEnabled);
    if (this.composer && hasActivePost) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.prevViewProj.copy(this.currViewProj);
  }

  public getPerfStats(): {
    drawCalls: number;
    triangles: number;
    geometries: number;
    textures: number;
    width: number;
    height: number;
    shadows: boolean;
  } {
    const info = this.renderer.info;
    return {
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      width: this.renderSize.width,
      height: this.renderSize.height,
      shadows: this.renderer.shadowMap.enabled,
    };
  }

  public dispose(): void {
    this.composer?.renderTarget2.depthTexture?.dispose();
    this.depthTex.dispose();
    this.probeRT.dispose();
    this.pmremRT?.dispose();
    this.composer?.dispose();
    this.renderer.dispose();
  }
}
