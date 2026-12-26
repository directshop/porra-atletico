import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setup, espnMatch, HOUR, DAY } from './helpers.mjs';

const count = (list, status) => list.filter((r) => r.status === status).length;

test('puntos: signo 1, goles del Atleti 2, exacto 4, y todo suma', async () => {
  const { db, group } = setup();
  const admin = await group();
  // [en casa, resultado, pronóstico, puntos]
  const cases = [
    [true, [2, 1], [2, 1], 7],
    [true, [2, 1], [2, 0], 3],
    [true, [2, 1], [3, 1], 1],
    [true, [2, 1], [2, 2], 2],
    [true, [2, 1], [0, 1], 0],
    [false, [1, 2], [0, 2], 3],
    [false, [1, 2], [2, 2], 2],
    [false, [1, 1], [0, 0], 1],
  ];
  for (const [home, [hg, ag], [ph, pa], points] of cases) {
    db.exec('DELETE FROM matches');
    const { id } = await admin('/admin/matches', { competition: 'LaLiga', rival: 'Rival', atleti_home: home, kickoff: Date.now() + DAY });
    await admin('/predictions/' + id, { home: ph, away: pa });
    await admin('/admin/matches/' + id, { action: 'result', home: hg, away: ag });
    assert.equal((await admin('/ranking')).ranking[0].pts, points, `${hg}-${ag} con pronóstico ${ph}-${pa}`);
  }
});

test('los pronósticos ajenos no se ven hasta que empieza el partido, y entonces ya no se cambian', async () => {
  const { db, phone, group } = setup();
  const admin = await group();
  const bea = phone();
  await bea('/register', { name: 'Bea', pin: '1234', code: 'demo' });
  const { id } = await admin('/admin/matches', { competition: 'LaLiga', rival: 'Betis', atleti_home: true, kickoff: Date.now() + DAY });
  await admin('/predictions/' + id, { home: 3, away: 1 });

  const before = await bea('/matches/' + id);
  assert.deepEqual(before.who, ['Marta']);
  assert.equal(before.predictions, undefined);

  db.prepare('UPDATE matches SET kickoff = ?').run(Date.now() - 1000);
  assert.equal((await bea('/matches/' + id)).predictions[0].home, 3);
  assert.equal((await bea('/predictions/' + id, { home: 3, away: 1 })).status, 409);
});

test('el bloqueo por PIN fallado aguanta aunque los intentos lleguen todos a la vez', async () => {
  const { db, phone, group } = setup();
  await group();
  await phone()('/register', { name: 'Paco', pin: '0420', code: 'demo' });

  const tries = await Promise.all(Array.from({ length: 200 }, (_, i) =>
    phone('10.1.0.' + i)('/login', { name: 'Paco', pin: String(1000 + i) })));
  assert.equal(count(tries, 401), 5);
  assert.equal(count(tries, 429), 195);
  assert.equal((await phone()('/login', { name: 'Paco', pin: '0420' })).status, 429, 'bloqueado también con el PIN bueno');

  db.exec('UPDATE players SET locked_until = 1 WHERE locked_until > 0');
  assert.equal((await phone()('/login', { name: 'Paco', pin: '0420' })).status, 200, 'pasado el rato, entra');
});

test('el código del grupo tampoco se puede adivinar a base de intentos simultáneos', async () => {
  const { phone, group } = setup();
  await group();
  const tries = await Promise.all(Array.from({ length: 100 }, (_, i) =>
    phone('10.2.0.1')('/register', { name: 'Intruso ' + i, pin: '1234', code: 'prueba' + i })));
  assert.equal(count(tries, 403), 10);
});

test('desde un mismo wifi puede apuntarse y entrar todo el grupo', async () => {
  const { phone, group } = setup();
  await group();
  for (let i = 0; i < 40; i++) {
    assert.equal((await phone('10.3.0.1')('/register', { name: 'Amigo ' + i, pin: '1234', code: 'demo' })).status, 200);
    assert.equal((await phone('10.3.0.1')('/login', { name: 'Amigo ' + i, pin: '1234' })).status, 200);
  }
});

