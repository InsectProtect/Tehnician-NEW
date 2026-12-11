// v156: наблюдатель 24/7 — без ИИ (дёшево), проверка каждые WATCH_EVERY_MIN (10) минут круглосуточно:
//   amoCRM — неразобранные/новые заявки без задачи > 30 мин, отказы от 2000 лей, задачи просрочены > 2 ч;
//   таблица «Ip 2026» — на сегодня/завтра: новые и удалённые строки, выезд скоро (≤ 2 ч), а техника нет;
//   АТС Moldcell — звонки приходят вебхуком /api/hooks/pbx/:token; пропущенный входящий, по которому за 15 мин
//   никто не перезвонил и не ответил, — событие.
// События пишутся в watch_events (уникальный key — одно событие один раз). Владельцу — одно сообщение на пачку
// с кнопками «📨 Ирине / 📨 Саше» (переслать менеджеру). Ночью (WATCH_QUIET 21-8) копится и приходит утром.
// Первый запуск — «база»: текущие события запоминаются без сообщений. ИИ-директор видит события в своих разборах.
import crypto from 'node:crypto';
import { sendMessage, escHtml, answerCallback } from './tgbot.js';
import { amoWatchEvents } from './mgrbot.js';
import { sheetDayRows } from './dispatch.js';

const TZ = process.env.TZ_DISPLAY || 'Europe/Chisinau';
const EVERY = Math.max(5, Number(process.env.WATCH_EVERY_MIN || 10));
const OWNERS = () => String(process.env.WATCH_TO || process.env.DIRECTOR_TO || '146327733').split(',').map((x) => x.trim()).filter(Boolean);
const QUIET = () => { const m = String(process.env.WATCH_QUIET || '21-8').match(/^(\d+)-(\d+)$/); return m ? [Number(m[1]), Number(m[2])] : [21, 8]; };
const MANAGERS = (() => {
  try { if (process.env.DIRECTOR_MANAGERS) return JSON.parse(process.env.DIRECTOR_MANAGERS); } catch { /* */ }
  return { irina: { name: 'Ирина', tg: '6517394548' }, sasha: { name: 'Саша', tg: '8253918452' } };
})();
const last8 = (p) => String(p || '').replace(/\D/g, '').slice(-8);
const hash = (s) => crypto.createHash('sha1').update(String(s)).digest('hex').slice(0, 12);
function lp(d = new Date()) {
  const f = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).map((p) => [p.type, p.value]));
  return { h: +f.hour % 24, mi: +f.minute, label: `${f.hour}:${f.minute}`, day: `${f.year}-${f.month}-${f.day}` };
}
const hm = (iso) => new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

// разбор вебхука АТС: поля у разных АТС называются по-разному
export function parsePbx(b = {}) {
  const pick = (...keys) => { for (const k of keys) { const v = b[k] ?? b.data?.[k] ?? b.call?.[k]; if (v != null && v !== '') return v; } return ''; };
  const dirRaw = String(pick('direction', 'type', 'call_type', 'dir', 'cmd', 'event')).toLowerCase();
  const inbound = /in|incom|вход/.test(dirRaw) && !/out|исх/.test(dirRaw);
  const outbound = /out|исх/.test(dirRaw);
  const from = String(pick('phone', 'caller', 'caller_id', 'callerid', 'src', 'from', 'client', 'number', 'clid'));
  const to = String(pick('called', 'dst', 'to', 'destination'));
  const statusRaw = String(pick('status', 'disposition', 'result', 'state', 'call_status')).toLowerCase();
  const duration = Number(pick('duration', 'billsec', 'talk_time', 'conversation_duration', 'answered_duration')) || 0;
  const missed = /notavailable|notfound|notallowed|miss|no.?answer|noanswer|busy|fail|cancel|lost|пропущ|неотвеч/.test(statusRaw) || (!outbound && !/answer|success|ok|успеш/.test(statusRaw) && duration === 0 && /end|hangup|history|finish/.test(dirRaw + statusRaw));
  const tm = pick('start', 'time', 'date', 'datetime', 'start_time', 'timestamp', 'created_at');
  let at = new Date();
  if (tm) {
    const c = String(tm).match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/); // формат АТС Moldcell: 20261211T071500Z
    const n = Number(tm);
    const d = c ? new Date(Date.UTC(+c[1], +c[2] - 1, +c[3], +c[4], +c[5], +c[6])) : new Date(Number.isFinite(n) && n > 1e9 ? (n < 1e12 ? n * 1000 : n) : String(tm).replace(' ', 'T'));
    if (!Number.isNaN(d.getTime())) at = d;
  }
  const client = outbound ? to || from : from;
  return { at: at.toISOString(), dir: outbound ? 'out' : inbound ? 'in' : (missed ? 'in' : ''), phone: client, ext: String(pick('user', 'ext', 'extension', 'employee', 'operator', 'agent')), status: missed ? 'missed' : (duration > 0 || /answer|success|ok|успеш/.test(statusRaw) ? 'answered' : (statusRaw || dirRaw || '?')), duration, call_id: String(pick('call_id', 'callid', 'uid', 'uniqueid', 'id', 'unique_call_id')) };
}

