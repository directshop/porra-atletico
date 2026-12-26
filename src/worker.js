// Porra Atlético de Madrid Forever — API (Cloudflare Worker + D1)
//
// Las páginas estáticas salen de /public; aquí solo entra /api/*.
// El calendario y los resultados se sincronizan solos con ESPN (cron cada 15 min).

const ATLETI_ESPN_ID = '1068';
const ESPN_SCHEDULE = 'https://site.api.espn.com/apis/site/v2/sports/soccer/all/teams/1068/schedule';

// Puntos por partido. Todo suma: clavar el resultado da 1 + 2 + 4 = 7.
const POINTS = { sign: 1, atleti: 2, exact: 4 };

const COOKIE = 'porra_s';
const SESSION_MAX_AGE = 400 * 24 * 3600; // segundos
const PBKDF2_ITER = 5000; // el plan gratuito da 10 ms de CPU por petición
const MAX_PIN_FAILS = 5;
const LOCK_MS = 15 * 60e3;
const DAY = 24 * 3600e3;

const COMPETITIONS = {
  'esp.1': 'LaLiga',
  'uefa.champions': 'Champions League',
  'esp.copa_del_rey': 'Copa del Rey',
  'esp.super_cup': 'Supercopa de España',
  'uefa.europa': 'Europa League',
  'uefa.super_cup': 'Supercopa de Europa',
  'fifa.cwc': 'Mundial de Clubes',
};

const STAGES = {
  'League Phase': 'Fase liga',
  'Knockout Round Playoffs': 'Playoff',
  'Round of 64': 'Treintaidosavos',
  'Round of 32': 'Dieciseisavos',
  'Round of 16': 'Octavos',
  'Quarterfinals': 'Cuartos',
  'Semifinals': 'Semifinal',
  'Final': 'Final',
  'First Round': 'Primera ronda',
  'Second Round': 'Segunda ronda',
  'Third Round': 'Tercera ronda',
};

const TEAM_NAMES = {
  'Atlético Madrid': 'Atlético de Madrid',
  'Bayern Munich': 'Bayern de Múnich',
  'Celta Vigo': 'Celta',
  'Racing Santander': 'Racing de Santander',
  'Bodo/Glimt': 'Bodø/Glimt',
  'Fenerbahce': 'Fenerbahçe',
  'PSV Eindhoven': 'PSV',
  'VfB Stuttgart': 'Stuttgart',
  'Viking FK': 'Viking',
  'Inter Milan': 'Inter de Milán',
  'AC Milan': 'Milan',
  'Sporting CP': 'Sporting de Portugal',
  'Paris Saint-Germain': 'PSG',
  'Real Betis': 'Betis',
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Error interno. Prueba otra vez en un momento.' }, 500);
    }
  },

  async scheduled(event, env, ctx) {
    ctx.waitUntil(maybeSync(env));
    ctx.waitUntil(cleanUp(env));
  },
};

// ---------------------------------------------------------------- router

async function handleApi(request, env, url) {
  const method = request.method;
  const path = url.pathname.replace(/\/+$/, '');
  let body = {};

  if (method !== 'GET') {
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) throw new HttpError(403, 'Origen no permitido.');
    if (!(request.headers.get('Content-Type') || '').includes('application/json')) {
      throw new HttpError(415, 'Se esperaba JSON.');
    }
    body = await request.json().catch(() => {
      throw new HttpError(400, 'JSON no válido.');
    });
    if (!body || typeof body !== 'object') body = {};
  }

  const me = await currentPlayer(request, env);

  if (path === '/api/me' && method === 'GET') return getMe(env, me);
  if (path === '/api/register' && method === 'POST') return register(request, env, body);
  if (path === '/api/login' && method === 'POST') return login(request, env, body);
  if (path === '/api/logout' && method === 'POST') return logout(request, env);

  if (!me) throw new HttpError(401, 'Tienes que entrar primero.');

  let m;
  if (path === '/api/matches' && method === 'GET') return listMatches(env, me);
  if ((m = path.match(/^\/api\/matches\/(\d+)$/)) && method === 'GET') return matchDetail(env, me, +m[1]);
  if ((m = path.match(/^\/api\/predictions\/(\d+)$/)) && method === 'POST') return savePrediction(env, me, +m[1], body);
  if (path === '/api/ranking' && method === 'GET') return ranking(env, me);
  if ((m = path.match(/^\/api\/players\/(\d+)$/)) && method === 'GET') return playerHistory(env, +m[1]);

  if (path.startsWith('/api/admin')) {
    if (!me.is_admin) throw new HttpError(403, 'Solo para administradores.');
    if (path === '/api/admin' && method === 'GET') return adminState(env);
    if (path === '/api/admin/settings' && method === 'POST') return adminSettings(env, body);
    if (path === '/api/admin/sync' && method === 'POST') return json(await sync(env));
    if (path === '/api/admin/matches' && method === 'POST') return adminCreateMatch(env, body);
    if ((m = path.match(/^\/api\/admin\/matches\/(\d+)$/)) && method === 'POST') return adminUpdateMatch(env, +m[1], body);
    if ((m = path.match(/^\/api\/admin\/players\/(\d+)$/)) && method === 'POST') return adminUpdatePlayer(env, me, +m[1], body);
  }

  throw new HttpError(404, 'No existe.');
}

