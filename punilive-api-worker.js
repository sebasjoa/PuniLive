/**
 * ============================================================================
 * PUNILIVE SECURE LICENSE & GAMES GATEWAY (Cloudflare Worker)
 * ============================================================================
 * Ruta sugerida en Cloudflare: punilive.net/api/*
 *
 * VARIABLES SECRETAS REQUERIDAS EN CLOUDFLARE DASHBOARD:
 *   Settings -> Variables and Secrets -> Add (Type: Secret)
 *     1. GITHUB_TOKEN   = Tu nuevo Personal Access Token de GitHub (Contents: Read & Write)
 *     2. SESSION_SECRET = Clave aleatoria larga para firmar tokens de sesión HMAC-SHA256
 *
 * VARIABLES OPCIONALES (Plain text):
 *     - GITHUB_REPO     = "sebasjoa/Punitool" (por defecto)
 *     - LICENSES_PATH   = "licenses_v2.json" (por defecto)
 *     - MIN_APP_VERSION = "2.7.0" (por defecto)
 * ============================================================================
 */

const DEFAULT_REPO = 'sebasjoa/Punitool';
const DEFAULT_LICENSES_PATH = 'licenses_v2.json';
const DEFAULT_MIN_VERSION = '2.7.0';
const SESSION_TTL_MS = 20 * 60 * 1000; // 20 minutos (se renueva automáticamente cada 3 min)

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Puni-Version, X-Puni-Hwid',
  'Cache-Control': 'no-store, no-cache, must-revalidate'
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS
    }
  });
}

function getRepo(env) {
  return (env && env.GITHUB_REPO) ? env.GITHUB_REPO.trim() : DEFAULT_REPO;
}

function getLicensesPath(env) {
  return (env && env.LICENSES_PATH) ? env.LICENSES_PATH.trim() : DEFAULT_LICENSES_PATH;
}

