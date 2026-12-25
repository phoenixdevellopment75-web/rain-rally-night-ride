/**
 * Cloudflare Worker + D1 Global Leaderboard API for +4° Rain Rally Night Ride.
 *
 * Security & privacy design:
 * - Zero database credentials or secrets shipped to frontend.
 * - HMAC-SHA256 short-lived single-use run tokens bound to mode, seed, and server start time.
 * - Request size limits, strict schema validation, display-name sanitization, replay nonce protection,
 *   sliding-window rate limiting, and physical speed/distance plausibility checks.
 * - Public GET returns strictly ranking fields — zero email, IP, tokens, nonces, or device identifiers.
 * - NO JSON file import/export or raw database dump routes exist.
 */

export interface D1PreparedStatement {
  bind(...vals: unknown[]): D1PreparedStatement;
  run(): Promise<{ success: boolean }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
}

export interface D1Database {
  prepare(query: string): D1PreparedStatement;
}

export interface Env {
  DB: D1Database;
  RUN_TOKEN_SECRET: string; // set via `wrangler secret put RUN_TOKEN_SECRET`
  ALLOWED_ORIGIN: string;
}

const MAX_START_BYTES = 1024;
const MAX_SUBMIT_BYTES = 4096;
const TOKEN_TTL_MS = 20 * 60 * 1000; // 20 minutes
const RATE_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_START = 20;
const RATE_LIMIT_SUBMIT = 12;
const SPRINT_DISTANCE_M = 2500;
const MIN_SPRINT_MS = 32_000; // ~281 km/h theoretical ceiling for 2500m
const MAX_SPEED_KMH = 315;
const MAX_AVG_SPEED_MS = 76; // 273.6 km/h average ceiling across full run
const MAX_RALLY_METERS = 500_000;

interface TokenPayload {
  v: 1;
  n: string; // unique nonce
  m: 'rally' | 'sprint';
  s: string; // seed
  p: string; // hashed pseudonymous player id
  t: number; // issuedAtMs
  e: number; // expiresAtMs
}

const enc = new TextEncoder();

function base64UrlEncode(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecode(str: string): Uint8Array {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hmacSign(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return base64UrlEncode(sig);
}

async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const ha = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(a)));
  const hb = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(b)));
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