// ---------------------------------------------------------------- cuentas

async function getMe(env, me) {
  const count = await playerCount(env);
  const code = await getSetting(env, 'group_code');
  return json({
    player: me ? { id: me.id, name: me.name, is_admin: !!me.is_admin } : null,
    setup: count === 0,
    codeSet: !!code,
  });
}

const NAME_TAKEN = 'Ese nombre ya está apuntado. Si eres tú, entra con tu PIN; si no, añade tu apellido o un apodo.';

async function register(request, env, body) {
  const name = cleanName(body.name);
  const pin = cleanPin(body.pin);
  const ip = clientIp(request);
  const count = await playerCount(env);

  if (count > 0) {
    const code = await getSetting(env, 'group_code');
    if (!code) throw new HttpError(403, 'El administrador todavía no ha puesto el código del grupo.');
    if (!(await takeAttempt(env, 'reg:' + ip, 10))) {
      throw new HttpError(429, 'Demasiados intentos. Espera un rato y vuelve a probar.');
    }
    if (!safeEqual(normCode(body.code), normCode(code))) {
      throw new HttpError(403, 'El código del grupo no es correcto. Pídelo en el grupo de WhatsApp.');
    }
    await giveBackAttempt(env, 'reg:' + ip);
  }
  if (await findPlayer(env, name)) throw new HttpError(409, NAME_TAKEN);

  const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const hash = await hashPin(pin, salt);
  const now = Date.now();
  let id;
  try {
    // El primero que se apunta es el administrador.
    const row = await env.DB.prepare(
      `INSERT INTO players (name, pin_hash, pin_salt, is_admin, created_at)
       SELECT ?1, ?2, ?3, NOT EXISTS (SELECT 1 FROM players), ?4
       RETURNING id`
    ).bind(name, hash, salt, now).first();
    id = row.id;
  } catch (err) {
    if (String(err).includes('UNIQUE')) throw new HttpError(409, NAME_TAKEN);
    throw err;
  }
  return withSession(env, id, { ok: true });
}

async function login(request, env, body) {
  const name = cleanName(body.name);
  const pin = cleanPin(body.pin);
  const ip = clientIp(request);

  if (!(await takeAttempt(env, 'login:' + ip, 30))) {
    throw new HttpError(429, 'Demasiados intentos desde aquí. Espera un rato y vuelve a probar.');
  }
  const p = await findPlayer(env, name);
  if (!p) throw new HttpError(401, 'No hay nadie apuntado con ese nombre. Revisa cómo lo escribiste o apúntate.');

  // El intento se apunta antes de mirar el PIN y en una sola consulta: si se apuntase después,
  // cien intentos a la vez se comprobarían todos antes de que saltase el bloqueo.
  const now = Date.now();
  const attempt = await env.DB.prepare(
    `UPDATE players SET
       failed = CASE WHEN failed >= ?2 THEN 1 ELSE failed + 1 END,
       locked_until = CASE WHEN failed + 1 = ?2 THEN ?3 ELSE 0 END
     WHERE id = ?1 AND locked_until <= ?4 RETURNING failed`
  ).bind(p.id, MAX_PIN_FAILS, now + LOCK_MS, now).first();
  if (!attempt) {
    const min = Math.ceil((p.locked_until > now ? p.locked_until - now : LOCK_MS) / 60e3);
    throw new HttpError(429, `Demasiados PIN fallados. Prueba otra vez en ${min} min o pide al administrador que te lo cambie.`);
  }
  if (!safeEqual(await hashPin(pin, p.pin_salt), p.pin_hash)) {
    const left = MAX_PIN_FAILS - attempt.failed;
    throw new HttpError(401, left > 0
      ? `PIN incorrecto. ${left === 1 ? 'Te queda 1 intento' : `Te quedan ${left} intentos`}.`
      : 'PIN incorrecto. Has fallado demasiadas veces: espera 15 minutos.');
  }
  await env.DB.prepare('UPDATE players SET failed = 0, locked_until = 0 WHERE id = ?').bind(p.id).run();
  await giveBackAttempt(env, 'login:' + ip);
  return withSession(env, p.id, { ok: true });
}

