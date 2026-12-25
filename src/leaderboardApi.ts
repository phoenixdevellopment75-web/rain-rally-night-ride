import { getPseudonymousPlayerId } from './storage';
import type { GameMode, LeaderboardEntry } from './types';

/**
 * Optional server-backed global leaderboard client.
 * Configure via public build-time env var `VITE_LEADERBOARD_API_URL` (e.g. Cloudflare Worker URL).
 * Zero credentials, database keys, or secrets ever live in frontend code or env vars.
 */
const API_BASE = (import.meta.env.VITE_LEADERBOARD_API_URL as string | undefined)?.replace(/\/+$/, '') ?? '';

export interface RunSessionToken {
  token: string;
  mode: GameMode;
  seed: string;
  expiresAt: string;
}

export interface GlobalSubmitPayload {
  token: string;
  playerName: string;
  countryCode: string;
  mode: GameMode;
  seed: string;
  value: number; // meters for rally, ms for sprint
  distanceM: number;
  elapsedMs: number;
  peakSpeedKmh: number;
  carColor: string;
}

export interface GlobalSubmitResult {
  ok: boolean;
  offline?: boolean;
  error?: string;
  entryId?: string;
}

export function isGlobalLeaderboardConfigured(): boolean {
  return API_BASE.length > 0 && /^https?:\/\//i.test(API_BASE);
}

export async function startGlobalRunSession(mode: GameMode, seed: string): Promise<RunSessionToken | null> {
  if (!isGlobalLeaderboardConfigured()) return null;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`${API_BASE}/api/run/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode, seed, playerId: getPseudonymousPlayerId() }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as Partial<RunSessionToken>;
    if (typeof data.token !== 'string' || typeof data.expiresAt !== 'string') return null;
    return { token: data.token, mode, seed, expiresAt: data.expiresAt };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}

export async function submitGlobalRun(payload: GlobalSubmitPayload): Promise<GlobalSubmitResult> {
  if (!isGlobalLeaderboardConfigured()) return { ok: false, offline: true };
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 6000);
  try {
    const res = await fetch(`${API_BASE}/api/run/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...payload,
        playerId: getPseudonymousPlayerId(),
      }),
      signal: ctrl.signal,
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; id?: string; error?: string };
    if (!res.ok || !data.ok) return { ok: false, error: data.error || `HTTP ${res.status}` };
    return { ok: true, entryId: data.id };
  } catch {
    return { ok: false, offline: true, error: 'Network unavailable' };
  } finally {
    window.clearTimeout(timer);
  }
}

export async function fetchGlobalLeaderboard(mode: GameMode, limit = 50): Promise<LeaderboardEntry[] | null> {
  if (!isGlobalLeaderboardConfigured()) return null;
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`${API_BASE}/api/leaderboard?mode=${encodeURIComponent(mode)}&limit=${Math.min(100, Math.max(1, limit))}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { entries?: LeaderboardEntry[] };
    if (!Array.isArray(data.entries)) return null;
    return data.entries.map((e) => ({
      id: String(e.id),
      playerId: typeof e.playerId === 'string' ? e.playerId : undefined,
      name: String(e.name ?? 'Driver').slice(0, 24),
      country: String(e.country ?? 'XX').slice(0, 2).toUpperCase(),
      mode: e.mode === 'sprint' ? 'sprint' : 'rally',
      value: Number(e.value) || 0,
      date: String(e.date ?? ''),
      seed: typeof e.seed === 'string' ? e.seed : undefined,
      carColor: typeof e.carColor === 'string' && /^#[0-9a-f]{6}$/i.test(e.carColor) ? e.carColor : '#8d1014',
      topSpeedKmh: typeof e.topSpeedKmh === 'number' ? Math.round(e.topSpeedKmh) : undefined,
    }));
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
