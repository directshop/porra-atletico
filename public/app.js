'use strict';

// Porra Atlético de Madrid Forever — interfaz

const POINTS = { sign: 1, atleti: 2, exact: 4 };
const UPCOMING_SHOWN = 6;

const state = {
  me: null,
  setup: false,
  codeSet: false,
  clockSkew: 0, // ms que va adelantado el servidor respecto al móvil
  showAllUpcoming: false,
  drafts: new Map(), // marcadores tocados y sin guardar, por partido: sobreviven a que se repinte la lista
};

// Suben cada vez que se abre otra cosa: lo que llegue tarde de la anterior se descarta.
let viewTurn = 0;
let sheetTurn = 0;

const $view = document.getElementById('view');
const $tabs = document.getElementById('tabs');
const $userBtn = document.getElementById('userBtn');
const $sheet = document.getElementById('sheet');

const tz = 'Europe/Madrid';
const fmtDay = new Intl.DateTimeFormat('es-ES', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' });
const fmtTime = new Intl.DateTimeFormat('es-ES', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
// «sv-SE» escribe la fecha como la quieren las casillas: 2027-01-05 21:00
const fmtInput = new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
const fmtFull = new Intl.DateTimeFormat('es-ES', { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// ---------------------------------------------------------------- utilidades

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : String(kid));
  }
  return el;
}

async function api(path, body) {
  const opts = body === undefined
    ? { headers: { Accept: 'application/json' } }
    : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  let res;
  try {
    res = await fetch('/api' + path, { credentials: 'same-origin', ...opts });
  } catch {
    throw new Error('Sin conexión. Revisa los datos o el wifi.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && !['/login', '/register'].includes(path)) {
    state.me = null;
    renderAuth();
    throw new Error(data.error || 'Tienes que entrar primero.');
  }
  if (!res.ok) throw new Error(data.error || 'Algo ha fallado. Prueba otra vez.');
  return data;
}

let toastTimer;
function toast(msg, isErr = false) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'toast show' + (isErr ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast'; }, 2600);
}

function now() {
  return Date.now() + state.clockSkew;
}

function sign(hg, ag) {
  return hg > ag ? '1' : hg < ag ? '2' : 'X';
}

function dateLabel(m) {
  const day = fmtDay.format(m.kickoff).replace('.', '');
  if (m.time_tbc) return [day, ' · ', h('span', { class: 'badge warn' }, 'hora por confirmar')];
  return [day, ' · ', h('b', null, fmtTime.format(m.kickoff))];
}

function closesIn(ms) {
  const min = Math.max(0, Math.floor(ms / 60e3));
  if (min < 1) return 'Cierra ya';
  if (min < 60) return `Cierra en ${min} min`;
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return `Cierra en ${hrs} h ${min % 60} min`;
  const days = Math.floor(hrs / 24);
  return `Cierra en ${days} d ${hrs % 24} h`;
}

function plural(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

function logo(src) {
  return src
    ? h('img', { class: 'team-logo', src, alt: '', loading: 'lazy', width: 30, height: 30 })
    : h('span', { class: 'team-logo blank' });
}

function setView(...nodes) {
  $view.replaceChildren(...nodes);
}

function errorBox(message, retry) {
  return h('div', { class: 'empty' }, h('p', null, message), h('button', { class: 'btn small', onclick: retry }, 'Reintentar'));
}

// Pide los datos de una pestaña. Devuelve null si fallan o si ya se está viendo otra cosa.
async function load(path, loading, silent) {
  const turn = ++viewTurn;
  if (!silent) setView(h('p', { class: 'loading' }, loading));
  try {
    const data = await api(path);
    return turn === viewTurn ? data : null;
  } catch (err) {
    if (turn === viewTurn) {
      if (silent) toast(err.message, true);
      else setView(errorBox(err.message, () => route()));
    }
    return null;
  }
}

function statusBadge(m) {
  if (m.status === 'live') return h('span', { class: 'badge live' }, 'En juego');
  if (m.status === 'postponed') return h('span', { class: 'badge warn' }, 'Aplazado');
  if (m.status === 'canceled') return h('span', { class: 'badge warn' }, 'Suspendido');
  if (m.status === 'final') return h('span', { class: 'badge' }, 'Final');
  if (m.revealed) return h('span', { class: 'badge' }, 'Esperando resultado');
  return null;
}

function compLabel(m) {
  return h('span', { class: 'm-comp' }, m.competition + (m.stage ? ' · ' + m.stage : ''));
}

function pointsChips(p) {
  return h('div', { class: 'pts-chips' },
    h('span', { class: 'chip' + (p.sign ? ' hit' : '') }, (p.sign ? '✓' : '✗') + ' 1X2'),
    h('span', { class: 'chip' + (p.atleti ? ' hit' : '') }, (p.atleti ? '✓' : '✗') + ' Goles Atleti'),
    h('span', { class: 'chip' + (p.exact ? ' hit' : '') }, (p.exact ? '✓' : '✗') + ' Exacto'),
  );
}

// ---------------------------------------------------------------- arranque y rutas

async function boot() {
  try {
    const me = await api('/me');
    state.me = me.player;
    state.setup = me.setup;
    state.codeSet = me.codeSet;
  } catch (err) {
    setView(errorBox(err.message, boot));
    return;
  }
  if (!state.me) renderAuth();
  else route();
}

window.addEventListener('hashchange', () => { if (state.me) route(); });
document.addEventListener('visibilitychange', () => {
  // En Admin no: borraría lo que se esté escribiendo
  if (document.visibilityState === 'visible' && state.me && !$sheet.open && currentTab() !== 'admin') route(true);
});

function currentTab() {
  return location.hash.replace(/^#\/?/, '').split('/')[0] || 'pronosticos';
}

function route(silent) {
  document.body.classList.remove('auth');
  $tabs.hidden = false;
  $userBtn.hidden = false;
  $userBtn.textContent = state.me.name + ' ▾';
  document.getElementById('adminTab').hidden = !state.me.is_admin;

  const tab = currentTab();
  for (const a of $tabs.querySelectorAll('a')) a.classList.toggle('active', a.dataset.tab === tab);
  if (!silent) window.scrollTo(0, 0);

  const views = {
    pronosticos: viewPredictions,
    clasificacion: viewRanking,
    historial: viewHistory,
    normas: viewRules,
    admin: state.me.is_admin ? viewAdmin : viewPredictions,
  };
  (views[tab] || viewPredictions)(silent);
}

$userBtn.addEventListener('click', () => {
  openSheet(state.me.name, h('div', null,
    h('div', { class: 'card' },
      h('p', null, 'Estás dentro como ', h('b', null, state.me.name), '.'),
      h('p', { class: 'muted small' }, 'Si se te olvida el PIN, pídele al administrador que te ponga uno nuevo.'),
    ),
    h('button', { class: 'btn ghost block', onclick: () => { closeSheet(); showPlayer(state.me.id); } }, 'Ver mi historial'),
    h('button', {
      class: 'btn danger block spaced',
      onclick: async () => {
        await api('/logout', {}).catch(() => {});
        closeSheet();
        state.me = null;
        renderAuth();
      },
    }, 'Salir'),
  ));
});

// ---------------------------------------------------------------- acceso

function renderAuth(mode) {
  viewTurn++;
  state.drafts.clear();
  closeSheet();
  document.body.classList.add('auth');
  $tabs.hidden = true;
  $userBtn.hidden = true;
  const savedName = (() => { try { return localStorage.getItem('porra_name') || ''; } catch { return ''; } })();
  mode = mode || (!state.setup && savedName ? 'login' : 'register');

  const err = h('p', { class: 'form-error', role: 'alert' });

  const nameIn = h('input', {
    class: 'input', name: 'username', autocomplete: 'username', autocapitalize: 'words',
    maxlength: 24, required: true, value: mode === 'login' ? savedName : '',
    placeholder: mode === 'login' ? 'Tu nombre' : 'Ej.: Paco García',
  });
  const pinIn = h('input', {
    class: 'input pin-input', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 8,
    autocomplete: mode === 'login' ? 'current-password' : 'new-password', required: true, placeholder: '••••',
  });
  const pin2In = h('input', {
    class: 'input pin-input', type: 'password', inputmode: 'numeric', pattern: '[0-9]*', maxlength: 8,
    autocomplete: 'new-password', required: true, placeholder: '••••',
  });
  const codeIn = h('input', { class: 'input', autocomplete: 'off', autocapitalize: 'none', placeholder: 'Lo tienes en el grupo de WhatsApp' });

  const submit = h('button', { class: 'btn block', type: 'submit' }, mode === 'login' ? 'Entrar' : 'Apuntarme');

  const form = h('form', {
    class: 'card',
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      const name = nameIn.value.trim();
      const pin = pinIn.value.trim();
      if (!/^\d{4,8}$/.test(pin)) { err.textContent = 'El PIN tiene que ser de 4 a 8 cifras.'; return; }
      if (mode === 'register' && pin !== pin2In.value.trim()) { err.textContent = 'Los dos PIN no coinciden.'; return; }
      submit.disabled = true;
      try {
        if (mode === 'login') await api('/login', { name, pin });
        else await api('/register', { name, pin, code: codeIn.value });
        try { localStorage.setItem('porra_name', name); } catch {}
        const me = await api('/me');
        state.me = me.player;
        state.setup = me.setup;
        state.codeSet = me.codeSet;
        if (mode === 'register') toast(state.me.is_admin ? '¡Hecho! Eres el administrador.' : '¡Apuntado! A pronosticar.');
        location.hash = state.me.is_admin && mode === 'register' ? '#/admin' : '#/pronosticos';
        route();
      } catch (ex) {
        err.textContent = ex.message;
      } finally {
        submit.disabled = false;
      }
    },
  },
    mode === 'register' && state.setup
      ? h('div', { class: 'notice' }, 'Eres el primero: tú serás el administrador de la porra.')
      : null,
    h('label', { class: 'field' }, h('span', null, 'Nombre'), nameIn,
      mode === 'register' ? h('small', null, 'Como te conocen en el grupo. Es lo que verán los demás.') : null),
    h('label', { class: 'field' }, h('span', null, mode === 'login' ? 'PIN' : 'Inventa un PIN'), pinIn,
      mode === 'register' ? h('small', null, 'De 4 cifras (o hasta 8). Te lo pedirá para entrar desde otro móvil.') : null),
    mode === 'register' ? h('label', { class: 'field' }, h('span', null, 'Repite el PIN'), pin2In) : null,
    mode === 'register' && !state.setup ? h('label', { class: 'field' }, h('span', null, 'Código del grupo'), codeIn) : null,
    err,
    submit,
  );

  setView(h('div', { class: 'auth-wrap' },
    h('div', { class: 'hero' },
      h('img', { src: '/icon.svg', alt: '' }),
      h('h1', null, 'Porra Atlético de Madrid'),
      h('div', { class: 'forever' }, 'FOREVER'),
      h('p', null, 'Pronostica cada partido oficial del Atleti y suma puntos con el grupo.'),
    ),
    state.setup ? null : h('div', { class: 'seg' },
      h('button', { type: 'button', class: mode === 'login' ? 'on' : '', onclick: () => renderAuth('login') }, 'Ya estoy apuntado'),
      h('button', { type: 'button', class: mode === 'register' ? 'on' : '', onclick: () => renderAuth('register') }, 'Apuntarme'),
    ),
    form,
  ));
  (mode === 'login' && savedName ? pinIn : nameIn).focus({ preventScroll: true });
}

// ---------------------------------------------------------------- pronósticos

async function viewPredictions(silent) {
  const data = await load('/matches', 'Cargando partidos…', silent);
  if (!data) return;
  state.clockSkew = data.now - Date.now();
  const ms = data.matches;

  // Empezados y aún sin puntuar (en juego o esperando resultado)
  const pending = ms.filter((m) => m.revealed && m.status !== 'final');
  const upcoming = ms.filter((m) => !m.revealed && m.status !== 'canceled');
  const lastFinal = ms.filter((m) => m.status === 'final').slice(-1)[0];

  const out = [];
  if (pending.length) {
    out.push(h('h2', { class: 'section' }, 'Ahora mismo'));
    for (const m of pending) out.push(closedCard(m));
  }

  out.push(h('h2', { class: 'section' }, 'Próximos partidos'));
  if (!upcoming.length) {
    out.push(h('div', { class: 'empty' }, 'No hay partidos por jugar todavía. El calendario se actualiza solo.'));
  } else {
    state.missing = upcoming.filter((m) => m.open && !m.mine).length;
    state.$missing = h('p', { class: 'lead' });
    updateMissing();
    out.push(state.$missing);
    const shown = state.showAllUpcoming ? upcoming : upcoming.slice(0, UPCOMING_SHOWN);
    for (const m of shown) out.push(m.open ? openCard(m, data.players) : closedCard(m));
    if (upcoming.length > shown.length) {
      out.push(h('button', {
        class: 'btn ghost more-btn',
        onclick: () => { state.showAllUpcoming = true; viewPredictions(true); },
      }, `Ver todo el calendario (${upcoming.length - shown.length} más)`));
    }
  }

  if (lastFinal) {
    out.push(h('h2', { class: 'section' }, 'Último resultado'));
    out.push(closedCard(lastFinal));
  }
  setView(...out);
}

function updateMissing() {
  state.$missing.textContent = state.missing
    ? `Te faltan ${plural(state.missing, 'partido', 'partidos')} por pronosticar. Se cierra cada uno al empezar.`
    : 'Lo tienes todo pronosticado. Puedes cambiarlo hasta que empiece cada partido.';
}

function openCard(m, totalPlayers) {
  let saved = m.mine ? { ...m.mine } : null;
  let { home, away } = state.drafts.get(m.id) || saved || { home: 0, away: 0 };

  const card = h('div', { class: 'card' + (saved ? '' : ' unsaved') });
  const outHome = h('output', null, home);
  const outAway = h('output', null, away);
  const pill = h('span', { class: 'sign-pill' });
  const btn = h('button', { class: 'btn small' });
  const status = h('div');

  function refresh() {
    outHome.textContent = home;
    outAway.textContent = away;
    pill.textContent = sign(home, away);
    const dirty = !saved || saved.home !== home || saved.away !== away;
    btn.disabled = !dirty;
    btn.className = 'btn small' + (dirty ? '' : ' saved');
    btn.textContent = dirty ? 'Guardar' : 'Guardado ✓';
    card.classList.toggle('unsaved', !saved);
    status.replaceChildren(saved
      ? h('span', null, 'Tu pronóstico: ', h('b', null, `${saved.home}-${saved.away}`), ' ', pill)
      : h('span', null, 'Sin pronóstico todavía'));
  }

  function stepper(out, change) {
    const step = (n) => () => {
      change(n);
      state.drafts.set(m.id, { home, away });
      refresh();
    };
    return h('div', { class: 'stepper' },
      h('button', { type: 'button', 'aria-label': 'Un gol menos', onclick: step(-1) }, '−'),
      out,
      h('button', { type: 'button', 'aria-label': 'Un gol más', onclick: step(1) }, '+'),
    );
  }
  const clamp = (n) => Math.min(20, Math.max(0, n));

  btn.addEventListener('click', async () => {
    if (now() >= m.kickoff) { toast('Este partido ya ha empezado.', true); return; }
    btn.disabled = true;
    btn.textContent = 'Guardando…';
    try {
      const r = await api('/predictions/' + m.id, { home, away });
      if (!saved) {
        m.count++;
        state.missing = Math.max(0, state.missing - 1);
        updateMissing();
      }
      saved = r.mine;
      m.mine = r.mine;
      if (home === saved.home && away === saved.away) state.drafts.delete(m.id);
      toast(`Guardado: ${m.home.name} ${home}-${away} ${m.away.name}`);
      countLine.textContent = `${m.count} de ${totalPlayers} ya han pronosticado`;
    } catch (err) {
      toast(err.message, true);
    }
    refresh();
  });

  const closes = h('div', { class: 'closes', dataset: { kickoff: m.kickoff } });
  const countLine = h('div', null, `${m.count} de ${totalPlayers} ya han pronosticado`);
  updateCountdown(closes);

  card.append(
    h('div', { class: 'm-head' }, compLabel(m), h('span', { class: 'm-date' }, dateLabel(m))),
    h('div', { class: 'team-row' + (m.atleti_home ? ' atleti' : '') },
      logo(m.home.logo), h('span', { class: 'team-name' }, m.home.name), stepper(outHome, (n) => { home = clamp(home + n); })),
    h('div', { class: 'team-row' + (m.atleti_home ? '' : ' atleti') },
      logo(m.away.logo), h('span', { class: 'team-name' }, m.away.name), stepper(outAway, (n) => { away = clamp(away + n); })),
    h('div', { class: 'm-foot' },
      h('div', { class: 'info' }, status, closes, countLine),
      btn,
    ),
  );
  refresh();
  return card;
}

function closedCard(m, own = true) {
  const hasScore = m.home_goals != null && m.away_goals != null;
  const card = h('div', { class: 'card tappable', onclick: () => showMatch(m.id) });
  card.append(
    h('div', { class: 'm-head' }, compLabel(m), h('span', { class: 'm-date' }, statusBadge(m) || dateLabel(m))),
    h('div', { class: 'team-row' + (m.atleti_home ? ' atleti' : '') },
      logo(m.home.logo), h('span', { class: 'team-name' }, m.home.name),
      h('span', { class: 'team-score' }, hasScore ? m.home_goals : '–')),
    h('div', { class: 'team-row' + (m.atleti_home ? '' : ' atleti') },
      logo(m.away.logo), h('span', { class: 'team-name' }, m.away.name),
      h('span', { class: 'team-score' }, hasScore ? m.away_goals : '–')),
  );
  const mine = m.mine
    ? h('div', { class: 'my-pred' }, own ? 'Tu pronóstico: ' : 'Su pronóstico: ', h('b', null, `${m.mine.home}-${m.mine.away}`))
    : h('div', { class: 'my-pred' }, !m.revealed ? 'Sin pronóstico' : own ? 'No pronosticaste este partido' : 'No pronosticó este partido');
  const right = m.points
    ? h('div', { class: 'pts-total' + (m.points.pts ? '' : ' zero') }, '+' + m.points.pts, h('small', null, 'puntos'))
    : h('span', { class: 'muted small' }, m.revealed ? 'Ver todos ›' : '');
  card.append(h('div', { class: 'result-line' }, h('div', null, mine, m.points ? pointsChips(m.points) : null), right));
  return card;
}

function updateCountdown(el) {
  const k = Number(el.dataset.kickoff);
  const left = k - now();
  el.textContent = closesIn(left);
  el.classList.toggle('soon', left < 3 * 3600e3);
}

setInterval(() => {
  for (const el of document.querySelectorAll('.closes[data-kickoff]')) updateCountdown(el);
  // Si alguno acaba de cerrar, se repinta para bloquearlo
  const expired = [...document.querySelectorAll('.closes[data-kickoff]')].some((el) => Number(el.dataset.kickoff) <= now());
  if (expired && state.me && !$sheet.open) route(true);
}, 30e3);

// ---------------------------------------------------------------- detalle de partido

async function showMatch(id) {
  const d = await loadSheet('Pronósticos', '/matches/' + id);
  if (!d) return;
  const m = d.match;
  const hasScore = m.home_goals != null && m.away_goals != null;
  document.getElementById('sheetTitle').textContent = `${short(m.home.name)} – ${short(m.away.name)}`;

  const head = h('div', { class: 'card' },
    h('div', { class: 'm-head' }, compLabel(m), h('span', { class: 'm-date' }, statusBadge(m) || dateLabel(m))),
    h('div', { class: 'team-row' + (m.atleti_home ? ' atleti' : '') },
      logo(m.home.logo), h('span', { class: 'team-name' }, m.home.name), h('span', { class: 'team-score' }, hasScore ? m.home_goals : '–')),
    h('div', { class: 'team-row' + (m.atleti_home ? '' : ' atleti') },
      logo(m.away.logo), h('span', { class: 'team-name' }, m.away.name), h('span', { class: 'team-score' }, hasScore ? m.away_goals : '–')),
  );

  if (!d.revealed) {
    setSheet(head,
      h('p', { class: 'lead' }, 'Los pronósticos de los demás se ven cuando empieza el partido.'),
      d.who.length
        ? h('div', { class: 'card' }, h('p', { class: 'small muted' }, `Ya han pronosticado (${d.who.length}):`),
          h('div', { class: 'who-list' }, d.who.map((n) => h('span', { class: 'chip' }, n))))
        : h('div', { class: 'empty' }, 'Nadie ha pronosticado todavía.'),
    );
    return;
  }

  const list = d.predictions;
  const exact = list.filter((p) => p.points && p.points.exact).length;
  setSheet(head,
    m.status === 'final'
      ? h('p', { class: 'lead' }, exact ? `${plural(exact, 'pleno', 'plenos')} en este partido.` : 'Nadie ha clavado el resultado.')
      : h('p', { class: 'lead' }, 'Los puntos se suman cuando el partido termina.'),
    list.length
      ? h('ul', { class: 'pred-list' }, list.map((p) => h('li', { class: p.me ? 'me' : '' },
        h('span', { class: 'n' }, p.name),
        h('span', { class: 's' }, `${p.home}-${p.away}`),
        h('span', { class: 'p' }, p.points ? '+' + p.points.pts : ''),
      )))
      : h('div', { class: 'empty' }, 'Nadie pronosticó este partido.'),
  );
}

function short(name) {
  return name.replace('Atlético de Madrid', 'Atleti');
}

// ---------------------------------------------------------------- clasificación

async function viewRanking(silent) {
  const d = await load('/ranking', 'Cargando clasificación…', silent);
  if (!d) return;
  const out = [h('h2', { class: 'section' }, 'Clasificación')];
  out.push(h('p', { class: 'lead' }, d.finished
    ? `Tras ${plural(d.finished, 'partido', 'partidos')}. Toca a alguien para ver su historial.`
    : 'Todavía no se ha jugado ningún partido de la porra. Aquí irán sumando los puntos.'));
  out.push(h('ol', { class: 'rank' }, d.ranking.map((r) => h('li', {
    class: r.me ? 'me' : '',
    onclick: () => showPlayer(r.id),
  },
    h('span', { class: 'pos' + (d.finished && r.pos <= 3 && r.pts > 0 ? ' p' + r.pos : '') }, r.pos),
    h('span', { class: 'who' },
      h('b', null, r.name),
      h('span', null, r.played
        ? `${plural(r.exact, 'pleno', 'plenos')} · ${plural(r.sign, 'signo', 'signos')} · ${r.atleti} goles Atleti`
        : 'Sin partidos puntuados'),
    ),
    r.last ? h('span', { class: 'last' }, '+' + r.last) : null,
    h('span', { class: 'total' }, r.pts, h('small', null, 'pts')),
  ))));
  setView(...out);
}

async function showPlayer(id) {
  const d = await loadSheet('Historial', '/players/' + id);
  if (!d) return;
  document.getElementById('sheetTitle').textContent = d.player.name;
  const total = d.history.reduce((s, x) => s + (x.points ? x.points.pts : 0), 0);
  const played = d.history.filter((x) => x.mine).length;
  setSheet(
    h('p', { class: 'lead' }, `${total} puntos · ${played} de ${d.history.length} partidos pronosticados`),
    d.history.length
      ? d.history.map((x) => closedCard({ ...x.match, mine: x.mine, points: x.points }, id === state.me.id))
      : h('div', { class: 'empty' }, 'Aún no ha empezado ningún partido.'),
  );
}

// ---------------------------------------------------------------- historial

async function viewHistory(silent) {
  const data = await load('/matches', 'Cargando historial…', silent);
  if (!data) return;
  const past = data.matches.filter((m) => m.revealed).reverse();
  const total = past.reduce((s, m) => s + (m.points ? m.points.pts : 0), 0);
  const out = [h('h2', { class: 'section' }, 'Tu historial')];
  if (!past.length) {
    out.push(h('div', { class: 'empty' }, 'Todavía no se ha jugado ningún partido de la porra.'));
  } else {
    out.push(h('p', { class: 'lead' }, `Llevas ${plural(total, 'punto', 'puntos')}. Toca un partido para ver qué puso cada uno.`));
    for (const m of past) out.push(closedCard(m));
  }
  setView(...out);
}

// ---------------------------------------------------------------- normas

function viewRules() {
  viewTurn++;
  const ex = (pred, pts, why) => h('tr', null, h('td', null, h('b', null, pred), h('small', null, why)), h('td', null, pts));
  setView(
    h('h2', { class: 'section' }, 'Cómo se puntúa'),
    h('div', { class: 'card' },
      h('table', { class: 'rules-table' },
        h('tr', null, h('td', null, h('b', null, 'Acertar el signo 1X2'), h('small', null, 'Quién gana o si hay empate')), h('td', null, '+' + POINTS.sign)),
        h('tr', null, h('td', null, h('b', null, 'Acertar los goles del Atleti'), h('small', null, 'Los que marca el Atlético, juegue en casa o fuera')), h('td', null, '+' + POINTS.atleti)),
        h('tr', null, h('td', null, h('b', null, 'Acertar el resultado exacto'), h('small', null, 'Se suma a lo anterior: un pleno da 7')), h('td', null, '+' + POINTS.exact)),
      ),
    ),
    h('h2', { class: 'section' }, 'Ejemplo: Atlético 2 – 1 Rival'),
    h('div', { class: 'card' },
      h('table', { class: 'rules-table example' },
        ex('2-1', '7', 'Pleno: signo + goles del Atleti + exacto'),
        ex('2-0', '3', 'Signo y goles del Atleti'),
        ex('3-1', '1', 'Solo el signo'),
        ex('2-2', '2', 'Solo los goles del Atleti'),
        ex('0-1', '0', 'Nada'),
      ),
    ),
    h('h2', { class: 'section' }, 'Reglas'),
    h('div', { class: 'card' },
      h('ul', null,
        h('li', null, 'Entran todos los partidos oficiales del Atleti: LaLiga, Champions, Copa del Rey y Supercopa. Los amistosos no.'),
        h('li', null, 'Puedes cambiar tu pronóstico las veces que quieras hasta que empiece el partido. Al empezar se cierra.'),
        h('li', null, 'Lo que han puesto los demás se ve en cuanto empieza el partido, no antes.'),
        h('li', null, 'Cuenta el marcador final, con prórroga si la hay. Los penaltis no cuentan.'),
        h('li', null, 'Si no pronosticas un partido, ese partido son 0 puntos. No hace falta jugarlos todos.'),
        h('li', null, 'Empate en la clasificación: gana quien tenga más plenos y, después, más goles del Atleti acertados.'),
        h('li', null, 'El calendario y los resultados se cargan solos. Si algo sale mal, el administrador lo corrige.'),
      ),
    ),
    h('h2', { class: 'section' }, 'Truco'),
    h('div', { class: 'card' },
      h('p', null, 'Añádela a la pantalla de inicio del móvil para tenerla como una app: en el navegador, menú ', h('b', null, '⋮'), ' o ', h('b', null, 'Compartir'), ' → ', h('b', null, 'Añadir a pantalla de inicio'), '.'),
    ),
  );
}

// ---------------------------------------------------------------- admin

async function viewAdmin(silent) {
  const d = await load('/admin', 'Cargando…', silent);
  if (!d) return;
  setView(
    adminInvite(d),
    adminSync(d),
    adminMatches(d),
    adminNewMatch(),
    adminPlayers(d),
  );
}

function adminInvite(d) {
  const codeIn = h('input', { class: 'input', value: d.group_code, maxlength: 40, placeholder: 'Ej.: rojiblanco26', autocomplete: 'off' });
  const url = location.origin;
  const text = `⚪🔴 Porra Atlético de Madrid Forever\nApúntate aquí: ${url}\nCódigo del grupo: ${d.group_code}`;
  return h('div', null,
    h('h2', { class: 'section' }, 'Invitar al grupo'),
    h('div', { class: 'card' },
      d.group_code
        ? null
        : h('div', { class: 'notice' }, 'Pon un código del grupo: sin él nadie más se puede apuntar.'),
      h('label', { class: 'field' }, h('span', null, 'Código del grupo'),
        h('div', { class: 'admin-row' }, codeIn,
          h('button', {
            class: 'btn small navy',
            onclick: async () => {
              try {
                await api('/admin/settings', { group_code: codeIn.value });
                toast('Código guardado');
                viewAdmin(true);
              } catch (err) { toast(err.message, true); }
            },
          }, 'Guardar')),
        h('small', null, 'Lo pedirá al apuntarse. Quien no lo sepa no puede entrar.')),
      d.group_code ? h('div', null,
        h('div', { class: 'invite' }, text),
        h('div', { class: 'adm-actions' },
          h('a', { class: 'btn small', href: 'https://wa.me/?text=' + encodeURIComponent(text), target: '_blank', rel: 'noopener' }, 'Enviar por WhatsApp'),
          h('button', {
            class: 'btn small ghost',
            onclick: async () => {
              try { await navigator.clipboard.writeText(text); toast('Copiado'); } catch { toast('No se pudo copiar', true); }
            },
          }, 'Copiar'),
        ),
      ) : null,
    ),
  );
}

function adminSync(d) {
  const info = d.sync_info;
  const sinceIn = h('input', { class: 'input', type: 'date', value: d.since });
  const line = info
    ? (info.ok
      ? `Última sincronización: ${fmtFull.format(info.at)} · ${info.events} partidos oficiales en ESPN · ${info.inserted} nuevos · ${info.updated} actualizados.`
      : `Último intento ${fmtFull.format(info.at)} falló: ${info.error}`)
    : 'Todavía no se ha sincronizado.';
  return h('div', null,
    h('h2', { class: 'section' }, 'Calendario automático'),
    h('div', { class: 'card' },
      h('p', { class: 'small muted' }, 'Los partidos y resultados se traen solos de ESPN: cada 3 horas y cada 15 min mientras hay partido.'),
      h('p', { class: 'small' }, line),
      h('div', { class: 'adm-actions' },
        h('button', {
          class: 'btn small navy',
          onclick: async (e) => {
            e.target.disabled = true;
            try {
              const r = await api('/admin/sync', {});
              toast(r.ok ? `Sincronizado: ${r.inserted} nuevos, ${r.updated} actualizados` : 'ESPN no responde: ' + r.error, !r.ok);
              viewAdmin(true);
            } catch (err) { toast(err.message, true); e.target.disabled = false; }
          },
        }, 'Sincronizar ahora'),
      ),
      h('label', { class: 'field spaced' }, h('span', null, 'La porra empieza el'),
        h('div', { class: 'admin-row' }, sinceIn,
          h('button', {
            class: 'btn small ghost',
            onclick: async () => {
              try { await api('/admin/settings', { since: sinceIn.value }); toast('Guardado. Sincroniza para traer los partidos.'); } catch (err) { toast(err.message, true); }
            },
          }, 'Guardar')),
        h('small', null, 'Los partidos anteriores a esta fecha no se importan.')),
    ),
  );
}

function adminMatches(d) {
  const t = now();
  const all = d.matches;
  const upcomingIdx = all.findIndex((m) => m.kickoff > t - 6 * 3600e3);
  let showPast = false;
  const list = h('ul', { class: 'adm-list' });
  const toggle = h('button', { class: 'btn small ghost past-toggle' });

  function draw() {
    const items = showPast || upcomingIdx < 0 ? all : all.slice(upcomingIdx);
    const past = upcomingIdx < 0 ? 0 : upcomingIdx;
    list.replaceChildren(...items.map(adminMatchItem));
    toggle.hidden = past === 0;
    toggle.textContent = showPast ? 'Ocultar partidos pasados' : `Ver partidos pasados (${past})`;
  }
  toggle.addEventListener('click', () => { showPast = !showPast; draw(); });
  draw();

  return h('div', null,
    h('h2', { class: 'section' }, `Partidos (${all.length})`),
    h('div', { class: 'card' },
      h('p', { class: 'small muted' }, 'Toca un partido para corregir el resultado, la fecha o sacarlo de la porra.'),
      toggle,
      list,
    ),
  );
}

function adminMatchItem(m) {
  const hasScore = m.home_goals != null && m.away_goals != null;
  const tags = [];
  if (m.hidden) tags.push('oculto');
  if (m.manual_result) tags.push('resultado a mano');
  if (m.manual_kickoff) tags.push('fecha a mano');
  if (!m.espn) tags.push('creado a mano');
  if (m.time_tbc) tags.push('hora por confirmar');
  const statusTxt = { scheduled: '', live: 'en juego', final: 'final', postponed: 'aplazado', canceled: 'suspendido' }[m.status];

  const li = h('li');
  const edit = h('div', { class: 'adm-edit', hidden: true });
  const line = h('div', { class: 'adm-line', onclick: () => { edit.hidden = !edit.hidden; } },
    h('div', { class: 't' },
      h('b', null, `${m.home.name} ${hasScore ? m.home_goals + '-' + m.away_goals : 'vs'} ${m.away.name}`),
      h('span', null, `${m.competition} · ${fmtFull.format(m.kickoff)}${statusTxt ? ' · ' + statusTxt : ''}${tags.length ? ' · ' + tags.join(', ') : ''}`),
    ),
    h('span', { class: 'muted' }, '›'),
  );

  const hIn = h('input', { class: 'input mini', type: 'number', min: 0, max: 20, inputmode: 'numeric', value: hasScore ? m.home_goals : '' });
  const aIn = h('input', { class: 'input mini', type: 'number', min: 0, max: 20, inputmode: 'numeric', value: hasScore ? m.away_goals : '' });
  const kIn = h('input', { class: 'input', type: 'datetime-local', value: toSpainInput(m.kickoff) });

  const act = async (body, msg) => {
    try {
      await api('/admin/matches/' + m.id, body);
      toast(msg);
      viewAdmin(true);
    } catch (err) { toast(err.message, true); }
  };

  edit.append(
    h('div', null,
      h('div', { class: 'small' }, 'Resultado final'),
      h('div', { class: 'admin-row' },
        hIn, h('span', null, '-'), aIn,
        h('button', {
          class: 'btn small navy',
          onclick: () => {
            if (hIn.value === '' || aIn.value === '') { toast('Pon los dos marcadores', true); return; }
            act({ action: 'result', home: Number(hIn.value), away: Number(aIn.value) }, 'Resultado guardado y puntos recalculados');
          },
        }, 'Guardar resultado'),
      ),
    ),
    m.manual_result ? h('button', { class: 'btn small ghost', onclick: () => act({ action: 'auto_result' }, 'Resultado devuelto a ESPN') },
      m.espn ? 'Volver al resultado de ESPN' : 'Borrar resultado') : null,
    h('div', null,
      h('div', { class: 'small' }, 'Fecha y hora (hora de España)'),
      h('div', { class: 'admin-row' }, kIn,
        h('button', {
          class: 'btn small ghost',
          onclick: () => {
            const k = fromSpainInput(kIn.value);
            if (!k) { toast('Fecha no válida', true); return; }
            act({ action: 'kickoff', kickoff: k }, 'Fecha cambiada');
          },
        }, 'Cambiar')),
    ),
    m.manual_kickoff && m.espn ? h('button', { class: 'btn small ghost', onclick: () => act({ action: 'auto_kickoff' }, 'La fecha vuelve a venir de ESPN') }, 'Que la fecha venga de ESPN') : null,
    h('div', { class: 'adm-actions' },
      h('button', {
        class: 'btn small ghost',
        onclick: () => act({ action: 'hide', hidden: !m.hidden }, m.hidden ? 'El partido vuelve a la porra' : 'Partido fuera de la porra'),
      }, m.hidden ? 'Volver a meterlo en la porra' : 'Sacarlo de la porra'),
      !m.espn ? h('button', {
        class: 'btn small danger',
        onclick: () => { if (confirm('¿Borrar este partido y sus pronósticos?')) act({ action: 'delete' }, 'Partido borrado'); },
      }, 'Borrar') : null,
    ),
  );
  li.append(line, edit);
  return li;
}

function adminNewMatch() {
  const compIn = h('select', { class: 'input' },
    ['LaLiga', 'Champions League', 'Copa del Rey', 'Supercopa de España', 'Europa League', 'Otra'].map((c) => h('option', null, c)));
  const rivalIn = h('input', { class: 'input', maxlength: 40, placeholder: 'Ej.: Real Madrid' });
  const stageIn = h('input', { class: 'input', maxlength: 40, placeholder: 'Opcional: Octavos, ida…' });
  const whereIn = h('select', { class: 'input' }, h('option', { value: '1' }, 'En casa (Metropolitano)'), h('option', { value: '0' }, 'Fuera'));
  const kIn = h('input', { class: 'input', type: 'datetime-local' });
  const box = h('div', { class: 'card', hidden: true },
    h('p', { class: 'small muted' }, 'Solo si ESPN no lo trae (por ejemplo, una ronda de Copa recién sorteada que tarde en salir).'),
    h('label', { class: 'field' }, h('span', null, 'Competición'), compIn),
    h('label', { class: 'field' }, h('span', null, 'Rival'), rivalIn),
    h('label', { class: 'field' }, h('span', null, 'Ronda'), stageIn),
    h('label', { class: 'field' }, h('span', null, 'Dónde'), whereIn),
    h('label', { class: 'field' }, h('span', null, 'Fecha y hora (hora de España)'), kIn),
    h('button', {
      class: 'btn block',
      onclick: async () => {
        const k = fromSpainInput(kIn.value);
        if (!k) { toast('Pon la fecha y hora', true); return; }
        try {
          await api('/admin/matches', {
            competition: compIn.value === 'Otra' ? 'Oficial' : compIn.value,
            rival: rivalIn.value, stage: stageIn.value, atleti_home: whereIn.value === '1', kickoff: k,
          });
          toast('Partido añadido');
          viewAdmin(true);
        } catch (err) { toast(err.message, true); }
      },
    }, 'Añadir partido'),
  );
  return h('div', null,
    h('h2', { class: 'section' }, 'Añadir partido a mano'),
    h('button', { class: 'btn small ghost', onclick: (e) => { box.hidden = !box.hidden; e.target.hidden = true; } }, 'Añadir un partido'),
    box,
  );
}

function adminPlayers(d) {
  const act = async (p, body, msg) => {
    try {
      await api('/admin/players/' + p.id, body);
      toast(msg);
      viewAdmin(true);
    } catch (err) { toast(err.message, true); }
  };
  return h('div', null,
    h('h2', { class: 'section' }, `Jugadores (${d.players.length})`),
    h('div', { class: 'card' },
      h('ul', { class: 'adm-list' }, d.players.map((p) => {
        const edit = h('div', { class: 'adm-edit', hidden: true },
          h('div', { class: 'adm-actions' },
            h('button', {
              class: 'btn small ghost',
              onclick: () => {
                const pin = prompt(`Nuevo PIN para ${p.name} (4 a 8 cifras):`);
                if (pin) act(p, { action: 'pin', pin: pin.trim() }, `PIN cambiado. Díselo a ${p.name}.`);
              },
            }, 'Poner PIN nuevo'),
            h('button', {
              class: 'btn small ghost',
              onclick: () => {
                const name = prompt('Nuevo nombre:', p.name);
                if (name && name.trim() !== p.name) act(p, { action: 'rename', name }, 'Nombre cambiado');
              },
            }, 'Cambiar nombre'),
            p.id !== state.me.id ? h('button', {
              class: 'btn small ghost',
              onclick: () => act(p, { action: 'admin', value: !p.is_admin }, p.is_admin ? 'Ya no es administrador' : 'Ahora es administrador'),
            }, p.is_admin ? 'Quitar administrador' : 'Hacer administrador') : null,
            p.id !== state.me.id ? h('button', {
              class: 'btn small danger',
              onclick: () => {
                if (confirm(`¿Borrar a ${p.name} y todos sus pronósticos? No se puede deshacer.`)) act(p, { action: 'delete' }, 'Jugador borrado');
              },
            }, 'Borrar') : null,
          ),
        );
        return h('li', null,
          h('div', { class: 'adm-line', onclick: () => { edit.hidden = !edit.hidden; } },
            h('div', { class: 't' },
              h('b', null, p.name, p.is_admin ? ' ' : null, p.is_admin ? h('span', { class: 'badge' }, 'admin') : null,
                p.locked ? ' ' : null, p.locked ? h('span', { class: 'badge warn' }, 'bloqueado') : null),
              h('span', null, `${plural(p.preds, 'pronóstico', 'pronósticos')} · apuntado el ${fmtDay.format(p.created_at)}`),
            ),
            h('span', { class: 'muted' }, '›'),
          ),
          edit,
        );
      })),
    ),
  );
}

// Las casillas de fecha van en hora de España aunque el móvil esté en otra zona (Canarias, un viaje…).
function toSpainInput(ms) {
  return fmtInput.format(ms).replace(' ', 'T');
}

function fromSpainInput(value) {
  const asUtc = Date.parse(value + 'Z');
  if (!Number.isFinite(asUtc)) return NaN;
  const offset = (ms) => Date.parse(toSpainInput(ms) + 'Z') - ms;
  return asUtc - offset(asUtc - offset(asUtc)); // dos pasadas por si cae junto al cambio de hora
}

// ---------------------------------------------------------------- hoja

function openSheet(title, ...content) {
  document.getElementById('sheetTitle').textContent = title;
  setSheet(...content);
  if (!$sheet.open) $sheet.showModal();
}

// Como load(), pero para la hoja
async function loadSheet(title, path) {
  openSheet(title, h('p', { class: 'loading' }, 'Cargando…'));
  const turn = ++sheetTurn;
  try {
    const data = await api(path);
    return turn === sheetTurn ? data : null;
  } catch (err) {
    if (turn === sheetTurn) setSheet(h('div', { class: 'empty' }, err.message));
    return null;
  }
}

function setSheet(...content) {
  document.getElementById('sheetBody').replaceChildren(...content.flat());
}

function closeSheet() {
  sheetTurn++;
  if ($sheet.open) $sheet.close();
}

document.getElementById('sheetClose').addEventListener('click', closeSheet);
$sheet.addEventListener('click', (e) => { if (e.target === $sheet) closeSheet(); });

boot();
