/**
 * ============================================================================
 * PUNILIVE COMMAND CENTER — MOBILE ADMIN WEBAPP & API (Cloudflare Worker)
 * ============================================================================
 * Acceso exclusivo desde teléfonos / navegador usando tu Clave Única de GitHub.
 * Maneja TODO (Licencias, Días/Fechas, Bloqueos, HWID, Streamers, Monedas,
 * Lives, MinVersion, Kill Switch, Activar/Ocultar Juegos) SIN subir archivos
 * de juegos (eso queda exclusivo del Manager de escritorio).
 *
 * VARIABLES SECRETAS EN CLOUDFLARE DASHBOARD (Worker -> Settings -> Variables and Secrets):
 *   1. GITHUB_TOKEN   (Secret) = Tu clave única de GitHub (Contents: Read & Write en sebasjoa/Punitool)
 *                                Esta misma clave es tu contraseña maestra de acceso.
 *   2. SESSION_SECRET (Secret) = Clave aleatoria larga para firmar tu cookie de sesión (7 días).
 *   3. RESEND_API_KEY (Secret, Opcional) = API Key de Resend si deseas enviar licencias por email.
 *
 * VARIABLES OPCIONALES (Plain text):
 *   - GITHUB_REPO   = "sebasjoa/Punitool"
 *   - LICENSES_PATH = "licenses_v2.json"
 * ============================================================================
 */

const DEFAULT_REPO = 'sebasjoa/Punitool';
const DEFAULT_LICENSES_PATH = 'licenses_v2.json';
const COOKIE_NAME = 'puni_admin_session';
const SESSION_TTL_SEC = 7 * 24 * 60 * 60; // 7 días en tu teléfono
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
    'User-Agent': 'PuniLive-Mobile-CommandCenter/1.0',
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
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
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
  // Mantener espejo en "PuniTool 4 Tiktok/<primary>"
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
// TELEMETRY & STREAMERS AGGREGATION (DIRECTLY FROM GITHUB)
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

  // Descargar en lotes de 8 en paralelo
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