async function logout(request, env) {
  const token = readCookie(request, COOKIE);
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  return json({ ok: true }, 200, { 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` });
}

async function withSession(env, playerId, payload) {
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, player_id, created_at, last_seen) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), playerId, now, now).run();
  return json(payload, 200, {
    'Set-Cookie': `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_MAX_AGE}`,
  });
}

async function currentPlayer(request, env) {
  const token = readCookie(request, COOKIE);
  if (!token) return null;
  const th = await sha256(token);
  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT p.id, p.name, p.is_admin, s.last_seen, s.token_hash FROM sessions s
     JOIN players p ON p.id = s.player_id WHERE s.token_hash = ? AND s.last_seen > ?`
  ).bind(th, now - SESSION_MAX_AGE * 1000).first();
  if (!row) return null;
  if (now - row.last_seen > DAY) {
    await env.DB.prepare('UPDATE sessions SET last_seen = ? WHERE token_hash = ?').bind(now, th).run();
  }
  return row;
}

// Encuentra a un jugador sin mirar mayúsculas ni acentos: «angel» y «Ángel» son la misma persona.
// (NOCASE de SQLite solo entiende el alfabeto inglés.) Son pocos, así que se miran todos.
async function findPlayer(env, name) {
  const all = (await env.DB.prepare('SELECT id, name, pin_hash, pin_salt, locked_until FROM players').all()).results;
  const key = nameKey(name);
  return all.find((p) => p.name === name) || all.find((p) => nameKey(p.name) === key) || null;
}

// ---------------------------------------------------------------- partidos y pronósticos

async function listMatches(env, me) {
  const now = Date.now();
  const [matches, mine, counts, total] = await Promise.all([
    env.DB.prepare('SELECT * FROM matches WHERE hidden = 0 ORDER BY kickoff').all(),
    env.DB.prepare('SELECT match_id, home_goals, away_goals FROM predictions WHERE player_id = ?').bind(me.id).all(),
    env.DB.prepare('SELECT match_id, COUNT(*) AS n FROM predictions GROUP BY match_id').all(),
    playerCount(env),
  ]);
  const mineBy = new Map(mine.results.map((p) => [p.match_id, p]));
  const countBy = new Map(counts.results.map((c) => [c.match_id, c.n]));
  return json({
    now,
    players: total,
    matches: matches.results.map((m) => {
      const p = mineBy.get(m.id) || null;
      return {
        ...publicMatch(m, now),
        mine: p ? { home: p.home_goals, away: p.away_goals } : null,
        points: score(m, p),
        count: countBy.get(m.id) || 0,
      };
    }),
  });
}

async function matchDetail(env, me, id) {
  const now = Date.now();
  const m = await env.DB.prepare('SELECT * FROM matches WHERE id = ? AND hidden = 0').bind(id).first();
  if (!m) throw new HttpError(404, 'Ese partido no existe.');
  const pub = publicMatch(m, now);
  const rows = (await env.DB.prepare(
    `SELECT p.player_id, pl.name, p.home_goals, p.away_goals FROM predictions p
     JOIN players pl ON pl.id = p.player_id WHERE p.match_id = ?`
  ).bind(id).all()).results;

  if (!pub.revealed) {
    // Antes del pitido solo se sabe quién ha pronosticado, no qué.
    return json({ match: pub, revealed: false, who: rows.map((r) => r.name).sort(collator.compare) });
  }
  const list = rows.map((r) => ({
    player_id: r.player_id,
    name: r.name,
    home: r.home_goals,
    away: r.away_goals,
    points: score(m, r),
    me: r.player_id === me.id,
  }));
  list.sort((a, b) => (b.points?.pts ?? -1) - (a.points?.pts ?? -1) || collator.compare(a.name, b.name));
  return json({ match: pub, revealed: true, predictions: list });
}

async function savePrediction(env, me, matchId, body) {
  const m = await env.DB.prepare('SELECT * FROM matches WHERE id = ? AND hidden = 0').bind(matchId).first();
  if (!m) throw new HttpError(404, 'Ese partido no existe.');
  if (!isOpen(m, Date.now())) throw new HttpError(409, 'Este partido ya está cerrado: los pronósticos se cierran al empezar.');
  const home = goals(body.home);
  const away = goals(body.away);
  await env.DB.prepare(
    `INSERT INTO predictions (player_id, match_id, home_goals, away_goals, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
     ON CONFLICT (player_id, match_id) DO UPDATE SET home_goals = ?3, away_goals = ?4, updated_at = ?5`
  ).bind(me.id, matchId, home, away, Date.now()).run();
  return json({ ok: true, mine: { home, away } });
}

