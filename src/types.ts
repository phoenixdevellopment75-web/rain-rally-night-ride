export type GameMode = 'rally' | 'sprint';
export type GamePhase = 'loading' | 'menu' | 'playing' | 'paused' | 'finished';
export type CameraMode = 'chase' | 'hood' | 'road' | 'orbit';
export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';
export type NightShadowMode = 'ao' | 'dynamic';
export type FpsLimit = 30 | 60 | 0; // 0 = unlimited
export type AaLevel = 'off' | '2x' | '4x';
export type GraphicsPresetLabel = '1080p' | '720p' | 'low';
export type DrivetrainMode = 'rwd' | 'awd';
export type InputMode = 'auto' | 'keyboard' | 'controller';
export type BlinkerMode = 'off' | 'left' | 'right' | 'hazard';
export type WeatherMode = 'rain' | 'foggy' | 'snow' | 'clear';
export type PaintFinish = 'metallic' | 'gloss' | 'matte' | 'satin' | 'pearl' | 'chrome';

export type CarId = 'corvette' | 'audi-a3-rally' | 'camaro-z28' | 'rally-hatch';
export type RimStyleId = 'forged-split5' | 'grab3d-double5' | 'rally-aero' | 'mesh-classic' | 'muscle-6spoke';

export interface CarCatalogEntry {
  id: CarId;
  name: string;
  subtitle: string;
  sourceLabel: string;
  drivetrainDefault: DrivetrainMode;
  available: boolean;
  massKg: number;
  torqueScale: number;
  wheelbaseM: number;
  halfTrackM: number;
  cgHeightM: number;
  wheelRadiusF: number;
  wheelRadiusR: number;
  maxBump: number;
  maxRebound: number;
  maxPitchRad: number;
  maxRollRad: number;
}

export const CAR_CATALOG: CarCatalogEntry[] = [
  {
    id: 'corvette',
    name: 'Corvette C7 Stingray',
    subtitle: '6.2L V8 · Rear-Mid Sports Coupe (Default)',
    sourceLabel: 'Repository hero model (corvette.glb)',
    drivetrainDefault: 'rwd',
    available: true,
    massKg: 1520,
    torqueScale: 1.0,
    wheelbaseM: 2.71,
    halfTrackM: 0.83,
    cgHeightM: 0.43,
    wheelRadiusF: 0.338,
    wheelRadiusR: 0.350,
    maxBump: 0.046,
    maxRebound: -0.068,
    maxPitchRad: 0.022,
    maxRollRad: 0.026,
  },
  {
    id: 'audi-a3-rally',
    name: '2025 Audi A3 Sportback Pegasus 3 Rally',
    subtitle: 'Turbo AWD · Tarmac Rally Spec',
    sourceLabel: 'Ddiaz Design · CC BY-NC-SA 4.0 (audi-a3-rally.glb)',
    drivetrainDefault: 'awd',
    available: true,
    massKg: 1385,
    torqueScale: 0.96,
    wheelbaseM: 2.65,
    halfTrackM: 0.85,
    cgHeightM: 0.49,
    wheelRadiusF: 0.319,
    wheelRadiusR: 0.319,
    maxBump: 0.056,
    maxRebound: -0.072,
    maxPitchRad: 0.026,
    maxRollRad: 0.030,
  },
  {
    id: 'camaro-z28',
    name: '1970 Chevrolet Camaro Z28',
    subtitle: '5.7L V8 · Classic RWD Muscle Coupe',
    sourceLabel: 'OUTPISTON · CC BY-NC-SA 4.0 (camaro-z28-70.glb)',
    drivetrainDefault: 'rwd',
    available: true,
    massKg: 1625,
    torqueScale: 0.98,
    wheelbaseM: 2.74,
    halfTrackM: 0.77,
    cgHeightM: 0.48,
    wheelRadiusF: 0.332,
    wheelRadiusR: 0.332,
    maxBump: 0.052,
    maxRebound: -0.070,
    maxPitchRad: 0.028,
    maxRollRad: 0.034,
  },
  {
    id: 'rally-hatch',
    name: 'Rally Hatch (CC0 Bonus)',
    subtitle: 'Turbo AWD · Lightweight Tarmac Spec',
    sourceLabel: 'Grab3D CC0 (rally-hatch-cc0.glb)',
    drivetrainDefault: 'awd',
    available: true,
    massKg: 1310,
    torqueScale: 0.90,
    wheelbaseM: 2.52,
    halfTrackM: 0.78,
    cgHeightM: 0.50,
    wheelRadiusF: 0.332,
    wheelRadiusR: 0.332,
    maxBump: 0.056,
    maxRebound: -0.075,
    maxPitchRad: 0.028,
    maxRollRad: 0.032,
  },
];