function buildAnalytics(licenses, profiles) {
  const licMap = new Map();
  for (const l of licenses) {
    if (l.key) licMap.set(String(l.key).trim().toUpperCase(), l);
  }

  const profileMap = new Map();
  for (const p of profiles) {
    if (p.licenseKey) profileMap.set(String(p.licenseKey).trim().toUpperCase(), p);
  }

  const streamerMap = new Map();
  const allLives = [];
  let totalCoins = 0;
  let totalGifts = 0;
  let totalLikes = 0;
  let totalStreams = 0;
  let totalShares = 0;
  let totalComments = 0;

  const ensureStreamer = (handle, fallbackName) => {
    const clean = String(handle || fallbackName || 'streamer').replace(/^@/, '').trim().toLowerCase() || 'streamer';
    if (!streamerMap.has(clean)) {
      streamerMap.set(clean, {
        handle: '@' + clean,
        holder: fallbackName || clean,
        keys: new Set(),
        devices: new Set(),
        totalCoins: 0,
        totalUsd: 0,
        totalGifts: 0,
        totalLikes: 0,
        totalShares: 0,
        totalComments: 0,
        totalStreams: 0,
        lastActive: null,
        streams: []
      });
    }
    return streamerMap.get(clean);
  };

  // Combinar streams de license_profiles + licencias
  const seenStreamIds = new Set();

  for (const p of profiles) {
    const key = String(p.licenseKey || '').trim().toUpperCase();
    const lic = licMap.get(key);
    const holder = lic?.holder || p.holder || 'Streamer';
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
      const ts = st.lastUpdatedAt || st.connectedAt;
      if (ts && (!streamer.lastActive || new Date(ts) > new Date(streamer.lastActive))) {
        streamer.lastActive = ts;
      }

      const startMs = st.connectedAt ? new Date(st.connectedAt).getTime() : 0;
      const endMs = st.disconnectedAt ? new Date(st.disconnectedAt).getTime() : (st.lastUpdatedAt ? new Date(st.lastUpdatedAt).getTime() : startMs);
      const durMin = startMs ? Math.max(1, Math.round((endMs - startMs) / 60000)) : 0;
      const isLiveNow = !st.disconnectedAt && st.lastUpdatedAt && (Date.now() - new Date(st.lastUpdatedAt).getTime()) < 15 * 60 * 1000;

      const liveObj = {
        streamId: sid,
        licenseKey: key,
        holder,
        tiktokUsername: '@' + String(stHandle || 'live').replace(/^@/, ''),
        activeGame: st.activeGame || 'N/D',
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

      streamer.streams.push(liveObj);
      allLives.push(liveObj);

      totalCoins += coins;
      totalGifts += gifts;
      totalLikes += likes;
      totalShares += shares;
      totalComments += comments;
      totalStreams += 1;
    }
  }

  const streamers = Array.from(streamerMap.values()).map(s => ({
    ...s,
    keys: Array.from(s.keys),
    devices: Array.from(s.devices),
    totalUsd: Number((s.totalCoins * TIKTOK_COIN_TO_USD).toFixed(2)),
    streams: s.streams.sort((a, b) => new Date(b.connectedAt || 0) - new Date(a.connectedAt || 0))
  })).sort((a, b) => b.totalCoins - a.totalCoins || b.totalStreams - a.totalStreams);

  allLives.sort((a, b) => new Date(b.connectedAt || 0) - new Date(a.connectedAt || 0));

  return {
    summary: {
      totalCoins,
      totalUsd: Number((totalCoins * TIKTOK_COIN_TO_USD).toFixed(2)),
      totalGifts,
      totalLikes,
      totalShares,
      totalComments,
      totalStreams,
      totalStreamers: streamers.length,
      activeLiveNow: allLives.filter(l => l.isLiveNow).length
    },
    streamers,
    recentLives: allLives.slice(0, 100),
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

  // 1. Login con tu clave única de GitHub
  if (path === '/api/admin/login' && method === 'POST') {
    let body = {};
    try { body = await request.json(); } catch {}
    const inputKey = String(body.masterKey || '').trim();
    if (!inputKey) return jsonResp({ ok: false, error: 'Ingresa tu clave maestra de GitHub.' }, 400);

    const matchesGithub = await constantTimeEqual(inputKey, env.GITHUB_TOKEN);
    const matchesAlt = env.ADMIN_ACCESS_KEY ? await constantTimeEqual(inputKey, env.ADMIN_ACCESS_KEY) : false;

    if (!matchesGithub && !matchesAlt) {
      await new Promise(r => setTimeout(r, 450)); // Anti brute-force delay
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

  // TODAS las rutas siguientes requieren sesión Master autenticada
  const admin = await requireAdmin(request, env);
  if (!admin) {
    return jsonResp({ ok: false, error: 'No autorizado. Inicia sesión con tu clave maestra.' }, 401);
  }

  // 2. Dashboard completo (Licencias + Streamers + Lives + Monedas + Config)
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
    const analytics = buildAnalytics(licenses, profiles);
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
        daysRemaining,
        isLifetime,
        isExpired,
        effectiveStatus,
        boundHwid,
        boundHost,
        telemetry: analytics.profileByKey[k] || null
      };
    });

    const games = Array.isArray(catRes?.data?.games) ? catRes.data.games : [];

    return jsonResp({
      ok: true,
      serverTime: new Date().toISOString(),
      minVersion: db.minVersion || '2.7.0',
      licensesPath: getLicensesPath(env),
      licenses: enrichedLicenses,
      analytics: {
        summary: analytics.summary,
        streamers: analytics.streamers,
        recentLives: analytics.recentLives
      },
      games
    });
  }

  // 3. Crear nueva licencia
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

  // 4. Actualizar licencia (días exactos, fecha exacta, estado, plan, notas, etc.)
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

  // 5. Eliminar licencia
  if (path.startsWith('/api/admin/licenses/') && method === 'DELETE') {
    const key = decodeURIComponent(path.slice('/api/admin/licenses/'.length)).trim().toUpperCase();
    const dbRes = await loadLicensesDb(env);
    if (!dbRes.ok) return jsonResp({ ok: false, error: 'Error leyendo base de licencias.' }, 502);

    const db = dbRes.data;
    const before = (db.licenses || []).length;
    db.licenses = (db.licenses || []).filter(l => String(l.key || '').trim().toUpperCase() !== key);
    if (db.licenses.length === before) {
      return jsonResp({ ok: false, error: `Licencia ${key} no encontrada.` }, 404);
    }

    const saved = await saveLicensesBothPaths(env, db, dbRes.sha, `admin(mobile): delete license ${key}`);
    if (!saved.ok) return jsonResp({ ok: false, error: 'Error eliminando en GitHub.' }, 502);
    return jsonResp({ ok: true, key });
  }

  // 6. Actualizar minVersion global o disparar Kill Switch de versiones viejas
  if (path === '/api/admin/system/min-version' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const minVersion = String(body.minVersion || '').trim();
    if (!/^\d+\.\d+\.\d+$/.test(minVersion)) {
      return jsonResp({ ok: false, error: 'Formato inválido. Usa ej. 2.7.0' }, 400);
    }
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
    if (sub.ok) {
      await ghPutJson(env, 'PuniTool 4 Tiktok/licenses.json', db, sub.sha, 'admin(mobile): enforce legacy Kill Switch').catch(() => {});
    }
    return jsonResp({ ok: r1.ok, count: (db.licenses || []).length });
  }

  // 7. Activar / Ocultar / Editar metadatos de un juego en games_catalog.json (sin subir archivos)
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

  // 8. Envío opcional de correo con licencia vía Resend API
  if (path === '/api/admin/email' && method === 'POST') {
    if (!env.RESEND_API_KEY) {
      return jsonResp({ ok: false, error: 'Agrega RESEND_API_KEY en los Secrets de Cloudflare para enviar correos.' }, 400);
    }
    const body = await request.json().catch(() => ({}));
    const to = String(body.to || '').trim();
    const subject = String(body.subject || 'Tu Licencia Oficial de PuniLive').trim();
    const html = String(body.html || '').trim();
    if (!to || !html) return jsonResp({ ok: false, error: 'Falta destinatario o contenido.' }, 400);

    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${env.RESEND_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        from: 'PuniLive Soporte <soporte@punilive.net>',
        to: [to],
        subject,
        html
      })
    });
    if (!r.ok) {
      const e = await r.text().catch(() => '');
      return jsonResp({ ok: false, error: `Error Resend (${r.status}): ${e}` }, 502);
    }
    return jsonResp({ ok: true });
  }

  return jsonResp({ ok: false, error: 'Ruta API no encontrada.' }, 404);
}

