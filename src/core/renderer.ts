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

      // Subtle optical lens radial Chromatic Aberration (center stays razor-sharp)
      vec2 caOff = radial * (uChromaStrength * smoothstep(0.16, 0.80, rLen));
      vec3 col;
      col.r = texture2D(tDiffuse, clamp(dUv + caOff, 0.001, 0.999)).r;
      col.g = texture2D(tDiffuse, dUv).g;
      col.b = texture2D(tDiffuse, clamp(dUv - caOff, 0.001, 0.999)).b;

      // True camera-reprojection perspective velocity motion blur (Assetto Corsa CSP ExtraFX style!)
      // Trees, light poles & gravel streak cleanly along real 3D camera motion while cockpit/car stays RAZOR-SHARP!
      float centerZ = texture2D(tDepth, dUv).x;
      float cdCenter = linearDepth(dUv);
      vec2 velUv = vec2(0.0);
      if (uMotionBlurAmt > 0.01 && centerZ < 0.99999) {
        vec4 clipPos = vec4(dUv * 2.0 - 1.0, centerZ * 2.0 - 1.0, 1.0);
        vec4 worldPos = uInvViewProj * clipPos;
        worldPos /= max(0.0001, worldPos.w);
        vec4 prevClip = uPrevViewProj * worldPos;
        vec2 prevUv = (prevClip.xy / max(0.0001, prevClip.w)) * 0.5 + 0.5;
        velUv = (dUv - prevUv) * uMotionBlurAmt;
        // Blend delicate steering-yaw / speed cue only outside protected hero depth
        float protect = uProtectDepth > 0.1 ? smoothstep(uProtectDepth, uProtectDepth + 2.8, cdCenter) : 1.0;
        velUv = (velUv + radial * (uBlurStrength * 0.45 * smoothstep(0.18, 0.78, rLen)) + vec2(uSteerBlur * 0.55, 0.0)) * protect;
        float vLen = length(velUv);
        if (vLen > 0.042) velUv *= 0.042 / vLen;
      }
      if (length(velUv) > 0.00045) {
        vec3 acc = col * 0.22;
        float ws = 0.22;
        for (int i = 1; i <= 7; i++) {
          float t = float(i) / 7.0;
          float w = (1.0 - t * 0.48) * 0.16;
          vec2 sUv = clamp(dUv - velUv * t, 0.001, 0.999);
          vec3 sCol;
          sCol.r = texture2D(tDiffuse, clamp(sUv + caOff * 0.35, 0.001, 0.999)).r;
          sCol.g = texture2D(tDiffuse, sUv).g;
          sCol.b = texture2D(tDiffuse, clamp(sUv - caOff * 0.35, 0.001, 0.999)).b;
          acc += sCol * w;
          ws += w;
        }
        col = acc / ws;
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
    uGrainStrength: { value: 0.022 },
    uContrast: { value: 1.04 },
    uSaturation: { value: 0.96 },
    uVignette: { value: 0.20 },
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
      col += mix(vec3(-0.004, 0.002, 0.010), vec3(0.010, 0.005, -0.004), smoothstep(0.18, 0.80, luma)) * 0.55;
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
    maxLights: 3,
    rainCount: 1000,
    treeDensity: 0.55,
    mirrorSize: 128,
    roadReflectionScale: 0.0,
    maxDpr: 1.0,
  },
  medium: {
    shadowMapSize: 1024,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.16,
    aoEnabled: true,
    smaaEnabled: true,
    motionBlurEnabled: true,
    maxLights: 6,
    rainCount: 2200,
    treeDensity: 0.78,
    mirrorSize: 160,
    roadReflectionScale: 0.35,
    maxDpr: 1.25,
  },
  high: {
    shadowMapSize: 1024,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.20,
    aoEnabled: true,
    smaaEnabled: true,
    motionBlurEnabled: true,
    maxLights: 6,
    rainCount: 3000,
    treeDensity: 0.92,
    mirrorSize: 224,
    roadReflectionScale: 0.50,
    maxDpr: 1.5,
  },
  ultra: {
    shadowMapSize: 2048,
    shadowsEnabled: true,
    bloomEnabled: true,
    bloomStrength: 0.24,
    aoEnabled: true,
    smaaEnabled: true,
    motionBlurEnabled: true,
    maxLights: 6,
    rainCount: 3800,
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
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x04070d);
    this.scene.fog = new THREE.FogExp2(0x04070d, 0.0105);

    this.camera = new THREE.PerspectiveCamera(56, window.innerWidth / window.innerHeight, 0.08, Math.max(220, settings.renderDistance + 80));
    this.depthTex = new THREE.DepthTexture(1, 1);
    this.depthTex.format = THREE.DepthFormat;
    this.depthTex.type = THREE.UnsignedIntType;

    this.buildProceduralNightPMREM();
    this.setupComposer();
    this.resize(window.innerWidth, window.innerHeight);
  }

  /**
   * Physically grounded blue-hour / moonlit overcast forest PMREM sky dome.
   * ZERO artificial floating studio neon strips — gives smooth natural reflections on clearcoat paint
   * while matte plastics, tires, leather, and Alcantara stay grounded and non-shiny!
   */
  private buildProceduralNightPMREM(): void {
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    pmrem.compileEquirectangularShader();

    const envScene = new THREE.Scene();
    envScene.background = new THREE.Color(0x141e2c);

    const skyGeo = new THREE.SphereGeometry(28, 40, 24);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() { vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
      `,
      fragmentShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          float y = vDir.y;
          // Ground dark mossy forest bounce below horizon (eliminates underside glowing rims!)
          vec3 groundCol = vec3(0.028, 0.034, 0.042);
          float h = clamp(y, 0.0, 1.0);
          // Cool twilight overcast sky gradient fading smoothly into slate horizon mist
          vec3 horizonCol = vec3(0.16, 0.22, 0.31);
          vec3 zenithCol = vec3(0.045, 0.075, 0.13);
          vec3 sky = mix(horizonCol, zenithCol, pow(h, 0.55));
          // Dark conifer treeline silhouette ringing the lower sky band so reflections look grounded in a forest!
          float treeLine = 0.08 + 0.055 * sin(atan(vDir.z, vDir.x) * 9.0) + 0.03 * cos(atan(vDir.z, vDir.x) * 23.0);
          float forestMask = smoothstep(treeLine + 0.07, treeLine - 0.02, y) * step(-0.08, y);
          sky = mix(sky, vec3(0.032, 0.042, 0.050), forestMask * 0.85);
          // Broad soft moonlight glow behind overcast clouds (high upper-left, realistic angular size)
          vec3 moonDir = normalize(vec3(-0.55, 0.72, -0.42));
          float md = max(dot(vDir, moonDir), 0.0);
          sky += vec3(0.45, 0.56, 0.74) * (pow(md, 6.0) * 0.28 + pow(md, 36.0) * 0.55);
          vec3 col = mix(groundCol, sky, smoothstep(-0.10, 0.03, y));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    envScene.add(new THREE.Mesh(skyGeo, skyMat));

    // Soft small distant diffused sodium-lamp atmospheric pools matching actual highway spacing (NO huge glowing boards!)
    const bulbGeo = new THREE.SphereGeometry(0.9, 10, 8);
    const warmMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.95, 0.64, 0.32) });
    const coolMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.75, 0.86, 1.0) });
    for (let i = 0; i < 4; i++) {
      const ang = 0.35 + (i / 4) * Math.PI * 2;
      const orb = new THREE.Mesh(bulbGeo, i % 3 === 1 ? coolMat : warmMat);
      orb.position.set(Math.cos(ang) * 18, 4.8, Math.sin(ang) * 18);
      envScene.add(orb);
    }

    const rt = pmrem.fromScene(envScene, 0.035);
    this.scene.environment = rt.texture;

    envScene.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry.dispose();
        if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
        else obj.material.dispose();
      }
    });
    pmrem.dispose();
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
      0.32,
      1.68
    );
    bloomPass.enabled = this.settings.bloomEnabled;
    composer.addPass(bloomPass);

    const gradePass = new ShaderPass(AssettoLinearPostShader);
    gradePass.uniforms.tDepth.value = this.depthTex;
    gradePass.uniforms.uNear.value = this.camera.near;
    gradePass.uniforms.uFar.value = this.camera.far;
    gradePass.uniforms.uAoStrength.value = this.profile.aoEnabled ? 0.28 : 0;
    gradePass.uniforms.uGiStrength.value = this.profile.aoEnabled ? 0.14 : 0;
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
        this.filmPass.uniforms.uSaturation.value = 0.84;
        this.filmPass.uniforms.uGrainStrength.value = 0.022;
      }
    } else if (mode === 'snow') {
      // Crisp silver-blue Nordic winter twilight mist
      this.scene.background = new THREE.Color(0x263447);
      fog.color.setHex(0x263447);
      fog.density = 0.0108;
      this.renderer.toneMappingExposure = 0.96;
      if (this.filmPass) {
        this.filmPass.uniforms.uContrast.value = 1.05;
        this.filmPass.uniforms.uSaturation.value = 0.88;
        this.filmPass.uniforms.uGrainStrength.value = 0.020;
      }
    } else if (mode === 'clear') {
      // Clear starry blue-hour night with layered distant forest depth
      this.scene.background = new THREE.Color(0x162235);
      fog.color.setHex(0x162235);
      fog.density = 0.0056;
      this.renderer.toneMappingExposure = 1.10;
      if (this.filmPass) {
        this.filmPass.uniforms.uContrast.value = 1.05;
        this.filmPass.uniforms.uSaturation.value = 0.98;
        this.filmPass.uniforms.uGrainStrength.value = 0.017;
      }
    } else {
      // Deep midnight rainy night (AC RainFX contrast: #020408 dark void broken by sharp amber/white lamps!)
      this.scene.background = new THREE.Color(0x04070d);
      fog.color.setHex(0x04070d);
      const distScale = 320 / Math.max(150, Math.min(800, this.settings.renderDistance));
      fog.density = 0.0102 * distScale;
      this.renderer.toneMappingExposure = 1.06;
      if (this.filmPass) {
        this.filmPass.uniforms.uContrast.value = 1.08;
        this.filmPass.uniforms.uSaturation.value = 0.96;
        this.filmPass.uniforms.uGrainStrength.value = 0.019;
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
      this.bloomPass.enabled = settings.bloomEnabled;
      this.bloomPass.strength = this.profile.bloomStrength;
    }
    if (this.gradePass) {
      this.gradePass.uniforms.uFar.value = this.camera.far;
      this.gradePass.uniforms.uBarrel.value = settings.lensDistortionEnabled ? 0.008 : 0.0;
      this.gradePass.uniforms.uAoStrength.value = this.profile.aoEnabled ? 0.28 : 0;
      this.gradePass.uniforms.uGiStrength.value = this.profile.aoEnabled ? 0.14 : 0;
    }
    if (this.smaaPass) {
      this.smaaPass.enabled = settings.aa !== 'off';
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
      const spdT = Math.max(0, Math.min(1, (speedKmh - 18) / 170));
      const mbOn = this.profile.motionBlurEnabled && protectDepth > 0;
      const targetBlur = mbOn ? spdT * 0.044 : 0;
      const targetSteer = mbOn ? steerAngle * spdT * 0.010 : 0;
      this.blurSmooth += (targetBlur - this.blurSmooth) * 0.18;
      this.steerBlurSmooth += (targetSteer - this.steerBlurSmooth) * 0.20;
      this.gradePass.uniforms.uBlurStrength.value = this.blurSmooth;
      this.gradePass.uniforms.uSteerBlur.value = this.steerBlurSmooth;
      this.gradePass.uniforms.uPrevViewProj.value.copy(this.prevViewProj);
      this.gradePass.uniforms.uInvViewProj.value.copy(this.invViewProj);
      this.gradePass.uniforms.uProtectDepth.value = protectDepth;
      this.gradePass.uniforms.uMotionBlurAmt.value = mbOn ? Math.min(0.68, 0.22 + spdT * 0.46) : 0;
      // Subtle optical chromatic aberration rises delicately with speed
      this.gradePass.uniforms.uChromaStrength.value = 0.0014 + spdT * 0.0018;
    }
    if (this.filmPass) {
      this.filmPass.uniforms.uTime.value = this.elapsedSec;
    }
    if (this.composer && this.settings.postFxEnabled) {
      this.composer.render();
    } else {
      this.renderer.render(this.scene, this.camera);
    }
    this.prevViewProj.copy(this.currViewProj);
  }

  public dispose(): void {
    this.composer?.renderTarget2.depthTexture?.dispose();
    this.depthTex.dispose();
    this.composer?.dispose();
    this.renderer.dispose();
  }
}
