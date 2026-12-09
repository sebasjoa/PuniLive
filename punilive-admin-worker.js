/**
 * ============================================================================
 * PUNILIVE COMMAND CENTER v2 — MOBILE ADMIN & ANALYTICS PRO (Cloudflare Worker)
 * ============================================================================
 * Acceso exclusivo desde teléfonos / navegador con tu Clave Única de GitHub.
 * Incluye:
 *  - Safe-area iPhone/Android (cero recorte en Notch / Dynamic Island)
 *  - Dashboard Ejecutivo con Gráficos Chart.js (Líneas, Barras, Donas) + Filtro 7d/30d/Hoy/Todo
 *  - Rankings Completos (Más Monedas, Más Regalos, Más Likes, Mejores En Vivos, Top Juegos)
 *  - Control Total de Licencias (Crear, Días Exactos, Calendario, Bloquear, HWID, WhatsApp Copy)
 *  - Gestión de Catálogo de Juegos (Activar/Ocultar + Rentabilidad por Juego, sin subir archivos)
 *  - Control Maestro (minVersion, Kill Switch Legacy, Email Resend)
 *
 * VARIABLES SECRETAS EN CLOUDFLARE DASHBOARD:
 *   1. GITHUB_TOKEN   (Secret) = Tu clave única maestra de GitHub
 *   2. SESSION_SECRET (Secret) = Clave aleatoria larga para firmar tu cookie (7 días)
 *   3. RESEND_API_KEY (Secret, Opcional) = API Key de Resend
 * ============================================================================
 */

const DEFAULT_REPO = 'sebasjoa/Punitool';
const DEFAULT_LICENSES_PATH = 'licenses_v2.json';
const COOKIE_NAME = 'puni_admin_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60;
const TIKTOK_COIN_TO_USD = 0.005;

function getRepo(env) {
  return (env && env.GITHUB_REPO) ? env.GITHUB_REPO.trim() : DEFAULT_REPO;
}

function getLicensesPath(env) {
  return (env && env.LICENSES_PATH) ? env.LICENSES_PATH.trim() : DEFAULT_LICENSES_PATH;
}

function ghHeaders(env, accept = 'application/vnd.github.v3+json') {
  return {
    'Authorization': `token ${env.GITHUB_TOKEN}`,
    'User-Agent': 'PuniLive-Mobile-CommandCenter/2.0',
    'Accept': accept,
    'Cache-Control': 'no-cache'
  };
}

function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...extraHeaders
    }
  });
}

function fixMojibake(str) {
  if (typeof str !== 'string' || !/[ÃÂâ]/.test(str)) return str;
  try {
    const bytes = new Uint8Array(str.length);
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code > 255) return str;
      bytes[i] = code;
    }
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return decoded;
  } catch {
    return str;
  }
}

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToUtf8(b64) {
  const clean = String(b64 || '').replace(/\s/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder('utf-8').decode(bytes);
}

function b64UrlEncode(input) {
  const b64 = typeof input === 'string'
    ? utf8ToBase64(input)
    : btoa(String.fromCharCode(...new Uint8Array(input)));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlDecodeStr(b64url) {
  let b64 = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return base64ToUtf8(b64);
}

async function sha256Bytes(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(text || '')));
  return new Uint8Array(buf);
}

async function constantTimeEqual(a, b) {
  const ha = await sha256Bytes(a);
  const hb = await sha256Bytes(b);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= (ha[i] ^ hb[i]);
  return diff === 0;
}

async function importHmacKey(secret) {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

async function signCookie(payloadObj, secret) {
  const body = b64UrlEncode(JSON.stringify(payloadObj));
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${b64UrlEncode(sig)}`;
}

async function verifyCookieToken(token, secret) {
  if (!token || !token.includes('.')) return null;
  const [body, sigB64] = token.split('.');
  if (!body || !sigB64) return null;
  try {
    const key = await importHmacKey(secret);
    let b64 = sigB64.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const raw = atob(b64);
    const sigBytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) sigBytes[i] = raw.charCodeAt(i);
    const ok = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(body));
    if (!ok) return null;
    const payload = JSON.parse(b64UrlDecodeStr(body));
    if (!payload || payload.role !== 'OWNER_MASTER' || Date.now() > Number(payload.exp || 0)) return null;
    return payload;
  } catch {
    return null;
  }
}

function getCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

async function requireAdmin(request, env) {
  const token = getCookie(request, COOKIE_NAME);
  if (!token) return null;
  return await verifyCookieToken(token, env.SESSION_SECRET);
}

// ============================================================================
// GITHUB HELPERS
// ============================================================================
async function ghGetJson(env, filePath) {
  const repo = getRepo(env);
  const enc = filePath.split('/').map(encodeURIComponent).join('/');
  const resp = await fetch(`https://api.github.com/repos/${repo}/contents/${enc}?t=${Date.now()}`, {
    headers: ghHeaders(env)
  });
  if (!resp.ok) return { ok: false, status: resp.status };
  const data = await resp.json();
  return { ok: true, sha: data.sha, data: JSON.parse(base64ToUtf8(data.content)), path: filePath };
}