// ============================================================================
// MOBILE-FIRST PWA WEBAPP HTML (DARK CYBER GLASS UI)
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
      --text: #f1f5f9;
      --muted: #94a3b8;
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Inter, sans-serif;
      background: var(--bg);
      color: var(--text);
      min-height: 100vh;
      padding-bottom: 84px;
    }
    .hidden { display: none !important; }
    button, input, select, textarea { font-family: inherit; }

    /* LOGIN SCREEN */
    #login-screen {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
      background: radial-gradient(circle at 50% 0%, rgba(147, 51, 234, 0.25), transparent 55%), var(--bg);
    }
    .login-card {
      width: 100%;
      max-width: 400px;
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 22px;
      padding: 28px 22px;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
    }
    .logo-badge {
      width: 56px; height: 56px; border-radius: 16px;
      background: linear-gradient(135deg, #9333ea, #ec4899);
      display: flex; align-items: center; justify-content: center;
      font-size: 26px; margin: 0 auto 14px;
      box-shadow: 0 10px 25px rgba(147, 51, 234, 0.45);
    }
    h1, h2, h3 { margin: 0; }
    .input {
      width: 100%;
      background: #0a0e1b;
      border: 1px solid var(--border);
      color: #fff;
      border-radius: 12px;
      padding: 12px 14px;
      font-size: 14px;
      outline: none;
    }
    .input:focus { border-color: var(--purple-light); }
    .btn {
      border: none;
      border-radius: 12px;
      padding: 11px 16px;
      font-weight: 700;
      font-size: 13px;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      transition: opacity 0.15s, transform 0.1s;
    }
    .btn:active { transform: scale(0.97); }
    .btn-primary { background: linear-gradient(135deg, #9333ea, #7c3aed); color: #fff; }
    .btn-dark { background: var(--card2); color: var(--text); border: 1px solid var(--border); }
    .btn-green { background: rgba(16, 185, 129, 0.18); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); }
    .btn-rose { background: rgba(244, 63, 94, 0.16); color: #fb7185; border: 1px solid rgba(244, 63, 94, 0.35); }
    .btn-amber { background: rgba(245, 158, 11, 0.16); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.35); }
    .btn-sm { padding: 7px 10px; font-size: 12px; border-radius: 9px; }
    .w-full { width: 100%; }

    /* TOP BAR */
    .topbar {
      position: sticky; top: 0; z-index: 30;
      background: rgba(7, 9, 20, 0.9);
      backdrop-filter: blur(14px);
      border-bottom: 1px solid var(--border);
      padding: 12px 16px;
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
    }
    .brand { display: flex; align-items: center; gap: 10px; }
    .brand-icon {
      width: 34px; height: 34px; border-radius: 10px;
      background: linear-gradient(135deg, #9333ea, #ec4899);
      display: flex; align-items: center; justify-content: center; font-size: 17px;
    }
    .container { max-width: 960px; margin: 0 auto; padding: 14px; }

    /* KPI GRID */
    .kpi-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-bottom: 14px; }
    @media (min-width: 640px) { .kpi-grid { grid-template-columns: repeat(4, 1fr); } }
    .kpi {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 12px 14px;
    }
    .kpi-label { font-size: 11px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.4px; }
    .kpi-val { font-size: 22px; font-weight: 900; margin-top: 4px; font-variant-numeric: tabular-nums; }

    /* CARDS */
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 14px;
      margin-bottom: 10px;
    }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .pill {
      display: inline-flex; align-items: center; gap: 4px;
      padding: 3px 9px; border-radius: 999px; font-size: 11px; font-weight: 700;
    }
    .pill-active { background: rgba(16, 185, 129, 0.15); color: #34d399; border: 1px solid rgba(16, 185, 129, 0.35); }
    .pill-blocked { background: rgba(244, 63, 94, 0.15); color: #fb7185; border: 1px solid rgba(244, 63, 94, 0.35); }
    .pill-expired { background: rgba(245, 158, 11, 0.15); color: #fbbf24; border: 1px solid rgba(245, 158, 11, 0.35); }
    .pill-info { background: rgba(34, 211, 238, 0.14); color: #67e8f9; border: 1px solid rgba(34, 211, 238, 0.3); }
    .pill-purple { background: rgba(147, 51, 234, 0.18); color: #d8b4fe; border: 1px solid rgba(147, 51, 234, 0.35); }

    .filters { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; }
    .filters .input { flex: 1; min-width: 170px; padding: 10px 12px; }
    .chip-row { display: flex; gap: 6px; overflow-x: auto; padding-bottom: 4px; margin-bottom: 12px; }
    .chip {
      white-space: nowrap; padding: 6px 12px; border-radius: 999px; font-size: 12px; font-weight: 700;
      background: var(--card); color: var(--muted); border: 1px solid var(--border); cursor: pointer;
    }
    .chip.active { background: var(--purple); color: #fff; border-color: var(--purple-light); }

    /* BOTTOM NAV */
    .bottom-nav {
      position: fixed; bottom: 0; left: 0; right: 0; z-index: 40;
      background: rgba(10, 14, 27, 0.96);
      backdrop-filter: blur(16px);
      border-top: 1px solid var(--border);
      display: grid; grid-template-columns: repeat(5, 1fr);
      padding: 6px 4px calc(6px + env(safe-area-inset-bottom));
    }
    .nav-btn {
      background: none; border: none; color: var(--muted);
      display: flex; flex-direction: column; align-items: center; gap: 3px;
      padding: 6px 2px; font-size: 10px; font-weight: 700; cursor: pointer;
    }
    .nav-btn .ico { font-size: 19px; line-height: 1; }
    .nav-btn.active { color: var(--purple-light); }

    /* MODAL */
    .modal-bg {
      position: fixed; inset: 0; z-index: 60;
      background: rgba(2, 6, 23, 0.82); backdrop-filter: blur(8px);
      display: flex; align-items: flex-end; justify-content: center; padding: 0;
    }
    @media (min-width: 640px) { .modal-bg { align-items: center; padding: 16px; } }
    .modal {
      width: 100%; max-width: 520px; max-height: 92vh; overflow-y: auto;
      background: var(--card); border: 1px solid var(--border);
      border-radius: 22px 22px 0 0; padding: 20px 18px 26px;
    }
    @media (min-width: 640px) { .modal { border-radius: 22px; } }
    .field { margin-bottom: 12px; }
    .field label { display: block; font-size: 11px; font-weight: 700; color: var(--muted); margin-bottom: 5px; text-transform: uppercase; }
    .grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }

    /* TOAST */
    #toast {
      position: fixed; top: 16px; left: 50%; transform: translateX(-50%); z-index: 99;
      padding: 10px 16px; border-radius: 12px; font-size: 13px; font-weight: 700;
      background: #1e293b; color: #fff; border: 1px solid var(--purple-light);
      box-shadow: 0 12px 35px rgba(0,0,0,0.6); max-width: 92vw; text-align: center;
    }
    .text-muted { color: var(--muted); font-size: 12px; }
    .divider { height: 1px; background: var(--border); margin: 12px 0; }
  </style>
</head>
<body>
  <div id="toast" class="hidden"></div>

  <!-- LOGIN SCREEN -->
  <div id="login-screen">
    <div class="login-card">
      <div class="logo-badge">⚡</div>
      <h1 style="text-align:center;font-size:20px;font-weight:900;">PuniLive Command Center</h1>
      <p style="text-align:center;font-size:12px;color:var(--muted);margin:6px 0 20px;">
        Acceso maestro móvil · Licencias, Streamers, Monedas y Control Total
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
        <div>
          <div style="font-weight:900;font-size:14px;line-height:1.1;">PuniLive Admin</div>
          <div id="topbar-sub" style="font-size:10px;color:var(--muted);">Conectado en vivo</div>
        </div>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-dark btn-sm" onclick="refreshAll()" title="Refrescar">🔄</button>
        <button class="btn btn-primary btn-sm" onclick="openCreateModal()">+ Licencia</button>
      </div>
    </div>

    <div class="container">
      <!-- TAB 1: LICENCIAS -->
      <section id="tab-licenses">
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
          <button class="chip active" data-filter="all" onclick="setLicFilter('all', this)">Todas</button>
          <button class="chip" data-filter="active" onclick="setLicFilter('active', this)">✅ Activas</button>
          <button class="chip" data-filter="blocked" onclick="setLicFilter('blocked', this)">🚫 Bloqueadas</button>
          <button class="chip" data-filter="expired" onclick="setLicFilter('expired', this)">⌛ Vencidas</button>
          <button class="chip" data-filter="paypal" onclick="setLicFilter('paypal', this)">🅿️ PayPal</button>
        </div>

        <div id="licenses-list"></div>
      </section>

      <!-- TAB 2: STREAMERS & MONEDAS -->
      <section id="tab-streamers" class="hidden">
        <div class="kpi-grid">
          <div class="kpi"><div class="kpi-label">Monedas Tot.</div><div id="kpi-coins" class="kpi-val" style="color:var(--amber)">0</div></div>
          <div class="kpi"><div class="kpi-label">USD Estimado</div><div id="kpi-usd" class="kpi-val" style="color:var(--green)">$0</div></div>
          <div class="kpi"><div class="kpi-label">Total Lives</div><div id="kpi-streams" class="kpi-val" style="color:var(--purple-light)">0</div></div>
          <div class="kpi"><div class="kpi-label">Streamers</div><div id="kpi-streamers" class="kpi-val" style="color:var(--cyan)">0</div></div>
        </div>
        <div class="filters">
          <input id="streamer-search" class="input" placeholder="Buscar @streamer o titular..." oninput="renderStreamers()" />
        </div>
        <div id="streamers-list"></div>
      </section>

      <!-- TAB 3: LIVES RECIENTES -->
      <section id="tab-lives" class="hidden">
        <div class="row" style="margin-bottom:12px;">
          <h2 style="font-size:16px;font-weight:900;">📡 Historial de Lives</h2>
          <span id="live-now-badge" class="pill pill-active">0 en vivo ahora</span>
        </div>
        <div id="lives-list"></div>
      </section>

      <!-- TAB 4: JUEGOS (SIN SUBIR ARCHIVOS) -->
      <section id="tab-games" class="hidden">
        <div class="row" style="margin-bottom:12px;">
          <div>
            <h2 style="font-size:16px;font-weight:900;">🎮 Catálogo de Juegos</h2>
            <div class="text-muted">Activa u oculta juegos al instante (la carga de archivos queda en Manager PC)</div>
          </div>
        </div>
        <div id="games-list"></div>
      </section>

      <!-- TAB 5: CONTROL MAESTRO -->
      <section id="tab-system" class="hidden">
        <div class="card">
          <h3 style="font-size:15px;font-weight:900;margin-bottom:6px;">🛡️ Versión Mínima Obligatoria</h3>
          <p class="text-muted" style="margin:0 0 12px;">Cualquier PuniLive inferior a esta versión será bloqueado automáticamente pidiendo actualizar.</p>
          <div style="display:flex;gap:8px;">
            <input id="sys-min-version" class="input mono" placeholder="2.7.0" />
            <button class="btn btn-primary" onclick="saveMinVersion()">Guardar</button>
          </div>
        </div>

        <div class="card">
          <h3 style="font-size:15px;font-weight:900;margin-bottom:6px;color:#fb7185;">⚡ Kill Switch Versiones Viejas</h3>
          <p class="text-muted" style="margin:0 0 12px;">Marca todas las licencias del viejo archivo <code>licenses.json</code> como bloqueadas para tumbar copias antiguas (no afecta tu base <code>licenses_v2.json</code>).</p>
          <button class="btn btn-rose w-full" onclick="triggerLegacyKillSwitch()">⚡ Ejecutar Kill Switch en licenses.json viejo</button>
        </div>

        <div class="card" id="email-card">
          <h3 style="font-size:15px;font-weight:900;margin-bottom:6px;">✉️ Enviar Licencia por Correo</h3>
          <p class="text-muted" style="margin:0 0 12px;">Requiere variable secreta <code>RESEND_API_KEY</code> en Cloudflare.</p>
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
      <button class="nav-btn active" data-tab="licenses" onclick="switchTab('licenses', this)"><span class="ico">🔑</span><span>Licencias</span></button>
      <button class="nav-btn" data-tab="streamers" onclick="switchTab('streamers', this)"><span class="ico">🪙</span><span>Streamers</span></button>
      <button class="nav-btn" data-tab="lives" onclick="switchTab('lives', this)"><span class="ico">📡</span><span>Lives</span></button>
      <button class="nav-btn" data-tab="games" onclick="switchTab('games', this)"><span class="ico">🎮</span><span>Juegos</span></button>
      <button class="nav-btn" data-tab="system" onclick="switchTab('system', this)"><span class="ico">⚙️</span><span>Control</span></button>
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
      streamers: [],
      recentLives: [],
      summary: {},
      games: [],
      minVersion: '2.7.0',
      licFilter: 'all',
      hasResend: false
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

    function toDateInput(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      if (isNaN(d.getTime())) return '';
      return d.toISOString().slice(0, 10);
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

    function switchTab(name, btn) {
      for (const id of ['licenses', 'streamers', 'lives', 'games', 'system']) {
        document.getElementById('tab-' + id).classList.toggle('hidden', id !== name);
      }
      document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
      if (btn) btn.classList.add('active');
      window.scrollTo(0, 0);
    }

    function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
    function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

    async function refreshAll() {
      document.getElementById('topbar-sub').textContent = 'Sincronizando con GitHub...';
      try {
        const data = await api('/api/admin/overview');
        if (!data.ok) { toast(data.error || 'Error cargando datos', true); return; }
        state.licenses = data.licenses || [];
        state.streamers = data.analytics?.streamers || [];
        state.recentLives = data.analytics?.recentLives || [];
        state.summary = data.analytics?.summary || {};
        state.games = data.games || [];
        state.minVersion = data.minVersion || '2.7.0';

        document.getElementById('sys-min-version').value = state.minVersion;
        document.getElementById('topbar-sub').textContent = \`Base: \${data.licensesPath} · min v\${state.minVersion}\`;

        renderKpis();
        renderLicenses();
        renderStreamers();
        renderLives();
        renderGames();
      } catch (e) {
        toast('Error: ' + e.message, true);
      }
    }

    function renderKpis() {
      const lics = state.licenses;
      document.getElementById('kpi-lic-total').textContent = lics.length;
      document.getElementById('kpi-lic-active').textContent = lics.filter(l => l.effectiveStatus === 'active').length;
      document.getElementById('kpi-lic-hwid').textContent = lics.filter(l => l.boundHwid).length;
      document.getElementById('kpi-lic-issues').textContent = lics.filter(l => l.effectiveStatus !== 'active').length;

      const s = state.summary;
      document.getElementById('kpi-coins').textContent = fmtNum(s.totalCoins);
      document.getElementById('kpi-usd').textContent = '$' + fmtNum(s.totalUsd);
      document.getElementById('kpi-streams').textContent = fmtNum(s.totalStreams);
      document.getElementById('kpi-streamers').textContent = fmtNum(s.totalStreamers);
      document.getElementById('live-now-badge').textContent = \`\${s.activeLiveNow || 0} en vivo ahora\`;
    }

    function setLicFilter(f, btn) {
      state.licFilter = f;
      document.querySelectorAll('#lic-filter-chips .chip').forEach(c => c.classList.remove('active'));
      if (btn) btn.classList.add('active');
      renderLicenses();
    }

    function renderLicenses() {
      const q = (document.getElementById('lic-search').value || '').toLowerCase().trim();
      const filtered = state.licenses.filter(l => {
        if (state.licFilter === 'paypal' && !l.isPaypal && l.paymentMethod !== 'PAYPAL') return false;
        if (['active', 'blocked', 'expired'].includes(state.licFilter) && l.effectiveStatus !== state.licFilter) return false;
        if (!q) return true;
        return [l.key, l.holder, l.contact, l.plan, l.boundHwid, l.boundHost, l.notes, l.telemetry?.lastTiktokUser]
          .some(v => v && String(v).toLowerCase().includes(q));
      });

      const container = document.getElementById('licenses-list');
      if (filtered.length === 0) {
        container.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">No hay licencias que coincidan.</div>';
        return;
      }

      container.innerHTML = filtered.map(l => {
        const pillCls = l.effectiveStatus === 'active' ? 'pill-active' : (l.effectiveStatus === 'blocked' ? 'pill-blocked' : 'pill-expired');
        const pillTxt = l.effectiveStatus === 'active' ? 'Activa' : (l.effectiveStatus === 'blocked' ? 'Bloqueada' : 'Vencida');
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
              <button class="btn btn-dark btn-sm" onclick="copyText('\${esc(l.key)}')">📋 Copiar</button>
              <button class="btn btn-dark btn-sm" onclick="openEditModal('\${esc(l.key)}')">✏️ Días/Editar</button>
              <button class="btn \${toggleCls} btn-sm" onclick="quickToggle('\${esc(l.key)}', '\${l.effectiveStatus}')">\${toggleLabel}</button>
              \${l.boundHwid ? \`<button class="btn btn-amber btn-sm" onclick="quickResetHwid('\${esc(l.key)}')">🔓 Soltar PC</button>\` : ''}
            </div>
          </div>
        \`;
      }).join('');
    }

    function copyText(text) {
      navigator.clipboard?.writeText(text).then(() => toast('📋 Copiado: ' + text)).catch(() => toast(text));
    }

    async function quickToggle(key, currentEffStatus) {
      const nextStatus = currentEffStatus === 'blocked' ? 'active' : 'blocked';
      toast('Actualizando ' + key + '...');
      const res = await api('/api/admin/licenses/' + encodeURIComponent(key), {
        method: 'PUT',
        body: JSON.stringify({ status: nextStatus })
      });
      if (res.ok) {
        toast(\`\${key} -> \${nextStatus === 'blocked' ? '🚫 BLOQUEADA' : '✅ ACTIVA'}\`);
        await refreshAll();
      } else toast(res.error || 'Error', true);
    }

    async function quickResetHwid(key) {
      if (!confirm('¿Liberar la PC vinculada (HWID) de ' + key + '?')) return;
      const res = await api('/api/admin/licenses/' + encodeURIComponent(key), {
        method: 'PUT',
        body: JSON.stringify({ resetHwid: true })
      });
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
      if (res.ok) {
        closeModal('modal-create');
        copyText(res.license.key);
        toast('✅ Creada y copiada: ' + res.license.key);
        await refreshAll();
      } else toast(res.error || 'Error', true);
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

    function renderStreamers() {
      const q = (document.getElementById('streamer-search').value || '').toLowerCase().trim();
      const list = state.streamers.filter(s => !q || s.handle.toLowerCase().includes(q) || s.holder.toLowerCase().includes(q) || s.keys.some(k => k.toLowerCase().includes(q)));
      const el = document.getElementById('streamers-list');
      if (list.length === 0) {
        el.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">Sin telemetría de streamers aún.</div>';
        return;
      }
      el.innerHTML = list.map((s, idx) => \`
        <div class="card" style="cursor:pointer;" onclick="openStreamerDetail('\${esc(s.handle)}')">
          <div class="row" style="margin-bottom:6px;">
            <div>
              <span style="font-weight:900;color:var(--purple-light);margin-right:6px;">#\${idx + 1}</span>
              <span style="font-weight:900;font-size:15px;color:var(--cyan);">\${esc(s.handle)}</span>
            </div>
            <span class="pill pill-active">🪙 \${fmtNum(s.totalCoins)} ($\${fmtNum(s.totalUsd)})</span>
          </div>
          <div class="text-muted" style="margin-bottom:4px;">👤 \${esc(s.holder)} · 📡 \${s.totalStreams} lives · 🎁 \${fmtNum(s.totalGifts)} regalos · ❤️ \${fmtNum(s.totalLikes)} likes</div>
          <div class="text-muted mono" style="font-size:11px;">🔑 \${esc(s.keys.join(', '))}</div>
        </div>
      \`).join('');
    }

    function openStreamerDetail(handle) {
      const s = state.streamers.find(x => x.handle === handle);
      if (!s) return;
      document.getElementById('st-handle').textContent = s.handle;
      document.getElementById('st-holder').textContent = \`\${s.holder} · \${s.keys.join(', ')}\`;
      document.getElementById('st-body').innerHTML = \`
        <div class="kpi-grid" style="grid-template-columns:1fr 1fr;">
          <div class="kpi"><div class="kpi-label">Monedas</div><div class="kpi-val" style="color:var(--amber);font-size:18px;">🪙 \${fmtNum(s.totalCoins)}</div></div>
          <div class="kpi"><div class="kpi-label">USD Aprox</div><div class="kpi-val" style="color:var(--green);font-size:18px;">$\${fmtNum(s.totalUsd)}</div></div>
          <div class="kpi"><div class="kpi-label">Lives</div><div class="kpi-val" style="font-size:18px;">\${s.totalStreams}</div></div>
          <div class="kpi"><div class="kpi-label">Likes</div><div class="kpi-val" style="color:#fb7185;font-size:18px;">\${fmtNum(s.totalLikes)}</div></div>
        </div>
        <h4 style="margin:10px 0 8px;font-size:13px;">📡 Últimos Directos (\${s.streams.length})</h4>
        \${s.streams.slice(0, 25).map(st => \`
          <div class="card" style="background:#0a0e1b;padding:10px;">
            <div class="row">
              <span style="font-weight:800;font-size:12px;">🎮 \${esc(st.activeGame)}</span>
              <span class="pill pill-info">🪙 \${fmtNum(st.coins)} ($\${st.usd})</span>
            </div>
            <div class="text-muted" style="margin-top:4px;font-size:11px;">
              \${st.connectedAt ? new Date(st.connectedAt).toLocaleString('es-ES') : ''} · ⏱️ \${st.durationMin} min · 🎁 \${fmtNum(st.gifts)} · ❤️ \${fmtNum(st.likes)}
            </div>
          </div>
        \`).join('')}
      \`;
      openModal('modal-streamer');
    }

    function renderLives() {
      const el = document.getElementById('lives-list');
      if (state.recentLives.length === 0) {
        el.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">No hay directos registrados aún.</div>';
        return;
      }
      el.innerHTML = state.recentLives.map(l => \`
        <div class="card">
          <div class="row" style="margin-bottom:4px;">
            <span style="font-weight:900;color:var(--cyan);">\${esc(l.tiktokUsername)}</span>
            \${l.isLiveNow ? '<span class="pill pill-active">🔴 EN VIVO</span>' : \`<span class="pill pill-info">🪙 \${fmtNum(l.coins)} ($\${l.usd})</span>\`}
          </div>
          <div style="font-size:12px;font-weight:700;margin-bottom:4px;">🎮 \${esc(l.activeGame)} · 👤 \${esc(l.holder)}</div>
          <div class="text-muted" style="font-size:11px;">
            \${l.connectedAt ? new Date(l.connectedAt).toLocaleString('es-ES') : ''} · ⏱️ \${l.durationMin}m · 🪙 \${fmtNum(l.coins)} · 🎁 \${fmtNum(l.gifts)} · ❤️ \${fmtNum(l.likes)}
          </div>
        </div>
      \`).join('');
    }

    function renderGames() {
      const el = document.getElementById('games-list');
      if (state.games.length === 0) {
        el.innerHTML = '<div class="card text-muted" style="text-align:center;padding:28px;">Catálogo vacío.</div>';
        return;
      }
      el.innerHTML = state.games.map(g => {
        const active = g.enabled !== false && g.active !== false && g.status !== 'inactive';
        return \`
          <div class="card">
            <div class="row">
              <div>
                <div style="font-weight:900;font-size:14px;">\${esc(g.name || g.id)}</div>
                <div class="text-muted mono" style="font-size:11px;">\${esc(g.id)} · v\${esc(g.version || '1.0.0')}</div>
              </div>
              <button class="btn \${active ? 'btn-green' : 'btn-rose'} btn-sm" onclick="toggleGame('\${esc(g.id)}', \${!active})">
                \${active ? '✅ Visible' : '🙈 Oculto'}
              </button>
            </div>
          </div>
        \`;
      }).join('');
    }

    async function toggleGame(gameId, nextEnabled) {
      toast('Actualizando juego...');
      const res = await api('/api/admin/games/' + encodeURIComponent(gameId), {
        method: 'PUT',
        body: JSON.stringify({ enabled: nextEnabled })
      });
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

    // Check existing session on load
    (async () => {
      try {
        const s = await api('/api/admin/session');
        state.hasResend = Boolean(s.hasResend);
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