test('se entra igual con o sin acentos y mayúsculas, y no hay dos jugadores con el mismo nombre', async () => {
  const { phone, group } = setup();
  const admin = await group();
  await phone()('/register', { name: 'Íñigo Peña', pin: '1234', code: 'demo' });
  for (const name of ['Íñigo Peña', 'íñigo peña', 'Inigo Pena', 'ÍÑIGO PEÑA']) {
    assert.equal((await phone()('/login', { name, pin: '1234' })).status, 200, name);
  }
  assert.equal((await phone()('/register', { name: 'iñigo peña', pin: '1234', code: 'demo' })).status, 409);
  assert.equal((await admin('/admin/players/1', { action: 'rename', name: 'inigo pena' })).status, 409);
  assert.equal((await admin('/admin/players/1', { action: 'rename', name: 'MARTA' })).status, 200);
});

test('un partido aplazado con fecha nueva puesta a mano sigue abierto tras sincronizar', async () => {
  const { espn, group } = setup();
  const admin = await group();
  espn.upcoming = [espnMatch('1', Date.now() - HOUR, 'Atlético Madrid', 'Sevilla', { status: 'STATUS_POSTPONED', state: 'post' })];
  await admin('/admin/sync', {});
  const [m] = (await admin('/matches')).matches;
  assert.equal(m.status, 'postponed');
  await admin('/admin/matches/' + m.id, { action: 'kickoff', kickoff: Date.now() + 10 * DAY });
  await admin('/admin/sync', {});
  assert.equal((await admin('/matches')).matches[0].open, true);
});

test('un partido con la hora corregida a mano sí se cierra si después lo aplazan', async () => {
  const { espn, group } = setup();
  const admin = await group();
  const kickoff = Date.now() + 2 * DAY;
  espn.upcoming = [espnMatch('1', kickoff, 'Atlético Madrid', 'Sevilla')];
  await admin('/admin/sync', {});
  const [m] = (await admin('/matches')).matches;
  await admin('/admin/matches/' + m.id, { action: 'kickoff', kickoff: kickoff + 2 * HOUR });
  espn.upcoming = [espnMatch('1', kickoff, 'Atlético Madrid', 'Sevilla', { status: 'STATUS_POSTPONED', state: 'post' })];
  await admin('/admin/sync', {});
  assert.equal((await admin('/matches')).matches[0].status, 'postponed');
});

test('un partido creado a mano se enlaza con el de ESPN y conserva los pronósticos', async () => {
  const { espn, group } = setup();
  const admin = await group();
  const kickoff = Date.now() + 8 * DAY;
  const { id } = await admin('/admin/matches', { competition: 'Copa del Rey', rival: 'rayo majadahonda', atleti_home: false, kickoff });
  await admin('/predictions/' + id, { home: 0, away: 3 });
  const real = kickoff + 5 * DAY; // la fecha a mano era aproximada
  espn.upcoming = [
    espnMatch('1', real, 'Rayo Majadahonda', 'Atlético Madrid', { slug: 'esp.copa_del_rey' }),
    espnMatch('2', real + 3 * DAY, 'Atlético Madrid', 'Getafe'),
  ];
  await admin('/admin/sync', {});
  const { matches } = await admin('/matches');
  assert.equal(matches.length, 2);
  assert.equal(matches[0].id, id);
  assert.equal(matches[0].kickoff, new Date(real).getTime());
  assert.deepEqual(matches[0].mine, { home: 0, away: 3 });
});