async function ghPutJson(env, filePath, obj, sha, message) {
  const repo = getRepo(env);
  const enc = filePath.split('/').map(encodeURIComponent).join('/');
  const payload = {
    message,
    content: utf8ToBase64(JSON.stringify(obj, null, 2) + '\n'),
    branch: 'main'
  };
  if (sha) payload.sha = sha;
  const resp = await fetch(`https://api.github.com/repos/${repo}/contents/${enc}`, {
    method: 'PUT',
    headers: { ...ghHeaders(env), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    return { ok: false, status: resp.status, error: txt };
  }
  const j = await resp.json();
  return { ok: true, sha: j?.content?.sha || sha };
}

async function saveLicensesBothPaths(env, db, primarySha, message) {
  const primary = getLicensesPath(env);
  db.updatedAt = new Date().toISOString();
  const r1 = await ghPutJson(env, primary, db, primarySha, message);
  const mirrorPath = `PuniTool 4 Tiktok/${primary}`;
  const mirrorCheck = await ghGetJson(env, mirrorPath);
  await ghPutJson(env, mirrorPath, db, mirrorCheck.ok ? mirrorCheck.sha : null, message).catch(() => {});
  return r1;
}

async function loadLicensesDb(env) {
  const primary = getLicensesPath(env);
  let res = await ghGetJson(env, primary);
  if (!res.ok) res = await ghGetJson(env, `PuniTool 4 Tiktok/${primary}`);
  return res;
}

function generateLicenseKey(prefix = 'PUNI') {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes).map(b => b.toString(16).padStart(2, '0').toUpperCase()).join('');
  const cleanPrefix = String(prefix || 'PUNI').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || 'PUNI';
  return `${cleanPrefix}-${hex.slice(0, 4)}-${hex.slice(4, 8)}-${hex.slice(8, 12)}`;
}

// ============================================================================
// TELEMETRY, RANKINGS & CHARTS AGGREGATION
// ============================================================================
async function loadAllTelemetryProfiles(env) {
  const repo = getRepo(env);
  const listResp = await fetch(`https://api.github.com/repos/${repo}/contents/license_profiles?t=${Date.now()}`, {
    headers: ghHeaders(env)
  });
  if (!listResp.ok) return [];
  const entries = await listResp.json();
  if (!Array.isArray(entries)) return [];

  const jsonFiles = entries.filter(e => e.type === 'file' && e.name.endsWith('.json') && !e.name.includes('.deleted'));
  const profiles = [];

  for (let i = 0; i < jsonFiles.length; i += 8) {
    const batch = jsonFiles.slice(i, i + 8);
    const results = await Promise.all(batch.map(async (f) => {
      try {
        const r = await fetch(f.url + `&t=${Date.now()}`, { headers: ghHeaders(env) });
        if (!r.ok) return null;
        const d = await r.json();
        return JSON.parse(base64ToUtf8(d.content));
      } catch {
        return null;
      }
    }));
    for (const p of results) if (p) profiles.push(p);
  }
  return profiles;
}

function buildAnalytics(licenses, profiles, catalogGames = []) {
  const licMap = new Map();
  for (const l of licenses) {
    if (l.key) licMap.set(String(l.key).trim().toUpperCase(), l);
  }

  const gameNameMap = new Map();
  for (const g of catalogGames) {
    if (g && g.id) gameNameMap.set(g.id, fixMojibake(g.name || g.id));
  }

  const profileMap = new Map();
  for (const p of profiles) {
    if (p.licenseKey) profileMap.set(String(p.licenseKey).trim().toUpperCase(), p);
  }

  const streamerMap = new Map();
  const gameStatsMap = new Map();
  const allLives = [];
  const seenStreamIds = new Set();

  const ensureStreamer = (handle, fallbackName) => {
    const clean = String(handle || fallbackName || 'streamer').replace(/^@/, '').trim().toLowerCase() || 'streamer';
    if (!streamerMap.has(clean)) {
      streamerMap.set(clean, {
        handle: '@' + clean,
        holder: fixMojibake(fallbackName || clean),
        keys: new Set(),
        devices: new Set(),
        totalCoins: 0,
        totalUsd: 0,
        totalGifts: 0,
        totalLikes: 0,
        totalShares: 0,
        totalComments: 0,
        totalStreams: 0,
        totalMinutes: 0,
        bestLiveCoins: 0,
        lastActive: null,
        streams: []
      });
    }
    return streamerMap.get(clean);
  };

  const ensureGameStat = (gameId) => {
    const gid = String(gameId || 'desconocido').trim() || 'desconocido';
    if (!gameStatsMap.has(gid)) {
      gameStatsMap.set(gid, {
        gameId: gid,
        name: gameNameMap.get(gid) || gid.replace(/_/g, ' '),
        livesCount: 0,
        totalCoins: 0,
        totalUsd: 0,
        totalGifts: 0,
        totalLikes: 0,
        totalMinutes: 0
      });
    }
    return gameStatsMap.get(gid);
  };

  for (const p of profiles) {
    const key = String(p.licenseKey || '').trim().toUpperCase();
    const lic = licMap.get(key);
    const holder = fixMojibake(lic?.holder || p.holder || 'Streamer');
    const baseHandle = p.lastTiktokUser || lic?.lastUser || holder;
    const streams = Array.isArray(p.streams) ? p.streams : [];

    for (const st of streams) {
      const sid = st.streamId || `${key}_${st.connectedAt}`;
      if (seenStreamIds.has(sid)) continue;
      seenStreamIds.add(sid);

      const s = st.summary || {};
      const coins = Number(s.approxCoins || 0);
      const gifts = Number(s.approxGiftsCount || 0);
      const likes = Number(s.approxLikes || 0);
      const shares = Number(s.approxShares || 0);
      const comments = Number(s.approxComments || 0);
      const stHandle = st.tiktokUsername || baseHandle;
      const gameId = st.activeGame || 'demolicion_construccion_3d';
      const gameName = gameNameMap.get(gameId) || gameId.replace(/_/g, ' ');

      const startMs = st.connectedAt ? new Date(st.connectedAt).getTime() : 0;
      const endMs = st.disconnectedAt ? new Date(st.disconnectedAt).getTime() : (st.lastUpdatedAt ? new Date(st.lastUpdatedAt).getTime() : startMs);
      const durMin = startMs ? Math.max(1, Math.min(720, Math.round((endMs - startMs) / 60000))) : 0;
      const isLiveNow = !st.disconnectedAt && st.lastUpdatedAt && (Date.now() - new Date(st.lastUpdatedAt).getTime()) < 15 * 60 * 1000;

      const liveObj = {
        streamId: sid,
        licenseKey: key,
        holder,
        tiktokUsername: '@' + String(stHandle || 'live').replace(/^@/, ''),
        activeGame: gameId,
        gameName,
        connectedAt: st.connectedAt,
        disconnectedAt: st.disconnectedAt,
        lastUpdatedAt: st.lastUpdatedAt,
        durationMin: durMin,
        isLiveNow,
        coins,
        usd: Number((coins * TIKTOK_COIN_TO_USD).toFixed(2)),
        gifts,
        likes,
        shares,
        comments
      };

      allLives.push(liveObj);

      const streamer = ensureStreamer(stHandle, holder);
      if (key) streamer.keys.add(key);
      const devHost = lic?.boundDevice?.hostname || p.boundDevice?.hostname;
      if (devHost) streamer.devices.add(devHost);

      streamer.totalCoins += coins;
      streamer.totalGifts += gifts;
      streamer.totalLikes += likes;
      streamer.totalShares += shares;
      streamer.totalComments += comments;
      streamer.totalStreams += 1;
      streamer.totalMinutes += durMin;
      if (coins > streamer.bestLiveCoins) streamer.bestLiveCoins = coins;
      const ts = st.lastUpdatedAt || st.connectedAt;
      if (ts && (!streamer.lastActive || new Date(ts) > new Date(streamer.lastActive))) {
        streamer.lastActive = ts;
      }
      streamer.streams.push(liveObj);

      const gs = ensureGameStat(gameId);
      gs.livesCount += 1;
      gs.totalCoins += coins;
      gs.totalGifts += gifts;
      gs.totalLikes += likes;
      gs.totalMinutes += durMin;
    }
  }

  const streamers = Array.from(streamerMap.values()).map(s => ({
    ...s,
    keys: Array.from(s.keys),
    devices: Array.from(s.devices),
    totalUsd: Number((s.totalCoins * TIKTOK_COIN_TO_USD).toFixed(2)),
    avgCoinsPerLive: s.totalStreams > 0 ? Math.round(s.totalCoins / s.totalStreams) : 0,
    streams: s.streams.sort((a, b) => new Date(b.connectedAt || 0) - new Date(a.connectedAt || 0))
  })).sort((a, b) => b.totalCoins - a.totalCoins || b.totalStreams - a.totalStreams);

  const gamesRanking = Array.from(gameStatsMap.values()).map(g => ({
    ...g,
    totalUsd: Number((g.totalCoins * TIKTOK_COIN_TO_USD).toFixed(2))
  })).sort((a, b) => b.totalCoins - a.totalCoins || b.livesCount - a.livesCount);

  allLives.sort((a, b) => new Date(b.connectedAt || 0) - new Date(a.connectedAt || 0));

  return {
    allLives,
    streamers,
    gamesRanking,
    profileByKey: Object.fromEntries(
      Array.from(profileMap.entries()).map(([k, p]) => [k, {
        totalStreams: p.totalStreamConnections || (p.streams?.length || 0),
        coins: p.lifetimeSummary?.approxCoins || 0,
        gifts: p.lifetimeSummary?.approxGiftsCount || 0,
        likes: p.lifetimeSummary?.approxLikes || 0,
        lastTiktokUser: p.lastTiktokUser || null
      }])
    )
  };
}

// ============================================================================
// API HANDLERS
// ============================================================================
async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (path === '/api/admin/login' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const inputKey = String(body.masterKey || '').trim();
    if (!inputKey) return jsonResp({ ok: false, error: 'Ingresa tu clave maestra de GitHub.' }, 400);

    const matchesGithub = await constantTimeEqual(inputKey, env.GITHUB_TOKEN);
    const matchesAlt = env.ADMIN_ACCESS_KEY ? await constantTimeEqual(inputKey, env.ADMIN_ACCESS_KEY) : false;

    if (!matchesGithub && !matchesAlt) {
      await new Promise(r => setTimeout(r, 450));
      return jsonResp({ ok: false, error: 'Clave maestra incorrecta. Acceso denegado.' }, 401);
    }

    const exp = Date.now() + SESSION_TTL_SEC * 1000;
    const cookieVal = await signCookie({ role: 'OWNER_MASTER', iat: Date.now(), exp }, env.SESSION_SECRET);
    const cookieHeader = `${COOKIE_NAME}=${encodeURIComponent(cookieVal)}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${SESSION_TTL_SEC}`;
    return jsonResp({ ok: true, expiresAt: new Date(exp).toISOString() }, 200, { 'Set-Cookie': cookieHeader });
  }

  if (path === '/api/admin/logout' && method === 'POST') {
    const cookieHeader = `${COOKIE_NAME}=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0`;
    return jsonResp({ ok: true }, 200, { 'Set-Cookie': cookieHeader });
  }

  if (path === '/api/admin/session' && method === 'GET') {
    const session = await requireAdmin(request, env);
    return jsonResp({ authenticated: Boolean(session), hasResend: Boolean(env.RESEND_API_KEY) });
  }

  const admin = await requireAdmin(request, env);
  if (!admin) {
    return jsonResp({ ok: false, error: 'No autorizado. Inicia sesión con tu clave maestra.' }, 401);
  }

  if (path === '/api/admin/overview' && method === 'GET') {
    const [licRes, profiles, catRes] = await Promise.all([
      loadLicensesDb(env),
      loadAllTelemetryProfiles(env),
      ghGetJson(env, 'PuniTool 4 Tiktok/games_catalog.json').then(r => r.ok ? r : ghGetJson(env, 'games_catalog.json'))
    ]);

    if (!licRes.ok) {
      return jsonResp({ ok: false, error: `No se pudo leer ${getLicensesPath(env)} (HTTP ${licRes.status})` }, 502);
    }

    const db = licRes.data || { licenses: [] };
    const licenses = Array.isArray(db.licenses) ? db.licenses : [];
    const games = Array.isArray(catRes?.data?.games)
      ? catRes.data.games.map(g => ({ ...g, name: fixMojibake(g.name || g.id), description: fixMojibake(g.description || '') }))
      : [];
    const analytics = buildAnalytics(licenses, profiles, games);
    const nowMs = Date.now();

    const enrichedLicenses = licenses.map(lic => {
      const k = String(lic.key || '').trim().toUpperCase();
      const expMs = lic.expiresAt ? new Date(lic.expiresAt).getTime() : null;
      const isLifetime = (expMs && expMs > nowMs + 730 * 86400000) || /lifetime|vitalicia/i.test(lic.plan || '');
      const daysRemaining = expMs ? Math.ceil((expMs - nowMs) / 86400000) : null;
      const isExpired = expMs !== null && expMs <= nowMs;
      const rawStatus = String(lic.status || 'active').toLowerCase();
      const effectiveStatus = (rawStatus === 'blocked' || rawStatus === 'revoked')
        ? 'blocked'
        : (isExpired || rawStatus === 'expired' ? 'expired' : 'active');

      const boundHwid = lic.boundDevice?.hwid || lic.lockedHwid || lic.hwid || null;
      const boundHost = lic.boundDevice?.hostname || lic.hostname || null;

      return {
        ...lic,
        holder: fixMojibake(lic.holder || ''),
        plan: fixMojibake(lic.plan || ''),
        notes: fixMojibake(lic.notes || ''),
        daysRemaining,
        isLifetime,
        isExpired,
        expiringSoon: effectiveStatus === 'active' && !isLifetime && daysRemaining !== null && daysRemaining <= 7,
        effectiveStatus,
        boundHwid,
        boundHost,
        telemetry: analytics.profileByKey[k] || null
      };
    });

    const gameStatsById = Object.fromEntries(analytics.gamesRanking.map(g => [g.gameId, g]));
    const enrichedGames = games.map(g => ({
      ...g,
      stats: gameStatsById[g.id] || { livesCount: 0, totalCoins: 0, totalUsd: 0, totalGifts: 0, totalLikes: 0, totalMinutes: 0 }
    }));

    return jsonResp({
      ok: true,
      serverTime: new Date().toISOString(),
      minVersion: db.minVersion || '2.7.0',
      licensesPath: getLicensesPath(env),
      licenses: enrichedLicenses,
      allLives: analytics.allLives,
      streamers: analytics.streamers,
      gamesRanking: analytics.gamesRanking,
      games: enrichedGames
    });
  }

  if (path === '/api/admin/licenses' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const dbRes = await loadLicensesDb(env);
    if (!dbRes.ok) return jsonResp({ ok: false, error: 'Error leyendo base de licencias.' }, 502);

    const db = dbRes.data;
    db.licenses = Array.isArray(db.licenses) ? db.licenses : [];
    const key = (body.key ? String(body.key).trim().toUpperCase() : generateLicenseKey(body.prefix || 'PUNI'));
    if (db.licenses.some(l => String(l.key || '').trim().toUpperCase() === key)) {
      return jsonResp({ ok: false, error: `La clave ${key} ya existe.` }, 409);
    }

    const durationDays = body.durationDays !== undefined ? parseInt(body.durationDays, 10) : 30;
    const isLifetime = !durationDays || durationDays <= 0 || durationDays >= 3000;
    const now = new Date();
    const expiresAt = isLifetime
      ? '2035-12-31T23:59:59.000Z'
      : new Date(now.getTime() + durationDays * 86400000).toISOString();

    const paymentMethod = String(body.paymentMethod || 'MANUAL').toUpperCase();
    const newLic = {
      key,
      holder: String(body.holder || 'Streamer PuniLive').trim(),
      contact: String(body.contact || '').trim(),
      plan: String(body.plan || (isLifetime ? 'Lifetime VIP' : `Pase ${durationDays} Días`)).trim(),
      paymentMethod,
      isPaypal: paymentMethod === 'PAYPAL',
      paypalTxId: body.paypalTxId ? String(body.paypalTxId).trim() : null,
      durationDays: isLifetime ? 0 : durationDays,
      createdAt: now.toISOString(),
      licenseStartDate: now.toISOString(),
      expiresAt,
      licenseEndDate: expiresAt,
      status: 'active',
      hwidLocked: true,
      lockedHwid: null,
      boundDevice: null,
      notes: String(body.notes || 'Creada desde PuniLive Mobile Command Center').trim(),
      sessionHistory: []
    };

    db.licenses.unshift(newLic);
    const saved = await saveLicensesBothPaths(env, db, dbRes.sha, `admin(mobile): create license ${key}`);
    if (!saved.ok) return jsonResp({ ok: false, error: 'Error guardando en GitHub.' }, 502);
    return jsonResp({ ok: true, license: newLic });
  }

  if (path.startsWith('/api/admin/licenses/') && method === 'PUT') {
    const key = decodeURIComponent(path.slice('/api/admin/licenses/'.length)).trim().toUpperCase();
    const updates = await request.json().catch(() => ({}));
    const dbRes = await loadLicensesDb(env);
    if (!dbRes.ok) return jsonResp({ ok: false, error: 'Error leyendo base de licencias.' }, 502);

    const db = dbRes.data;
    const idx = (db.licenses || []).findIndex(l => String(l.key || '').trim().toUpperCase() === key);
    if (idx === -1) return jsonResp({ ok: false, error: `Licencia ${key} no encontrada.` }, 404);

    const cur = db.licenses[idx];
    const now = new Date();
    let newExp = cur.expiresAt;
    let newDur = cur.durationDays;
    let newStatus = updates.status !== undefined ? String(updates.status).toLowerCase() : cur.status;

    if (updates.makeLifetime) {
      newExp = '2035-12-31T23:59:59.000Z';
      newDur = 0;
      if (newStatus === 'expired') newStatus = 'active';
    } else if (updates.exactExpiresAt) {
      const raw = String(updates.exactExpiresAt).trim();
      const target = raw.length === 10 ? new Date(`${raw}T23:59:59.000Z`) : new Date(raw);
      if (!Number.isNaN(target.getTime())) {
        newExp = target.toISOString();
        newDur = Math.max(0, Math.ceil((target.getTime() - now.getTime()) / 86400000));
        if (target.getTime() <= now.getTime() && newStatus === 'active') newStatus = 'expired';
        if (target.getTime() > now.getTime() && newStatus === 'expired') newStatus = 'active';
      }
    } else if (updates.setExactDays !== undefined && updates.setExactDays !== '' && updates.setExactDays !== null) {
      const d = parseInt(updates.setExactDays, 10);
      if (!Number.isNaN(d)) {
        if (d <= 0) {
          newExp = new Date(now.getTime() - 60000).toISOString();
          newDur = 0;
          if (newStatus === 'active') newStatus = 'expired';
        } else {
          newExp = new Date(now.getTime() + d * 86400000).toISOString();
          newDur = d;
          if (newStatus === 'expired') newStatus = 'active';
        }
      }
    } else if (updates.adjustDays) {
      const delta = parseInt(updates.adjustDays, 10);
      if (!Number.isNaN(delta) && delta !== 0) {
        const base = (cur.expiresAt && new Date(cur.expiresAt) > now) ? new Date(cur.expiresAt) : new Date(now);
        base.setUTCDate(base.getUTCDate() + delta);
        newExp = base.toISOString();
        newDur = Math.max(0, Math.ceil((base.getTime() - now.getTime()) / 86400000));
        if (base.getTime() > now.getTime() && newStatus === 'expired') newStatus = 'active';
        if (base.getTime() <= now.getTime() && newStatus === 'active') newStatus = 'expired';
      }
    }

    if (newStatus === 'revoked') newStatus = 'blocked';

    const updated = {
      ...cur,
      holder: updates.holder !== undefined ? String(updates.holder).trim() : cur.holder,
      contact: updates.contact !== undefined ? String(updates.contact).trim() : cur.contact,
      plan: updates.plan !== undefined ? String(updates.plan).trim() : cur.plan,
      notes: updates.notes !== undefined ? String(updates.notes).trim() : cur.notes,
      paymentMethod: updates.paymentMethod !== undefined ? String(updates.paymentMethod).toUpperCase() : cur.paymentMethod,
      isPaypal: updates.paymentMethod ? String(updates.paymentMethod).toUpperCase() === 'PAYPAL' : cur.isPaypal,
      paypalTxId: updates.paypalTxId !== undefined ? String(updates.paypalTxId).trim() : cur.paypalTxId,
      status: newStatus,
      durationDays: newDur,
      expiresAt: newExp,
      licenseEndDate: newExp
    };

    if (updates.resetHwid) {
      updated.boundDevice = null;
      updated.lockedHwid = null;
      updated.hwid = null;
    }

    db.licenses[idx] = updated;
    const saved = await saveLicensesBothPaths(env, db, dbRes.sha, `admin(mobile): update license ${key}`);
    if (!saved.ok) return jsonResp({ ok: false, error: 'Error guardando en GitHub.' }, 502);
    return jsonResp({ ok: true, license: updated });
  }

  if (path.startsWith('/api/admin/licenses/') && method === 'DELETE') {
    const key = decodeURIComponent(path.slice('/api/admin/licenses/'.length)).trim().toUpperCase();
    const dbRes = await loadLicensesDb(env);
    if (!dbRes.ok) return jsonResp({ ok: false, error: 'Error leyendo base de licencias.' }, 502);

    const db = dbRes.data;
    const before = (db.licenses || []).length;
    db.licenses = (db.licenses || []).filter(l => String(l.key || '').trim().toUpperCase() !== key);
    if (db.licenses.length === before) return jsonResp({ ok: false, error: `Licencia ${key} no encontrada.` }, 404);

    const saved = await saveLicensesBothPaths(env, db, dbRes.sha, `admin(mobile): delete license ${key}`);
    if (!saved.ok) return jsonResp({ ok: false, error: 'Error eliminando en GitHub.' }, 502);
    return jsonResp({ ok: true, key });
  }

  if (path === '/api/admin/system/min-version' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const minVersion = String(body.minVersion || '').trim();
    if (!/^\d+\.\d+\.\d+$/.test(minVersion)) return jsonResp({ ok: false, error: 'Formato inválido (ej. 2.7.0).' }, 400);
    const dbRes = await loadLicensesDb(env);
    if (!dbRes.ok) return jsonResp({ ok: false, error: 'Error leyendo base de licencias.' }, 502);
    dbRes.data.minVersion = minVersion;
    const saved = await saveLicensesBothPaths(env, dbRes.data, dbRes.sha, `admin(mobile): set minVersion to ${minVersion}`);
    return jsonResp({ ok: saved.ok, minVersion });
  }

  if (path === '/api/admin/system/kill-legacy' && method === 'POST') {
    const legacy = await ghGetJson(env, 'licenses.json');
    if (!legacy.ok) return jsonResp({ ok: false, error: 'No se encontró licenses.json legacy.' }, 404);
    const db = legacy.data;
    for (const l of (db.licenses || [])) {
      l.status = 'blocked';
      l.expiresAt = '2020-01-01T00:00:00.000Z';
      l.licenseEndDate = '2020-01-01T00:00:00.000Z';
      l.notes = 'KILL SWITCH: Versión obsoleta. Descarga PuniLive v2.7.0 en https://punilive.net';
    }
    db.killSwitchActive = true;
    db.updatedAt = new Date().toISOString();
    const r1 = await ghPutJson(env, 'licenses.json', db, legacy.sha, 'admin(mobile): enforce legacy Kill Switch');
    const sub = await ghGetJson(env, 'PuniTool 4 Tiktok/licenses.json');
    if (sub.ok) await ghPutJson(env, 'PuniTool 4 Tiktok/licenses.json', db, sub.sha, 'admin(mobile): enforce legacy Kill Switch').catch(() => {});
    return jsonResp({ ok: r1.ok, count: (db.licenses || []).length });
  }

  if (path.startsWith('/api/admin/games/') && method === 'PUT') {
    const gameId = decodeURIComponent(path.slice('/api/admin/games/'.length)).trim();
    const updates = await request.json().catch(() => ({}));
    let catRes = await ghGetJson(env, 'PuniTool 4 Tiktok/games_catalog.json');
    if (!catRes.ok) catRes = await ghGetJson(env, 'games_catalog.json');
    if (!catRes.ok) return jsonResp({ ok: false, error: 'No se pudo leer games_catalog.json' }, 502);

    const cat = catRes.data;
    const game = (cat.games || []).find(g => g.id === gameId);
    if (!game) return jsonResp({ ok: false, error: 'Juego no encontrado' }, 404);

    if (updates.enabled !== undefined) {
      game.enabled = Boolean(updates.enabled);
      game.active = Boolean(updates.enabled);
      game.status = game.enabled ? 'active' : 'inactive';
    }
    if (updates.name !== undefined) game.name = String(updates.name).trim();
    if (updates.description !== undefined) game.description = String(updates.description).trim();
    cat.catalog_updated = new Date().toISOString();

    const r1 = await ghPutJson(env, catRes.path, cat, catRes.sha, `admin(mobile): update game ${gameId}`);
    const otherPath = catRes.path === 'games_catalog.json' ? 'PuniTool 4 Tiktok/games_catalog.json' : 'games_catalog.json';
    const other = await ghGetJson(env, otherPath);
    if (other.ok) await ghPutJson(env, otherPath, cat, other.sha, `admin(mobile): update game ${gameId}`).catch(() => {});
    return jsonResp({ ok: r1.ok, game });
  }

  if (path === '/api/admin/email' && method === 'POST') {
    if (!env.RESEND_API_KEY) {
      return jsonResp({ ok: false, error: 'Agrega RESEND_API_KEY en Cloudflare Secrets para enviar correos.' }, 400);
    }
    const body = await request.json().catch(() => ({}));
    const to = String(body.to || '').trim();
    const subject = String(body.subject || 'Tu Licencia Oficial de PuniLive').trim();
    const html = String(body.html || '').trim();
    if (!to || !html) return jsonResp({ ok: false, error: 'Falta destinatario o contenido.' }, 400);

    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: 'PuniLive Soporte <soporte@punilive.net>', to: [to], subject, html })
    });
    if (!r.ok) return jsonResp({ ok: false, error: `Error Resend (${r.status})` }, 502);
    return jsonResp({ ok: true });
  }

  return jsonResp({ ok: false, error: 'Ruta API no encontrada.' }, 404);
}