function ghHeaders(env, accept = 'application/vnd.github.v3+json') {
  return {
    'Authorization': `token ${env.GITHUB_TOKEN}`,
    'User-Agent': 'PuniLive-Cloudflare-Gateway/2.7',
    'Accept': accept,
    'Cache-Control': 'no-cache'
  };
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
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function base64UrlEncode(bytesOrStr) {
  const b64 = typeof bytesOrStr === 'string'
    ? utf8ToBase64(bytesOrStr)
    : btoa(String.fromCharCode(...new Uint8Array(bytesOrStr)));
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlDecodeToStr(b64url) {
  let b64 = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return base64ToUtf8(b64);
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').replace(/^v/i, '').split('.').map(n => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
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

async function signSessionToken(payloadObj, secret) {
  const body = base64UrlEncode(JSON.stringify(payloadObj));
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return `${body}.${base64UrlEncode(sig)}`;
}

async function verifySessionToken(token, secret) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [body, sigB64] = parts;

  try {
    const key = await importHmacKey(secret);
    let b64 = sigB64.replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const rawSig = atob(b64);
    const sigBytes = new Uint8Array(rawSig.length);
    for (let i = 0; i < rawSig.length; i++) sigBytes[i] = rawSig.charCodeAt(i);

    const ok = await crypto.subtle.verify('HMAC', key, sigBytes, new TextEncoder().encode(body));
    if (!ok) return null;

    const payload = JSON.parse(base64UrlDecodeToStr(body));
    if (!payload || !payload.key || !payload.hwid || !payload.exp) return null;
    if (Date.now() > Number(payload.exp)) return null;
    return payload;
  } catch {
    return null;
  }
}

async function requireValidSession(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  return await verifySessionToken(match[1].trim(), env.SESSION_SECRET);
}

async function fetchGitHubJsonFile(env, filePath) {
  const repo = getRepo(env);
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${repo}/contents/${encodedPath}?t=${Date.now()}`;
  const resp = await fetch(url, { headers: ghHeaders(env) });
  if (!resp.ok) {
    return { ok: false, status: resp.status };
  }
  const data = await resp.json();
  const text = base64ToUtf8(data.content);
  return { ok: true, sha: data.sha, data: JSON.parse(text), path: filePath };
}

async function saveGitHubJsonFile(env, filePath, jsonObj, sha, commitMessage) {
  const repo = getRepo(env);
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  const url = `https://api.github.com/repos/${repo}/contents/${encodedPath}`;
  const payload = {
    message: commitMessage,
    content: utf8ToBase64(JSON.stringify(jsonObj, null, 2)),
    branch: 'main'
  };
  if (sha) payload.sha = sha;

  const resp = await fetch(url, {
    method: 'PUT',
    headers: {
      ...ghHeaders(env),
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload)
  });

  if (!resp.ok) return { ok: false, status: resp.status };
  const result = await resp.json();
  return { ok: true, sha: result?.content?.sha || sha };
}

async function loadLicensesDb(env) {
  const primary = getLicensesPath(env);
  let res = await fetchGitHubJsonFile(env, primary);
  if (!res.ok) {
    res = await fetchGitHubJsonFile(env, `PuniTool 4 Tiktok/${primary}`);
  }
  return res;
}

function sanitizeGameId(raw) {
  const clean = String(raw || '').trim();
  if (!clean || !/^[a-zA-Z0-9._-]+$/.test(clean) || clean.includes('..')) return null;
  return clean;
}

function sanitizeRelativePath(raw) {
  const clean = String(raw || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!clean || clean.includes('..') || clean.startsWith('.') || /[\x00-\x1f]/.test(clean)) return null;
  return clean;
}

// ============================================================================
// ROUTE 1: POST /api/license/verify
// ============================================================================
async function handleLicenseVerify(request, env) {
  let body = {};
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ valid: false, status: 'invalid', message: 'Solicitud inválida.' }, 400);
  }

  const cleanKey = String(body.licenseKey || '').trim().toUpperCase();
  const hwid = String(body.hwid || '').trim();
  const hostname = String(body.hostname || 'PC').trim().slice(0, 64);
  const platform = String(body.platform || 'win32').trim().slice(0, 32);
  const arch = String(body.arch || 'x64').trim().slice(0, 16);
  const osUser = String(body.osUser || 'user').trim().slice(0, 64);
  const appVersion = String(body.appVersion || '0.0.0').trim();
  const tiktokUser = body.tiktokUser ? String(body.tiktokUser).trim().slice(0, 64) : null;
  const action = String(body.action || 'VERIFY').trim().toUpperCase();

  if (!cleanKey) {
    return jsonResponse({ valid: false, status: 'invalid', message: 'Debes ingresar una clave de licencia.' }, 400);
  }
  if (!hwid || hwid.length < 6) {
    return jsonResponse({ valid: false, status: 'invalid', message: 'Identificador de equipo (HWID) inválido.' }, 400);
  }

  const dbRes = await loadLicensesDb(env);
  if (!dbRes.ok || !dbRes.data || !Array.isArray(dbRes.data.licenses)) {
    return jsonResponse({
      valid: false,
      status: 'server_error',
      message: 'No se pudo consultar la base oficial de licencias. Intenta de nuevo en unos segundos.'
    }, 503);
  }

  const db = dbRes.data;
  const minVersion = db.minVersion || env.MIN_APP_VERSION || DEFAULT_MIN_VERSION;
  if (appVersion && compareSemver(appVersion, minVersion) < 0) {
    return jsonResponse({
      valid: false,
      status: 'outdated_version',
      minVersion,
      message: `Esta versión de PuniLive (${appVersion}) ya no es compatible. Descarga la versión oficial ${minVersion} o superior en https://punilive.net`
    }, 426);
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const found = db.licenses.find(l => String(l.key || '').trim().toUpperCase() === cleanKey);

  if (!found) {
    return jsonResponse({
      valid: false,
      status: 'invalid',
      message: 'La clave ingresada no existe o fue eliminada del registro oficial de PuniLive.'
    }, 403);
  }

  const rawStatus = String(found.status || '').trim().toLowerCase();
  if (rawStatus === 'blocked' || rawStatus === 'revoked' || rawStatus === 'disabled' || rawStatus === 'suspended') {
    return jsonResponse({
      valid: false,
      status: 'blocked',
      message: 'Esta licencia ha sido BLOQUEADA o DESACTIVADA por el administrador.'
    }, 403);
  }

  if (rawStatus === 'expired') {
    return jsonResponse({
      valid: false,
      status: 'expired',
      message: found.expiresAt
        ? `Esta licencia EXPIRÓ el ${new Date(found.expiresAt).toLocaleDateString('es-ES')}. Renueva tu suscripción en punilive.net.`
        : 'Esta licencia se encuentra VENCIDA.'
    }, 403);
  }

  if (rawStatus !== 'active') {
    return jsonResponse({
      valid: false,
      status: rawStatus || 'inactive',
      message: `Licencia no activa (estado: ${found.status || 'inactiva'}). Contacta con soporte.`
    }, 403);
  }

  // Verificar expiración con el reloj del servidor de Cloudflare
  const planLower = String(found.plan || '').toLowerCase();
  const isLifetimePlan = planLower.includes('lifetime') || planLower.includes('vitalicia') || planLower.includes('permanente');
  const expStr = found.expiresAt || found.licenseEndDate || null;
  let dbDirty = false;

  if (expStr) {
    const expMs = new Date(expStr).getTime();
    if (Number.isNaN(expMs) || expMs <= nowMs) {
      found.status = 'expired';
      db.updatedAt = nowIso;
      await saveGitHubJsonFile(env, dbRes.path, db, dbRes.sha, `audit(api): mark expired license ${cleanKey}`).catch(() => {});
      return jsonResponse({
        valid: false,
        status: 'expired',
        message: `Esta licencia EXPIRÓ el ${new Date(expMs || nowMs).toLocaleDateString('es-ES')}. Renueva tu suscripción en punilive.net.`
      }, 403);
    }
  } else if (!isLifetimePlan && (!found.durationDays || Number(found.durationDays) <= 0)) {
    return jsonResponse({
      valid: false,
      status: 'expired',
      message: 'Esta licencia no tiene vigencia configurada. Contacta con soporte.'
    }, 403);
  }

  // Verificar bloqueo de equipo (HWID)
  const boundHwid =
    (found.boundDevice && typeof found.boundDevice === 'object' ? found.boundDevice.hwid : null) ||
    (typeof found.boundDevice === 'string' ? found.boundDevice : null) ||
    found.lockedHwid ||
    found.hwid ||
    null;

  if (boundHwid && String(boundHwid).trim() !== '' && String(boundHwid).trim() !== hwid) {
    const boundHost = found.boundDevice?.hostname || found.hostname || 'otra computadora';
    return jsonResponse({
      valid: false,
      status: 'device_mismatch',
      message: `ACCESO DENEGADO (Bloqueo de Equipo): Esta clave ya está vinculada a '${boundHost}' (${boundHwid}).`
    }, 403);
  }

  // Primera activación: iniciar fecha si no tenía firstActivatedAt
  if (!found.firstActivatedAt) {
    found.firstActivatedAt = nowIso;
    found.licenseStartDate = found.licenseStartDate || nowIso;
    if (!found.expiresAt) {
      let durationDays = Number(found.durationDays) || 30;
      if (isLifetimePlan || durationDays >= 3000) {
        found.expiresAt = '2035-12-31T23:59:59.000Z';
        found.licenseEndDate = '2035-12-31T23:59:59.000Z';
        found.durationDays = 0;
      } else {
        const expDate = new Date(nowMs + durationDays * 24 * 60 * 60 * 1000);
        found.expiresAt = expDate.toISOString();
        found.licenseEndDate = found.expiresAt;
        found.durationDays = durationDays;
      }
    }
    dbDirty = true;
  }

  // Vincular HWID si estaba libre
  if (!boundHwid) {
    found.boundDevice = { hwid, hostname, platform, arch, user: osUser, boundAt: nowIso };
    found.lockedHwid = hwid;
    dbDirty = true;
  }

  // Registrar auditoría en activación o conexión a TikTok Live (no en cada heartbeat silencioso)
  if (action === 'ACTIVATE' || action === 'TIKTOK_CONNECT') {
    found.lastLogin = nowIso;
    if (tiktokUser) found.lastUser = tiktokUser;
    if (!Array.isArray(found.sessionHistory)) found.sessionHistory = [];
    found.sessionHistory.unshift({
      timestamp: nowIso,
      hwid,
      hostname,
      osUser,
      tiktokUser: tiktokUser || found.lastUser || null,
      action,
      appVersion
    });
    if (found.sessionHistory.length > 50) {
      found.sessionHistory = found.sessionHistory.slice(0, 50);
    }
    dbDirty = true;
  }

  if (dbDirty) {
    db.updatedAt = nowIso;
    await saveGitHubJsonFile(env, dbRes.path, db, dbRes.sha, `audit(api): ${action.toLowerCase()} ${cleanKey} [${nowIso}]`).catch(() => {});
  }

  const finalExpStr = found.expiresAt || found.licenseEndDate || '2035-12-31T23:59:59.000Z';
  const daysRemaining = Math.max(0, Math.ceil((new Date(finalExpStr).getTime() - nowMs) / (1000 * 60 * 60 * 24)));

  const sessionToken = await signSessionToken(
    {
      key: found.key,
      hwid,
      iat: nowMs,
      exp: nowMs + SESSION_TTL_MS
    },
    env.SESSION_SECRET
  );

  return jsonResponse({
    valid: true,
    success: true,
    status: 'valid',
    sessionToken,
    sessionExpiresAt: nowMs + SESSION_TTL_MS,
    serverTime: nowIso,
    license_key: found.key,
    holder: found.holder || 'Streamer PuniLive',
    user_name: found.holder || 'Streamer PuniLive',
    plan: found.plan || 'Creator Pro',
    days_remaining: daysRemaining,
    firstActivatedAt: found.firstActivatedAt,
    durationDays: found.durationDays,
    licenseStartDate: found.licenseStartDate || found.createdAt || nowIso,
    licenseEndDate: finalExpStr,
    expiresAt: finalExpStr,
    boundHwid: hwid,
    totalStreamConnections: Number(found.totalStreamConnections || 0),
    lifetimeSummary: found.lifetimeSummary || {
      approxCoins: 0,
      approxGiftsCount: 0,
      approxLikes: 0,
      approxShares: 0,
      approxComments: 0,
      approxFollows: 0
    }
  });
}