export const UNAVAILABLE_REQUESTED_CARS: Array<{
  name: string;
  author: string;
  license: string;
  note: string;
  url: string;
}> = [];

export const RIM_STYLES: Array<{ id: RimStyleId; name: string; source: string }> = [
  { id: 'forged-split5', name: 'Forged Split-5 Y', source: 'Procedural (default)' },
  { id: 'grab3d-double5', name: 'Double-5 Touring', source: 'Grab3D CC0 (lazy GLB)' },
  { id: 'rally-aero', name: 'Rally Turbofan Aero', source: 'Procedural center-lock' },
  { id: 'mesh-classic', name: 'Cross-Mesh 16-Y', source: 'Procedural motorsport' },
  { id: 'muscle-6spoke', name: 'Deep-Dish 6-Spoke', source: 'Procedural concave' },
];

export interface TuningConfig {
  carColor: string;
  carFinish: PaintFinish;
  rimColor: string;
  rimFinish: PaintFinish;
  rimStyle: RimStyleId;
  caliperColor: string;
}

export interface SeatConfig {
  focalLengthMm: number; // 14 - 45 mm
  offsetX: number; // meters (-0.25 .. 0.25)
  offsetY: number; // meters (-0.18 .. 0.18)
  offsetZ: number; // meters (-0.25 .. 0.25)
  tiltDeg: number; // degrees (-12 .. 12)
}

export interface GraphicsSettings {
  preset: QualityPreset;
  renderScale: number; // 0.5 .. 1.0
  renderDistance: number; // 150 .. 800 meters
  roadReflectionScale: number; // 0 = Off, 0.25 Low, 0.35 Medium, 0.50 High
  nightShadowMode: NightShadowMode;
  foliageDensity: number; // 0.35 .. 1.0
  rainCount: number; // 600 .. 3800
  bloomEnabled: boolean;
  lensDistortionEnabled: boolean;
  fpsLimit: FpsLimit;
  aa: AaLevel;
  showHud: boolean;
  showKeybinds: boolean;
  showTouchControls: boolean;
  postFxEnabled: boolean;
  resPreset: GraphicsPresetLabel;
}

export interface AudioSettings {
  master: number; // 0..1
  tyresAndRain: number; // 0..1
  engine: number; // 0..1
  exhaust: number; // 0..1
  stereoVolume: number; // 0..1
  muted: boolean;
}

export interface StoredSettings {
  playerName: string;
  countryCode: string;
  selectedCar: CarId;
  inputMode: InputMode;
  drivetrain: DrivetrainMode;
  weather: WeatherMode;
  tuning: TuningConfig;
  graphics: GraphicsSettings;
  audio: AudioSettings;
  seatBase: SeatConfig;
  seatAtSpeed: SeatConfig;
  bestRallyMeters: number;
  bestSprintMs: number | null;
}

export interface RegisteredPlayer {
  id: string;
  name: string;
  country: string;
  carColor: string;
  carFinish: PaintFinish;
  runsCount: number;
  totalDistanceM: number;
  bestRallyMeters: number;
  bestSprintMs: number | null;
  topSpeedKmh: number;
  joinedAt: string;
  lastActiveAt: string;
}

export interface LeaderboardEntry {
  id: string;
  playerId?: string;
  name: string;
  country: string;
  mode: GameMode;
  value: number; // meters for rally, ms for sprint
  date: string;
  seed?: string;
  carColor?: string;
  topSpeedKmh?: number;
}