export function initWatch({ db, route, must, getSetting, setSetting, audit, publicBase }) {
  const nowIso = () => new Date().toISOString();
  let running = false;

  let sheetHook = null; // v162: диспетчер — новая строка таблицы без техника → карточка Ирине
  const DISPATCH_HOURS = () => { const m = String(process.env.DISPATCH_HOURS || '7-22').match(/^(\d+)-(\d+)$/); return m ? [Number(m[1]), Number(m[2])] : [7, 22]; };
  async function addEvents(list, baseline) {
    let n = 0; const added = [];
    for (const e of list) {
      const [ex] = await db.query('SELECT key FROM watch_events WHERE key = $1', [e.key]);
      if (ex) continue;
      await db.query('INSERT INTO watch_events (key, id, kind, src, text, created_at, sent_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
        [e.key, crypto.randomUUID().slice(0, 10), e.kind || 'info', e.src || '', String(e.text).slice(0, 900), nowIso(), baseline ? 'baseline' : null]);
      n += 1; added.push(e);
    }
    return { n, added };
  }

  // ---------- таблица «Ip 2026» ----------
  async function sheetEvents(state) {
    const ev = []; const t = lp();
    for (const arg of ['today', 'tomorrow']) {
      const d = await sheetDayRows(arg);
      const rows = d.rows.map((r) => ({ ...r, k: hash(`${r.time}|${r.text}|${last8(r.phone)}`) }));
      const prev = state.sheet?.[d.day];
      if (prev) {
        const was = new Set(prev.map((x) => x.k)); const now = new Set(rows.map((x) => x.k));
        for (const r of rows) if (!was.has(r.k)) ev.push({ row: r, day: d.day, key: `sheet:add:${d.day}:${r.k}`, kind: 'sheet', src: 'sheet', text: `📋 В таблицу на ${d.day} добавлен выезд: ${r.time} — ${r.text.slice(0, 160)}${r.tech ? ` — ${r.tech}` : ' — техник не указан'}` });
        for (const r of prev) if (!now.has(r.k)) ev.push({ key: `sheet:del:${d.day}:${r.k}`, kind: 'info', src: 'sheet', text: `📋 Из таблицы на ${d.day} убран/изменён выезд: ${r.time} — ${String(r.text || '').slice(0, 160)}` });
      }
      state.sheet = { ...(state.sheet || {}), [d.day]: rows.map((r) => ({ k: r.k, time: r.time, text: r.text.slice(0, 200) })) };
      if (arg === 'today') {
        const nowMin = t.h * 60 + t.mi;
        for (const r of rows) {
          const m = String(r.time).match(/^(\d{1,2}):(\d{2})$/); if (!m || r.tech) continue;
          const at = Number(m[1]) * 60 + Number(m[2]);
          if (at - nowMin <= 120 && at - nowMin > -30) ev.push({ key: `sheet:notech:${d.day}:${r.k}`, kind: 'sheet', src: 'sheet', text: `🚐 Через ${Math.max(0, at - nowMin)} мин выезд без техника (таблица ${d.day}): ${r.time} — ${r.text.slice(0, 160)}` });
        }
      }
    }
    for (const k of Object.keys(state.sheet || {})) { const [dd, mm, yy] = k.split('.'); if (`${yy}-${mm}-${dd}` < t.day) delete state.sheet[k]; }
    return ev;
  }

  // ---------- АТС ----------
  // Забор истории звонков по API АТС Moldcell (если задан ключ): GET https://<домен>/crmapi/v1/history/json, заголовок X-API-KEY
  async function savePbx(c, raw) {
    const id = c.call_id ? `${c.call_id}:${c.status}` : crypto.randomUUID();
    const [ex] = await db.query('SELECT id FROM pbx_calls WHERE id = $1', [id]);
    if (ex) return false;
    await db.query('INSERT INTO pbx_calls (id, at, dir, phone, ext, status, duration, raw, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [id, c.at, c.dir, c.phone.slice(0, 40), c.ext.slice(0, 40), c.status.slice(0, 30), c.duration, JSON.stringify(raw || {}).slice(0, 4000), nowIso()]);
    return true;
  }
  async function pbxPull() {
    const key = process.env.MOLDCELL_PBX_KEY || process.env.PBX_API_KEY;
    if (!key) return 0;
    const host = (process.env.MOLDCELL_PBX_DOMAIN || 'garnetlux.pbx.moldcell.md').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
    const r = await fetch(`https://${host}/crmapi/v1/history/json?period=today&type=all&limit=500`, { headers: { 'X-API-KEY': key, Accept: 'application/json' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error(`АТС ответила ${r.status}`);
    const j = await r.json();
    const list = Array.isArray(j) ? j : (j.data || j.items || j.history || []);
    let n = 0;
    for (const x of list) {
      const c = parsePbx({ ...x, phone: x.client || x.phone, type: x.type === 'missed' ? 'in' : x.type, status: x.type === 'missed' ? 'Missed' : x.status });
      if (await savePbx(c, x)) n += 1;
    }
    return n;
  }
  async function pbxEvents() {
    const since = new Date(Date.now() - 24 * 3600e3).toISOString();
    const calls = await db.query('SELECT id, at, dir, phone, status FROM pbx_calls WHERE at >= $1 ORDER BY at', [since]);
    const ev = [];
    for (const c of calls) {
      if (c.status !== 'missed' || c.dir === 'out' || !last8(c.phone)) continue;
      if (Date.now() - Date.parse(c.at) < 15 * 60e3) continue;
      const k = last8(c.phone);
      const later = calls.some((x) => last8(x.phone) === k && x.at > c.at && (x.dir === 'out' || x.status === 'answered'));
      if (later) continue;
      const tries = calls.filter((x) => last8(x.phone) === k && x.status === 'missed' && x.at <= c.at).length;
      ev.push({ key: `missed:${k}:${c.at.slice(0, 13)}`, kind: 'call', src: 'pbx', text: `📞 Пропущенный ${hm(c.at)} от ${c.phone}${tries > 1 ? ` (звонил ${tries} раза)` : ''} — никто не перезвонил ${Math.round((Date.now() - Date.parse(c.at)) / 60e3)} мин` });
    }
    return ev;
  }

  async function check({ force = false } = {}) {
    if (running) return { busy: true };
    running = true;
    try {
      const state = (await getSetting('watch_state', null)) || {};
      const baseline = !state.base;
      const all = []; const errors = [];
      try { all.push(...(await amoWatchEvents()).map((e) => ({ ...e, src: 'amo' }))); } catch (e) { errors.push(`amoCRM: ${e.message}`); }
      try { all.push(...(await sheetEvents(state))); } catch (e) { errors.push(`таблица: ${e.message}`); }
      try { await pbxPull(); } catch (e) { errors.push(`АТС API: ${e.message}`); }
      try { all.push(...(await pbxEvents())); } catch (e) { errors.push(`АТС: ${e.message}`); }
      const { n: added, added: fresh } = await addEvents(all, baseline);
      // диспетчер: пн–сб в рабочие часы — новые выезды без техника сразу с подбором
      const t = lp(); const wd = new Date().toLocaleDateString('en-US', { timeZone: TZ, weekday: 'short' }); const [ha, hb] = DISPATCH_HOURS();
      if (sheetHook && !baseline && wd !== 'Sun' && t.h >= ha && t.h < hb) {
        for (const e of fresh.filter((x) => x.row && !x.row.tech)) await sheetHook(e.row, e.day).catch((er) => console.error('dispatch hook', er.message));
      }
      state.base = state.base || nowIso(); state.last = nowIso(); state.errors = errors;
      await setSetting('watch_state', state);
      await deliver(force);
      return { added, baseline, errors, seen: all.length };
    } finally { running = false; }
  }

  async function deliver(force) {
    const t = lp(); const [qa, qb] = QUIET();
    const quiet = qa > qb ? (t.h >= qa || t.h < qb) : (t.h >= qa && t.h < qb);
    if (quiet && !force) return;
    const list = await db.query('SELECT * FROM watch_events WHERE sent_at IS NULL ORDER BY created_at LIMIT 30');
    if (!list.length) return;
    const show = list.slice(0, 10);
    const L = [`👁 <b>Наблюдатель · ${t.label}</b>${list.length > show.length ? ` · ещё ${list.length - show.length} в следующем сообщении` : ''}`, ''];
    const kb = [];
    show.forEach((e, i) => {
      L.push(`${i + 1}. ${escHtml(e.text)}`);
      if (['lead', 'task', 'call', 'sheet'].includes(e.kind)) kb.push(Object.entries(MANAGERS).map(([k, m]) => ({ text: `📨 ${i + 1} → ${m.name}`, callback_data: `wfw:${e.id}:${k}` })));
    });
    for (const to of OWNERS()) await sendMessage(to, L.join('\n'), kb.length ? { replyMarkup: { inline_keyboard: kb.slice(0, 10) } } : {}).catch((e) => console.error('watch send', e.message));
    for (const e of show) await db.query('UPDATE watch_events SET sent_at = $1 WHERE key = $2', [nowIso(), e.key]);
  }

  async function onCallback(q) {
    const m = String(q.data || '').match(/^wfw:([\w-]+):(\w+)$/);
    if (!m) return false;
    if (!OWNERS().includes(String(q.from?.id))) { await answerCallback(q.id, 'Только владелец'); return true; }
    const [e] = await db.query('SELECT * FROM watch_events WHERE id = $1', [m[1]]);
    const mg = MANAGERS[m[2]];
    if (!e || !mg) { await answerCallback(q.id, 'Не найдено'); return true; }
    const r = await sendMessage(mg.tg, `👁 <b>Проверьте, пожалуйста</b>\n${escHtml(e.text)}`).catch(() => null);
    await answerCallback(q.id, r ? `Отправлено: ${mg.name}` : 'Не отправилось');
    if (r) { await db.query('UPDATE watch_events SET fwd = $1 WHERE key = $2', [`${e.fwd ? `${e.fwd},` : ''}${m[2]}`, e.key]); await audit({ id: q.from.id, name: 'Владелец' }, 'Наблюдатель: переслано', mg.name, e.text.slice(0, 300)); }
    return true;
  }

  /** Для директора: события за сутки текстом. */
  async function digest(hours = 24) {
    const r = await db.query("SELECT kind, src, text, created_at, fwd FROM watch_events WHERE created_at >= $1 AND (sent_at IS NULL OR sent_at <> 'baseline') ORDER BY created_at DESC LIMIT 40", [new Date(Date.now() - hours * 3600e3).toISOString()]);
    return r.length ? r.map((x) => `[${hm(x.created_at)}] ${x.text}${x.fwd ? ` (переслано: ${x.fwd})` : ''}`).join('\n') : 'Событий не было.';
  }

  // ---------- вебхук АТС ----------
  async function pbxToken() {
    const c = (await getSetting('pbx_hook', null)) || {};
    if (c.token) return c.token;
    const token = crypto.randomBytes(18).toString('base64url');
    await setSetting('pbx_hook', { token, created_at: nowIso() });
    return token;
  }
  async function takePbx(params, body) {
    const tok = await pbxToken();
    const p = String(params.token || '');
    must(p.length === tok.length && crypto.timingSafeEqual(Buffer.from(p), Buffer.from(tok)), 403, 'Неверный ключ');
    const cmd = String(body?.cmd || '').toLowerCase();
    if (cmd && cmd !== 'history') return cmd === 'contact' ? {} : { ok: true };
    const c = parsePbx(body || {});
    if (!c.phone && !c.call_id) return { ok: true }; // проверка связи из АТС — пустой запрос
    await savePbx(c, body);
    return { ok: true };
  }
  route('POST', '/api/hooks/pbx/:token', ({ params, body }) => takePbx(params, body), { access: 'public' });
  route('GET', '/api/hooks/pbx/:token', ({ params, query }) => takePbx(params, Object.fromEntries(query)), { access: 'public' });

  route('GET', '/api/admin/watch', async ({ user }) => {
    must(user.isOwner, 403, 'Только главный администратор');
    const st = (await getSetting('watch_state', null)) || {};
    const base = publicBase?.() || '';
    return {
      last: st.last || null, errors: st.errors || [], every_min: EVERY, quiet: QUIET(),
      pbx_hook: `${base}/api/hooks/pbx/${await pbxToken()}`, pbx_api: Boolean(process.env.MOLDCELL_PBX_KEY || process.env.PBX_API_KEY),
      pbx_calls_24h: Number((await db.query('SELECT COUNT(*) AS n FROM pbx_calls WHERE at >= $1', [new Date(Date.now() - 864e5).toISOString()]))[0]?.n || 0),
      events: await db.query("SELECT kind, src, text, created_at, sent_at, fwd FROM watch_events WHERE sent_at IS NULL OR sent_at <> 'baseline' ORDER BY created_at DESC LIMIT 40"),
    };
  }, { access: 'admin', pin: false });
  route('POST', '/api/admin/watch/run', async ({ user, body }) => {
    must(user.isOwner, 403, 'Только главный администратор');
    return check({ force: body?.force === true });
  }, { access: 'admin', pin: false });

  setTimeout(() => { check().catch((e) => console.error('watch', e)); setInterval(() => check().catch((e) => console.error('watch', e)), EVERY * 60e3); }, 90e3);
  return { check, onCallback, digest, setSheetHook: (fn) => { sheetHook = fn; } };
}