// ============================================================================
// ROUTE 2: POST /api/license/telemetry (requiere sessionToken válido)
// ============================================================================
async function handleLicenseTelemetry(request, env) {
  const session = await requireValidSession(request, env);
  if (!session) {
    return jsonResponse({ ok: false, error: 'Sesión de licencia no autorizada o expirada.' }, 401);
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, error: 'Payload inválido.' }, 400);
  }

  const profile = body.profile;
  if (!profile || typeof profile !== 'object') {
    return jsonResponse({ ok: false, error: 'Falta objeto profile.' }, 400);
  }

  const cleanKey = String(session.key).trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '_');
  const safeProfile = {
    ...profile,
    licenseKey: cleanKey,
    updatedAt: new Date().toISOString()
  };

  const remotePath = `license_profiles/${cleanKey}.json`;
  const existing = await fetchGitHubJsonFile(env, remotePath);
  const saved = await saveGitHubJsonFile(
    env,
    remotePath,
    safeProfile,
    existing.ok ? existing.sha : null,
    `stats(api): sync stream profile ${cleanKey} [${safeProfile.updatedAt}]`
  );

  return jsonResponse({ ok: saved.ok });
}

// ============================================================================
// ROUTE 3: GET /api/games/catalog (requiere sessionToken válido)
// ============================================================================
async function handleGamesCatalog(request, env) {
  const session = await requireValidSession(request, env);
  if (!session) {
    return jsonResponse({ ok: false, error: 'Licencia activa requerida para acceder al catálogo.' }, 401);
  }

  let res = await fetchGitHubJsonFile(env, 'PuniTool 4 Tiktok/games_catalog.json');
  if (!res.ok) {
    res = await fetchGitHubJsonFile(env, 'games_catalog.json');
  }
  if (!res.ok) {
    return jsonResponse({ ok: false, error: 'Catálogo no disponible temporalmente.' }, 502);
  }

  return jsonResponse(res.data, 200);
}

