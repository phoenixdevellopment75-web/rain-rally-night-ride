import {
  DEFAULT_SEAT_BASE,
  DEFAULT_SEAT_SPEED,
  DEFAULT_SETTINGS,
  DEFAULT_TUNING,
  type GameMode,
  type LeaderboardEntry,
  type PaintFinish,
  type RegisteredPlayer,
  type StoredSettings,
} from './types';

const SETTINGS_KEY = 'plus4_settings_v1';
const BOARD_KEY = 'plus4_leaderboard_v1';
const PLAYERS_KEY = 'plus4_players_v1';
const PLAYER_ID_KEY = 'plus4_player_id_v1';

/**
 * Generates or retrieves a random non-identifying pseudonymous player ID stored only locally.
 * Contains no email, IP, device fingerprint, or auth credentials.
 */
export function getPseudonymousPlayerId(): string {
  try {
    const cur = localStorage.getItem(PLAYER_ID_KEY);
    if (cur && /^[a-z0-9-]{12,48}$/i.test(cur)) return cur;
    const next = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `p-${crypto.randomUUID()}`
      : `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(PLAYER_ID_KEY, next);
    return next;
  } catch {
    return `p-anon-${Math.random().toString(36).slice(2, 12)}`;
  }
}

function normalizePlayerName(raw: string): string {
  const trimmed = raw.trim().replace(/\s+/g, ' ').slice(0, 24);
  return trimmed || 'Driver';
}

function normalizeCountry(raw: string): string {
  const clean = raw.replace(/[^a-zA-Z]/g, '').slice(0, 2).toUpperCase();
  return clean || 'XX';
}

function makePlayerId(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'driver';
}

export function loadSettings(): StoredSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<StoredSettings>;
    return {
      playerName: typeof parsed.playerName === 'string' && parsed.playerName.trim() ? parsed.playerName.trim().slice(0, 24) : DEFAULT_SETTINGS.playerName,
      countryCode: typeof parsed.countryCode === 'string' ? normalizeCountry(parsed.countryCode) : DEFAULT_SETTINGS.countryCode,
      selectedCar: (parsed.selectedCar === 'audi-a3-rally' || parsed.selectedCar === 'camaro-z28' || parsed.selectedCar === 'rally-hatch') ? parsed.selectedCar : 'corvette',
      inputMode: parsed.inputMode ?? DEFAULT_SETTINGS.inputMode,
      drivetrain: parsed.drivetrain ?? DEFAULT_SETTINGS.drivetrain,
      weather: parsed.weather ?? DEFAULT_SETTINGS.weather,
      tuning: { ...DEFAULT_TUNING, ...(parsed.tuning ?? {}) },
      graphics: { ...DEFAULT_SETTINGS.graphics, ...(parsed.graphics ?? {}) },
      audio: { ...DEFAULT_SETTINGS.audio, ...(parsed.audio ?? {}) },
      seatBase: { ...DEFAULT_SEAT_BASE, ...(parsed.seatBase ?? {}) },
      seatAtSpeed: { ...DEFAULT_SEAT_SPEED, ...(parsed.seatAtSpeed ?? {}) },
      bestRallyMeters: typeof parsed.bestRallyMeters === 'number' ? parsed.bestRallyMeters : 0,
      bestSprintMs: typeof parsed.bestSprintMs === 'number' ? parsed.bestSprintMs : null,
    };
  } catch {
    return structuredClone(DEFAULT_SETTINGS);
  }
}

export function saveSettings(settings: StoredSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore quota errors
  }
}

export function loadPlayers(): RegisteredPlayer[] {
  try {
    const raw = localStorage.getItem(PLAYERS_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function savePlayers(players: RegisteredPlayer[]): void {
  try {
    localStorage.setItem(PLAYERS_KEY, JSON.stringify(players.slice(0, 120)));
  } catch {
    // ignore quota errors
  }
}

export function upsertPlayer(input: {
  name: string;
  country: string;
  carColor?: string;
  carFinish?: PaintFinish;
  bestRallyMeters?: number;
  bestSprintMs?: number | null;
  topSpeedKmh?: number;
  addDistanceM?: number;
  incrementRuns?: boolean;
}): RegisteredPlayer {
  const cleanName = normalizePlayerName(input.name);
  const cleanCountry = normalizeCountry(input.country);
  const id = makePlayerId(cleanName);
  const now = new Date().toISOString();
  const players = loadPlayers();
  const existingIdx = players.findIndex((p) => p.id === id || p.name.toLowerCase() === cleanName.toLowerCase());

  if (existingIdx >= 0) {
    const cur = players[existingIdx];
    const updated: RegisteredPlayer = {
      ...cur,
      id,
      name: cleanName,
      country: cleanCountry,
      carColor: input.carColor ?? cur.carColor,
      carFinish: input.carFinish ?? cur.carFinish,
      runsCount: cur.runsCount + (input.incrementRuns ? 1 : 0),
      totalDistanceM: cur.totalDistanceM + Math.max(0, Math.floor(input.addDistanceM ?? 0)),
      bestRallyMeters: Math.max(cur.bestRallyMeters, Math.floor(input.bestRallyMeters ?? 0)),
      bestSprintMs:
        typeof input.bestSprintMs === 'number' && input.bestSprintMs > 0
          ? cur.bestSprintMs === null
            ? input.bestSprintMs
            : Math.min(cur.bestSprintMs, input.bestSprintMs)
          : cur.bestSprintMs,
      topSpeedKmh: Math.max(cur.topSpeedKmh, Math.round(input.topSpeedKmh ?? 0)),
      lastActiveAt: now,
    };
    players[existingIdx] = updated;
    savePlayers(players);
    return updated;
  }

  const created: RegisteredPlayer = {
    id,
    name: cleanName,
    country: cleanCountry,
    carColor: input.carColor ?? DEFAULT_TUNING.carColor,
    carFinish: input.carFinish ?? DEFAULT_TUNING.carFinish,
    runsCount: input.incrementRuns ? 1 : 0,
    totalDistanceM: Math.max(0, Math.floor(input.addDistanceM ?? 0)),
    bestRallyMeters: Math.max(0, Math.floor(input.bestRallyMeters ?? 0)),
    bestSprintMs: typeof input.bestSprintMs === 'number' && input.bestSprintMs > 0 ? input.bestSprintMs : null,
    topSpeedKmh: Math.max(0, Math.round(input.topSpeedKmh ?? 0)),
    joinedAt: now,
    lastActiveAt: now,
  };
  players.push(created);
  savePlayers(players);
  return created;
}

export function loadLeaderboard(): LeaderboardEntry[] {
  try {
    const raw = localStorage.getItem(BOARD_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function recordLeaderboardRun(
  mode: GameMode,
  value: number,
  name: string,
  country: string,
  seed?: string,
  carColor?: string,
  topSpeedKmh = 0,
  distanceM?: number
): LeaderboardEntry[] {
  const player = upsertPlayer({
    name,
    country,
    carColor,
    bestRallyMeters: mode === 'rally' ? value : 0,
    bestSprintMs: mode === 'sprint' ? value : null,
    topSpeedKmh,
    addDistanceM: distanceM ?? (mode === 'rally' ? value : 2500),
    incrementRuns: true,
  });

  const board = loadLeaderboard();
  const entry: LeaderboardEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    playerId: player.id,
    name: player.name,
    country: player.country,
    mode,
    value,
    date: new Date().toISOString(),
    seed,
    carColor: carColor ?? player.carColor,
    topSpeedKmh: Math.round(topSpeedKmh),
  };
  board.push(entry);

  const rally = board
    .filter((e) => e.mode === 'rally')
    .sort((a, b) => b.value - a.value)
    .slice(0, 60);
  const sprint = board
    .filter((e) => e.mode === 'sprint')
    .sort((a, b) => a.value - b.value)
    .slice(0, 60);

  const merged = [...rally, ...sprint];
  try {
    localStorage.setItem(BOARD_KEY, JSON.stringify(merged));
  } catch {
    // ignore
  }
  return merged;
}

export function formatTimeMs(ms: number): string {
  const clamped = Math.max(0, ms);
  const totalSec = clamped / 1000;
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  const hundredths = Math.floor((clamped % 1000) / 10);
  return `${mins}:${secs.toString().padStart(2, '0')}.${hundredths.toString().padStart(2, '0')}`;
}
