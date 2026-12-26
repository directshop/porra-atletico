// Monta el worker con una base de datos en memoria y un ESPN de mentira.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import worker from '../src/worker.js';

export const HOUR = 3600e3;
export const DAY = 24 * HOUR;

const migrations = new URL('../migrations/', import.meta.url);

// Un respiro entre consultas, como en la D1 de verdad: así se ven los fallos de peticiones simultáneas.
const pause = () => new Promise((r) => setImmediate(r));

// Lo justo de la API de D1 sobre node:sqlite
class Statement {
  constructor(db, sql, args = []) {
    Object.assign(this, { db, sql, args });
  }

  bind(...args) {
    return new Statement(this.db, this.sql, args);
  }

  exec() {
    const st = this.db.prepare(this.sql.replace(/\?(\d+)/g, ':p$1'));
    const numbered = /\?\d/.test(this.sql);
    return st.all(...(numbered ? [Object.fromEntries(this.args.map((v, i) => ['p' + (i + 1), v]))] : this.args));
  }

  async all() {
    await pause();
    const results = this.exec();
    await pause();
    return { results };
  }

  async first() {
    return (await this.all()).results[0] ?? null;
  }

  run() {
    return this.all();
  }
}

export function setup() {
  const db = new DatabaseSync(':memory:');
  for (const file of readdirSync(migrations).sort()) db.exec(readFileSync(new URL(file, migrations), 'utf8'));

  const env = {
    DB: {
      prepare: (sql) => new Statement(db, sql),
      async batch(list) {
        await pause();
        db.exec('BEGIN');
        try {
          list.forEach((s) => s.exec());
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
      },
    },
  };

  const espn = { played: [], upcoming: [] };
  globalThis.fetch = async (url) =>
    Response.json({ events: String(url).includes('fixture=true') ? espn.upcoming : espn.played });

  // Un móvil: guarda su cookie. Con `body` hace POST; sin él, GET.
  const phone = (ip = '10.0.0.1') => {
    let cookie = '';
    return async (path, body) => {
      const headers = { 'CF-Connecting-IP': ip, Cookie: cookie };
      if (body) headers['Content-Type'] = 'application/json';
      const res = await worker.fetch(
        new Request('https://porra.test/api' + path, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) }),
        env,
      );
      const set = res.headers.get('Set-Cookie');
      if (set) cookie = set.split(';')[0];
      return { status: res.status, ...(await res.json()) };
    };
  };

  const cron = async () => {
    const jobs = [];
    await worker.scheduled({}, env, { waitUntil: (job) => jobs.push(job) });
    await Promise.all(jobs);
  };

  // Un grupo con su administrador y su código
  const group = async () => {
    const admin = phone('10.0.0.100');
    await admin('/register', { name: 'Marta', pin: '1903' });
    await admin('/admin/settings', { group_code: 'demo' });
    return admin;
  };

  return { db, espn, phone, cron, group };
}

// Un partido como los que devuelve ESPN
export function espnMatch(id, kickoff, home, away, { slug = 'esp.1', status = 'STATUS_SCHEDULED', state = 'pre', score } = {}) {
  const team = (name, i) => ({
    homeAway: i ? 'away' : 'home',
    team: { id: name === 'Atlético Madrid' ? '1068' : '1', displayName: name },
    score: score && { value: score[i] },
  });
  return {
    id,
    date: new Date(kickoff).toISOString(),
    league: { slug },
    competitions: [{
      status: { type: { name: status, state, completed: status === 'STATUS_FULL_TIME' } },
      competitors: [team(home, 0), team(away, 1)],
    }],
  };
}