async function ranking(env, me) {
  const [players, rows, lastFinal] = await Promise.all([
    env.DB.prepare('SELECT id, name FROM players').all(),
    env.DB.prepare(
      `SELECT p.player_id, p.home_goals AS ph, p.away_goals AS pa,
              m.id, m.home_goals, m.away_goals, m.atleti_home, m.status
       FROM predictions p JOIN matches m ON m.id = p.match_id
       WHERE m.hidden = 0 AND m.status = 'final' AND m.home_goals IS NOT NULL`
    ).all(),
    env.DB.prepare(
      `SELECT id FROM matches WHERE hidden = 0 AND status = 'final' AND home_goals IS NOT NULL
       ORDER BY kickoff DESC LIMIT 1`
    ).first(),
  ]);
  const stats = new Map(players.results.map((p) => [p.id, {
    id: p.id, name: p.name, pts: 0, exact: 0, sign: 0, atleti: 0, played: 0, last: null, me: p.id === me.id,
  }]));
  for (const r of rows.results) {
    const s = stats.get(r.player_id);
    if (!s) continue;
    const sc = score(r, { home_goals: r.ph, away_goals: r.pa });
    s.played++;
    s.pts += sc.pts;
    if (sc.exact) s.exact++;
    if (sc.sign) s.sign++;
    if (sc.atleti) s.atleti++;
    if (lastFinal && r.id === lastFinal.id) s.last = sc.pts;
  }
  const list = [...stats.values()].sort((a, b) =>
    b.pts - a.pts || b.exact - a.exact || b.atleti - a.atleti || collator.compare(a.name, b.name));
  let pos = 0;
  list.forEach((s, i) => {
    const prev = list[i - 1];
    if (!prev || prev.pts !== s.pts || prev.exact !== s.exact || prev.atleti !== s.atleti) pos = i + 1;
    s.pos = pos;
  });
  const finished = (await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM matches WHERE hidden = 0 AND status = 'final' AND home_goals IS NOT NULL`
  ).first()).n;
  return json({ finished, ranking: list });
}

async function playerHistory(env, id) {
  const now = Date.now();
  const p = await env.DB.prepare('SELECT id, name, created_at FROM players WHERE id = ?').bind(id).first();
  if (!p) throw new HttpError(404, 'Ese jugador no existe.');
  const rows = (await env.DB.prepare(
    `SELECT m.*, p.home_goals AS ph, p.away_goals AS pa FROM matches m
     LEFT JOIN predictions p ON p.match_id = m.id AND p.player_id = ?
     WHERE m.hidden = 0 AND m.kickoff <= ? ORDER BY m.kickoff DESC`
  ).bind(id, now).all()).results;
  const history = [];
  for (const r of rows) {
    const pub = publicMatch(r, now);
    if (!pub.revealed) continue;
    const pred = r.ph == null ? null : { home_goals: r.ph, away_goals: r.pa };
    history.push({ match: pub, mine: pred && { home: r.ph, away: r.pa }, points: score(r, pred) });
  }
  return json({ player: { id: p.id, name: p.name }, history });
}

function publicMatch(m, now) {
  return {
    id: m.id,
    competition: m.competition,
    stage: m.stage,
    kickoff: m.kickoff,
    time_tbc: !!m.time_tbc,
    home: { name: m.home_name, logo: m.home_logo },
    away: { name: m.away_name, logo: m.away_logo },
    atleti_home: !!m.atleti_home,
    home_goals: m.home_goals,
    away_goals: m.away_goals,
    status: m.status,
    open: isOpen(m, now),
    revealed: isRevealed(m, now),
  };
}

function isOpen(m, now) {
  return m.status === 'scheduled' && now < m.kickoff;
}

function isRevealed(m, now) {
  return m.status === 'live' || m.status === 'final' || (m.status === 'scheduled' && now >= m.kickoff);
}

function score(m, p) {
  if (!p || m.status !== 'final' || m.home_goals == null || m.away_goals == null) return null;
  const sign = (h, a) => (h > a ? '1' : h < a ? '2' : 'X');
  const s = sign(m.home_goals, m.away_goals) === sign(p.home_goals, p.away_goals);
  const g = m.atleti_home ? m.home_goals === p.home_goals : m.away_goals === p.away_goals;
  const e = m.home_goals === p.home_goals && m.away_goals === p.away_goals;
  return {
    pts: (s ? POINTS.sign : 0) + (g ? POINTS.atleti : 0) + (e ? POINTS.exact : 0),
    sign: s,
    atleti: g,
    exact: e,
  };
}

// ---------------------------------------------------------------- administración

async function adminState(env) {
  const [players, matches, settings] = await Promise.all([
    env.DB.prepare(
      `SELECT pl.id, pl.name, pl.is_admin, pl.created_at, pl.locked_until,
              (SELECT COUNT(*) FROM predictions p WHERE p.player_id = pl.id) AS preds
       FROM players pl ORDER BY pl.name COLLATE NOCASE`
    ).all(),
    env.DB.prepare('SELECT * FROM matches ORDER BY kickoff').all(),
    env.DB.prepare('SELECT key, value FROM settings').all(),
  ]);
  const s = Object.fromEntries(settings.results.map((r) => [r.key, r.value]));
  const now = Date.now();
  return json({
    group_code: s.group_code || '',
    since: s.since || '',
    last_sync: Number(s.last_sync || 0),
    sync_info: s.sync_info ? JSON.parse(s.sync_info) : null,
    players: players.results.map((p) => ({ ...p, is_admin: !!p.is_admin, locked: p.locked_until > now })),
    matches: matches.results.map((m) => ({
      ...publicMatch(m, now),
      espn: !!m.espn_id,
      manual_kickoff: !!m.manual_kickoff,
      manual_result: !!m.manual_result,
      hidden: !!m.hidden,
    })),
  });
}

async function adminSettings(env, body) {
  if (body.group_code !== undefined) {
    const code = String(body.group_code).trim();
    if (code.length < 3 || code.length > 40) throw new HttpError(400, 'El código del grupo tiene que tener entre 3 y 40 caracteres.');
    await setSetting(env, 'group_code', code);
  }
  if (body.since !== undefined) {
    const since = String(body.since);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !Number.isFinite(Date.parse(since + 'T00:00:00Z'))) {
      throw new HttpError(400, 'Fecha no válida.');
    }
    await setSetting(env, 'since', since);
  }
  return json({ ok: true });
}

async function adminCreateMatch(env, body) {
  const rival = cleanText(body.rival, 'el rival', 40);
  const competition = cleanText(body.competition, 'la competición', 40);
  const stage = body.stage ? cleanText(body.stage, 'la ronda', 40) : null;
  const kickoff = Number(body.kickoff);
  if (!Number.isFinite(kickoff) || kickoff <= 0) throw new HttpError(400, 'Fecha y hora no válidas.');
  const atletiHome = body.atleti_home ? 1 : 0;
  const atleti = TEAM_NAMES['Atlético Madrid'];
  const atletiLogo = `https://a.espncdn.com/i/teamlogos/soccer/500/${ATLETI_ESPN_ID}.png`;
  const row = await env.DB.prepare(
    `INSERT INTO matches (competition, stage, kickoff, home_name, away_name, home_logo, away_logo,
                          atleti_home, manual_kickoff, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?) RETURNING id`
  ).bind(
    competition, stage, kickoff,
    atletiHome ? atleti : rival, atletiHome ? rival : atleti,
    atletiHome ? atletiLogo : null, atletiHome ? null : atletiLogo,
    atletiHome, Date.now()
  ).first();
  return json({ ok: true, id: row.id });
}

async function adminUpdateMatch(env, id, body) {
  const m = await env.DB.prepare('SELECT * FROM matches WHERE id = ?').bind(id).first();
  if (!m) throw new HttpError(404, 'Ese partido no existe.');
  const now = Date.now();
  const run = (sql, ...args) => env.DB.prepare(sql).bind(...args, now, id).run();

  switch (body.action) {
    case 'result':
      await run(
        `UPDATE matches SET home_goals = ?, away_goals = ?, status = 'final', manual_result = 1, updated_at = ? WHERE id = ?`,
        goals(body.home), goals(body.away)
      );
      break;
    case 'auto_result':
      // Devuelve el resultado a la sincronización: se borra y ESPN lo vuelve a poner.
      await run(
        `UPDATE matches SET manual_result = 0, home_goals = NULL, away_goals = NULL,
         status = CASE WHEN espn_id IS NULL THEN 'scheduled' ELSE status END, updated_at = ? WHERE id = ?`
      );
      if (m.espn_id) await sync(env);
      break;
    case 'kickoff': {
      const k = Number(body.kickoff);
      if (!Number.isFinite(k) || k <= 0) throw new HttpError(400, 'Fecha y hora no válidas.');
      await run(
        `UPDATE matches SET kickoff = ?, time_tbc = 0, manual_kickoff = 1,
         status = CASE WHEN status = 'postponed' THEN 'scheduled' ELSE status END, updated_at = ? WHERE id = ?`,
        k
      );
      break;
    }
    case 'auto_kickoff':
      await run('UPDATE matches SET manual_kickoff = 0, updated_at = ? WHERE id = ?');
      if (m.espn_id) await sync(env);
      break;
    case 'hide':
      await run('UPDATE matches SET hidden = ?, updated_at = ? WHERE id = ?', body.hidden ? 1 : 0);
      break;
    case 'delete':
      if (m.espn_id) throw new HttpError(400, 'Los partidos de ESPN no se borran: ocúltalo.');
      await env.DB.prepare('DELETE FROM matches WHERE id = ?').bind(id).run();
      break;
    default:
      throw new HttpError(400, 'Acción desconocida.');
  }
  return json({ ok: true });
}

async function adminUpdatePlayer(env, me, id, body) {
  const p = await env.DB.prepare('SELECT id, name, is_admin FROM players WHERE id = ?').bind(id).first();
  if (!p) throw new HttpError(404, 'Ese jugador no existe.');
  switch (body.action) {
    case 'pin': {
      const pin = cleanPin(body.pin);
      const salt = b64url(crypto.getRandomValues(new Uint8Array(16)));
      await env.DB.batch([
        env.DB.prepare('UPDATE players SET pin_hash = ?, pin_salt = ?, failed = 0, locked_until = 0 WHERE id = ?')
          .bind(await hashPin(pin, salt), salt, id),
        // Cierra sus sesiones, menos esta si el administrador se cambia el suyo
        env.DB.prepare('DELETE FROM sessions WHERE player_id = ? AND token_hash <> ?').bind(id, me.token_hash),
      ]);
      break;
    }
    case 'admin':
      if (id === me.id) throw new HttpError(400, 'No puedes quitarte el administrador a ti mismo.');
      await env.DB.prepare('UPDATE players SET is_admin = ? WHERE id = ?').bind(body.value ? 1 : 0, id).run();
      break;
    case 'rename': {
      const name = cleanName(body.name);
      const other = await findPlayer(env, name);
      if (other && other.id !== id) throw new HttpError(409, 'Ya hay alguien con ese nombre.');
      await env.DB.prepare('UPDATE players SET name = ? WHERE id = ?').bind(name, id).run();
      break;
    }
    case 'delete':
      if (id === me.id) throw new HttpError(400, 'No puedes borrarte a ti mismo.');
      await env.DB.prepare('DELETE FROM players WHERE id = ?').bind(id).run();
      break;
    default:
      throw new HttpError(400, 'Acción desconocida.');
  }
  return json({ ok: true });
}

// ---------------------------------------------------------------- sincronización con ESPN

// El cron llama cada 15 min; solo se va a ESPN si hace 3 h de la última vez
// o si hay un partido empezado sin resultado final.
async function maybeSync(env) {
  const now = Date.now();
  const last = Number((await getSetting(env, 'last_sync')) || 0);
  let due = now - last > 3 * 3600e3;
  if (!due) {
    const pending = await env.DB.prepare(
      `SELECT 1 FROM matches WHERE hidden = 0 AND manual_result = 0 AND status IN ('scheduled', 'live')
       AND kickoff <= ? AND kickoff >= ? LIMIT 1`
    ).bind(now, now - 12 * 3600e3).first();
    due = !!pending;
  }
  if (due) await sync(env);
}

async function sync(env) {
  const now = Date.now();
  let events;
  try {
    const [done, next] = await Promise.all([
      fetchJson(ESPN_SCHEDULE),
      fetchJson(ESPN_SCHEDULE + '?fixture=true'),
    ]);
    events = [...(done.events || []), ...(next.events || [])];
  } catch (err) {
    const info = { at: now, ok: false, error: String(err.message || err) };
    await setSetting(env, 'sync_info', JSON.stringify(info));
    return info;
  }

  const sinceStr = (await getSetting(env, 'since')) || '2000-01-01';
  const since = Date.parse(sinceStr + 'T00:00:00+02:00');

  const byId = new Map();
  for (const ev of events) {
    const parsed = parseEvent(ev);
    if (!parsed) continue;
    const prev = byId.get(parsed.espn_id);
    if (!prev || statusRank(parsed.status) >= statusRank(prev.status)) byId.set(parsed.espn_id, parsed);
  }

  const rows = (await env.DB.prepare('SELECT * FROM matches').all()).results;
  const existing = new Map(rows.filter((m) => m.espn_id).map((m) => [m.espn_id, m]));
  const byHand = rows.filter((m) => !m.espn_id);

  const stmts = [];
  let inserted = 0;
  let updated = 0;
  for (const e of byId.values()) {
    let ex = existing.get(e.espn_id);
    let linked = false;
    if (!ex) {
      // Si el admin ya lo había creado a mano, se enlaza en vez de duplicarlo: los pronósticos se conservan.
      const i = byHand.findIndex((m) => isSameMatch(m, e));
      if (i >= 0) {
        ex = byHand.splice(i, 1)[0];
        linked = true;
      }
    }
    if (!ex) {
      if (e.kickoff < since) continue;
      stmts.push(env.DB.prepare(
        `INSERT INTO matches (espn_id, competition, stage, kickoff, time_tbc, home_name, away_name, home_logo, away_logo,
                              atleti_home, home_goals, away_goals, status, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(e.espn_id, e.competition, e.stage, e.kickoff, e.time_tbc, e.home_name, e.away_name, e.home_logo,
        e.away_logo, e.atleti_home, e.home_goals, e.away_goals, e.status, now));
      inserted++;
      continue;
    }
    const next = {
      competition: e.competition,
      stage: e.stage,
      home_name: e.home_name,
      away_name: e.away_name,
      home_logo: e.home_logo,
      away_logo: e.away_logo,
      atleti_home: e.atleti_home,
    };
    if (linked) next.espn_id = e.espn_id;
    if (linked || !ex.manual_kickoff) Object.assign(next, { kickoff: e.kickoff, time_tbc: e.time_tbc, manual_kickoff: 0 });
    if (!ex.manual_result) {
      Object.assign(next, { status: e.status, home_goals: e.home_goals, away_goals: e.away_goals });
      // Aplazado al que el admin ya ha puesto otro día: sigue abierto aunque ESPN aún no lo tenga.
      const moved = !linked && ex.manual_kickoff && Math.abs(ex.kickoff - e.kickoff) > DAY / 2;
      if (e.status === 'postponed' && moved) next.status = 'scheduled';
    }
    const changed = Object.keys(next).filter((k) => next[k] !== ex[k]);
    if (!changed.length) continue;
    stmts.push(env.DB.prepare(
      `UPDATE matches SET ${changed.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`
    ).bind(...changed.map((k) => next[k]), now, ex.id));
    updated++;
  }
  if (stmts.length) await env.DB.batch(stmts);

  const info = { at: now, ok: true, events: byId.size, inserted, updated };
  await env.DB.batch([
    env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .bind('last_sync', String(now)),
    env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
      .bind('sync_info', JSON.stringify(info)),
  ]);
  return info;
}

// ¿El partido creado a mano (m) es este de ESPN (e)? Lo es si coincide el campo y, además, la competición con menos
// de dos días de diferencia (el rival puede estar escrito de otra forma) o el rival por esas fechas (la fecha a mano
// puede ser aproximada).
function isSameMatch(m, e) {
  if (m.atleti_home !== e.atleti_home) return false;
  const gap = Math.abs(m.kickoff - e.kickoff);
  const rival = (x) => nameKey(x.atleti_home ? x.away_name : x.home_name);
  return (gap < 2 * DAY && m.competition === e.competition) || (gap < 21 * DAY && rival(m) === rival(e));
}

// Borra lo caducado: ni las IP de los intentos fallados ni las sesiones sin usar se guardan para siempre.
async function cleanUp(env) {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM throttle WHERE reset_at <= ?').bind(now),
    env.DB.prepare('DELETE FROM sessions WHERE last_seen <= ?').bind(now - SESSION_MAX_AGE * 1000),
  ]);
}

function parseEvent(ev) {
  const c = ev.competitions && ev.competitions[0];
  if (!c) return null;
  const slug = (ev.league && ev.league.slug) || '';
  if (slug.includes('friendly')) return null; // solo partidos oficiales
  const home = (c.competitors || []).find((x) => x.homeAway === 'home');
  const away = (c.competitors || []).find((x) => x.homeAway === 'away');
  if (!home || !away || !home.team || !away.team) return null;
  const atletiHome = home.team.id === ATLETI_ESPN_ID;
  if (!atletiHome && away.team.id !== ATLETI_ESPN_ID) return null;

  const st = (c.status && c.status.type) || {};
  const name = st.name || '';
  let status = 'scheduled';
  if (/CANCEL/.test(name)) status = 'canceled';
  else if (/POSTPONED|SUSPENDED|ABANDONED|DELAYED/.test(name)) status = 'postponed';
  else if (st.state === 'in') status = 'live';
  else if (st.state === 'post') status = st.completed ? 'final' : 'postponed';

  const withScore = status === 'live' || status === 'final';
  const kickoff = Date.parse(c.date || ev.date);
  if (!Number.isFinite(kickoff)) return null;

  return {
    espn_id: String(ev.id),
    competition: COMPETITIONS[slug] || (ev.league && ev.league.name) || 'Oficial',
    stage: stageName(ev.seasonType && ev.seasonType.name),
    kickoff,
    time_tbc: ev.timeValid === false || c.timeValid === false ? 1 : 0,
    home_name: teamName(home.team.displayName),
    away_name: teamName(away.team.displayName),
    home_logo: teamLogo(home.team),
    away_logo: teamLogo(away.team),
    atleti_home: atletiHome ? 1 : 0,
    home_goals: withScore ? scoreValue(home.score) : null,
    away_goals: withScore ? scoreValue(away.score) : null,
    status,
  };
}

function statusRank(s) {
  return { scheduled: 0, postponed: 1, canceled: 1, live: 2, final: 3 }[s] ?? 0;
}

function scoreValue(s) {
  if (s == null) return null;
  const v = typeof s === 'object' ? (s.value ?? s.displayValue) : s;
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n) : null;
}

function stageName(name) {
  if (!name) return null;
  if (STAGES[name]) return STAGES[name];
  if (/LALIGA|^\d{4}/i.test(name)) return null;
  return name;
}

function teamName(n) {
  return TEAM_NAMES[n] || n;
}

function teamLogo(team) {
  const logos = team.logos || [];
  const def = logos.find((l) => (l.rel || []).includes('default')) || logos[0];
  return (def && def.href) || team.logo || null;
}

async function fetchJson(url) {
  const res = await fetch(url, {
    headers: { Accept: 'application/json', 'User-Agent': 'porra-atleti/1.0' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`ESPN respondió ${res.status}`);
  return res.json();
}

// ---------------------------------------------------------------- utilidades

const collator = new Intl.Collator('es', { sensitivity: 'base' });
const enc = new TextEncoder();

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...headers,
    },
  });
}

async function playerCount(env) {
  return (await env.DB.prepare('SELECT COUNT(*) AS n FROM players').first()).n;
}

async function getSetting(env, key) {
  const r = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return r ? r.value : null;
}

async function setSetting(env, key, value) {
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
    .bind(key, value).run();
}

// Gasta un intento y dice si quedaba alguno (max cada 15 min). Contar y comprobar van en la misma
// consulta para que no se cuelen los que llegan a la vez. Si ya no quedan, no escribe nada.
async function takeAttempt(env, key, max) {
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO throttle (key, count, reset_at) VALUES (?1, 1, ?2)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN reset_at <= ?3 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at <= ?3 THEN ?2 ELSE reset_at END
     WHERE reset_at <= ?3 OR count < ?4
     RETURNING count`
  ).bind(key, now + LOCK_MS, now, max).first();
  return !!row;
}

// Los intentos buenos no cuentan: varios amigos pueden entrar desde el mismo wifi.
async function giveBackAttempt(env, key) {
  await env.DB.prepare('UPDATE throttle SET count = count - 1 WHERE key = ? AND count > 0').bind(key).run();
}

function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'local';
}

function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function cleanName(raw) {
  const name = String(raw ?? '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (name.length < 2 || name.length > 24) throw new HttpError(400, 'El nombre tiene que tener entre 2 y 24 letras.');
  if (/[\u0000-\u001f\u007f<>]/.test(name)) throw new HttpError(400, 'El nombre lleva caracteres raros.');
  return name;
}

function nameKey(name) {
  return String(name).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function cleanText(raw, what, max) {
  const t = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > max) throw new HttpError(400, `Revisa ${what}.`);
  if (/[\u0000-\u001f\u007f<>]/.test(t)) throw new HttpError(400, `Revisa ${what}.`);
  return t;
}

function cleanPin(raw) {
  const pin = String(raw ?? '');
  if (!/^\d{4,8}$/.test(pin)) throw new HttpError(400, 'El PIN tiene que ser de 4 a 8 cifras.');
  return pin;
}

function normCode(c) {
  return String(c ?? '').trim().toLowerCase();
}

function goals(v) {
  if (!Number.isInteger(v) || v < 0 || v > 20) throw new HttpError(400, 'Los goles tienen que ser un número entre 0 y 20.');
  return v;
}

function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256(str) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(str)));
}

async function hashPin(pin, salt) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: PBKDF2_ITER },
    key,
    256
  );
  return hex(bits);
}

function safeEqual(a, b) {
  a = String(a);
  b = String(b);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}