// ============================================================================
// ROUTE 4: GET /api/games/tree?gameId=<id> (requiere sessionToken válido)
// Si gameId es omitido o "all", devuelve el árbol completo de todos los juegos
// ============================================================================
async function handleGamesTree(request, env, url) {
  const session = await requireValidSession(request, env);
  if (!session) {
    return jsonResponse({ ok: false, error: 'Licencia activa requerida.' }, 401);
  }

  const rawGameId = url.searchParams.get('gameId');
  const repo = getRepo(env);
  const treeResp = await fetch(
    `https://api.github.com/repos/${repo}/git/trees/main?recursive=1&t=${Date.now()}`,
    { headers: ghHeaders(env) }
  );
  if (!treeResp.ok) {
    return jsonResponse({ ok: false, error: `Error consultando repositorio (${treeResp.status})` }, 502);
  }

  const treeData = await treeResp.json();
  const entries = treeData.tree || [];

  // Modo lote: devolver todos los juegos en 1 sola llamada
  if (!rawGameId || rawGameId === 'all') {
    const games = {};
    for (const item of entries) {
      if (item.type !== 'blob' || !item.path) continue;
      let rest = null;
      if (item.path.startsWith('PuniTool 4 Tiktok/games/')) {
        rest = item.path.slice('PuniTool 4 Tiktok/games/'.length);
      } else if (item.path.startsWith('games/')) {
        rest = item.path.slice('games/'.length);
      }
      if (!rest) continue;
      const slashIdx = rest.indexOf('/');
      if (slashIdx <= 0) continue;
      const gId = rest.slice(0, slashIdx);
      const rel = rest.slice(slashIdx + 1);
      if (!rel) continue;
      if (!games[gId]) games[gId] = [];
      if (!games[gId].some(f => f.file === rel)) {
        games[gId].push({ file: rel, sha: item.sha, size: item.size || 0 });
      }
    }
    return jsonResponse({ ok: true, sha: treeData.sha || null, games });
  }

  const gameId = sanitizeGameId(rawGameId);
  if (!gameId) {
    return jsonResponse({ ok: false, error: 'gameId inválido.' }, 400);
  }

  const prefixes = [`PuniTool 4 Tiktok/games/${gameId}/`, `games/${gameId}/`];

  let matchedPrefix = null;
  for (const p of prefixes) {
    if (entries.some(item => item.type === 'blob' && item.path.startsWith(p))) {
      matchedPrefix = p;
      break;
    }
  }

  if (!matchedPrefix) {
    return jsonResponse({ ok: true, sha: treeData.sha || null, gameId, files: [] });
  }

  const files = entries
    .filter(item => item.type === 'blob' && item.path.startsWith(matchedPrefix))
    .map(item => ({
      file: item.path.slice(matchedPrefix.length),
      sha: item.sha,
      size: item.size || 0
    }));

  return jsonResponse({ ok: true, sha: treeData.sha || null, gameId, prefix: matchedPrefix, files });
}