export function sanitizeName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Driver';
  const cleaned = raw.replace(/[\u0000-\u001F\u007F<>`"'\\]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
  return cleaned || 'Driver';
}

export function sanitizeCountry(raw: unknown): string {
  if (typeof raw !== 'string') return 'XX';
  const cleaned = raw.replace(/[^a-zA-Z]/g, '').slice(0, 2).toUpperCase();
  return cleaned.length === 2 ? cleaned : 'XX';
}

export function sanitizeColor(raw: unknown): string {
  return typeof raw === 'string' && /^#[0-9a-f]{6}$/i.test(raw) ? raw.toLowerCase() : '#8d1014';
}

export function sanitizeSeed(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 24);
}

function corsHeaders(env: Env, origin: string | null): Headers {
  const h = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
  });
  const allowed = env.ALLOWED_ORIGIN;
  if (origin && (origin === allowed || origin === 'http://127.0.0.1:5173' || origin === 'http://localhost:5173')) {
    h.set('Access-Control-Allow-Origin', origin);
    h.set('Vary', 'Origin');
  }
  h.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  h.set('Access-Control-Allow-Headers', 'Content-Type');
  return h;
}

function jsonResp(body: unknown, status: number, env: Env, origin: string | null, cacheSeconds = 0): Response {
  const headers = corsHeaders(env, origin);
  if (cacheSeconds > 0) headers.set('Cache-Control', `public, max-age=${cacheSeconds}`);
  return new Response(JSON.stringify(body), { status, headers });
}

async function readBoundedJson(req: Request, maxBytes: number): Promise<Record<string, unknown> | null> {
  const cl = Number(req.headers.get('content-length') ?? '0');
  if (cl > maxBytes) return null;
  const txt = await req.text();
  if (txt.length > maxBytes) return null;
  try {
    const parsed = JSON.parse(txt);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

async function checkRateLimit(env: Env, bucket: string, req: Request, maxHits: number): Promise<boolean> {
  // Never store raw IP — hash ephemerally with daily rotating salt + secret!
  const day = Math.floor(Date.now() / 86_400_000);
  const clientIp = req.headers.get('CF-Connecting-IP') ?? 'unknown';
  const key = `${bucket}:${await sha256Hex(`${env.RUN_TOKEN_SECRET}:${day}:${clientIp}`)}`.slice(0, 48);
  const now = Date.now();
  const row = await env.DB.prepare('SELECT window_start_ms, hits FROM rate_limits WHERE bucket_key = ?')
    .bind(key)
    .first<{ window_start_ms: number; hits: number }>();

  if (!row || now - row.window_start_ms > RATE_WINDOW_MS) {
    await env.DB.prepare(
      'INSERT INTO rate_limits (bucket_key, window_start_ms, hits) VALUES (?, ?, 1) ON CONFLICT(bucket_key) DO UPDATE SET window_start_ms = excluded.window_start_ms, hits = 1'
    ).bind(key, now).run();
    return true;
  }
  if (row.hits >= maxHits) return false;
  await env.DB.prepare('UPDATE rate_limits SET hits = hits + 1 WHERE bucket_key = ?').bind(key).run();
  return true;
}

export async function validateAndScoreRun(
  env: Env,
  body: Record<string, unknown>,
  nowMs: number
): Promise<{ ok: true; record: Record<string, unknown>; nonce: string } | { ok: false; status: number; error: string }> {
  const tokenStr = typeof body.token === 'string' ? body.token : '';
  const parts = tokenStr.split('.');
  if (parts.length !== 2) return { ok: false, status: 400, error: 'Missing or malformed run token' };

  const [payloadB64, sigB64] = parts;
  const expectedSig = await hmacSign(env.RUN_TOKEN_SECRET, payloadB64);
  if (!(await timingSafeEqualStr(sigB64, expectedSig))) {
    return { ok: false, status: 403, error: 'Invalid run token signature' };
  }

  let payload: TokenPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64))) as TokenPayload;
  } catch {
    return { ok: false, status: 400, error: 'Corrupt run token payload' };
  }
  if (payload.v !== 1 || nowMs > payload.e || nowMs < payload.t - 5000) {
    return { ok: false, status: 403, error: 'Run token expired' };
  }

  const mode = body.mode === 'sprint' ? 'sprint' : body.mode === 'rally' ? 'rally' : null;
  const seed = sanitizeSeed(body.seed);
  if (!mode || mode !== payload.m || seed !== payload.s) {
    return { ok: false, status: 400, error: 'Token mode or seed mismatch' };
  }

  const rawPlayerId = typeof body.playerId === 'string' ? body.playerId.slice(0, 64) : '';
  const hashedPid = (await sha256Hex(`${env.RUN_TOKEN_SECRET}:pid:${rawPlayerId}`)).slice(0, 20);
  if (hashedPid !== payload.p) {
    return { ok: false, status: 403, error: 'Run token player mismatch' };
  }

  const value = Number(body.value);
  const distanceM = Number(body.distanceM);
  const elapsedMs = Number(body.elapsedMs);
  const peakSpeedKmh = Number(body.peakSpeedKmh);
  if (![value, distanceM, elapsedMs, peakSpeedKmh].every((x) => Number.isFinite(x) && x >= 0)) {
    return { ok: false, status: 400, error: 'Invalid numeric fields' };
  }
  if (peakSpeedKmh > MAX_SPEED_KMH) return { ok: false, status: 422, error: 'Implausible peak speed' };

  const wallElapsedMs = nowMs - payload.t;
  if (elapsedMs > wallElapsedMs + 3500 || elapsedMs < 2000) {
    return { ok: false, status: 422, error: 'Elapsed time out of bounds' };
  }

  const elapsedSec = Math.max(1, elapsedMs / 1000);
  if (distanceM / elapsedSec > MAX_AVG_SPEED_MS) {
    return { ok: false, status: 422, error: 'Implausible average speed' };
  }

  if (mode === 'sprint') {
    if (Math.abs(distanceM - SPRINT_DISTANCE_M) > 15 || value < MIN_SPRINT_MS || Math.abs(value - elapsedMs) > 250) {
      return { ok: false, status: 422, error: 'Invalid sprint result' };
    }
  } else {
    if (value < 20 || value > MAX_RALLY_METERS || Math.abs(value - distanceM) > 25) {
      return { ok: false, status: 422, error: 'Invalid rally distance' };
    }
  }

  const used = await env.DB.prepare('SELECT nonce FROM used_nonces WHERE nonce = ?').bind(payload.n).first();
  if (used) return { ok: false, status: 409, error: 'Run token already submitted' };

  const record = {
    id: crypto.randomUUID(),
    player_id: hashedPid,
    display_name: sanitizeName(body.playerName),
    country_code: sanitizeCountry(body.countryCode),
    mode,
    value: mode === 'rally' ? Math.floor(value) : Math.round(value),
    distance_m: Math.floor(distanceM),
    elapsed_ms: Math.round(elapsedMs),
    top_speed_kmh: Math.round(peakSpeedKmh),
    seed,
    car_color: sanitizeColor(body.carColor),
    created_at: new Date(nowMs).toISOString(),
  };
  return { ok: true, record, nonce: payload.n };
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin');

    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(env, origin) });
    }
    if (!env.RUN_TOKEN_SECRET || env.RUN_TOKEN_SECRET.length < 16) {
      return jsonResp({ ok: false, error: 'Server misconfigured' }, 500, env, origin);
    }

    if (req.method === 'POST' && url.pathname === '/api/run/start') {
      if (!(await checkRateLimit(env, 'start', req, RATE_LIMIT_START))) {
        return jsonResp({ ok: false, error: 'Rate limit exceeded' }, 429, env, origin);
      }
      const body = await readBoundedJson(req, MAX_START_BYTES);
      if (!body) return jsonResp({ ok: false, error: 'Invalid JSON body' }, 400, env, origin);
      const mode = body.mode === 'sprint' ? 'sprint' : body.mode === 'rally' ? 'rally' : null;
      const seed = sanitizeSeed(body.seed);
      const rawPid = typeof body.playerId === 'string' ? body.playerId.slice(0, 64) : '';
      if (!mode || !seed || rawPid.length < 8) {
        return jsonResp({ ok: false, error: 'Missing mode, seed, or playerId' }, 400, env, origin);
      }
      const now = Date.now();
      const payload: TokenPayload = {
        v: 1,
        n: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
        m: mode,
        s: seed,
        p: (await sha256Hex(`${env.RUN_TOKEN_SECRET}:pid:${rawPid}`)).slice(0, 20),
        t: now,
        e: now + TOKEN_TTL_MS,
      };
      const payloadB64 = base64UrlEncode(enc.encode(JSON.stringify(payload)));
      const sigB64 = await hmacSign(env.RUN_TOKEN_SECRET, payloadB64);
      return jsonResp({ token: `${payloadB64}.${sigB64}`, mode, seed, expiresAt: new Date(payload.e).toISOString() }, 200, env, origin);
    }

    if (req.method === 'POST' && url.pathname === '/api/run/submit') {
      if (!(await checkRateLimit(env, 'submit', req, RATE_LIMIT_SUBMIT))) {
        return jsonResp({ ok: false, error: 'Rate limit exceeded' }, 429, env, origin);
      }
      const body = await readBoundedJson(req, MAX_SUBMIT_BYTES);
      if (!body) return jsonResp({ ok: false, error: 'Invalid JSON body' }, 400, env, origin);
      const now = Date.now();
      const check = await validateAndScoreRun(env, body, now);
      if (!check.ok) return jsonResp({ ok: false, error: check.error }, check.status, env, origin);

      const r = check.record;
      await env.DB.prepare('INSERT INTO used_nonces (nonce, used_at_ms) VALUES (?, ?)').bind(check.nonce, now).run();
      await env.DB.prepare(
        `INSERT INTO runs (id, player_id, display_name, country_code, mode, value, distance_m, elapsed_ms, top_speed_kmh, seed, car_color, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        r.id, r.player_id, r.display_name, r.country_code, r.mode,
        r.value, r.distance_m, r.elapsed_ms, r.top_speed_kmh, r.seed, r.car_color, r.created_at
      ).run();
      return jsonResp({ ok: true, id: r.id }, 201, env, origin);
    }

    if (req.method === 'GET' && url.pathname === '/api/leaderboard') {
      const mode = url.pathname === '/api/leaderboard' && url.searchParams.get('mode') === 'sprint' ? 'sprint' : 'rally';
      const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50));
      const orderSql = mode === 'rally' ? 'value DESC' : 'value ASC';
      const { results } = await env.DB.prepare(
        `SELECT id, player_id AS playerId, display_name AS name, country_code AS country, mode, value, created_at AS date, seed, car_color AS carColor, top_speed_kmh AS topSpeedKmh
         FROM runs WHERE mode = ? ORDER BY ${orderSql} LIMIT ?`
      ).bind(mode, limit).all();
      return jsonResp({ entries: results }, 200, env, origin, 15);
    }

    return jsonResp({ ok: false, error: 'Not found' }, 404, env, origin);
  },
};
