import {
  DEFAULT_SEAT_BASE,
  DEFAULT_SEAT_SPEED,
  DEFAULT_SETTINGS,
  DEFAULT_TUNING,
  type GameMode,
  type LeaderboardEntry,
  type StoredSettings,
} from './types';

const SETTINGS_KEY = 'plus4_settings_v1';
const BOARD_KEY = 'plus4_leaderboard_v1';

export function loadSettings(): StoredSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return structuredClone(DEFAULT_SETTINGS);
    const parsed = JSON.parse(raw) as Partial<StoredSettings>;
    return {
      playerName: typeof parsed.playerName === 'string' && parsed.playerName.trim() ? parsed.playerName.trim().slice(0, 24) : DEFAULT_SETTINGS.playerName,
      countryCode: typeof parsed.countryCode === 'string' ? parsed.countryCode.slice(0, 2).toUpperCase() : DEFAULT_SETTINGS.countryCode,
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
  seed?: string
): LeaderboardEntry[] {
  const board = loadLeaderboard();
  const entry: LeaderboardEntry = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim() || 'Driver',
    country: country || 'XX',
    mode,
    value,
    date: new Date().toISOString(),
    seed,
  };
  board.push(entry);

  const rally = board
    .filter((e) => e.mode === 'rally')
    .sort((a, b) => b.value - a.value)
    .slice(0, 30);
  const sprint = board
    .filter((e) => e.mode === 'sprint')
    .sort((a, b) => a.value - b.value)
    .slice(0, 30);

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