// ============================================================================
// ROUTE 5: GET /api/games/file?gameId=<id>&file=<relativePath>[&sha=<blobSha>]
// Soporta archivos > 1 MB (hasta 100 MB) usando Git Blobs API y raw fallback
// ============================================================================
async function handleGamesFile(request, env, url) {
  const session = await requireValidSession(request, env);
  if (!session) {
    return jsonResponse({ ok: false, error: 'Licencia activa requerida.' }, 401);
  }

  const gameId = sanitizeGameId(url.searchParams.get('gameId'));
  const relFile = sanitizeRelativePath(url.searchParams.get('file'));
  const blobSha = String(url.searchParams.get('sha') || '').trim();
  if (!gameId || !relFile) {
    return jsonResponse({ ok: false, error: 'Parámetros de archivo inválidos.' }, 400);
  }

  const repo = getRepo(env);

  // 1. Si viene SHA válido (40 hex), usar Git Blobs API raw (soporta hasta 100 MB, 0% caché)
  if (/^[a-f0-9]{40}$/i.test(blobSha)) {
    const blobResp = await fetch(
      `https://api.github.com/repos/${repo}/git/blobs/${blobSha}`,
      { headers: ghHeaders(env, 'application/vnd.github.v3.raw') }
    );
    if (blobResp.ok) {
      const headers = new Headers(CORS_HEADERS);
      headers.set('Content-Type', blobResp.headers.get('content-type') || 'application/octet-stream');
      return new Response(blobResp.body, { status: 200, headers });
    }
  }

  const candidates = [
    `PuniTool 4 Tiktok/games/${gameId}/${relFile}`,
    `games/${gameId}/${relFile}`
  ];

  // 2. Intentar /contents/ raw (rápido para archivos <= 1 MB)
  for (const remotePath of candidates) {
    const encodedPath = remotePath.split('/').map(encodeURIComponent).join('/');
    const ghResp = await fetch(
      `https://api.github.com/repos/${repo}/contents/${encodedPath}?ref=main`,
      { headers: ghHeaders(env, 'application/vnd.github.v3.raw') }
    );
    if (ghResp.ok) {
      const headers = new Headers(CORS_HEADERS);
      headers.set('Content-Type', ghResp.headers.get('content-type') || 'application/octet-stream');
      return new Response(ghResp.body, { status: 200, headers });
    }
  }

  // 3. Fallback para archivos > 1 MB (cover.png de 4 MB, audio, etc.) vía raw.githubusercontent.com con token
  for (const remotePath of candidates) {
    const encodedPath = remotePath.split('/').map(encodeURIComponent).join('/');
    const rawResp = await fetch(
      `https://raw.githubusercontent.com/${repo}/main/${encodedPath}`,
      { headers: { 'Authorization': `token ${env.GITHUB_TOKEN}`, 'User-Agent': 'PuniLive-API-Gateway/2.7' } }
    );
    if (rawResp.ok) {
      const headers = new Headers(CORS_HEADERS);
      headers.set('Content-Type', rawResp.headers.get('content-type') || 'application/octet-stream');
      return new Response(rawResp.body, { status: 200, headers });
    }
  }

  return jsonResponse({ ok: false, error: 'Archivo de juego no encontrado.' }, 404);
}

