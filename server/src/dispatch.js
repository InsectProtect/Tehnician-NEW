// ====================================================================================================
// РАСПРЕДЕЛЕНИЕ ВЫЕЗДОВ ПО ТЕХНИКАМ (v134). Ирина пишет боту «распредели задачи ребятам» (или /raspredeli [дд.мм]).
// Бот берёт строки дня из таблицы «Ip 2026» (Google, лист месяца по-румынски), находит адреса на карте (map.md, если
// задан MAPMD_TOKEN, иначе OpenStreetMap) и раскладывает выезды между Раду и Артёмом так, чтобы ездить меньше.
// ВРЕМЯ ВЫЕЗДА НЕ МЕНЯЕТСЯ. Уже подписанные в таблице строки («… Radu», «… Artiom») остаются за ними. Кто работал ночью
// (акт в приложении закрыт после 21:00 вчера или до 6:00 сегодня, или вчера в таблице выезд после 21:00) — ставится
// на выезды попозже (после NIGHT_REST, по умолчанию 12:00), если это возможно. Если в одно время выездов больше,
// чем людей, — такой выезд помечается «нет свободного», время не трогаем.
// Ничего не применяется само: план → кнопка «✅ Применить» (Ирина или владелец) → каждому технику его маршрут в
// личку от бота; Ирине — список, кого вписать в таблицу. Таблицу бот не меняет (нет доступа на запись).
// ====================================================================================================
import crypto from 'node:crypto';
import { sendMessage, editMessage, escHtml, answerCallback } from './tgbot.js';

const ack = (q, text) => (q?.id ? answerCallback(q.id, text).catch(() => {}) : Promise.resolve());
import { distKm } from './geoassign.js';
import { forwardGeocode } from './geo.js';

const SHEET_ID = process.env.DISPATCH_SHEET_ID || '1mRULgWzpGTFIGme3vqaKQvhFKZ2JcipaoLVdv8ASJtU';
const TZ = process.env.TZ_DISPLAY || 'Europe/Chisinau';
const NIGHT_REST = Number(process.env.DISPATCH_NIGHT_REST_HOUR || 12);
const SPEED = 30; // км/ч по городу — для оценки дороги
const RO_MONTHS = ['Ianuarie', 'Februarie', 'Martie', 'Aprilie', 'Mai', 'Iunie', 'Iulie', 'August', 'Septembrie', 'Octombrie', 'Noiembrie', 'Decembrie'];
export const DEFAULT_TECHS = [
  { key: 'radu', name: 'Раду', sheet: 'Radu', tg: '8268252360', re: /(^|[^\p{L}])(radu|раду)(?![\p{L}])/iu },
  { key: 'artiom', name: 'Артём', sheet: 'Artiom', tg: '7149937806', re: /(^|[^\p{L}])(artiom|artiomi|artem|артём|артем)(?![\p{L}])/iu },
];

const pad = (n) => String(n).padStart(2, '0');
function localParts(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute) };
}
/** UTC Date для местного времени Кишинёва */
function zoned(y, m, d, h = 0, mi = 0) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const off = new Date(new Date(guess).toLocaleString('en-US', { timeZone: TZ })) - new Date(new Date(guess).toLocaleString('en-US', { timeZone: 'UTC' }));
  return new Date(guess - off);
}
export function parseDay(arg) {
  const now = localParts();
  const a = String(arg || '').toLowerCase();
  let { y, m, d } = now;
  if (/завтра|tomorrow|mâine|maine/.test(a)) { const t = new Date(Date.UTC(y, m - 1, d + 1)); y = t.getUTCFullYear(); m = t.getUTCMonth() + 1; d = t.getUTCDate(); }
  else {
    const mm = a.match(/(\d{1,2})[./-](\d{1,2})/);
    if (mm) { d = Number(mm[1]); m = Number(mm[2]); if (m < now.m - 6) y += 1; }
  }
  return { y, m, d, key: `${pad(d)}.${pad(m)}.${y}` };
}