// ============================================================================
// MOBILE-FIRST EXECUTIVE PWA WEBAPP (SAFE-AREA FIXED + CHART.JS + RANKINGS)
// ============================================================================
const WEBAPP_HTML = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover" />
  <meta name="theme-color" content="#070914" />
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="PuniLive Admin" />
  <title>PuniLive Command Center</title>
  <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js"></script>
  <style>
    :root {
      --bg: #070914;
      --card: #101526;
      --card2: #161d34;
      --border: #232d4b;
      --purple: #9333ea;
      --purple-light: #c084fc;
      --cyan: #22d3ee;
      --green: #10b981;
      --amber: #f59e0b;
      --rose: #f43f5e;
      --pink: #ec4899;
      --text: #f1f5f9;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0; padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Inter, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      overflow-x: hidden;
    }
    body { padding-bottom: calc(88px + env(safe-area-inset-bottom, 0px)); }
    .hidden { display: none !important; }
    button, input, select, textarea { font-family: inherit; }

    /* LOGIN SCREEN */
    #login-screen {
      min-height: 100vh;
      display: flex; align-items: center; justify-content: center;
      padding: calc(20px + env(safe-area-inset-top, 0px)) 20px 24px;
      background: radial-gradient(circle at 50% 0%, rgba(147, 51, 234, 0.28), transparent 55%), var(--bg);
    }
    .login-card {
      width: 100%; max-width: 400px;
      background: var(--card); border: 1px solid var(--border);
      border-radius: 24px; padding: 28px 22px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.7);
    }
    .logo-badge {
      width: 60px; height: 60px; border-radius: 18px;
      background: linear-gradient(135deg, #9333ea, #ec4899);
      display: flex; align-items: center; justify-content: center;
      font-size: 28px; margin: 0 auto 14px;
      box-shadow: 0 10px 28px rgba(147, 51, 234, 0.45);
    }
    h1, h2, h3, h4 { margin: 0; }
    .input {
      width: 100%; background: #0a0e1b; border: 1px solid var(--border);
      color: #fff; border-radius: 12px; padding: 11px 14px; font-size: 14px; outline: none;
    }
    .input:focus { border-color: var(--purple-light); }
    .btn {
      border: none; border-radius: 12px; padding: 10px 15px; font-weight: 700; font-size: 13px;
      cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px;
      transition: opacity 0.15s, transform 0.1s;
    }
    .btn:active { transform: scale(0.97); }
    .btn-primary { background: linear-gradient(135deg, #9333ea, #7c3aed); color: #fff; }
    .btn-dark { background: var(--card2); color: var(--text); border: 1px solid var(--border); }
    .btn-green { background: rgba(16, 185, 129, 0.18); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); }
    .btn-rose { background: rgba(244, 63, 94, 0.16); color: #fb7185; border: 1px solid rgba(244, 63, 94, 0.35); }
    .btn-amber { background: rgba(245, 158, 11, 0.16); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.35); }
    .btn-cyan { background: rgba(34, 211, 238, 0.14); color: #67e8f9; border: 1px solid rgba(34, 211, 238, 0.35); }
    .btn-sm { padding: 7px 10px; font-size: 12px; border-radius: 9px; }
    .w-full { width: 100%; }

    /* TOP BAR WITH FULL iPHONE SAFE-AREA NOTCH PADDING */
    .topbar {
      position: sticky; top: 0; z-index: 30;
      background: rgba(7, 9, 20, 0.94);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      border-bottom: 1px solid var(--border);
      padding: calc(env(safe-area-inset-top, 0px) + 14px) 16px 12px;
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
    }
    .brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
    .brand-icon {
      width: 36px; height: 36px; border-radius: 11px; flex-shrink: 0;
      background: linear-gradient(135deg, #9333ea, #ec4899);
      display: flex; align-items: center; justify-content: center; font-size: 18px;
      box-shadow: 0 4px 14px rgba(147, 51, 234, 0.4);
    }
    .container { max-width: 980px; margin: 0 auto; padding: 14px; }

    /* HERO BANNER */
    .hero-card {
      background: linear-gradient(135deg, rgba(147, 51, 234, 0.22), rgba(34, 211, 238, 0.1) 55%, rgba(16, 21, 38, 0.95));
      border: 1px solid rgba(192, 132, 252, 0.35);
      border-radius: 20px; padding: 16px; margin-bottom: 12px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.4);
    }

    /* KPI GRID */
    .kpi-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-bottom: 12px; }
    @media (min-width: 640px) { .kpi-grid { grid-template-columns: repeat(4, 1fr); } }
    .kpi {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 16px; padding: 12px 13px;
    }
    .kpi-label { font-size: 10px; color: var(--muted); font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px; }
    .kpi-val { font-size: 21px; font-weight: 900; margin-top: 4px; font-variant-numeric: tabular-nums; line-height: 1.1; }
    .kpi-sub { font-size: 11px; color: var(--muted); margin-top: 3px; }

    /* CARDS & CHARTS */
    .card {
      background: var(--card); border: 1px solid var(--border);
      border-radius: 18px; padding: 14px; margin-bottom: 12px;
    }
    .chart-box { position: relative; width: 100%; height: 220px; margin-top: 10px; }
    .chart-box-tall { position: relative; width: 100%; height: 250px; margin-top: 10px; }
    .chart-grid { display: grid; grid-template-columns: 1fr; gap: 12px; }
    @media (min-width: 760px) { .chart-grid { grid-template-columns: 1fr 1fr; } }

    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .pill {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700;
    }
    .pill-active { background: rgba(16, 185, 129, 0.16); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); }
    .pill-blocked { background: rgba(244, 63, 94, 0.16); color: #fb7185; border: 1px solid rgba(244, 63, 94, 0.35); }
    .pill-expired { background: rgba(245, 158, 11, 0.16); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.35); }
    .pill-info { background: rgba(34, 211, 238, 0.14); color: #67e8f9; border: 1px solid rgba(34, 211, 238, 0.3); }
    .pill-purple { background: rgba(147, 51, 234, 0.2); color: #d8b4fe; border: 1px solid rgba(147, 51, 234, 0.38); }
    .pill-amber { background: rgba(245, 158, 11, 0.18); color: #fcd34d; border: 1px solid rgba(245, 158, 11, 0.38); }

    /* PROGRESS BAR */
    .bar-bg { width: 100%; height: 6px; border-radius: 999px; background: #0a0e1b; overflow: hidden; margin-top: 8px; }
    .bar-fill { height: 100%; border-radius: 999px; background: linear-gradient(90deg, #9333ea, #22d3ee); }

    /* PODIUM */
    .podium { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-top: 10px; }
    .podium-item {
      background: #0a0e1b; border: 1px solid var(--border); border-radius: 14px;
      padding: 10px 8px; text-align: center; cursor: pointer;
    }
    .podium-1 { border-color: rgba(245, 158, 11, 0.6); background: linear-gradient(180deg, rgba(245, 158, 11, 0.14), #0a0e1b); }
    .podium-2 { border-color: rgba(148, 163, 184, 0.45); }
    .podium-3 { border-color: rgba(217, 119, 6, 0.45); }

    .filters { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
    .filters .input { flex: 1; min-width: 160px; padding: 10px 12px; }
    .chip-row { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px; margin-bottom: 12px; scrollbar-width: none; }
    .chip-row::-webkit-scrollbar { display: none; }
    .chip {
      white-space: nowrap; padding: 7px 12px; border-radius: 999px; font-size: 12px; font-weight: 700;
      background: var(--card); color: var(--muted); border: 1px solid var(--border); cursor: pointer;
    }
    .chip.active { background: var(--purple); color: #fff; border-color: var(--purple-light); }

    /* BOTTOM NAV */
    .bottom-nav {
      position: fixed; bottom: 0; left: 0; right: 0; z-index: 40;
      background: rgba(10, 14, 27, 0.96);
      backdrop-filter: blur(18px);
      -webkit-backdrop-filter: blur(18px);
      border-top: 1px solid var(--border);
      display: grid; grid-template-columns: repeat(5, 1fr);
      padding: 7px 4px calc(8px + env(safe-area-inset-bottom, 0px));
    }
    .nav-btn {
      background: none; border: none; color: var(--muted);
      display: flex; flex-direction: column; align-items: center; gap: 3px;
      padding: 4px 2px; font-size: 10px; font-weight: 700; cursor: pointer;
    }
    .nav-btn .ico { font-size: 19px; line-height: 1; }
    .nav-btn.active { color: var(--purple-light); }

    /* MODAL */
    .modal-bg {
      position: fixed; inset: 0; z-index: 60;
      background: rgba(2, 6, 23, 0.85); backdrop-filter: blur(8px);
      display: flex; align-items: flex-end; justify-content: center;
    }
    @media (min-width: 640px) { .modal-bg { align-items: center; padding: 16px; } }
    .modal {
      width: 100%; max-width: 540px; max-height: 90vh; overflow-y: auto;
      background: var(--card); border: 1px solid var(--border);
      border-radius: 22px 22px 0 0; padding: 20px 18px calc(24px + env(safe-area-inset-bottom, 0px));
    }
    @media (min-width: 640px) { .modal { border-radius: 22px; } }
    .field { margin-bottom: 12px; }
    .field label { display: block; font-size: 11px; font-weight: 700; color: var(--muted); margin-bottom: 5px; text-transform: uppercase; }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }

    #toast {
      position: fixed; top: calc(env(safe-area-inset-top, 0px) + 18px); left: 50%; transform: translateX(-50%); z-index: 99;
      padding: 10px 16px; border-radius: 12px; font-size: 13px; font-weight: 700;
      background: #1e293b; color: #fff; border: 1px solid var(--purple-light);
      box-shadow: 0 12px 35px rgba(0,0,0,0.65); max-width: 92vw; text-align: center;
    }
    .text-muted { color: var(--muted); font-size: 12px; }
    .sec-title { font-size: 14px; font-weight: 900; display: flex; align-items: center; gap: 6px; }
  </style>
</head>
<body>
  <div id="toast" class="hidden"></div>

  <!-- LOGIN SCREEN -->
  <div id="login-screen">
    <div class="login-card">
      <div class="logo-badge">⚡</div>
      <h1 style="text-align:center;font-size:21px;font-weight:900;">PuniLive Command Center</h1>
      <p style="text-align:center;font-size:12px;color:var(--muted);margin:6px 0 20px;">
        Estadísticas · Rankings · Gráficos · Control Total de Licencias
      </p>
      <form id="login-form">
        <div class="field">
          <label>Clave Única Maestra de GitHub</label>
          <input id="master-key-input" type="password" class="input mono" placeholder="ghp_... / github_pat_..." autocomplete="current-password" required />
        </div>
        <div id="login-error" class="hidden" style="color:#fb7185;font-size:12px;margin-bottom:12px;font-weight:600;"></div>
        <button id="login-btn" type="submit" class="btn btn-primary w-full" style="padding:13px;">
          🔓 Entrar al Panel Maestro
        </button>
      </form>
    </div>
  </div>

  <!-- MAIN APP -->
  <div id="app-shell" class="hidden">
    <div class="topbar">
      <div class="brand">
        <div class="brand-icon">⚡</div>
        <div style="min-width:0;">
          <div style="font-weight:900;font-size:15px;line-height:1.15;">PuniLive Admin</div>
          <div id="topbar-sub" style="font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Conectado en vivo</div>
        </div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0;">
        <button class="btn btn-dark btn-sm" onclick="refreshAll()" title="Sincronizar">🔄</button>
        <button class="btn btn-primary btn-sm" onclick="openCreateModal()">+ Licencia</button>
      </div>
    </div>

    <div class="container">
      <!-- ==================== TAB 1: DASHBOARD & GRÁFICOS ==================== -->
      <section id="tab-dashboard">
        <div class="chip-row" id="period-chips">
          <button class="chip active" onclick="setPeriod('all', this)">♾️ Histórico Total</button>
          <button class="chip" onclick="setPeriod('30d', this)">📅 Últimos 30 días</button>
          <button class="chip" onclick="setPeriod('7d', this)">🔥 Últimos 7 días</button>
          <button class="chip" onclick="setPeriod('today', this)">⚡ Hoy</button>
        </div>

        <div class="hero-card">
          <div class="row" style="margin-bottom:8px;">
            <span style="font-size:11px;font-weight:800;text-transform:uppercase;color:var(--purple-light);letter-spacing:0.6px;">Rendimiento del Ecosistema</span>
            <span id="hero-live-pill" class="pill pill-active">0 en vivo</span>
          </div>
          <div class="row" style="align-items:flex-end;">
            <div>
              <div style="font-size:30px;font-weight:950;line-height:1;color:#fcd34d;" id="d-coins">🪙 0</div>
              <div style="font-size:12px;color:#cbd5e1;margin-top:4px;">Valor aprox. <strong id="d-usd" style="color:#34d399;">$0.00 USD</strong> · Promedio <strong id="d-avg-live" style="color:#67e8f9;">0</strong>/live</div>
            </div>
            <div style="text-align:right;">
              <div style="font-size:18px;font-weight:900;color:#fff;" id="d-lives-count">0 Lives</div>
              <div class="text-muted" id="d-hours">0h transmitidas</div>
            </div>
          </div>
        </div>

        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-label">🎁 Regalos</div><div id="d-gifts" class="kpi-val" style="color:var(--pink)">0</div><div class="kpi-sub">recibidos</div></div>
          <div class="kpi"><div class="kpi-label">❤️ Likes</div><div id="d-likes" class="kpi-val" style="color:var(--rose)">0</div><div class="kpi-sub">acumulados</div></div>
          <div class="kpi"><div class="kpi-label">✅ Licencias</div><div id="d-lic-active" class="kpi-val" style="color:var(--green)">0</div><div id="d-lic-sub" class="kpi-sub">de 0 totales</div></div>
          <div class="kpi"><div class="kpi-label">👥 Streamers</div><div id="d-streamers-cnt" class="kpi-val" style="color:var(--cyan)">0</div><div id="d-expiring-sub" class="kpi-sub">activos</div></div>
        </div>

        <!-- PODIUM TOP 3 STREAMERS -->
        <div class="card">
          <div class="row">
            <span class="sec-title">🏆 Podium Top Streamers (Monedas)</span>
            <button class="btn btn-dark btn-sm" onclick="goTab('rankings')">Ver todos →</button>
          </div>
          <div id="podium-box" class="podium"></div>
        </div>

        <!-- GRÁFICO 1: LÍNEA DE MONEDAS & LIVES POR DÍA -->
        <div class="card">
          <div class="row">
            <span class="sec-title">📈 Tendencia Diaria: Monedas & Regalos</span>
            <span class="pill pill-purple">Líneas</span>
          </div>
          <div class="chart-box"><canvas id="chart-daily-line"></canvas></div>
        </div>

        <div class="chart-grid">
          <!-- GRÁFICO 2: BARRAS TOP STREAMERS -->
          <div class="card">
            <div class="row">
              <span class="sec-title">📊 Top 8 Streamers (Monedas)</span>
              <span class="pill pill-amber">Barras</span>
            </div>
            <div class="chart-box-tall"><canvas id="chart-top-streamers"></canvas></div>
          </div>

          <!-- GRÁFICO 3: BARRAS TOP JUEGOS -->
          <div class="card">
            <div class="row">
              <span class="sec-title">🎮 Juegos Más Rentables</span>
              <span class="pill pill-info">Monedas</span>
            </div>
            <div class="chart-box-tall"><canvas id="chart-top-games"></canvas></div>
          </div>
        </div>

        <div class="chart-grid">
          <!-- GRÁFICO 4: DONA LICENCIAS -->
          <div class="card">
            <div class="row">
              <span class="sec-title">🍩 Estado de Licencias</span>
              <span class="pill pill-active">Salud</span>
            </div>
            <div class="chart-box"><canvas id="chart-licenses-donut"></canvas></div>
          </div>

          <!-- GRÁFICO 5: BARRAS INTERACCIONES -->
          <div class="card">
            <div class="row">
              <span class="sec-title">🔥 Mejores En Vivos (Top 6)</span>
              <span class="pill pill-purple">Récord</span>
            </div>
            <div class="chart-box"><canvas id="chart-best-lives"></canvas></div>
          </div>
        </div>
      </section>

      <!-- ==================== TAB 2: RANKINGS COMPLETOS ==================== -->
      <section id="tab-rankings" class="hidden">
        <div class="chip-row" id="rank-chips">
          <button class="chip active" onclick="setRankMode('coins', this)">🪙 Más Monedas</button>
          <button class="chip" onclick="setRankMode('gifts', this)">🎁 Más Regalos</button>
          <button class="chip" onclick="setRankMode('likes', this)">❤️ Más Likes</button>
          <button class="chip" onclick="setRankMode('best_lives', this)">🔥 Mejores En Vivos</button>
          <button class="chip" onclick="setRankMode('recent_lives', this)">📡 Lives Recientes</button>
          <button class="chip" onclick="setRankMode('games', this)">🎮 Top Juegos</button>
        </div>
        <div class="filters">
          <input id="rank-search" class="input" placeholder="Buscar @streamer, titular o juego..." oninput="renderRankings()" />
        </div>
        <div id="rankings-list"></div>
      </section>

      <!-- ==================== TAB 3: LICENCIAS ==================== -->
      <section id="tab-licenses" class="hidden">
        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-label">Total</div><div id="kpi-lic-total" class="kpi-val">0</div></div>
          <div class="kpi"><div class="kpi-label">Activas</div><div id="kpi-lic-active" class="kpi-val" style="color:var(--green)">0</div></div>
          <div class="kpi"><div class="kpi-label">Con PC</div><div id="kpi-lic-hwid" class="kpi-val" style="color:var(--cyan)">0</div></div>
          <div class="kpi"><div class="kpi-label">Bloq / Venc</div><div id="kpi-lic-issues" class="kpi-val" style="color:var(--rose)">0</div></div>
        </div>

        <div class="filters">
          <input id="lic-search" class="input" placeholder="Buscar clave, titular, HWID, notas..." oninput="renderLicenses()" />
        </div>
        <div class="chip-row" id="lic-filter-chips">
          <button class="chip active" onclick="setLicFilter('all', this)">Todas</button>
          <button class="chip" onclick="setLicFilter('active', this)">✅ Activas</button>
          <button class="chip" onclick="setLicFilter('soon', this)">⚠️ Por vencer</button>
          <button class="chip" onclick="setLicFilter('blocked', this)">🚫 Bloqueadas</button>
          <button class="chip" onclick="setLicFilter('expired', this)">⌛ Vencidas</button>
          <button class="chip" onclick="setLicFilter('paypal', this)">🅿️ PayPal</button>
        </div>
        <div id="licenses-list"></div>
      </section>

      <!-- ==================== TAB 4: JUEGOS (SIN SUBIR ARCHIVOS) ==================== -->
      <section id="tab-games" class="hidden">
        <div class="row" style="margin-bottom:12px;">
          <div>
            <h2 style="font-size:16px;font-weight:900;">🎮 Catálogo & Rendimiento</h2>
            <div class="text-muted">Activa u oculta juegos al instante · La subida de archivos sigue en Manager PC</div>
          </div>
        </div>
        <div id="games-list"></div>
      </section>

      <!-- ==================== TAB 5: CONTROL MAESTRO ==================== -->
      <section id="tab-system" class="hidden">
        <div class="card">
          <h3 style="font-size:15px;font-weight:900;margin-bottom:6px;">🛡️ Versión Mínima Obligatoria</h3>
          <p class="text-muted" style="margin:0 0 12px;">Bloquea versiones inferiores y obliga a descargar la última de punilive.net.</p>
          <div style="display:flex;gap:8px;">
            <input id="sys-min-version" class="input mono" placeholder="2.7.0" />
            <button class="btn btn-primary" onclick="saveMinVersion()">Guardar</button>
          </div>
        </div>

        <div class="card">
          <h3 style="font-size:15px;font-weight:900;margin-bottom:6px;color:#fb7185;">⚡ Kill Switch Versiones Viejas</h3>
          <p class="text-muted" style="margin:0 0 12px;">Marca todas las licencias del archivo viejo <code>licenses.json</code> como bloqueadas (no afecta <code>licenses_v2.json</code>).</p>
          <button class="btn btn-rose w-full" onclick="triggerLegacyKillSwitch()">⚡ Ejecutar Kill Switch en licenses.json viejo</button>
        </div>

        <div class="card">
          <h3 style="font-size:15px;font-weight:900;margin-bottom:6px;">✉️ Enviar Licencia por Correo</h3>
          <p class="text-muted" style="margin:0 0 12px;">Envío desde <code>soporte@punilive.net</code> (requiere secret <code>RESEND_API_KEY</code>).</p>
          <div class="field"><label>Correo destinatario</label><input id="mail-to" type="email" class="input" placeholder="cliente@email.com" /></div>
          <div class="field"><label>Clave a enviar</label><input id="mail-key" class="input mono" placeholder="PUNI-XXXX-XXXX-XXXX" /></div>
          <div class="field"><label>Nombre del cliente</label><input id="mail-name" class="input" placeholder="Streamer" /></div>
          <button class="btn btn-primary w-full" onclick="sendLicenseEmail()">Enviar Correo Oficial</button>
        </div>

        <div class="card">
          <button class="btn btn-dark w-full" onclick="doLogout()">🚪 Cerrar Sesión en este Teléfono</button>
        </div>
      </section>
    </div>

    <nav class="bottom-nav">
      <button class="nav-btn active" data-tab="dashboard" onclick="goTab('dashboard')"><span class="ico">📊</span><span>Resumen</span></button>
      <button class="nav-btn" data-tab="rankings" onclick="goTab('rankings')"><span class="ico">🏆</span><span>Rankings</span></button>
      <button class="nav-btn" data-tab="licenses" onclick="goTab('licenses')"><span class="ico">🔑</span><span>Licencias</span></button>
      <button class="nav-btn" data-tab="games" onclick="goTab('games')"><span class="ico">🎮</span><span>Juegos</span></button>
      <button class="nav-btn" data-tab="system" onclick="goTab('system')"><span class="ico">⚙️</span><span>Control</span></button>
    </nav>
  </div>

  <!-- MODAL CREAR LICENCIA -->
  <div id="modal-create" class="modal-bg hidden" onclick="if(event.target===this)closeModal('modal-create')">
    <div class="modal">
      <div class="row" style="margin-bottom:14px;">
        <h3 style="font-size:16px;font-weight:900;">✨ Nueva Licencia</h3>
        <button class="btn btn-dark btn-sm" onclick="closeModal('modal-create')">✕</button>
      </div>
      <div class="grid2">
        <div class="field"><label>Titular</label><input id="c-holder" class="input" placeholder="Nombre del streamer" /></div>
        <div class="field"><label>Contacto</label><input id="c-contact" class="input" placeholder="WhatsApp / Email" /></div>
      </div>
      <div class="grid2">
        <div class="field"><label>Días (0 = Vitalicia)</label><input id="c-days" type="number" min="0" value="30" class="input mono" /></div>
        <div class="field">
          <label>Pago</label>
          <select id="c-payment" class="input">
            <option value="MANUAL">Manual / Transferencia</option>
            <option value="PAYPAL">PayPal</option>
            <option value="FREE">Cortesía / Promo</option>
          </select>
        </div>
      </div>
      <div class="chip-row" style="margin-bottom:10px;">
        <button type="button" class="chip" onclick="document.getElementById('c-days').value=1">1 día</button>
        <button type="button" class="chip" onclick="document.getElementById('c-days').value=7">7 días</button>
        <button type="button" class="chip" onclick="document.getElementById('c-days').value=15">15 días</button>
        <button type="button" class="chip" onclick="document.getElementById('c-days').value=30">30 días</button>
        <button type="button" class="chip" onclick="document.getElementById('c-days').value=365">1 año</button>
        <button type="button" class="chip" onclick="document.getElementById('c-days').value=0">Vitalicia</button>
      </div>
      <div class="field"><label>Plan</label><input id="c-plan" class="input" value="Creator Pro" /></div>
      <div class="field"><label>Clave personalizada (opcional)</label><input id="c-key" class="input mono" placeholder="Dejar vacío para autogenerar" /></div>
      <div class="field"><label>Notas</label><input id="c-notes" class="input" placeholder="Observaciones..." /></div>
      <button class="btn btn-primary w-full" style="padding:13px;" onclick="submitCreateLicense()">🚀 Crear y Guardar en GitHub</button>
    </div>
  </div>

  <!-- MODAL EDITAR LICENCIA -->
  <div id="modal-edit" class="modal-bg hidden" onclick="if(event.target===this)closeModal('modal-edit')">
    <div class="modal">
      <div class="row" style="margin-bottom:14px;">
        <div>
          <h3 style="font-size:16px;font-weight:900;">✏️ Editar Licencia</h3>
          <div id="e-key-label" class="mono" style="font-size:12px;color:var(--purple-light);font-weight:700;"></div>
        </div>
        <button class="btn btn-dark btn-sm" onclick="closeModal('modal-edit')">✕</button>
      </div>
      <input type="hidden" id="e-key" />
      <div class="grid2">
        <div class="field"><label>Titular</label><input id="e-holder" class="input" /></div>
        <div class="field"><label>Contacto</label><input id="e-contact" class="input" /></div>
      </div>
      <div class="grid2">
        <div class="field"><label>Plan</label><input id="e-plan" class="input" /></div>
        <div class="field">
          <label>Estado</label>
          <select id="e-status" class="input">
            <option value="active">✅ Activa</option>
            <option value="blocked">🚫 Bloqueada</option>
            <option value="expired">⌛ Vencida</option>
          </select>
        </div>
      </div>

      <div class="card" style="background:#0a0e1b;margin-bottom:12px;">
        <div class="row" style="margin-bottom:8px;">
          <span style="font-size:12px;font-weight:800;">📅 Vigencia y Días</span>
          <span id="e-summary" class="pill pill-info"></span>
        </div>
        <div class="grid2">
          <div class="field" style="margin-bottom:6px;"><label>Días exactos desde hoy</label><input id="e-days" type="number" min="0" class="input mono" oninput="onEditDays(this.value)" /></div>
          <div class="field" style="margin-bottom:6px;"><label>Fecha exacta</label><input id="e-date" type="date" class="input mono" onchange="onEditDate(this.value)" /></div>
        </div>
        <div class="chip-row" style="margin-bottom:0;margin-top:8px;">
          <button type="button" class="chip" onclick="bumpEditDays(7)">+7d</button>
          <button type="button" class="chip" onclick="bumpEditDays(15)">+15d</button>
          <button type="button" class="chip" onclick="bumpEditDays(30)">+30d</button>
          <button type="button" class="chip" onclick="bumpEditDays(-7)">-7d</button>
          <button type="button" class="chip" style="color:#fb7185" onclick="setEditPreset('expire')">Vencer Hoy</button>
          <button type="button" class="chip" style="color:#d8b4fe" onclick="setEditPreset('lifetime')">Vitalicia</button>
        </div>
        <input type="hidden" id="e-lifetime" value="0" />
      </div>

      <div class="field"><label>Notas</label><textarea id="e-notes" rows="2" class="input"></textarea></div>
      <div style="display:flex;gap:8px;">
        <button class="btn btn-primary" style="flex:1;padding:13px;" onclick="submitEditLicense()">💾 Guardar Cambios</button>
        <button class="btn btn-rose" onclick="deleteCurrentLicense()">🗑️</button>
      </div>
    </div>
  </div>

  <!-- MODAL DETALLE DE STREAMER -->
  <div id="modal-streamer" class="modal-bg hidden" onclick="if(event.target===this)closeModal('modal-streamer')">
    <div class="modal">
      <div class="row" style="margin-bottom:12px;">
        <div>
          <h3 id="st-handle" style="font-size:17px;font-weight:900;color:var(--cyan);"></h3>
          <div id="st-holder" class="text-muted"></div>
        </div>
        <button class="btn btn-dark btn-sm" onclick="closeModal('modal-streamer')">✕</button>
      </div>
      <div id="st-body"></div>
    </div>
  </div>

  <script>
    const state = {
      licenses: [],
      allLives: [],
      streamers: [],
      gamesRanking: [],
      games: [],
      minVersion: '2.7.0',
      period: 'all',
      rankMode: 'coins',
      licFilter: 'all',
      charts: {}
    };

    function toast(msg, isErr = false) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.style.borderColor = isErr ? '#f43f5e' : '#c084fc';
      el.classList.remove('hidden');
      clearTimeout(window.__tTimer);
      window.__tTimer = setTimeout(() => el.classList.add('hidden'), 3200);
    }

    function esc(str) {
      return String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function fmtNum(n) { return Number(n || 0).toLocaleString('es-ES'); }
    function fmtCompact(n) {
      n = Number(n || 0);
      if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
      if (n >= 1000) return (n / 1000).toFixed(1) + 'K';
      return String(n);
    }
    function toDateInput(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
    }

    async function api(url, opts = {}) {
      const res = await fetch(url, {
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
        ...opts
      });
      const data = await res.json().catch(() => ({ ok: false, error: 'Respuesta inválida' }));
      if (res.status === 401 && url !== '/api/admin/login') {
        showLogin();
        throw new Error('Sesión expirada');
      }
      return data;
    }

    function showLogin() {
      document.getElementById('app-shell').classList.add('hidden');
      document.getElementById('login-screen').classList.remove('hidden');
    }

    function showApp() {
      document.getElementById('login-screen').classList.add('hidden');
      document.getElementById('app-shell').classList.remove('hidden');
    }

    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = document.getElementById('login-btn');
      const errEl = document.getElementById('login-error');
      const key = document.getElementById('master-key-input').value.trim();
      errEl.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = 'Verificando clave...';
      try {
        const res = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ masterKey: key }) });
        if (res.ok) {
          document.getElementById('master-key-input').value = '';
          showApp();
          await refreshAll();
          toast('🔓 Acceso maestro concedido');
        } else {
          errEl.textContent = res.error || 'Clave incorrecta';
          errEl.classList.remove('hidden');
        }
      } catch (err) {
        errEl.textContent = err.message;
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = '🔓 Entrar al Panel Maestro';
      }
    });

    async function doLogout() {
      await api('/api/admin/logout', { method: 'POST' });
      showLogin();
      toast('Sesión cerrada');
    }

    function goTab(name) {
      for (const id of ['dashboard', 'rankings', 'licenses', 'games', 'system']) {
        document.getElementById('tab-' + id).classList.toggle('hidden', id !== name);
      }
      document.querySelectorAll('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
      window.scrollTo(0, 0);
      if (name === 'dashboard') renderDashboard();
      if (name === 'rankings') renderRankings();
    }

    function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
    function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

    async function refreshAll() {
      document.getElementById('topbar-sub').textContent = 'Sincronizando en vivo...';
      try {
        const data = await api('/api/admin/overview');
        if (!data.ok) { toast(data.error || 'Error cargando datos', true); return; }
        state.licenses = data.licenses || [];
        state.allLives = data.allLives || [];
        state.streamers = data.streamers || [];
        state.gamesRanking = data.gamesRanking || [];
        state.games = data.games || [];
        state.minVersion = data.minVersion || '2.7.0';

        document.getElementById('sys-min-version').value = state.minVersion;
        document.getElementById('topbar-sub').textContent = \`\${data.licensesPath} · min v\${state.minVersion}\`;

        renderDashboard();
        renderRankings();
        renderLicenses();
        renderGames();
      } catch (e) {
        toast('Error: ' + e.message, true);
      }
    }

    // ==================== PERIOD FILTERING & ANALYTICS ENGINE ====================
    function setPeriod(p, btn) {
      state.period = p;
      document.querySelectorAll('#period-chips .chip').forEach(c => c.classList.remove('active'));
      if (btn) btn.classList.add('active');
      renderDashboard();
    }

    function getFilteredLives() {
      const now = Date.now();
      if (state.period === 'all') return state.allLives;
      const cutoff = state.period === 'today'
        ? now - 24 * 3600000
        : state.period === '7d'
        ? now - 7 * 86400000
        : now - 30 * 86400000;
      return state.allLives.filter(l => l.connectedAt && new Date(l.connectedAt).getTime() >= cutoff);
    }

    function destroyChart(id) {
      if (state.charts[id]) {
        try { state.charts[id].destroy(); } catch {}
        delete state.charts[id];
      }
    }

    function renderDashboard() {
      const lives = getFilteredLives();
      let totalCoins = 0, totalGifts = 0, totalLikes = 0, totalMin = 0, liveNow = 0;
      const byDay = new Map();
      const byStreamer = new Map();
      const byGame = new Map();

      for (const l of lives) {
        totalCoins += l.coins || 0;
        totalGifts += l.gifts || 0;
        totalLikes += l.likes || 0;
        totalMin += l.durationMin || 0;
        if (l.isLiveNow) liveNow++;

        const dayKey = l.connectedAt ? new Date(l.connectedAt).toISOString().slice(0, 10) : 'N/D';
        if (dayKey !== 'N/D') {
          const cur = byDay.get(dayKey) || { coins: 0, gifts: 0, lives: 0 };
          cur.coins += l.coins || 0;
          cur.gifts += l.gifts || 0;
          cur.lives += 1;
          byDay.set(dayKey, cur);
        }

        const sh = l.tiktokUsername || '@streamer';
        const sc = byStreamer.get(sh) || { handle: sh, holder: l.holder, coins: 0, gifts: 0, likes: 0, lives: 0 };
        sc.coins += l.coins || 0;
        sc.gifts += l.gifts || 0;
        sc.likes += l.likes || 0;
        sc.lives += 1;
        byStreamer.set(sh, sc);

        const gn = l.gameName || l.activeGame || 'Otro';
        const gc = byGame.get(gn) || { name: gn, coins: 0, lives: 0 };
        gc.coins += l.coins || 0;
        gc.lives += 1;
        byGame.set(gn, gc);
      }

      const usd = (totalCoins * 0.005).toFixed(2);
      const avgLive = lives.length ? Math.round(totalCoins / lives.length) : 0;
      const activeLics = state.licenses.filter(l => l.effectiveStatus === 'active').length;
      const expSoon = state.licenses.filter(l => l.expiringSoon).length;

      document.getElementById('d-coins').textContent = '🪙 ' + fmtNum(totalCoins);
      document.getElementById('d-usd').textContent = '$' + fmtNum(usd) + ' USD';
      document.getElementById('d-avg-live').textContent = fmtNum(avgLive) + ' 🪙';
      document.getElementById('d-lives-count').textContent = fmtNum(lives.length) + ' Lives';
      document.getElementById('d-hours').textContent = (totalMin / 60).toFixed(1) + 'h transmitidas';
      document.getElementById('hero-live-pill').textContent = liveNow > 0 ? \`🔴 \${liveNow} EN VIVO\` : '0 en vivo';
      document.getElementById('d-gifts').textContent = fmtCompact(totalGifts);
      document.getElementById('d-likes').textContent = fmtCompact(totalLikes);
      document.getElementById('d-lic-active').textContent = activeLics;
      document.getElementById('d-lic-sub').textContent = \`de \${state.licenses.length} (\${expSoon} por vencer)\`;
      document.getElementById('d-streamers-cnt').textContent = byStreamer.size;
      document.getElementById('d-expiring-sub').textContent = state.period === 'all' ? 'histórico' : 'en período';

      // Podium Top 3
      const topS = Array.from(byStreamer.values()).sort((a, b) => b.coins - a.coins || b.lives - a.lives);
      const medals = ['🥇', '🥈', '🥉'];
      const pBox = document.getElementById('podium-box');
      if (topS.length === 0) {
        pBox.innerHTML = '<div class="text-muted" style="grid-column:1/-1;text-align:center;padding:12px;">Sin actividad en este período</div>';
      } else {
        pBox.innerHTML = topS.slice(0, 3).map((s, i) => \`
          <div class="podium-item podium-\${i + 1}" onclick="openStreamerDetail('\${esc(s.handle)}')">
            <div style="font-size:22px;">\${medals[i]}</div>
            <div style="font-size:12px;font-weight:900;color:var(--cyan);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:2px;">\${esc(s.handle)}</div>
            <div style="font-size:13px;font-weight:900;color:var(--amber);margin-top:3px;">🪙 \${fmtCompact(s.coins)}</div>
            <div style="font-size:10px;color:var(--muted);">\${s.lives} lives · $\${(s.coins * 0.005).toFixed(0)}</div>
          </div>
        \`).join('');
      }

      if (typeof Chart === 'undefined') return;
      Chart.defaults.color = '#94a3b8';
      Chart.defaults.borderColor = 'rgba(148,163,184,0.12)';
      Chart.defaults.font.size = 11;

      // 1. Line Chart: Monedas & Regalos por día
      const sortedDays = Array.from(byDay.entries()).sort((a, b) => a[0].localeCompare(b[0])).slice(-20);
      destroyChart('daily');
      const ctx1 = document.getElementById('chart-daily-line').getContext('2d');
      const grad = ctx1.createLinearGradient(0, 0, 0, 220);
      grad.addColorStop(0, 'rgba(147, 51, 234, 0.45)');
      grad.addColorStop(1, 'rgba(147, 51, 234, 0.0)');
      state.charts.daily = new Chart(ctx1, {
        type: 'line',
        data: {
          labels: sortedDays.map(([d]) => d.slice(5)),
          datasets: [
            {
              label: 'Monedas',
              data: sortedDays.map(([, v]) => v.coins),
              borderColor: '#c084fc',
              backgroundColor: grad,
              fill: true,
              tension: 0.35,
              pointRadius: 3,
              pointBackgroundColor: '#f59e0b'
            },
            {
              label: 'Regalos',
              data: sortedDays.map(([, v]) => v.gifts),
              borderColor: '#22d3ee',
              backgroundColor: 'transparent',
              borderDash: [4, 4],
              tension: 0.35,
              pointRadius: 2
            }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { position: 'top', labels: { boxWidth: 10, padding: 10 } } },
          scales: { y: { beginAtZero: true } }
        }
      });

      // 2. Horizontal Bar Chart: Top 8 Streamers
      const top8 = topS.slice(0, 8);
      destroyChart('streamers');
      state.charts.streamers = new Chart(document.getElementById('chart-top-streamers'), {
        type: 'bar',
        data: {
          labels: top8.map(s => s.handle.slice(0, 14)),
          datasets: [{
            label: 'Monedas',
            data: top8.map(s => s.coins),
            backgroundColor: ['#f59e0b', '#c084fc', '#22d3ee', '#ec4899', '#10b981', '#818cf8', '#fb7185', '#38bdf8'],
            borderRadius: 6
          }]
        },
        options: {
          indexAxis: 'y', responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { beginAtZero: true } }
        }
      });

      // 3. Bar Chart: Top Juegos
      const topG = Array.from(byGame.values()).sort((a, b) => b.coins - a.coins || b.lives - a.lives).slice(0, 7);
      destroyChart('games');
      state.charts.games = new Chart(document.getElementById('chart-top-games'), {
        type: 'bar',
        data: {
          labels: topG.map(g => g.name.slice(0, 16)),
          datasets: [{
            label: 'Monedas',
            data: topG.map(g => g.coins),
            backgroundColor: 'rgba(34, 211, 238, 0.78)',
            borderColor: '#22d3ee',
            borderWidth: 1,
            borderRadius: 6
          }]
        },
        options: {
          indexAxis: 'y', responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { beginAtZero: true } }
        }
      });

      // 4. Doughnut: Estado de Licencias
      const licAct = state.licenses.filter(l => l.effectiveStatus === 'active' && !l.isLifetime).length;
      const licLife = state.licenses.filter(l => l.effectiveStatus === 'active' && l.isLifetime).length;
      const licBlk = state.licenses.filter(l => l.effectiveStatus === 'blocked').length;
      const licExp = state.licenses.filter(l => l.effectiveStatus === 'expired').length;
      destroyChart('licenses');
      state.charts.licenses = new Chart(document.getElementById('chart-licenses-donut'), {
        type: 'doughnut',
        data: {
          labels: ['Activas (Tiempo)', 'Activas (Vitalicia)', 'Bloqueadas', 'Vencidas'],
          datasets: [{
            data: [licAct, licLife, licBlk, licExp],
            backgroundColor: ['#10b981', '#9333ea', '#f43f5e', '#f59e0b'],
            borderColor: '#101526',
            borderWidth: 3
          }]
        },
        options: {
          responsive: true, maintainAspectRatio: false, cutout: '62%',
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 10, padding: 8 } } }
        }
      });

      // 5. Bar Chart: Top 6 Mejores En Vivos
      const topL = [...lives].sort((a, b) => b.coins - a.coins).slice(0, 6);
      destroyChart('bestLives');
      state.charts.bestLives = new Chart(document.getElementById('chart-best-lives'), {
        type: 'bar',
        data: {
          labels: topL.map(l => (l.tiktokUsername || '').slice(0, 10) + ' ' + (l.connectedAt ? l.connectedAt.slice(5, 10) : '')),
          datasets: [{
            label: 'Monedas en el Live',
            data: topL.map(l => l.coins),
            backgroundColor: 'rgba(236, 72, 153, 0.78)',
            borderColor: '#ec4899',
            borderWidth: 1,
            borderRadius: 6
          }]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { y: { beginAtZero: true } }
        }
      });
    }

    // ==================== RANKINGS TAB ====================
    function setRankMode(mode, btn) {
      state.rankMode = mode;
      document.querySelectorAll('#rank-chips .chip').forEach(c => c.classList.remove('active'));
      if (btn) btn.classList.add('active');
      renderRankings();
    }

    function renderRankings() {
      const q = (document.getElementById('rank-search').value || '').toLowerCase().trim();
      const box = document.getElementById('rankings-list');
      const m = state.rankMode;

      if (m === 'coins' || m === 'gifts' || m === 'likes') {
        const keyField = m === 'coins' ? 'totalCoins' : (m === 'gifts' ? 'totalGifts' : 'totalLikes');
        const list = [...state.streamers]
          .filter(s => !q || s.handle.toLowerCase().includes(q) || s.holder.toLowerCase().includes(q))
          .sort((a, b) => (b[keyField] || 0) - (a[keyField] || 0));

        if (!list.length) {
          box.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">Sin datos de streamers.</div>';
          return;
        }
        const maxVal = Math.max(1, list[0][keyField] || 1);
        box.innerHTML = list.map((s, idx) => {
          const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : '#' + (idx + 1);
          const pct = Math.max(4, Math.round(((s[keyField] || 0) / maxVal) * 100));
          const badge = m === 'coins'
            ? \`🪙 \${fmtNum(s.totalCoins)} ($\${fmtNum(s.totalUsd)})\`
            : m === 'gifts'
            ? \`🎁 \${fmtNum(s.totalGifts)} regalos\`
            : \`❤️ \${fmtNum(s.totalLikes)} likes\`;
          return \`
            <div class="card" style="cursor:pointer;" onclick="openStreamerDetail('\${esc(s.handle)}')">
              <div class="row" style="margin-bottom:4px;">
                <div><span style="font-weight:900;font-size:15px;margin-right:6px;">\${medal}</span><span style="font-weight:900;font-size:15px;color:var(--cyan);">\${esc(s.handle)}</span></div>
                <span class="pill pill-amber">\${badge}</span>
              </div>
              <div class="text-muted">👤 \${esc(s.holder)} · 📡 \${s.totalStreams} lives · Prom \${fmtNum(s.avgCoinsPerLive)} 🪙/live · Récord \${fmtNum(s.bestLiveCoins)} 🪙</div>
              <div class="bar-bg"><div class="bar-fill" style="width:\${pct}%"></div></div>
            </div>
          \`;
        }).join('');
        return;
      }

      if (m === 'best_lives' || m === 'recent_lives') {
        const list = [...state.allLives]
          .filter(l => !q || l.tiktokUsername.toLowerCase().includes(q) || l.holder.toLowerCase().includes(q) || l.gameName.toLowerCase().includes(q))
          .sort((a, b) => m === 'best_lives' ? (b.coins - a.coins || b.gifts - a.gifts) : (new Date(b.connectedAt || 0) - new Date(a.connectedAt || 0)))
          .slice(0, 60);

        if (!list.length) {
          box.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">No hay directos registrados.</div>';
          return;
        }
        const maxCoins = Math.max(1, list[0].coins || 1);
        box.innerHTML = list.map((l, idx) => {
          const rankTag = m === 'best_lives' ? (idx === 0 ? '🥇 ' : idx === 1 ? '🥈 ' : idx === 2 ? '🥉 ' : '#' + (idx + 1) + ' ') : '';
          const pct = Math.max(4, Math.round(((l.coins || 0) / maxCoins) * 100));
          return \`
            <div class="card">
              <div class="row" style="margin-bottom:4px;">
                <span style="font-weight:900;color:var(--cyan);">\${rankTag}\${esc(l.tiktokUsername)}</span>
                \${l.isLiveNow ? '<span class="pill pill-active">🔴 EN VIVO</span>' : \`<span class="pill pill-amber">🪙 \${fmtNum(l.coins)} ($\${l.usd})</span>\`}
              </div>
              <div style="font-size:12px;font-weight:700;margin-bottom:4px;">🎮 \${esc(l.gameName)} · 👤 \${esc(l.holder)}</div>
              <div class="text-muted" style="font-size:11px;">
                \${l.connectedAt ? new Date(l.connectedAt).toLocaleString('es-ES') : ''} · ⏱️ \${l.durationMin}m · 🎁 \${fmtNum(l.gifts)} · ❤️ \${fmtNum(l.likes)} · 💬 \${fmtNum(l.comments)}
              </div>
              \${m === 'best_lives' ? \`<div class="bar-bg"><div class="bar-fill" style="width:\${pct}%;background:linear-gradient(90deg,#f59e0b,#ec4899)"></div></div>\` : ''}
            </div>
          \`;
        }).join('');
        return;
      }

      if (m === 'games') {
        const list = [...state.gamesRanking].filter(g => !q || g.name.toLowerCase().includes(q) || g.gameId.toLowerCase().includes(q));
        if (!list.length) {
          box.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">Sin estadísticas por juego aún.</div>';
          return;
        }
        const maxCoins = Math.max(1, list[0].totalCoins || 1);
        box.innerHTML = list.map((g, idx) => {
          const medal = idx === 0 ? '🥇' : idx === 1 ? '🥈' : idx === 2 ? '🥉' : '#' + (idx + 1);
          const pct = Math.max(4, Math.round(((g.totalCoins || 0) / maxCoins) * 100));
          return \`
            <div class="card">
              <div class="row" style="margin-bottom:4px;">
                <span style="font-weight:900;font-size:14px;">\${medal} 🎮 \${esc(g.name)}</span>
                <span class="pill pill-info">🪙 \${fmtNum(g.totalCoins)} ($\${fmtNum(g.totalUsd)})</span>
              </div>
              <div class="text-muted">📡 \${g.livesCount} lives · ⏱️ \${(g.totalMinutes / 60).toFixed(1)}h · 🎁 \${fmtNum(g.totalGifts)} regalos · ❤️ \${fmtNum(g.totalLikes)} likes</div>
              <div class="bar-bg"><div class="bar-fill" style="width:\${pct}%;background:linear-gradient(90deg,#22d3ee,#9333ea)"></div></div>
            </div>
          \`;
        }).join('');
      }
    }

    function openStreamerDetail(handle) {
      const s = state.streamers.find(x => x.handle.toLowerCase() === String(handle).toLowerCase());
      if (!s) return;
      document.getElementById('st-handle').textContent = s.handle;
      document.getElementById('st-holder').textContent = \`\${s.holder} · \${s.keys.join(', ')}\`;
      document.getElementById('st-body').innerHTML = \`
        <div class="kpi-grid" style="grid-template-columns:1fr 1fr;">
          <div class="kpi"><div class="kpi-label">Monedas</div><div class="kpi-val" style="color:var(--amber);font-size:18px;">🪙 \${fmtNum(s.totalCoins)}</div></div>
          <div class="kpi"><div class="kpi-label">USD Aprox</div><div class="kpi-val" style="color:var(--green);font-size:18px;">$\${fmtNum(s.totalUsd)}</div></div>
          <div class="kpi"><div class="kpi-label">Regalos</div><div class="kpi-val" style="color:var(--pink);font-size:18px;">🎁 \${fmtNum(s.totalGifts)}</div></div>
          <div class="kpi"><div class="kpi-label">Likes</div><div class="kpi-val" style="color:var(--rose);font-size:18px;">❤️ \${fmtNum(s.totalLikes)}</div></div>
        </div>
        <h4 style="margin:10px 0 8px;font-size:13px;">📡 Historial de Directos (\${s.streams.length})</h4>
        \${s.streams.slice(0, 30).map(st => \`
          <div class="card" style="background:#0a0e1b;padding:10px;">
            <div class="row">
              <span style="font-weight:800;font-size:12px;">🎮 \${esc(st.gameName)}</span>
              <span class="pill pill-amber">🪙 \${fmtNum(st.coins)} ($\${st.usd})</span>
            </div>
            <div class="text-muted" style="margin-top:4px;font-size:11px;">
              \${st.connectedAt ? new Date(st.connectedAt).toLocaleString('es-ES') : ''} · ⏱️ \${st.durationMin}m · 🎁 \${fmtNum(st.gifts)} · ❤️ \${fmtNum(st.likes)}
            </div>
          </div>
        \`).join('')}
      \`;
      openModal('modal-streamer');
    }

    // ==================== LICENSES TAB ====================
    function setLicFilter(f, btn) {
      state.licFilter = f;
      document.querySelectorAll('#lic-filter-chips .chip').forEach(c => c.classList.remove('active'));
      if (btn) btn.classList.add('active');
      renderLicenses();
    }

    function renderLicenses() {
      const lics = state.licenses;
      document.getElementById('kpi-lic-total').textContent = lics.length;
      document.getElementById('kpi-lic-active').textContent = lics.filter(l => l.effectiveStatus === 'active').length;
      document.getElementById('kpi-lic-hwid').textContent = lics.filter(l => l.boundHwid).length;
      document.getElementById('kpi-lic-issues').textContent = lics.filter(l => l.effectiveStatus !== 'active').length;

      const q = (document.getElementById('lic-search').value || '').toLowerCase().trim();
      const filtered = lics.filter(l => {
        if (state.licFilter === 'paypal' && !l.isPaypal && l.paymentMethod !== 'PAYPAL') return false;
        if (state.licFilter === 'soon' && !l.expiringSoon) return false;
        if (['active', 'blocked', 'expired'].includes(state.licFilter) && l.effectiveStatus !== state.licFilter) return false;
        if (!q) return true;
        return [l.key, l.holder, l.contact, l.plan, l.boundHwid, l.boundHost, l.notes, l.telemetry?.lastTiktokUser]
          .some(v => v && String(v).toLowerCase().includes(q));
      });

      const container = document.getElementById('licenses-list');
      if (!filtered.length) {
        container.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">No hay licencias que coincidan.</div>';
        return;
      }

      container.innerHTML = filtered.map(l => {
        const pillCls = l.effectiveStatus === 'active' ? (l.expiringSoon ? 'pill-expired' : 'pill-active') : (l.effectiveStatus === 'blocked' ? 'pill-blocked' : 'pill-expired');
        const pillTxt = l.effectiveStatus === 'active' ? (l.expiringSoon ? '⚠️ Por vencer' : 'Activa') : (l.effectiveStatus === 'blocked' ? 'Bloqueada' : 'Vencida');
        const expTxt = l.isLifetime ? '♾️ Vitalicia' : (l.daysRemaining != null ? (l.daysRemaining <= 0 ? \`Vencida (\${Math.abs(l.daysRemaining)}d)\` : \`\${l.daysRemaining} días (\${toDateInput(l.expiresAt)})\`) : 'Sin fecha');
        const devTxt = l.boundHwid ? \`💻 \${esc(l.boundHost || l.boundHwid)}\` : '🔓 Libre (Sin PC)';
        const telTxt = l.telemetry ? \`📡 \${l.telemetry.totalStreams} lives · 🪙 \${fmtNum(l.telemetry.coins)}\` : '';
        const toggleLabel = l.effectiveStatus === 'blocked' ? '✅ Activar' : '🚫 Bloquear';
        const toggleCls = l.effectiveStatus === 'blocked' ? 'btn-green' : 'btn-rose';

        return \`
          <div class="card">
            <div class="row" style="margin-bottom:6px;">
              <span class="mono" style="font-weight:900;font-size:14px;color:#fff;">\${esc(l.key)}</span>
              <span class="pill \${pillCls}">\${pillTxt}</span>
            </div>
            <div style="font-size:13px;font-weight:700;margin-bottom:4px;">\${esc(l.holder || 'Sin titular')} <span class="pill pill-purple" style="margin-left:4px;">\${esc(l.plan || 'Pro')}</span></div>
            <div class="text-muted" style="margin-bottom:4px;">📅 \${expTxt} · \${devTxt}</div>
            \${telTxt ? \`<div class="text-muted" style="color:var(--amber);margin-bottom:6px;">\${telTxt} \${l.telemetry?.lastTiktokUser ? '· ' + esc(l.telemetry.lastTiktokUser) : ''}</div>\` : ''}
            \${l.notes ? \`<div class="text-muted" style="margin-bottom:8px;font-style:italic;">\${esc(l.notes)}</div>\` : ''}
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;">
              <button class="btn btn-dark btn-sm" onclick="copyText('\${esc(l.key)}')">📋 Clave</button>
              <button class="btn btn-cyan btn-sm" onclick="copyWhatsApp('\${esc(l.key)}','\${esc(l.holder)}','\${esc(expTxt)}')">💬 WA</button>
              <button class="btn btn-dark btn-sm" onclick="openEditModal('\${esc(l.key)}')">✏️ Días/Editar</button>
              <button class="btn \${toggleCls} btn-sm" onclick="quickToggle('\${esc(l.key)}','\${l.effectiveStatus}')">\${toggleLabel}</button>
              \${l.boundHwid ? \`<button class="btn btn-amber btn-sm" onclick="quickResetHwid('\${esc(l.key)}')">🔓 Soltar PC</button>\` : ''}
            </div>
          </div>
        \`;
      }).join('');
    }

    function copyText(text) {
      navigator.clipboard?.writeText(text).then(() => toast('📋 Copiado: ' + text)).catch(() => toast(text));
    }

    function copyWhatsApp(key, holder, expTxt) {
      const msg = \`Hola \${holder || 'Streamer'}! 🎉 Aquí tienes tu licencia oficial de PuniLive:\\n\\n🔑 Clave: \${key}\\n📅 Vigencia: \${expTxt}\\n🌐 Descarga la última versión en: https://punilive.net\\n\\n¡Éxitos en tu Live! 🚀\`;
      navigator.clipboard?.writeText(msg).then(() => toast('💬 Mensaje listo para pegar en WhatsApp!')).catch(() => toast(key));
    }

    async function quickToggle(key, currentEffStatus) {
      const nextStatus = currentEffStatus === 'blocked' ? 'active' : 'blocked';
      toast('Actualizando ' + key + '...');
      const res = await api('/api/admin/licenses/' + encodeURIComponent(key), { method: 'PUT', body: JSON.stringify({ status: nextStatus }) });
      if (res.ok) { toast(\`\${key} -> \${nextStatus === 'blocked' ? '🚫 BLOQUEADA' : '✅ ACTIVA'}\`); await refreshAll(); }
      else toast(res.error || 'Error', true);
    }

    async function quickResetHwid(key) {
      if (!confirm('¿Liberar la PC vinculada (HWID) de ' + key + '?')) return;
      const res = await api('/api/admin/licenses/' + encodeURIComponent(key), { method: 'PUT', body: JSON.stringify({ resetHwid: true }) });
      if (res.ok) { toast('🔓 PC liberada para ' + key); await refreshAll(); }
      else toast(res.error || 'Error', true);
    }

    function openCreateModal() {
      document.getElementById('c-holder').value = '';
      document.getElementById('c-contact').value = '';
      document.getElementById('c-days').value = '30';
      document.getElementById('c-plan').value = 'Creator Pro';
      document.getElementById('c-key').value = '';
      document.getElementById('c-notes').value = '';
      openModal('modal-create');
    }

    async function submitCreateLicense() {
      const payload = {
        holder: document.getElementById('c-holder').value,
        contact: document.getElementById('c-contact').value,
        durationDays: parseInt(document.getElementById('c-days').value, 10) || 0,
        paymentMethod: document.getElementById('c-payment').value,
        plan: document.getElementById('c-plan').value,
        key: document.getElementById('c-key').value.trim() || undefined,
        notes: document.getElementById('c-notes').value
      };
      toast('Creando licencia en GitHub...');
      const res = await api('/api/admin/licenses', { method: 'POST', body: JSON.stringify(payload) });
      if (res.ok) { closeModal('modal-create'); copyText(res.license.key); toast('✅ Creada y copiada: ' + res.license.key); await refreshAll(); }
      else toast(res.error || 'Error', true);
    }

    function openEditModal(key) {
      const l = state.licenses.find(x => x.key === key);
      if (!l) return;
      document.getElementById('e-key').value = l.key;
      document.getElementById('e-key-label').textContent = l.key;
      document.getElementById('e-holder').value = l.holder || '';
      document.getElementById('e-contact').value = l.contact || '';
      document.getElementById('e-plan').value = l.plan || '';
      document.getElementById('e-status').value = l.effectiveStatus === 'blocked' ? 'blocked' : (l.effectiveStatus === 'expired' ? 'expired' : 'active');
      document.getElementById('e-notes').value = l.notes || '';
      document.getElementById('e-lifetime').value = l.isLifetime ? '1' : '0';
      document.getElementById('e-date').value = toDateInput(l.expiresAt);
      document.getElementById('e-days').value = l.isLifetime ? '' : (l.daysRemaining != null ? Math.max(0, l.daysRemaining) : '');
      document.getElementById('e-summary').textContent = l.isLifetime ? 'Vitalicia' : (l.daysRemaining != null ? Math.max(0, l.daysRemaining) + ' días' : 'Sin fecha');
      openModal('modal-edit');
    }

    function onEditDays(val) {
      document.getElementById('e-lifetime').value = '0';
      const n = parseInt(val, 10);
      if (isNaN(n)) return;
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + (n <= 0 ? -1 : n));
      document.getElementById('e-date').value = d.toISOString().slice(0, 10);
      document.getElementById('e-summary').textContent = n <= 0 ? 'Vence hoy' : n + ' días';
      if (n <= 0 && document.getElementById('e-status').value === 'active') document.getElementById('e-status').value = 'expired';
      if (n > 0 && document.getElementById('e-status').value === 'expired') document.getElementById('e-status').value = 'active';
    }

    function onEditDate(val) {
      document.getElementById('e-lifetime').value = '0';
      if (!val) return;
      const target = new Date(val + 'T23:59:59.000Z');
      const diff = Math.max(0, Math.ceil((target.getTime() - Date.now()) / 86400000));
      document.getElementById('e-days').value = diff;
      document.getElementById('e-summary').textContent = diff + ' días';
    }

    function bumpEditDays(delta) {
      document.getElementById('e-lifetime').value = '0';
      const curStr = document.getElementById('e-date').value;
      let d = curStr ? new Date(curStr + 'T23:59:59.000Z') : new Date();
      if (isNaN(d.getTime()) || (delta > 0 && d.getTime() < Date.now())) d = new Date();
      d.setUTCDate(d.getUTCDate() + delta);
      const nextStr = d.toISOString().slice(0, 10);
      document.getElementById('e-date').value = nextStr;
      onEditDate(nextStr);
    }

    function setEditPreset(mode) {
      if (mode === 'lifetime') {
        document.getElementById('e-lifetime').value = '1';
        document.getElementById('e-date').value = '2035-12-31';
        document.getElementById('e-days').value = '';
        document.getElementById('e-summary').textContent = 'Vitalicia';
        if (document.getElementById('e-status').value === 'expired') document.getElementById('e-status').value = 'active';
      } else {
        document.getElementById('e-days').value = '0';
        onEditDays('0');
        document.getElementById('e-status').value = 'expired';
      }
    }

    async function submitEditLicense() {
      const key = document.getElementById('e-key').value;
      const isLife = document.getElementById('e-lifetime').value === '1';
      const daysVal = document.getElementById('e-days').value;
      const dateVal = document.getElementById('e-date').value;
      const body = {
        holder: document.getElementById('e-holder').value,
        contact: document.getElementById('e-contact').value,
        plan: document.getElementById('e-plan').value,
        status: document.getElementById('e-status').value,
        notes: document.getElementById('e-notes').value
      };
      if (isLife) body.makeLifetime = true;
      else if (daysVal === '0') body.setExactDays = 0;
      else if (dateVal) body.exactExpiresAt = dateVal;
      else if (daysVal !== '') body.setExactDays = parseInt(daysVal, 10);

      toast('Guardando cambios en GitHub...');
      const res = await api('/api/admin/licenses/' + encodeURIComponent(key), { method: 'PUT', body: JSON.stringify(body) });
      if (res.ok) { closeModal('modal-edit'); toast('✅ Licencia actualizada'); await refreshAll(); }
      else toast(res.error || 'Error', true);
    }

    async function deleteCurrentLicense() {
      const key = document.getElementById('e-key').value;
      if (!confirm('¿ELIMINAR permanentemente la licencia ' + key + '?')) return;
      const res = await api('/api/admin/licenses/' + encodeURIComponent(key), { method: 'DELETE' });
      if (res.ok) { closeModal('modal-edit'); toast('🗑️ Eliminada: ' + key); await refreshAll(); }
      else toast(res.error || 'Error', true);
    }

    // ==================== GAMES TAB ====================
    function renderGames() {
      const el = document.getElementById('games-list');
      if (!state.games.length) {
        el.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">Catálogo vacío.</div>';
        return;
      }
      el.innerHTML = state.games.map(g => {
        const active = g.enabled !== false && g.active !== false && g.status !== 'inactive';
        const st = g.stats || {};
        return \`
          <div class="card">
            <div class="row" style="margin-bottom:6px;">
              <div>
                <div style="font-weight:900;font-size:14px;">🎮 \${esc(g.name || g.id)}</div>
                <div class="text-muted mono" style="font-size:11px;">\${esc(g.id)} · v\${esc(g.version || '1.0.0')}</div>
              </div>
              <button class="btn \${active ? 'btn-green' : 'btn-rose'} btn-sm" onclick="toggleGame('\${esc(g.id)}', \${!active})">
                \${active ? '✅ Visible' : '🙈 Oculto'}
              </button>
            </div>
            <div class="text-muted" style="font-size:11px;">
              📡 \${st.livesCount || 0} lives · 🪙 \${fmtNum(st.totalCoins || 0)} ($\${fmtNum(st.totalUsd || 0)}) · 🎁 \${fmtNum(st.totalGifts || 0)} · ❤️ \${fmtNum(st.totalLikes || 0)}
            </div>
          </div>
        \`;
      }).join('');
    }

    async function toggleGame(gameId, nextEnabled) {
      toast('Actualizando juego...');
      const res = await api('/api/admin/games/' + encodeURIComponent(gameId), { method: 'PUT', body: JSON.stringify({ enabled: nextEnabled }) });
      if (res.ok) { toast(\`Juego \${gameId} -> \${nextEnabled ? 'Visible' : 'Oculto'}\`); await refreshAll(); }
      else toast(res.error || 'Error', true);
    }

    async function saveMinVersion() {
      const minVersion = document.getElementById('sys-min-version').value.trim();
      const res = await api('/api/admin/system/min-version', { method: 'POST', body: JSON.stringify({ minVersion }) });
      if (res.ok) { toast('✅ Versión mínima actualizada a v' + minVersion); await refreshAll(); }
      else toast(res.error || 'Error', true);
    }

    async function triggerLegacyKillSwitch() {
      if (!confirm('¿Seguro que quieres marcar TODAS las licencias del viejo licenses.json como BLOQUEADAS?')) return;
      const res = await api('/api/admin/system/kill-legacy', { method: 'POST' });
      if (res.ok) toast(\`⚡ Kill Switch aplicado a \${res.count} licencias viejas\`);
      else toast(res.error || 'Error', true);
    }

    async function sendLicenseEmail() {
      const to = document.getElementById('mail-to').value.trim();
      const key = document.getElementById('mail-key').value.trim().toUpperCase();
      const name = document.getElementById('mail-name').value.trim() || 'Streamer';
      if (!to || !key) return toast('Completa correo y clave', true);
      const html = \`<div style="font-family:Arial,sans-serif;padding:24px;background:#0f172a;color:#fff;border-radius:16px;"><h2 style="color:#c084fc;">¡Hola \${esc(name)}! Tu licencia oficial de PuniLive</h2><p>Aquí tienes tu clave personal:</p><div style="padding:14px;background:#1e293b;border-radius:10px;font-size:20px;font-weight:bold;letter-spacing:1px;color:#38bdf8;">\${esc(key)}</div><p style="margin-top:16px;">Descarga la última versión oficial en <a href="https://punilive.net" style="color:#c084fc;">punilive.net</a>.</p></div>\`;
      const res = await api('/api/admin/email', { method: 'POST', body: JSON.stringify({ to, subject: 'Tu Licencia Oficial de PuniLive', html }) });
      if (res.ok) toast('✉️ Correo enviado a ' + to);
      else toast(res.error || 'Error', true);
    }

    (async () => {
      try {
        const s = await api('/api/admin/session');
        if (s.authenticated) {
          showApp();
          await refreshAll();
        } else {
          showLogin();
        }
      } catch {
        showLogin();
      }
    })();
  </script>
</body>
</html>`;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (!env?.GITHUB_TOKEN || !env?.SESSION_SECRET) {
      return jsonResp({
        ok: false,
        error: 'Worker no configurado. Agrega los Secrets GITHUB_TOKEN y SESSION_SECRET en Cloudflare.'
      }, 500);
    }

    if (pathname.startsWith('/api/admin/')) {
      return await handleApi(request, env, url);
    }

    if (pathname === '/' || pathname === '/index.html') {
      return new Response(WEBAPP_HTML, {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Frame-Options': 'DENY',
          'X-Content-Type-Options': 'nosniff'
        }
      });
    }

    return new Response('Not Found', { status: 404 });
  }
};