// ============================================================================
// ENTRYPOINT PRINCIPAL
// ============================================================================
export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    if (pathname === '/api/health' || pathname === '/') {
      return jsonResponse({
        ok: true,
        service: 'PuniLive Secure License & Games Gateway',
        configured: Boolean(env?.GITHUB_TOKEN && env?.SESSION_SECRET),
        minVersion: env?.MIN_APP_VERSION || DEFAULT_MIN_VERSION,
        serverTime: new Date().toISOString()
      });
    }

    if (!env?.GITHUB_TOKEN || !env?.SESSION_SECRET) {
      return jsonResponse({
        valid: false,
        ok: false,
        status: 'server_misconfigured',
        message: 'Faltan secretos GITHUB_TOKEN o SESSION_SECRET en Cloudflare.'
      }, 500);
    }

    if (pathname === '/api/license/verify' && request.method === 'POST') {
      return await handleLicenseVerify(request, env);
    }

    if (pathname === '/api/license/telemetry' && request.method === 'POST') {
      return await handleLicenseTelemetry(request, env);
    }

    if (pathname === '/api/games/catalog' && request.method === 'GET') {
      return await handleGamesCatalog(request, env);
    }

    if (pathname === '/api/games/tree' && request.method === 'GET') {
      return await handleGamesTree(request, env, url);
    }

    if (pathname === '/api/games/file' && request.method === 'GET') {
      return await handleGamesFile(request, env, url);
    }

    return jsonResponse({ ok: false, error: 'Ruta no encontrada.' }, 404);
  }
};