// ---------- таблица ----------
function parseCsv(text) {
  const rows = []; let row = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) { if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') q = false; else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
export async function sheetRows(month) {
  const name = RO_MONTHS[month - 1];
  for (const n of [name, `${name} `]) {
    const r = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(n)}`, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) continue;
    const t = await r.text();
    if (t.startsWith('<')) continue;
    return parseCsv(t);
  }
  throw new Error(`Не открылся лист «${name}» таблицы`);
}
function timeOf(s) {
  const m = String(s || '').match(/(\d{1,2})[:.](\d{2})/) || String(s || '').match(/^\s*(\d{1,2})\s*$/);
  return m ? Number(m[1]) * 60 + Number(m[2] || 0) : null;
}
const hhmm = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;

function cleanAddress(text, techs) {
  let s = String(text || '');
  for (const t of techs) s = s.replace(new RegExp(t.re.source, 'giu'), ' ');
  return s.replace(/\(.*?\)/g, ' ').replace(/DEZ\.?\s*DER\.?/gi, ' ').replace(/\s+/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '').trim();
}

/** Строки дня: [{row, time, text, address, phone, pests, tech(key|null)}] */
// v175: цена выезда — столбец «PRET C» (наличные), иначе «PRET F»
const priceNum = (s) => { const v = parseFloat(String(s ?? '').replace(/[^\d,.-]/g, '').replace(',', '.')); return Number.isFinite(v) && v > 0 ? Math.round(v) : null; };
async function dayRows(day, techs) {
  const rows = await sheetRows(day.m);
  const head = (rows[0] || []).map((x) => String(x || '').trim().toUpperCase().replace(/\s+/g, ' '));
  const iC = head.indexOf('PRET C'); const iF = head.indexOf('PRET F');
  // v180: «M2/Camere» (комнаты или площадь), «NR la etapa» (этап), прочие подписанные колонки — в комментарий
  const iR = head.findIndex((h) => /M2|CAMER/.test(h)); const iS = head.findIndex((h) => /ETAP/.test(h));
  const known = new Set([0, 1, 2, 3, 4, iC, iF, iR, iS].filter((x) => x >= 0));
  const out = [];
  rows.forEach((r, i) => {
    if (String(r[0] || '').trim() !== day.key) return;
    const text = String(r[2] || '').trim();
    if (!text) return;
    const tech = techs.find((t) => t.re.test(text));
    const pc = iC >= 0 ? priceNum(r[iC]) : null; const pf = iF >= 0 ? priceNum(r[iF]) : null;
    const rm = iR >= 0 ? String(r[iR] || '').trim() : ''; const st = iS >= 0 ? String(r[iS] || '').trim() : '';
    const extra = head.map((h, j) => (!known.has(j) && h && String(r[j] || '').trim() ? `${h}: ${String(r[j]).trim()}` : '')).filter(Boolean).join('; ');
    out.push({ row: i + 1, time: timeOf(r[1]), timeRaw: String(r[1] || ''), text, address: cleanAddress(text, techs), phone: String(r[3] || '').trim(), pests: String(r[4] || '').trim(), tech: tech?.key || null,
      price: pc ?? pf, price_src: pc ? 'PRET C' : pf ? 'PRET F' : '', rooms: rm, stage: /^\d\s*\/\s*\d$/.test(st) ? st.replace(/\s/g, '') : '', note: extra });
  });
  return out;
}

// ---------- геокодер: map.md (если есть токен), иначе OSM ----------
const geoCache = new Map();
async function viaMapMd(q) {
  const token = process.env.MAPMD_TOKEN;
  if (!token) return null;
  const url = `${process.env.MAPMD_SEARCH_URL || 'https://map.md/api/companies/webmap/search'}?q=${encodeURIComponent(q)}`;
  const r = await fetch(url, { headers: { Authorization: `Basic ${Buffer.from(`${token}:`).toString('base64')}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`map.md ${r.status}`);
  const j = await r.json();
  // ответ map.md может отличаться: ищем первую пару координат в любом виде
  const find = (o, depth = 0) => {
    if (!o || typeof o !== 'object' || depth > 6) return null;
    const lat = Number(o.lat ?? o.latitude ?? o.centroid?.lat ?? o.point?.lat);
    const lon = Number(o.lon ?? o.lng ?? o.longitude ?? o.centroid?.lon ?? o.point?.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon) && lat > 45 && lat < 49 && lon > 26 && lon < 31) return { lat, lon };
    for (const v of Array.isArray(o) ? o : Object.values(o)) { const f = find(v, depth + 1); if (f) return f; }
    return null;
  };
  return find(j);
}
/** Чистит строку таблицы до адреса и даёт варианты запроса: полный → улица+дом → улица → населённый пункт. */
export function addrVariants(text) {
  const B = '(?<![\\p{L}\\d])'; // граница слова с учётом кириллицы и диакритики
  const E = '(?![\\p{L}])';
  const R = (src, fl = 'giu') => new RegExp(src.replaceAll('<B>', B).replaceAll('<E>', E), fl);
  let s = ' ' + String(text || '') + ' ';
  s = s.replace(/[„“”"«»][^„“”"«»]{1,60}[„“”"«»]/g, ' ') // „GUSTELIER GRUP”
    .replace(R('<B>(S\\.?\\s?R\\.?\\s?L|S\\.A|I\\.I|Î\\.I|I\\.C\\.S|O\\.O\\.O|ООО|SRL|ICS)\\.?<E>'), ' ')
    .replace(/\+?\d[\d\s-]{7,}\d/g, ' ') // телефоны
    .replace(R('[,;]?\\s*<B>(sc|scara|et|etaj|ap|apt|of|oficiu|bloc(?:ul)?|bl|corp(?:ul)?|кв|под|эт)\\.?\\s*[\\p{L}\\d/-]{0,5}(?=[\\s,;.]|$)'), ' ')
    .replace(R('<B>(nr|no)\\.\\s*|№\\s*'), ' ')
    .replace(R('<B>(bd|b-dul|blvd)\\.\\s*|<B>bd\\s+'), 'bulevardul ')
    .replace(R('<B>str\\.\\s*|<B>str\\s+'), 'strada ').replace(R('<B>(ul|ул)\\.\\s*'), 'strada ')
    .replace(R('<B>(şos|șos|sos)\\.\\s*'), 'șoseaua ').replace(R('<B>(pr|prosp|пр)\\.\\s*'), 'bulevardul ')
    .replace(R('<B>(r-l|r-n|rl|raionul|р-н)\\.?\\s*'), 'raionul ')
    .replace(R('<B>(mun|or|s|sat|com|с)\\.\\s*'), ' ')
    .replace(/(?<![\p{L}])[A-ZĂÂÎȘŞȚŢ-]{3,}(?:\s+[A-ZĂÂÎȘŞȚŢ-]{2,})+(?![\p{L}])/gu, ' ') // НАЗВАНИЕ ФИРМЫ КАПСОМ
    .replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').replace(/(,\s*)+/g, ', ').replace(/^[\s,.-]+|[\s,.-]+$/g, '').trim();
  // всё до слова-улицы — обычно название объекта
  const st = s.search(/(?<![\p{L}])(bulevardul|strada|șoseaua|calea|aleea|piața|stradela)(?![\p{L}])/iu);
  if (st > 0) s = s.slice(st);
  // одно слово без цифр (только название фирмы) — не адрес
  if (!/\d/.test(s) && !/raionul|,/.test(s) && s.split(' ').length < 2) s = '';
  const out = [];
  const add = (q) => { q = String(q || '').replace(/\s+/g, ' ').replace(/^[\s,.-]+|[\s,.-]+$/g, '').trim(); if (q.length >= 4 && !out.includes(q)) out.push(q); };
  add(s);
  // улица + номер дома: «слова 76/1» → «слова 76»
  const m = s.match(/((?:bulevardul|strada|șoseaua|calea|aleea|piața|stradela|ул\.?|улица)?\s*[\p{L}][\p{L}\s.'-]{2,40}?)[\s,]+(\d{1,4})[a-zA-Z]?(?:\/\d+)?/u);
  const loc = (s.match(/\b(raionul\s+[\p{L}-]+|Chi[sș]in[aă]u|B[aă]l[tț]i|Ialoveni|Durle[sș]ti|Codru|Stauceni|Str[aă]șeni|Orhei|Anenii Noi|Criuleni|Hînce[sș]ti|C[aă]u[sș]eni|Cahul|Ungheni|Soroca|Comrat|Tiraspol|Bender|Tighina)\b/iu) || [])[0];
  if (m) { add(`${m[1].trim()} ${m[2]}${loc ? ', ' + loc : ''}`); add(`${m[1].trim()}${loc ? ', ' + loc : ''}`); }
  // село: первое слово до «raionul»
  const v = s.match(/([\p{L}-]{3,})\s*,?\s*raionul\s+([\p{L}-]+)/u);
  if (v) { add(`${v[1]}, ${v[2]}`); add(v[1]); }
  return out;
}

/** Проверка геокодера для владельца: варианты, ответ map.md (кусок), итог. Ключ не отдаётся. */
export async function geoTest(text) {
  const vars = addrVariants(text);
  const out = { variants: vars, mapmd: null, token: !!process.env.MAPMD_TOKEN };
  if (process.env.MAPMD_TOKEN && vars[0]) {
    const url = `${process.env.MAPMD_SEARCH_URL || 'https://map.md/api/companies/webmap/search'}?q=${encodeURIComponent(vars[0])}`;
    try {
      const r = await fetch(url, { headers: { Authorization: `Basic ${Buffer.from(`${process.env.MAPMD_TOKEN}:`).toString('base64')}`, Accept: 'application/json' }, signal: AbortSignal.timeout(8000) });
      const body = await r.text();
      out.mapmd = { status: r.status, sample: body.slice(0, 1500) };
    } catch (e) { out.mapmd = { error: e.message }; }
  }
  geoCache.delete(String(text).toLowerCase());
  out.result = await geocode(String(text));
  return out;
}

async function geocode(address, fallback) {
  const key = address.toLowerCase();
  if (geoCache.has(key)) return geoCache.get(key);
  let p = null; let src = '';
  const vars = addrVariants(address);
  for (const q of vars) {
    try { p = await viaMapMd(q); if (p) { src = 'map.md'; break; } } catch (e) { console.error('dispatch map.md:', e.message); break; }
  }
  if (!p) {
    for (const q of vars.slice(0, 4)) {
      try { p = await forwardGeocode(q); if (p) { src = `osm${q === vars[0] ? '' : ' ~'}`; break; } } catch (e) { console.error('dispatch osm:', e.message); }
    }
  }
  if (!p && fallback) { try { p = await fallback(); if (p) src = 'history'; } catch { /* */ } }
  const res = p ? { ...p, src } : null;
  if (res || !fallback) geoCache.set(key, res);
  return res;
}

// ---------- расчёт ----------
function scheduleCost(items, dur, start) {
  // items — выезды одного техника, по времени. Возвращает {ok, km, lateMin}
  let km = 0; let prev = start; let prevEnd = null;
  for (const it of items) {
    if (it.time == null) continue;
    if (prevEnd != null) {
      const leg = prev && it.geo ? distKm(prev, it.geo) : 0;
      const travel = Math.round((leg / SPEED) * 60);
      if (prevEnd + travel > it.time + 15) return { ok: false }; // до 15 мин опоздания допустимо
      km += leg;
    } else if (prev && it.geo) km += distKm(prev, it.geo);
    prevEnd = it.time + dur;
    if (it.geo) prev = it.geo;
  }
  return { ok: true, km };
}

export function solve(rows, techs, { dur, start, night }) {
  const fixed = rows.filter((r) => r.tech && r.time != null);
  const free = rows.filter((r) => !r.tech && r.time != null);
  const noTime = rows.filter((r) => r.time == null);
  const evalAssign = (assign) => {
    let total = 0;
    const per = {};
    for (const t of techs) {
      const items = [...fixed.filter((r) => r.tech === t.key), ...free.filter((r, i) => assign[i] === t.key)].sort((a, b) => a.time - b.time);
      const c = scheduleCost(items, dur, start);
      if (!c.ok) return null;
      let pen = 0;
      if (night.has(t.key)) pen += items.filter((r) => r.time < NIGHT_REST * 60).length * 1000;
      per[t.key] = { items, km: c.km };
      total += c.km + pen;
    }
    const counts = techs.map((t) => per[t.key].items.length);
    total += (Math.max(...counts) - Math.min(...counts)) * 3; // небольшой перекос по количеству — тоже минус
    return { total, per };
  };
  const n = free.length;
  let best = null; let bestAssign = null;
  // полный перебор: каждый выезд — одному из техников или «нет свободного» (штраф 5000, чтобы ставить всех, кого можно)
  const opts = [...techs.map((t) => t.key), '__none'];
  const k = opts.length;
  if (k ** n <= 200000) {
    for (let code = 0; code < k ** n; code += 1) {
      const assign = []; let c = code; let none = 0;
      for (let i = 0; i < n; i += 1) { const o = opts[c % k]; assign.push(o); if (o === '__none') none += 1; c = Math.floor(c / k); }
      const e = evalAssign(assign);
      if (!e) continue;
      e.total += none * 5000;
      if (!best || e.total < best.total) { best = e; bestAssign = assign; }
    }
  } else {
    // много выездов: по одному, по времени — кто может и кому ближе
    const assign = new Array(n).fill('__none');
    free.map((r, i) => ({ r, i })).sort((a, b) => a.r.time - b.r.time).forEach(({ i }) => {
      let pick = '__none'; let pickCost = Infinity;
      for (const t of techs) {
        assign[i] = t.key;
        const e = evalAssign(assign);
        if (e && e.total < pickCost) { pick = t.key; pickCost = e.total; }
      }
      assign[i] = pick;
    });
    bestAssign = assign;
    best = evalAssign(assign);
  }
  if (!bestAssign) bestAssign = new Array(n).fill('__none');
  const unplaced = free.filter((r, i) => bestAssign[i] === '__none');
  return { assign: bestAssign, free, fixed, noTime, unplaced, per: best?.per || {} };
}

/** v142: строки таблицы «Ip 2026» на дату (для сверки «что на завтра»). */
export async function sheetDayRows(arg) {
  const day = parseDay(arg);
  const rows = await dayRows(day, DEFAULT_TECHS);
  return { day: day.key, rows: rows.map((r) => ({ time: r.time != null ? `${pad(Math.floor(r.time / 60))}:${pad(r.time % 60)}` : (r.timeRaw || 'без времени'), text: r.text, phone: r.phone, pests: r.pests, price: r.price, price_src: r.price_src, tech: r.tech ? DEFAULT_TECHS.find((t) => t.key === r.tech).name : '' })) };
}

export function initDispatch({ db, getSetting, audit, isAllowed, makeTasks }) {
  const techs = DEFAULT_TECHS;

  async function nightWorkers(day) {
    const from = zoned(day.y, day.m, day.d - 1, 21).toISOString();
    const to = zoned(day.y, day.m, day.d, 6).toISOString();
    const set = new Set();
    const rows = await db.query('SELECT DISTINCT tech_tg_id FROM visits WHERE finished_at >= $1 AND finished_at < $2', [from, to]).catch(() => []);
    for (const r of rows) { const t = techs.find((x) => x.tg === String(r.tech_tg_id)); if (t) set.add(t.key); }
    // вчера в таблице выезд после 21:00
    try {
      const y = new Date(Date.UTC(day.y, day.m - 1, day.d - 1));
      const yd = { y: y.getUTCFullYear(), m: y.getUTCMonth() + 1, d: y.getUTCDate() };
      yd.key = `${pad(yd.d)}.${pad(yd.m)}.${yd.y}`;
      for (const r of await dayRows(yd, techs)) if (r.tech && r.time != null && r.time >= 21 * 60) set.add(r.tech);
    } catch { /* нет листа — не страшно */ }
    return set;
  }

  /** Координаты прошлых выездов по телефону клиента (последние 8 цифр): точка, где техник закрыл акт, или адрес заявки. */
  async function historyGeo() {
    const map = new Map();
    try {
      const rows = (await db.query(`SELECT t.phone, v.geo_lat AS lat, v.geo_lon AS lon FROM visits v JOIN tasks t ON t.id = v.task_id
        WHERE v.geo_lat IS NOT NULL AND v.geo_lon IS NOT NULL AND t.phone IS NOT NULL ORDER BY v.started_at DESC LIMIT 5000`)) || [];
      const rows2 = (await db.query(`SELECT phone, dest_lat AS lat, dest_lon AS lon FROM tasks WHERE dest_lat IS NOT NULL AND phone IS NOT NULL ORDER BY created_at DESC LIMIT 5000`)) || [];
      for (const r of [...rows, ...rows2]) {
        const k = String(r.phone || '').replace(/\D/g, '').slice(-8);
        if (k.length === 8 && !map.has(k)) map.set(k, { lat: Number(r.lat), lon: Number(r.lon), src: 'history' });
      }
    } catch (e) { console.error('dispatch history geo:', e.message); }
    return map;
  }

  /** Строит план и сохраняет. Возвращает {id, text, ok}. */
  async function buildPlan(arg, byTg) {
    const day = parseDay(arg);
    const rows = await dayRows(day, techs);
    if (!rows.length) return { text: `В таблице «Ip 2026» на ${day.key} выездов нет.` };
    const free = (await getSetting('free_cfg', null)) || {};
    const dur = Number(free.dur) > 0 ? Number(free.dur) : 60;
    const office = ((await getSetting('quests_cfg', null)) || {}).office || {};
    const start = office.lat != null && office.lon != null ? { lat: Number(office.lat), lon: Number(office.lon) } : null;
    const notFound = [];
    const hist = await historyGeo();
    const by8 = (ph) => { const k = String(ph || '').replace(/\D/g, '').slice(-8); return k.length === 8 ? hist.get(k) || null : null; };
    for (const r of rows) {
      const fb = async () => by8(r.phone) || by8(r.text);
      r.geo = r.address ? await geocode(r.address, fb) : await fb();
      if (r.geo && !r.geo.src) r.geo.src = 'history';
      if (!r.geo) notFound.push(r);
    }
    const night = await nightWorkers(day);
    const s = solve(rows, techs, { dur, start, night });
    const plan = { day: day.key, items: [] };
    s.free.forEach((r, i) => { if (s.assign[i] && s.assign[i] !== '__none') plan.items.push({ row: r.row, time: r.time, text: r.text, address: r.address, phone: r.phone, pests: r.pests, price: r.price, price_src: r.price_src, rooms: r.rooms, stage: r.stage, note: r.note, tech: s.assign[i], fixed: false, geo: r.geo }); });
    s.fixed.forEach((r) => plan.items.push({ row: r.row, time: r.time, text: r.text, address: r.address, phone: r.phone, pests: r.pests, price: r.price, price_src: r.price_src, rooms: r.rooms, stage: r.stage, note: r.note, tech: r.tech, fixed: true, geo: r.geo }));
    plan.items.sort((a, b) => a.time - b.time);
    const L = [`🗺 План выездов на ${day.key} (время не меняю)`];
    if (night.size) L.push(`🌙 Ночью работал: ${[...night].map((k) => techs.find((t) => t.key === k).name).join(', ')} — ставлю попозже (после ${NIGHT_REST}:00), если можно.`);
    for (const t of techs) {
      const its = plan.items.filter((x) => x.tech === t.key);
      const km = s.per[t.key]?.km;
      L.push('', `👷 ${t.name} — ${its.length} выезд(а)${km ? `, ~${Math.round(km)} км` : ''}`);
      for (const it of its) L.push(`${hhmm(it.time)} — ${it.address || it.text} · ${it.price ? `${it.price} лей` : '⚠️ без цены'}${it.fixed ? ' (уже был за ним в таблице)' : ''}${it.geo ? '' : ' ⚠️ адрес не нашёлся на карте'}`);
    }
    if (s.unplaced.length) L.push('', '⛔ Нет свободного (в это время оба заняты) — время не меняю, решите сами:', ...s.unplaced.map((r) => `${hhmm(r.time)} — ${r.address || r.text}`));
    if (s.noTime.length) L.push('', '❓ Без времени в таблице — не распределял:', ...s.noTime.map((r) => `• ${r.address || r.text}`));
    const noPrice = plan.items.filter((x) => !x.price);
    if (noPrice.length) L.push('', `💰 Без цены в столбце «PRET C»: ${noPrice.length}. При «Применить» поищу цену сам (прошлые заявки клиента, сделка amoCRM) и напишу, что нашёл; не найду — заявка уйдёт без цены, впишите её в таблицу.`);
    if (notFound.length) L.push('', `⚠️ Не нашёл на карте ${notFound.length} адрес(а) — для них расстояние не учтено.`);
    L.push('', 'Нажми «✅ Применить» — каждому придёт его маршрут в бот, а тебе — кого вписать в таблицу.');
    const id = crypto.randomUUID().slice(0, 12);
    await db.query('INSERT INTO dispatch_plans (id, day, by_tg, plan, status, created_at) VALUES ($1,$2,$3,$4,$5,$6)', [id, day.key, String(byTg), JSON.stringify(plan), 'new', new Date().toISOString()]);
    return { id, text: L.join('\n'), ok: plan.items.length > 0 };
  }

  async function sendPlan(chatId, arg, byTg) {
    const p = await buildPlan(arg, byTg);
    const kb = p.id && p.ok ? { inline_keyboard: [[{ text: '✅ Применить', callback_data: `dspok:${p.id}` }, { text: '✖️ Отмена', callback_data: `dspno:${p.id}` }]] } : undefined;
    for (let i = 0; i < p.text.length; i += 3800) {
      const last = i + 3800 >= p.text.length;
      const m = await sendMessage(chatId, escHtml(p.text.slice(i, i + 3800)), last && kb ? { replyMarkup: kb } : {});
      if (last) p.msg = m;
    }
    return p;
  }

  async function apply(id, who) {
    const [row] = await db.query('SELECT * FROM dispatch_plans WHERE id = $1', [id]);
    if (!row) return { text: 'План не найден' };
    if (row.status !== 'new') return { text: 'Этот план уже решён' };
    const plan = JSON.parse(row.plan || '{}');
    await db.query("UPDATE dispatch_plans SET status = 'applied', decided_by = $1, decided_at = $2 WHERE id = $3", [String(who.id), new Date().toISOString(), id]);
    const sent = [];
    for (const t of techs) {
      const its = (plan.items || []).filter((x) => x.tech === t.key);
      if (!its.length) continue;
      const lines = [`🗺 Твои выезды на ${plan.day}:`, ...its.map((x, i) => {
        const nav = x.geo ? `https://www.google.com/maps/dir/?api=1&destination=${x.geo.lat},${x.geo.lon}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(x.address || x.text)}`;
        return `${i + 1}. ${hhmm(x.time)} — ${x.address || x.text}${x.pests ? ` · ${x.pests}` : ''}${x.phone ? ` · ${x.phone}` : ''}\n   ${nav}`;
      }), '', 'Время выездов не менялось. Вопросы — Ирине.'];
      try { await sendMessage(t.tg, escHtml(lines.join('\n'))); sent.push(t.name); } catch (e) { console.error('dispatch send', t.key, e.message); }
    }
    // v147: выезды плана → заявки в группу (тема техника) → техникам в бот, как при обычной заявке
    let made = null;
    if (makeTasks) {
      try { made = await makeTasks(plan, who, techs); } catch (e) { console.error('dispatch tasks', e); made = { error: e.message }; }
    }
    const fill = (plan.items || []).filter((x) => !x.fixed).map((x) => `${hhmm(x.time)} ${x.address || x.text} → ${techs.find((t) => t.key === x.tech).sheet}`);
    await Promise.resolve(audit?.({ id: String(who.id), name: who.name }, 'Распределение выездов', plan.day, fill.join('; ').slice(0, 900))).catch(() => {});
    const mk = made ? (made.error ? `\n⚠️ Заявки не созданы: ${made.error}` : `\n📋 Заявки в группу и ребятам в бот: создано ${made.created}${made.skipped ? `, уже были ${made.skipped}` : ''}${made.failed?.length ? `, не получилось: ${made.failed.join('; ')}` : ''}.`
      + (made.guessed?.length ? `\n💰 Цены не было в таблице — нашёл сам, проверьте:\n${made.guessed.join('\n')}` : '')
      + (made.noPrice?.length ? `\n⚠️ Цену не нашёл — заявки ушли БЕЗ ЦЕНЫ, впишите в «PRET C» и в заявку (✏️ Исправить):\n${made.noPrice.join('\n')}` : '')) : '';
    return { text: `✅ Маршруты отправлены: ${sent.join(', ') || 'никому (не удалось)'}.${mk}${fill.length ? `\nВпиши в таблицу «Ip 2026» (${plan.day}):\n${fill.join('\n')}` : ''}` };
  }

  async function onCallback(q) {
    const data = String(q.data || '');
    if (!data.startsWith('dspok:') && !data.startsWith('dspno:')) return false;
    const [who] = await db.query("SELECT tg_id AS id, name, role FROM users WHERE tg_id = $1 AND status = 'active'", [String(q.from?.id)]);
    if (!who || !isAllowed(who.id)) { await ack(q, 'Только Ирина или владелец'); return true; }
    const id = data.slice(6);
    const chatId = q.message?.chat?.id;
    if (data.startsWith('dspno:')) {
      await db.query("UPDATE dispatch_plans SET status = 'cancelled', decided_by = $1, decided_at = $2 WHERE id = $3 AND status = 'new'", [String(who.id), new Date().toISOString(), id]);
      await ack(q, 'Отменено');
      await editMessage(chatId, q.message.message_id, `${escHtml(q.message.text || '')}\n\n✖️ Отменено`).catch(() => {});
      return true;
    }
    await ack(q, 'Отправляю маршруты…');
    const r = await apply(id, who);
    await editMessage(chatId, q.message.message_id, `${escHtml(q.message.text || '')}\n\n${escHtml(r.text.split('\n')[0])}`).catch(() => {});
    await sendMessage(chatId, escHtml(r.text));
    return true;
  }

  return { sendPlan, onCallback };
}