test('para enlazarlo cuentan el campo, la competición y el rival: otro partido cercano no se confunde', async () => {
  const { espn, group } = setup();
  const admin = await group();
  const kickoff = Date.now() + 8 * DAY;
  const { id } = await admin('/admin/matches', { competition: 'Copa del Rey', rival: 'El Majadahonda', atleti_home: false, kickoff });
  espn.upcoming = [
    espnMatch('1', kickoff + DAY, 'Getafe', 'Atlético Madrid'), // otra competición
    espnMatch('2', kickoff + HOUR, 'Atlético Madrid', 'Eibar', { slug: 'esp.copa_del_rey' }), // en casa, no fuera
  ];
  await admin('/admin/sync', {});
  assert.equal((await admin('/matches')).matches.length, 3);

  espn.upcoming.push(espnMatch('3', kickoff + HOUR, 'Rayo Majadahonda', 'Atlético Madrid', { slug: 'esp.copa_del_rey' }));
  await admin('/admin/sync', {});
  const { matches } = await admin('/matches');
  assert.equal(matches.length, 3);
  assert.equal(matches.find((m) => m.id === id).home.name, 'Rayo Majadahonda');
});

test('la sincronización trae resultados, no pisa los puestos a mano y descarta amistosos', async () => {
  const { db, espn, group } = setup();
  const admin = await group();
  db.exec("UPDATE settings SET value = '2020-01-01' WHERE key = 'since'");
  const final = { status: 'STATUS_FULL_TIME', state: 'post' };
  espn.played = [
    espnMatch('1', Date.now() - 3 * DAY, 'Atlético Madrid', 'Valencia', { ...final, score: [2, 2] }),
    espnMatch('2', Date.now() - 2 * DAY, 'Marseille', 'Atlético Madrid', { ...final, slug: 'club.friendly', score: [1, 2] }),
  ];
  await admin('/admin/sync', {});
  const [m, ...others] = (await admin('/matches')).matches;
  assert.equal(others.length, 0);
  assert.deepEqual([m.status, m.home_goals, m.away_goals], ['final', 2, 2]);

  await admin('/admin/matches/' + m.id, { action: 'result', home: 3, away: 2 });
  await admin('/admin/sync', {});
  assert.equal((await admin('/matches')).matches[0].home_goals, 3);
  await admin('/admin/matches/' + m.id, { action: 'auto_result' });
  assert.equal((await admin('/matches')).matches[0].home_goals, 2);
});

test('lo caducado se borra: ni las IP de los intentos ni las sesiones viejas se quedan guardadas', async () => {
  const { db, phone, cron, group } = setup();
  const admin = await group();
  await phone()('/login', { name: 'Nadie', pin: '1234' });
  db.exec('UPDATE throttle SET reset_at = 1; UPDATE sessions SET last_seen = 1');
  assert.equal((await admin('/me')).player, null);
  await cron();
  assert.equal(db.prepare('SELECT (SELECT COUNT(*) FROM throttle) + (SELECT COUNT(*) FROM sessions) AS n').get().n, 0);
});

test('cambiar un PIN cierra las sesiones de esa persona, pero el administrador no se echa a sí mismo', async () => {
  const { phone, group } = setup();
  const admin = await group();
  const paco = phone();
  await paco('/register', { name: 'Paco', pin: '1234', code: 'demo' });
  await admin('/admin/players/2', { action: 'pin', pin: '5678' });
  assert.equal((await paco('/me')).player, null);
  await admin('/admin/players/1', { action: 'pin', pin: '5678' });
  assert.equal((await admin('/me')).player.name, 'Marta');
});

test('solo el administrador toca la configuración, y las fechas imposibles se rechazan', async () => {
  const { phone, group } = setup();
  const admin = await group();
  const bea = phone();
  await bea('/register', { name: 'Bea', pin: '1234', code: 'demo' });
  assert.equal((await bea('/admin')).status, 403);
  assert.equal((await bea('/admin/settings', { group_code: 'mío' })).status, 403);
  assert.equal((await admin('/admin/settings', { since: '2026-99-99' })).status, 400);
});