export interface Pacenote {
  direction: 'straight' | 'left' | 'right' | 'sharp-left' | 'sharp-right' | 'hairpin-left' | 'hairpin-right';
  distanceM: number;
  recommendedKmh: number;
  label: string;
}

export interface TelemetrySnapshot {
  speedKmh: number;
  speedMs: number;
  rpm: number;
  maxRpm: number;
  gear: number; // -1 = R, 0 = N, 1..6
  throttle: number;
  brake: number;
  steer: number;
  handbrake: number;
  driftAngleDeg: number;
  driftDistanceM: number;
  isDrifting: boolean;
  distanceM: number;
  elapsedMs: number;
  sprintTargetM: number;
  mode: GameMode;
  seed: string;
  pacenote: Pacenote;
  hitObstacle: boolean;
  hitLabel: string;
  wipersOn: boolean;
  lightsOn: boolean;
  highBeams: boolean;
  blinker: BlinkerMode;
  blinkerOn: boolean;
  cameraMode: CameraMode;
  isRecording: boolean;
  isNewRecord: boolean;
  postFxEnabled: boolean;
  drivetrain: DrivetrainMode;
  resPreset: GraphicsPresetLabel;
  fps: number;
  frameMs: number;
  latG: number;
  longG: number;
  inPuddle: boolean;
  absActive: boolean;
  tcsActive: boolean;
  surfaceWetness: number;
  snowAccum: number;
  weather: WeatherMode;
  sprintRibbon: Array<{ x: number; y: number; curvature: number; tx: number; ty: number }>;
  progressHeading: number;
  roadAngleOffsetRad: number;
}

export interface CarDiagnostics {
  originalFile: string;
  nodeCount: number;
  meshCount: number;
  triangleCount: number;
  vertexCount: number;
  dimensions: { width: number; height: number; length: number };
  wheelsSeparated: boolean;
  wheelPositions: Array<{ name: string; x: number; y: number; z: number; radius: number }>;
}

export const DEFAULT_SEAT_BASE: SeatConfig = {
  focalLengthMm: 18,
  offsetX: 0,
  offsetY: 0,
  offsetZ: 0,
  tiltDeg: 3.5,
};

export const DEFAULT_SEAT_SPEED: SeatConfig = {
  focalLengthMm: 16.5,
  offsetX: 0,
  offsetY: -0.015,
  offsetZ: 0.05,
  tiltDeg: 1.5,
};

export const DEFAULT_TUNING: TuningConfig = {
  carColor: '#8d1014',
  carFinish: 'metallic',
  rimColor: '#b8bfc8',
  rimFinish: 'metallic',
  rimStyle: 'forged-split5',
  caliperColor: '#9c171b',
};

export const DEFAULT_SETTINGS: StoredSettings = {
  playerName: 'Driver',
  countryCode: 'XX',
  selectedCar: 'corvette',
  inputMode: 'auto',
  drivetrain: 'rwd',
  weather: 'rain',
  tuning: { ...DEFAULT_TUNING },
  graphics: {
    preset: 'medium',
    renderScale: 0.85,
    renderDistance: 320,
    roadReflectionScale: 0.35,
    nightShadowMode: 'dynamic',
    foliageDensity: 0.78,
    rainCount: 1900,
    bloomEnabled: true,
    lensDistortionEnabled: false,
    fpsLimit: 60,
    aa: '2x',
    showHud: true,
    showKeybinds: true,
    showTouchControls: false,
    postFxEnabled: true,
    resPreset: '720p',
  },
  audio: {
    master: 0.8,
    tyresAndRain: 0.52,
    engine: 0.42,
    exhaust: 0.68,
    stereoVolume: 0.45,
    muted: false,
  },
  seatBase: { ...DEFAULT_SEAT_BASE },
  seatAtSpeed: { ...DEFAULT_SEAT_SPEED },
  bestRallyMeters: 0,
  bestSprintMs: null,
};

export const SPRINT_DISTANCE_M = 2500;
