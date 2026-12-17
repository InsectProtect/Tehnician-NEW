// Команды бота для офиса (роли admin/manager) в личке: списки из amoCRM, только чтение.
// /zadachi, /zavtra, /zadachi 12.12, /prosrocheno, /obrabotka, /dogovory, /klient <телефон или имя>, /komandy
// Ничего в amoCRM не меняет. Номера полей — через переменные окружения (значения по умолчанию — для Garnet Lux).
// Доступ к amoCRM: переменные AMO_DOMAIN/AMO_TOKEN, а если их нет — настройки CRM в приложении (setting crm_cfg).
let getSettingRef = null;
async function amoCreds() {
  if (process.env.AMO_DOMAIN && process.env.AMO_TOKEN) return { domain: process.env.AMO_DOMAIN, token: process.env.AMO_TOKEN };
  const c = getSettingRef ? ((await getSettingRef('crm_cfg').catch(() => null)) || {}) : {};
  const domain = String(c.amocrm?.domain || '').trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const token = String(c.amocrm?.access_token || '').trim();
  return domain && token ? { domain, token } : null;
}
async function amoCall(method, pathname, payload) {
  const cr = await amoCreds();
  if (!cr) throw new Error('amoCRM не подключена');
  const res = await fetch(`https://${cr.domain}/api/v4${pathname}`, {
    method, headers: { Authorization: `Bearer ${cr.token}`, 'Content-Type': 'application/json' },
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  if (res.status === 204) return null;
  const text = await res.text();
  if (!res.ok) throw new Error(`amoCRM ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
const amoGet = (p) => amoCall('GET', p);
const amoPost = (p, b) => amoCall('POST', p, b);
const amoPatch = (p, b) => amoCall('PATCH', p, b);
export const amoReady = async () => Boolean(await amoCreds());
// v144: проверка доступа к amoCRM с сервера (только чтение /account)
export async function amoPing() {
  if (!(await amoCreds())) return { ok: false, error: 'нет домена или токена' };
  try { const a = await amoCall('GET', '/account'); return { ok: true, account: a?.name || '', id: a?.id || null }; } catch (e) { return { ok: false, error: e.message }; }
}
let crmDomain = '';
import { sendMessage, escHtml, deleteMessage } from './tgbot.js';

const TZ = process.env.TZ_DISPLAY || 'Europe/Chisinau';
const PIPE = process.env.AMO_SALES_PIPELINE_ID || '9509694'; // воронка продаж (не AMO_PIPELINE_ID заявок техникам)
const F_PERIOD = Number(process.env.AMO_FIELD_PERIOD || 874417);     // «Периодичность обработки»
const F_TREAT = Number(process.env.AMO_FIELD_TREAT_DATE || 862565);  // «Дата и время обработки»
const F_CONTRACT = Number(process.env.AMO_FIELD_CONTRACT || 873671); // «Срок действия договора»
const F_ADDRESS = Number(process.env.AMO_FIELD_ADDRESS || 862561);   // «Адрес»
const WON = 142;
const LOST = 143;
const DAY = 86400;

export const MGR_COMMANDS = ['/komandy', '/zadachi', '/zavtra', '/prosrocheno', '/obrabotka', '/dogovory', '/klient'];

const HELP = [
  '📋 <b>Списки из amoCRM</b> (только просмотр)',
  '/zadachi — задачи на сегодня',
  '/zavtra — задачи на завтра',
  '/zadachi 12.12 — задачи на дату',
  '/prosrocheno — просроченные задачи',
  '/obrabotka — кому пора повторная обработка',
  '/dogovory — договоры: кончаются или истекли (±30 дней)',
  '/klient 069123456 — карточка клиента (можно имя или название)',
  '/obhod — кого сегодня не упустить (каждое утро бот сам ставит такие задачи)',
  '',
  '📌 «Не дозвонился» — не результат: закрываем задачу только с ответом «записан на дату», «продлён» или «отказ, потому что…».',
].join('\n');

// ---------- время по Кишинёву ----------
function tzOffsetSec(at) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(new Date(at * 1000)).map((x) => [x.type, x.value]));
  const local = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) / 1000;
  return local - at;
}
function localParts(at) {
  const d = new Date((at + tzOffsetSec(at)) * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes() };
}
/** Начало суток (по Кишинёву) для даты y-m-d, unix. */
function dayStart(y, m, d) {
  const guess = Date.UTC(y, m - 1, d) / 1000;
  return guess - tzOffsetSec(guess);
}
const nowSec = () => Math.floor(Date.now() / 1000);
function todayStart() { const p = localParts(nowSec()); return dayStart(p.y, p.m, p.d); }
const pad = (n) => String(n).padStart(2, '0');
const fmtDate = (at) => { const p = localParts(at); return `${pad(p.d)}.${pad(p.m)}`; };
const fmtTime = (at) => { const p = localParts(at); return `${pad(p.hh)}:${pad(p.mm)}`; };
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const fmtDay = (at) => { const p = localParts(at + 12 * 3600); return `${WD[new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay()]} ${pad(p.d)}.${pad(p.m)}`; };
const plural = (n, a, b, c) => { const m10 = n % 10, m100 = n % 100; return m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? b : c; };
const lei = (v) => `${Math.round(Number(v) || 0).toLocaleString('ru-RU').replace(/ /g, ' ')} лей`;

// ---------- amoCRM ----------
async function all(path, key, maxPages = 60) {
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await amoGet(`${path}${sep}limit=250&page=${page}`);
    const items = r?._embedded?.[key] || [];
    out.push(...items);
    if (!r?._links?.next || items.length < 250) break;
  }
  return out;
}
const fieldVal = (e, id) => (e.custom_fields_values || []).find((f) => f.field_id === id)?.values?.[0]?.value;
const phonesOf = (c) => (c?.custom_fields_values || []).filter((f) => f.field_code === 'PHONE').flatMap((f) => f.values.map((v) => String(v.value)));
const last8 = (p) => String(p || '').replace(/\D/g, '').slice(-8);
const leadLink = (id) => (crmDomain ? `https://${crmDomain}/leads/detail/${id}` : '');
const cleanName = (n) => String(n || '').replace(/^Автосделка:\s*/i, '').trim() || 'Без названия';

async function contactsByIds(ids) {
  const out = new Map();
  const list = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < list.length; i += 200) {
    const chunk = list.slice(i, i + 200);
    const r = await amoGet(`/contacts?limit=250&${chunk.map((id) => `filter[id][]=${id}`).join('&')}`);
    for (const c of r?._embedded?.contacts || []) out.set(c.id, c);
  }
  return out;
}
async function leadsByIds(ids) {
  const out = new Map();
  const list = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < list.length; i += 200) {
    const chunk = list.slice(i, i + 200);
    const r = await amoGet(`/leads?with=contacts&limit=250&${chunk.map((id) => `filter[id][]=${id}`).join('&')}`);
    for (const l of r?._embedded?.leads || []) out.set(l.id, l);
  }
  return out;
}
const firstContact = (l) => l?._embedded?.contacts?.find((c) => c.is_main)?.id || l?._embedded?.contacts?.[0]?.id;

// кэш тяжёлой выгрузки сделок воронки (15 минут)
let leadsCache = { at: 0, data: null };
async function pipelineLeads() {
  if (leadsCache.data && Date.now() - leadsCache.at < 15 * 60 * 1000) return leadsCache.data;
  const data = await all(`/leads?with=contacts&filter[pipeline_id]=${PIPE}`, 'leads', 80);
  leadsCache = { at: Date.now(), data };
  return data;
}
let statusCache = null;
async function statusNames() {
  if (statusCache) return statusCache;
  const r = await amoGet(`/leads/pipelines/${PIPE}`).catch(() => null);
  statusCache = new Map((r?._embedded?.statuses || []).map((s) => [s.id, s.name]));
  return statusCache;
}

/** Периодичность из поля amoCRM: «1 раз в 3 месяца» → {months:3}, «1 раз в 7 дней» → {days:7}; «Не обрабатывать повторно» → null. */
function periodOf(v) {
  const s = String(v || '').toLowerCase();
  if (!s || /не обрабат/.test(s)) return null;
  const m = s.match(/в\s*(\d+)\s*(мес|дн|ден|нед|год|лет)/);
  if (m) {
    const n = Number(m[1]);
    if (/^мес/.test(m[2])) return { months: n, label: `${n} мес.` };
    if (/^нед/.test(m[2])) return { days: n * 7, label: `${n} нед.` };
    if (/^(год|лет)/.test(m[2])) return { months: n * 12, label: `${n * 12} мес.` };
    return { days: n, label: `${n} дн.` };
  }
  if (/ежемес|раз в месяц/.test(s)) return { months: 1, label: '1 мес.' };
  if (/квартал/.test(s)) return { months: 3, label: '3 мес.' };
  if (/полгода|пол года|полугод/.test(s)) return { months: 6, label: '6 мес.' };
  if (/раз в год|ежегод/.test(s)) return { months: 12, label: '12 мес.' };
  return null;
}
const nextAfter = (at, p) => (p.months ? addMonths(at, p.months) : at + p.days * DAY);
const addMonths = (at, n) => { const d = new Date(at * 1000); d.setUTCMonth(d.getUTCMonth() + n); return Math.floor(d / 1000); };

// ---------- ответы ----------
async function tasksText(from, to, title) {
  const tasks = (await all(`/tasks?filter[is_completed]=0&filter[complete_till][from]=${from}&filter[complete_till][to]=${to}`, 'tasks', 10))
    .sort((a, b) => a.complete_till - b.complete_till);
  if (!tasks.length) return `✅ ${title}: открытых задач нет.`;
  const leads = await leadsByIds(tasks.filter((t) => t.entity_type === 'leads').map((t) => t.entity_id));
  const contacts = await contactsByIds([...leads.values()].map(firstContact));
  let sum = 0;
  const lines = tasks.map((t, i) => {
    const l = leads.get(t.entity_id);
    const c = contacts.get(firstContact(l));
    const ph = phonesOf(c)[0] || 'нет номера';
    if (l?.price) sum += Number(l.price);
    const note = String(t.text || '').split(/⚠️/)[0].replace(/\s+/g, ' ').trim().slice(0, 140);
    return `${i + 1}. <b>${fmtTime(t.complete_till)}</b> ${escHtml(cleanName(l?.name))} — ${escHtml(ph)}${l?.price ? ` — ~${escHtml(lei(l.price))}` : ''}${note ? `\n   <i>${escHtml(note)}</i>` : ''}`;
  });
  return [`📋 <b>${escHtml(title)}</b> · ${tasks.length} ${plural(tasks.length, 'задача', 'задачи', 'задач')}${sum ? ` · ~${escHtml(lei(sum))}` : ''}`, '', ...lines].join('\n');
}

async function overdueText() {
  const to = nowSec() - 60;
  const tasks = (await all(`/tasks?filter[is_completed]=0&filter[complete_till][to]=${to}`, 'tasks', 10)).sort((a, b) => b.complete_till - a.complete_till);
  if (!tasks.length) return '✅ Просроченных задач нет. Отлично!';
  const top = tasks.slice(0, 30);
  const leads = await leadsByIds(top.filter((t) => t.entity_type === 'leads').map((t) => t.entity_id));
  const contacts = await contactsByIds([...leads.values()].map(firstContact));
  const lines = top.map((t, i) => {
    const l = leads.get(t.entity_id);
    const ph = phonesOf(contacts.get(firstContact(l)))[0] || 'нет номера';
    const days = Math.max(1, Math.floor((nowSec() - t.complete_till) / DAY));
    return `${i + 1}. ${escHtml(cleanName(l?.name))} — ${escHtml(ph)} — просрочено ${days} дн. (срок ${fmtDate(t.complete_till)})`;
  });
  return [`⏰ <b>Просроченные задачи</b> · ${tasks.length}${tasks.length > 30 ? ' (показаны 30 последних)' : ''}`, '', ...lines,
    '', 'Разберите сначала их: позвонить и закрыть с конкретным ответом.'].join('\n');
}

async function repeatDue() {
  const leads = await pipelineLeads();
  const t0 = todayStart();
  const byClient = new Map();
  for (const l of leads) {
    const key = firstContact(l) || `n:${cleanName(l.name).toLowerCase()}`;
    const g = byClient.get(key) || { won: [], open: false, lostAfter: 0 };
    if (l.status_id === WON) g.won.push(l);
    else if (l.status_id === LOST) g.lostAfter = Math.max(g.lostAfter, l.closed_at || l.updated_at || 0);
    else g.open = true;
    byClient.set(key, g);
  }
  const due = [];
  for (const [key, g] of byClient) {
    if (g.open || !g.won.length) continue;
    let last = 0; let best = null; let per = null; let perAt = -1;
    for (const l of g.won) {
      const d = Number(fieldVal(l, F_TREAT)) || l.closed_at || 0;
      if (d > last) { last = d; best = l; }
      const raw = fieldVal(l, F_PERIOD);
      if (raw && d >= perAt) { per = periodOf(raw); perAt = d; } // периодичность — из самой свежей сделки, где она указана
    }
    if (!per?.months || !best) continue; // «раз в 7 дней» — это второй этап, не плановая повторная обработка
    if (g.lostAfter > last) continue; // после последней обработки был отказ
    const next = nextAfter(last, per);
    const overdue = Math.floor((t0 - next) / DAY);
    if (overdue < -7 || overdue > 120) continue;
    due.push({ key, lead: best, next, overdue, per, price: Number(best.price) || 0 });
  }
  due.sort((a, b) => b.price - a.price);
  return due;
}

async function repeatText() {
  const due = await repeatDue();
  if (!due.length) return '✅ Сейчас нет клиентов, которым пора повторная обработка.';
  const top = due.slice(0, 30);
  const contacts = await contactsByIds(top.map((d) => firstContact(d.lead)));
  const sum = due.reduce((s, d) => s + d.price, 0);
  const lines = top.map((d, i) => {
    const ph = phonesOf(contacts.get(firstContact(d.lead)))[0] || 'нет номера';
    const when = d.overdue > 0 ? `просрочено ${d.overdue} дн.` : d.overdue === 0 ? 'срок сегодня' : `срок ${fmtDate(d.next)}`;
    return `${i + 1}. ${escHtml(cleanName(d.lead.name))} — ${escHtml(ph)} — ~${escHtml(lei(d.price))} — ${when} (раз в ${d.per.label})`;
  });
  return [`🔁 <b>Кому пора повторная обработка</b> · ${due.length} ${plural(due.length, 'клиент', 'клиента', 'клиентов')} · ~${escHtml(lei(sum))}`,
    'Сначала крупные. Без открытых сделок и без отказа после последней обработки.', '', ...lines,
    ...(due.length > 30 ? ['', `…и ещё ${due.length - 30} — спросите /obrabotka позже, когда разберёте эти.`] : [])].join('\n');
}

async function contractsText() {
  const leads = await pipelineLeads();
  const t0 = todayStart();
  const byClient = new Map();
  for (const l of leads) {
    const d = Number(fieldVal(l, F_CONTRACT));
    if (!d) continue;
    const key = firstContact(l) || `n:${cleanName(l.name).toLowerCase()}`;
    const cur = byClient.get(key);
    if (!cur || d > cur.d) byClient.set(key, { d, lead: l });
  }
  const list = [...byClient.values()].filter((x) => x.d >= t0 - 30 * DAY && x.d <= t0 + 30 * DAY).sort((a, b) => a.d - b.d);
  if (!list.length) return '✅ Нет договоров, которые кончаются или истекли за последние 30 дней.';
  const contacts = await contactsByIds(list.map((x) => firstContact(x.lead)));
  const row = (x, i) => {
    const ph = phonesOf(contacts.get(firstContact(x.lead)))[0] || 'нет номера';
    return `${i + 1}. ${escHtml(cleanName(x.lead.name))} — ${escHtml(ph)} — до ${fmtDate(x.d)}${x.lead.price ? ` — ~${escHtml(lei(x.lead.price))}` : ''}`;
  };
  const gone = list.filter((x) => x.d < t0);
  const soon = list.filter((x) => x.d >= t0);
  return ['📄 <b>Договоры</b>',
    ...(gone.length ? ['', `❗️ <b>Истекли</b> (${gone.length}) — продлить срочно:`, ...gone.map(row)] : []),
    ...(soon.length ? ['', `⏳ <b>Кончаются в ближайшие 30 дней</b> (${soon.length}):`, ...soon.map(row)] : []),
    '', 'Фраза: «Ваш договор заканчивается — продлеваем на год на тех же условиях? Сразу запишу на обработку».'].join('\n');
}

async function clientText(q) {
  const query = String(q || '').trim();
  if (query.length < 3) return 'Напишите так: /klient 069123456 или /klient название фирмы';
  const digits = query.replace(/\D/g, '');
  const r = await amoGet(`/contacts?with=leads&limit=10&query=${encodeURIComponent(digits.length >= 6 ? digits.slice(-8) : query)}`);
  const cs = r?._embedded?.contacts || [];
  if (!cs.length) return `Ничего не нашёл по «${escHtml(query)}».`;
  const names = await statusNames();
  const out = [];
  for (const c of cs.slice(0, 3)) {
    const ids = (c._embedded?.leads || []).map((l) => l.id);
    const leads = [...(await leadsByIds(ids)).values()].sort((a, b) => (b.created_at || 0) - (a.created_at || 0));
    const addr = leads.map((l) => fieldVal(l, F_ADDRESS)).find(Boolean);
    const won = leads.filter((l) => l.status_id === WON);
    const lastTreat = won.map((l) => Number(fieldVal(l, F_TREAT)) || l.closed_at || 0).sort((a, b) => b - a)[0];
    const period = won.map((l) => periodOf(fieldVal(l, F_PERIOD))).find(Boolean);
    const contract = leads.map((l) => Number(fieldVal(l, F_CONTRACT)) || 0).sort((a, b) => b - a)[0];
    out.push([
      `👤 <b>${escHtml(c.name || 'Без имени')}</b>`,
      `📞 ${escHtml(phonesOf(c).join(', ') || 'нет номера')}`,
      addr ? `📍 ${escHtml(addr)}` : '',
      lastTreat ? `Последняя обработка: ${fmtDate(lastTreat)}${period ? ` · раз в ${period.label} → следующая ${fmtDate(nextAfter(lastTreat, period))}` : ''}` : 'Успешных обработок нет',
      contract ? `Договор до ${fmtDate(contract)}${contract < nowSec() ? ' — истёк' : ''}` : '',
      `Сделок: ${leads.length}, успешных: ${won.length}, сумма успешных ~${escHtml(lei(won.reduce((s, l) => s + (Number(l.price) || 0), 0)))}`,
      ...leads.slice(0, 4).map((l) => `• ${fmtDate(l.created_at)} ${escHtml(cleanName(l.name))} — ${escHtml(names.get(l.status_id) || (l.status_id === WON ? 'Успешно' : l.status_id === LOST ? 'Отказ' : 'в работе'))}${l.price ? ` — ${escHtml(lei(l.price))}` : ''}${leadLink(l.id) ? ` — <a href="${leadLink(l.id)}">amoCRM</a>` : ''}`),
    ].filter(Boolean).join('\n'));
  }
  return out.join('\n\n');
}

function parseDateArg(arg) {
  const m = String(arg || '').match(/(\d{1,2})[./-](\d{1,2})(?:[./-](\d{2,4}))?/);
  if (!m) return null;
  const now = localParts(nowSec());
  let y = m[3] ? Number(m[3]) : now.y;
  if (y < 100) y += 2000;
  return dayStart(y, Number(m[2]), Number(m[1]));
}

async function sendLong(chatId, html) {
  const lines = html.split('\n');
  let buf = '';
  for (const line of lines) {
    if ((buf + '\n' + line).length > 3800) { await sendMessage(chatId, buf); buf = line; } else buf = buf ? `${buf}\n${line}` : line;
  }
  if (buf) await sendMessage(chatId, buf);
}

/**
 * Обрабатывает команду офиса в личке. Возвращает true, если команда наша.
 * isOffice(tgId) — проверка роли admin/manager (передаёт index.js).
 */
export async function handleMgrCommand({ chatId, fromId, cmd, text, isOffice, log }) {
  if (!MGR_COMMANDS.includes(cmd) && cmd !== '/menu') return false;
  if (!(await isOffice(fromId))) {
    await sendMessage(chatId, '⛔️ Эти списки доступны только офису (администратор или менеджер в приложении).');
    return true;
  }
  const cr = await amoCreds();
  if (!cr) { await sendMessage(chatId, '⚠️ amoCRM не подключена: подключите её в приложении (Админка → Интеграции → CRM).'); return true; }
  crmDomain = cr.domain;
  const arg = text.split(/\s+/).slice(1).join(' ');
  // ответ собирается в фоне: webhook Telegram не ждёт выгрузку из amoCRM (иначе повтор апдейта по таймауту)
  runMgr({ chatId, cmd, arg, log }).catch((e) => console.error('mgrbot', e));
  return true;
}

async function runMgr({ chatId, cmd, arg, log }) {
  try {
    let html;
    if (cmd === '/komandy' || cmd === '/menu') html = HELP;
    else if (cmd === '/zadachi' && arg) {
      const d = parseDateArg(arg);
      html = d ? await tasksText(d, d + DAY - 1, `Задачи на ${fmtDay(d)}`) : 'Дата не понятна. Пример: /zadachi 12.12';
    } else if (cmd === '/zadachi') { const d = todayStart(); html = await tasksText(d, d + DAY - 1, `Задачи на сегодня, ${fmtDay(d)}`); }
    else if (cmd === '/zavtra') { const d = todayStart() + DAY + 3600; const s = dayStart(localParts(d).y, localParts(d).m, localParts(d).d); html = await tasksText(s, s + DAY - 1, `Задачи на завтра, ${fmtDay(s)}`); }
    else if (cmd === '/prosrocheno') html = await overdueText();
    else if (cmd === '/obrabotka') { await sendMessage(chatId, '⏳ Собираю список, это до минуты…'); html = await repeatText(); }
    else if (cmd === '/dogovory') { await sendMessage(chatId, '⏳ Проверяю договоры…'); html = await contractsText(); }
    else if (cmd === '/klient') html = await clientText(arg);
    await sendLong(chatId, html);
    log?.(`команда ${cmd}`);
  } catch (e) {
    console.error('mgrbot', cmd, e);
    await sendMessage(chatId, '⚠️ Не получилось получить данные из amoCRM. Попробуйте ещё раз через минуту.').catch(() => {});
    log?.(`команда ${cmd} — ошибка`);
  }
}

/** Для помощника Claude (assistant.js): те же списки, что у команд, обычным текстом. Только чтение. */
export async function amoToolText(name, args = {}) {
  const cr = await amoCreds();
  if (!cr) return 'amoCRM пока не подключена к серверу — данных из CRM нет. Скажи об этом и предложи спросить владельца.';
  crmDomain = cr.domain;
  let html = '';
  if (name === 'crm_tasks') {
    const a = String(args.date || 'today').toLowerCase();
    let d = todayStart();
    if (a === 'tomorrow' || a === 'завтра') { const t = todayStart() + DAY + 3600; const p = localParts(t); d = dayStart(p.y, p.m, p.d); }
    else if (a !== 'today' && a !== 'сегодня') d = parseDateArg(a) || d;
    html = await tasksText(d, d + DAY - 1, `Задачи на ${fmtDay(d)}`);
  } else if (name === 'crm_overdue') html = await overdueText();
  else if (name === 'crm_repeat') html = await repeatText();
  else if (name === 'crm_contracts') html = await contractsText();
  else if (name === 'crm_client') html = await clientText(String(args.query || ''));
  else return 'Неизвестный инструмент';
  return String(html || '').replace(/<a href="([^"]+)">[^<]*<\/a>/g, '$1').replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').slice(0, 8000);
}

export const MGR_MENU = [
  { command: 'zadachi', description: 'Задачи на сегодня' },
  { command: 'zavtra', description: 'Задачи на завтра' },
  { command: 'prosrocheno', description: 'Просроченные задачи' },
  { command: 'obrabotka', description: 'Кому пора повторная обработка' },
  { command: 'dogovory', description: 'Договоры: кончаются и истекли' },
  { command: 'klient', description: 'Карточка клиента: /klient телефон' },
  { command: 'komandy', description: 'Все команды' },
];


// ====================================================================================================
// Ежедневный обход amoCRM (v123): находит клиентов, которых можно упустить, ставит менеджеру задачу
// «Связаться» в amoCRM и пишет ему от бота. Не больше WATCH_MAX задач в день, один клиент — раз в 30 дней.
// Кому писать: env MGR_WATCH_TO (tg_id через запятую), иначе всем активным менеджерам. Время — MGR_WATCH_HOUR (9).
// Выключить: env MGR_WATCH=off. Отметки: setting `mgr_watch` {day, leads: {leadId: 'YYYY-MM-DD'}}.
// ====================================================================================================
const WATCH_ON = String(process.env.MGR_WATCH || 'on') !== 'off';
const WATCH_HOUR = Number(process.env.MGR_WATCH_HOUR || 9);
const WATCH_MAX = Number(process.env.MGR_WATCH_MAX || 8);
const CLOSE_RULE = '⚠️ Закрывать только с конкретным ответом: «записан на дату», «продлён» или «отказ, потому что…». «Не дозвонился» — перенести на завтра, не закрывать.';

const ymd = (at) => { const p = localParts(at); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; };

async function openTaskLeads() {
  const tasks = await all('/tasks?filter[is_completed]=0&filter[entity_type]=leads', 'tasks', 20);
  return new Set(tasks.map((t) => t.entity_id));
}

/** v178: сделки, по которым нельзя ставить новую задачу: открытая задача ИЛИ любая задача за 30 дней (в т.ч. уже закрытая —
 * иначе утренний обход снова ставил «новое обращение без ответа» на заявку, которую Ирина уже закрыла). */
async function busyLeads() {
  const open = await openTaskLeads();
  const touched = await recentTaskLeads(30);
  if (!touched) throw new Error('не удалось проверить прошлые задачи amoCRM — новых не ставлю, чтобы не было дублей');
  return new Set([...open, ...touched]);
}

/** Кандидаты: новые обращения без ответа, договоры, повторная обработка. */
async function watchCandidates() {
  const leads = await pipelineLeads();
  const names = await statusNames();
  const newIds = new Set([...names].filter(([, n]) => /нов/i.test(n) && /заявк|обращ|лид/i.test(n)).map(([id]) => id));
  const t0 = todayStart();
  const out = [];
  // 1) новые обращения за 3 дня, так и стоят на первом этапе
  for (const l of leads) {
    if (!newIds.has(l.status_id) || (l.created_at || 0) < t0 - 3 * DAY) continue;
    out.push({ lead: l, kind: 'new', prio: 0, price: Number(l.price) || 0,
      reason: `Новое обращение ${fmtDate(l.created_at)} — до сих пор без ответа`,
      say: 'Здравствуйте! Вы оставляли заявку в Insect Protect — расскажите, что беспокоит, и я сразу подберу время выезда.' });
  }
  // 2) договоры: истёк за 14 дней или кончается в ближайшие 14
  const byClient = new Map();
  for (const l of leads) {
    const d = Number(fieldVal(l, F_CONTRACT));
    if (!d) continue;
    const key = firstContact(l) || `n:${cleanName(l.name).toLowerCase()}`;
    const cur = byClient.get(key);
    if (!cur || d > cur.d) byClient.set(key, { d, lead: l });
  }
  for (const x of byClient.values()) {
    if (x.d < t0 - 14 * DAY || x.d > t0 + 14 * DAY) continue;
    out.push({ lead: x.lead, kind: 'contract', prio: 1, price: Number(x.lead.price) || 0,
      reason: x.d < t0 ? `Договор истёк ${fmtDate(x.d)} — продлить` : `Договор кончается ${fmtDate(x.d)} — продлить`,
      say: 'Ваш договор заканчивается — продлеваем на год на тех же условиях? Сразу запишу на обработку.' });
  }
  // 3) повторная обработка: срок прошёл, но не больше 45 дней
  for (const d of await repeatDue()) {
    if (d.overdue < 0 || d.overdue > 45) continue;
    out.push({ lead: d.lead, kind: 'repeat', prio: 2, price: d.price,
      reason: d.overdue === 0 ? `Сегодня срок повторной обработки (раз в ${d.per.label})` : `Повторная обработка просрочена на ${d.overdue} дн. (раз в ${d.per.label})`,
      say: 'Подошёл срок плановой обработки — чтобы вредители не вернулись. Какой день вам удобен на этой неделе?' });
  }
  return out;
}

async function pickToday(state) {
  const open = await busyLeads();
  const recent = state.leads || {};
  const cut = ymd(nowSec() - 30 * DAY);
  const marked = (k) => recent[k] && recent[k] >= cut;
  const seen = new Set();
  return (await watchCandidates())
    .filter((c) => {
      const id = c.lead.id; const ct = firstContact(c.lead);
      if (open.has(id) || seen.has(id) || marked(id) || (ct && (marked(`c${ct}`) || seen.has(`c${ct}`)))) return false;
      seen.add(id); if (ct) seen.add(`c${ct}`);
      return true;
    })
    .sort((a, b) => a.prio - b.prio || b.price - a.price)
    .slice(0, WATCH_MAX);
}

async function createTasks(picked, prefix = '') {
  const p = localParts(nowSec());
  const due = p.hh < 15 ? dayStart(p.y, p.m, p.d) + 17 * 3600 : dayStart(p.y, p.m, p.d) + DAY + 12 * 3600;
  const payload = picked.map((c) => ({
    entity_id: c.lead.id, entity_type: 'leads', task_type_id: 1, complete_till: due,
    ...(c.lead.responsible_user_id ? { responsible_user_id: c.lead.responsible_user_id } : {}),
    text: `${prefix}${c.reason}. ${c.price ? `≈${lei(c.price)}. ` : ''}Что сказать: «${c.say}» ${CLOSE_RULE}`,
  }));
  if (!payload.length) return [];
  const r = await amoPost('/tasks', payload);
  return (r?._embedded?.tasks || []).map((t) => t.id);
}

// ---------- v136: задачи «Связаться» по рабочим спискам — для помощника (план → кнопка «Создать») ----------
/** Кандидаты по виду списка без открытых задач. kind: warm | repeat | contracts | new */
export async function listCandidates(kind) {
  const cr = await amoCreds();
  if (!cr) throw new Error('amoCRM не подключена к серверу');
  crmDomain = cr.domain;
  const all0 = await watchCandidates();
  const t0 = todayStart();
  let list = all0;
  if (kind === 'repeat') {
    list = (await repeatDue()).filter((d) => d.overdue >= 0).map((d) => ({ lead: d.lead, kind: 'repeat', prio: 2, price: d.price,
      reason: d.overdue === 0 ? `Сегодня срок повторной обработки (раз в ${d.per.label})` : `Повторная обработка просрочена на ${d.overdue} дн. (раз в ${d.per.label})`,
      say: 'Подошёл срок плановой обработки — чтобы вредители не вернулись. Какой день вам удобен на этой неделе?' }));
  } else if (kind === 'contracts') {
    const leads = await pipelineLeads();
    const byClient = new Map();
    for (const l of leads) {
      const d = Number(fieldVal(l, F_CONTRACT)); if (!d) continue;
      const key = firstContact(l) || `n:${cleanName(l.name).toLowerCase()}`;
      const cur = byClient.get(key); if (!cur || d > cur.d) byClient.set(key, { d, lead: l });
    }
    list = [...byClient.values()].filter((x) => x.d >= t0 - 30 * DAY && x.d <= t0 + 30 * DAY).map((x) => ({ lead: x.lead, kind: 'contract', prio: 1, price: Number(x.lead.price) || 0,
      reason: x.d < t0 ? `Договор истёк ${fmtDate(x.d)} — продлить` : `Договор кончается ${fmtDate(x.d)} — продлить`,
      say: 'Ваш договор заканчивается — продлеваем на год на тех же условиях? Сразу запишу на обработку.' }));
  } else if (kind === 'new') list = all0.filter((c) => c.kind === 'new');
  else if (kind === 'warm') {
    const rep = await listCandidates('repeat');
    const con = await listCandidates('contracts');
    const seen = new Set(); list = [];
    for (const c of [...con, ...rep]) { if (seen.has(c.lead.id)) continue; seen.add(c.lead.id); list.push(c); }
  }
  const busy = await busyLeads();
  const out = list.filter((c) => !busy.has(c.lead.id)).sort((a, b) => a.prio - b.prio || b.price - a.price);
  const contacts = await contactsByIds(out.map((c) => firstContact(c.lead)));
  return out.map((c) => ({ lead_id: c.lead.id, name: cleanName(c.lead.name), phone: phonesOf(contacts.get(firstContact(c.lead)))[0] || '', price: c.price, reason: c.reason, say: c.say, responsible: c.lead.responsible_user_id || null }));
}

/** Создаёт задачи по сохранённому списку: perDay в день, начиная с сегодня (после 15:00 — с завтра), без воскресений. */
/** v140: просроченные открытые задачи (кроме уже назначенных excludeUser) — для передачи другому менеджеру. */
export async function overdueTaskItems(excludeUser = null) {
  const cr = await amoCreds();
  if (!cr) throw new Error('amoCRM не подключена к серверу');
  crmDomain = cr.domain;
  const tasks = (await all(`/tasks?filter[is_completed]=0&filter[complete_till][to]=${nowSec() - 60}`, 'tasks', 10))
    .filter((t) => !excludeUser || Number(t.responsible_user_id) !== Number(excludeUser))
    .sort((a, b) => b.complete_till - a.complete_till);
  const leads = await leadsByIds(tasks.filter((t) => t.entity_type === 'leads').map((t) => t.entity_id));
  const contacts = await contactsByIds([...leads.values()].map(firstContact));
  return tasks.map((t) => { const l = leads.get(t.entity_id); return {
    task_id: t.id, lead_id: t.entity_type === 'leads' ? t.entity_id : null, name: cleanName(l?.name || ''), phone: phonesOf(contacts.get(firstContact(l)))[0] || '',
    price: Number(l?.price) || 0, reason: `просрочено ${Math.max(1, Math.floor((nowSec() - t.complete_till) / DAY))} дн.`, text: String(t.text || '') }; });
}
/** Срок «ДД.ММ» / today / tomorrow → unix 18:00 по Кишинёву (по умолчанию — завтра). */
export function dueAt(arg) {
  const a = String(arg || '').toLowerCase();
  const now = localParts(nowSec());
  let d = dayStart(now.y, now.m, now.d);
  const mm = a.match(/(\d{1,2})[./-](\d{1,2})/);
  if (mm) { let y = now.y; if (Number(mm[2]) < now.m - 6) y += 1; d = dayStart(y, Number(mm[2]), Number(mm[1])); }
  else if (!/today|сегодня/.test(a)) { const t = localParts(d + DAY + 3600); d = dayStart(t.y, t.m, t.d); }
  return d + 18 * 3600;
}
export const fmtDue = (at) => fmtDate(at);
/** Передать: существующие задачи (task_id) — сменить ответственного и срок; клиенты из списков — новые задачи на него. */
export async function assignTasks(items, toUser, due, fromName = 'офиса') {
  const patch = items.filter((c) => c.task_id).map((c) => ({ id: c.task_id, responsible_user_id: Number(toUser), complete_till: due,
    text: `${String(c.text || '').startsWith('Передано') ? '' : `Передано от ${fromName}: `}${c.text || c.reason || 'Связаться'}` }));
  const busy = await busyLeads();
  const fresh = items.filter((c) => !c.task_id && c.lead_id && !busy.has(c.lead_id));
  const post = fresh.map((c) => ({ entity_id: c.lead_id, entity_type: 'leads', task_type_id: 1, complete_till: due, responsible_user_id: Number(toUser),
    text: `Передано от ${fromName}: ${c.reason}. ${c.price ? `≈${lei(c.price)}. ` : ''}${c.say ? `Что сказать: «${c.say}» ` : ''}${CLOSE_RULE}` }));
  let moved = 0; let created = 0;
  for (let i = 0; i < patch.length; i += 50) { const r = await amoPatch('/tasks', patch.slice(i, i + 50)); moved += (r?._embedded?.tasks || []).length; }
  for (let i = 0; i < post.length; i += 50) { const r = await amoPost('/tasks', post.slice(i, i + 50)); created += (r?._embedded?.tasks || []).length; }
  return { moved, created, skipped: items.filter((c) => !c.task_id).length - fresh.length };
}

export async function createListTasks(items, perDay = 15) {
  const p = localParts(nowSec());
  let day = p.hh < 15 ? dayStart(p.y, p.m, p.d) : dayStart(p.y, p.m, p.d) + DAY + 3600;
  const norm = (at) => { const q = localParts(at); return dayStart(q.y, q.m, q.d); };
  day = norm(day);
  const busy = await busyLeads(); // перепроверка: открытые и недавние (в т.ч. закрытые) задачи
  const fresh = items.filter((c) => !busy.has(c.lead_id));
  const payload = []; let n = 0;
  for (const c of fresh) {
    if (n === perDay) { n = 0; day = norm(day + DAY + 3600); }
    while (new Date((day + 12 * 3600) * 1000).getUTCDay() === 0) day = norm(day + DAY + 3600);
    n += 1;
    payload.push({ entity_id: c.lead_id, entity_type: 'leads', task_type_id: 1, complete_till: day + 17 * 3600,
      ...(c.responsible ? { responsible_user_id: c.responsible } : {}),
      text: `${c.reason}. ${c.price ? `≈${lei(c.price)}. ` : ''}Что сказать: «${c.say}» ${CLOSE_RULE}` });
  }
  const ids = [];
  for (let i = 0; i < payload.length; i += 50) {
    const r = await amoPost('/tasks', payload.slice(i, i + 50));
    ids.push(...(r?._embedded?.tasks || []).map((t) => t.id));
  }
  return { created: ids.length, skipped: items.length - fresh.length, last_day: payload.length ? fmtDate(payload[payload.length - 1].complete_till) : '' };
}

function watchMessage(picked, contacts, when = 'на сегодня') {
  if (!picked.length) return '';
  const sum = picked.reduce((s, c) => s + c.price, 0);
  const lines = picked.map((c, i) => {
    const ph = phonesOf(contacts.get(firstContact(c.lead)))[0] || 'нет номера';
    return `${i + 1}. <b>${escHtml(cleanName(c.lead.name))}</b> — ${escHtml(ph)}${c.price ? ` — ~${escHtml(lei(c.price))}` : ''}\n   ${escHtml(c.reason)}\n   💬 <i>«${escHtml(c.say)}»</i>`;
  });
  return [`🔔 <b>Не упустить клиентов</b> · ${picked.length} · ~${escHtml(lei(sum))}`,
    `Я поставил задачи в amoCRM ${when} — наберите, пожалуйста:`, '', ...lines, '',
    '📌 Закрываем задачу только с ответом: «записан на дату», «продлён» или «отказ, потому что…». Не дозвонились — перенесите на завтра.',
    'Все списки — /komandy'].join('\n');
}

// v170: выходной менеджера потока (setting `mgr_off` {days: [YYYY-MM-DD]}) — в этот день ни задач, ни сообщений ей.
export async function flowOffDay(getSetting, day) {
  const o = (await getSetting('mgr_off').catch(() => null)) || {};
  return Array.isArray(o.days) && o.days.includes(day);
}

let watchRunning = false;
/** Один обход. force — без проверки часа/дня (команда /obhod от владельца или админа). */
export async function runWatch({ db, getSetting, setSetting, force = false, dry = false } = {}) {
  if (watchRunning || !(await amoReady())) return { skipped: true };
  const p = localParts(nowSec());
  const today = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  const state = (await getSetting('mgr_watch')) || {};
  if (!force && (!WATCH_ON || p.hh < WATCH_HOUR || state.day === today || new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() === 0)) return { skipped: true };
  if (!force && await flowOffDay(getSetting, today)) return { skipped: true, day_off: true };
  if (!force && !state.day) { await setSetting('mgr_watch', { ...state, day: today }); return { skipped: true, first: true }; } // первый запуск после деплоя — начинаем со следующего утра
  watchRunning = true;
  try {
    if (!dry) await setSetting('mgr_watch', { ...state, day: today }); // один раз в день, даже если дальше ошибка
    const picked = await pickToday(state);
    const contacts = await contactsByIds(picked.map((c) => firstContact(c.lead)));
    const html = watchMessage(picked, contacts, p.hh < 15 ? 'на сегодня' : 'на завтра');
    if (dry) return { picked, html };
    if (!picked.length) return { picked: [] };
    const ids = await createTasks(picked);
    const leadsMark = { ...(state.leads || {}) };
    const cut = ymd(nowSec() - 40 * DAY);
    for (const k of Object.keys(leadsMark)) if (leadsMark[k] < cut) delete leadsMark[k];
    for (const c of picked) { leadsMark[c.lead.id] = today; const ct = firstContact(c.lead); if (ct) leadsMark[`c${ct}`] = today; }
    await setSetting('mgr_watch', { day: today, leads: leadsMark, last: { at: new Date().toISOString(), tasks: ids.length } });
    const to = String(process.env.MGR_WATCH_TO || '').split(',').map((x) => x.trim()).filter(Boolean);
    const rcpt = to.length ? to : (await db.query("SELECT tg_id FROM users WHERE status = 'active' AND role = 'manager'")).map((r) => r.tg_id);
    for (const tg of rcpt) await sendLong(tg, html).catch((e) => console.error('watch send', tg, e.message));
    return { picked, tasks: ids.length, sent: rcpt.length };
  } finally {
    watchRunning = false;
  }
}

/**
 * Тест обхода по просьбе владельца: до `limit` задач с пометкой «ТЕСТ», сообщение — только владельцу (toTg).
 * Отметки обхода (mgr_watch) не меняются: завтрашний настоящий обход этих клиентов не пропустит.
 */
export async function watchTest({ getSetting, toTg, limit = 3 }) {
  const cr = await amoCreds();
  if (!cr) throw new Error('amoCRM не подключена');
  crmDomain = cr.domain;
  const state = (await getSetting('mgr_watch')) || {};
  const picked = (await pickToday(state)).slice(0, limit);
  if (!picked.length) return { picked: 0, task_ids: [], message_ids: [] };
  const task_ids = await createTasks(picked, '🧪 ТЕСТ (удалится). ');
  const contacts = await contactsByIds(picked.map((c) => firstContact(c.lead)));
  const html = `🧪 <b>Тест ежедневного обхода</b> — так Ирина будет получать сообщение каждое утро. Тестовые задачи сейчас закроются.\n\n${watchMessage(picked, contacts)}`;
  const m = await sendMessage(toTg, html.length > 3900 ? html.slice(0, 3890) + '…' : html);
  return { picked: picked.length, task_ids, message_ids: [m?.message_id].filter(Boolean), leads: picked.map((c) => cleanName(c.lead.name)) };
}

/** Убрать следы теста: закрыть тестовые задачи (API amoCRM не удаляет задачи) и удалить сообщение. */
export async function watchTestCleanup({ toTg, task_ids = [], message_ids = [] }) {
  const ids = task_ids.map(Number).filter(Boolean).slice(0, 20);
  let closed = 0;
  if (ids.length) {
    // закрываем только задачи с пометкой теста
    const r = await amoGet(`/tasks?${ids.map((id) => `filter[id][]=${id}`).join('&')}`);
    const mine = (r?._embedded?.tasks || []).filter((t) => String(t.text || '').startsWith('🧪 ТЕСТ'));
    if (mine.length) {
      await amoPatch('/tasks', mine.map((t) => ({ id: t.id, is_completed: true, result: { text: 'Тест обхода — удалено' } })));
      closed = mine.length;
    }
  }
  let deleted = 0;
  for (const mid of message_ids.slice(0, 5)) { try { await deleteMessage(toTg, mid); deleted++; } catch { /* уже удалено */ } }
  return { closed, deleted };
}

// ---------- v163: «поток» для Ирины — пн–сб 9:00–18:00, каждые 10 мин: все её задачи на сегодня закрыты → сразу следующие ----------
// env: FLOW=off — выключить; FLOW_USER (amo id, по умолч. Ирина 12398722); FLOW_TG (кому писать, по умолч. 6517394548);
// FLOW_BATCH (5 за раз); FLOW_DAY_MAX (30 в день); FLOW_FROM/FLOW_TO (9/18). Состояние — setting `mgr_flow` {day, added, batches, empty}.
const FLOW_ON = String(process.env.FLOW || 'on') !== 'off';
const FLOW_USER = Number(process.env.FLOW_USER || 12398722);
const FLOW_TG = String(process.env.FLOW_TG || '6517394548');
const FLOW_BATCH = Number(process.env.FLOW_BATCH || 5);
const FLOW_DAY_MAX = Number(process.env.FLOW_DAY_MAX || 30);
const FLOW_FROM = Number(process.env.FLOW_FROM || 9);
const FLOW_TO = Number(process.env.FLOW_TO || 18);
let flowRunning = false;

/** Открытые задачи пользователя со сроком до конца сегодня (просроченные + сегодняшние). */
async function userOpenToday(userId) {
  const p = localParts(nowSec());
  const end = dayStart(p.y, p.m, p.d) + DAY - 1;
  const tasks = await all(`/tasks?filter[is_completed]=0&filter[responsible_user_id]=${userId}&filter[complete_till][to]=${end}`, 'tasks', 10);
  return tasks.filter((t) => Number(t.responsible_user_id) === Number(userId));
}


// ---------- v165: договоры из Google Документов (таблица contract_docs) ----------
const stripCo = (s) => String(s || '').replace(/[«»"“”„'’`,]/g, ' ').replace(/\b(s\.?\s?r\.?\s?l\.?|s\.?\s?a\.?|s\.?\s?c\.?|i\.?\s?i\.?|ip|srl|sa|sc|ооо)\b/gi, ' ').replace(/\s+/g, ' ').trim();
/** Сделка клиента договора: компания amoCRM по названию → её последняя сделка; иначе поиск сделок по названию/телефону. */
async function leadForContract(row) {
  const name = stripCo(row.client);
  if (name.length >= 3) {
    const r = await amoGet(`/companies?query=${encodeURIComponent(name)}&limit=5&with=leads`).catch(() => null);
    const cs = r?._embedded?.companies || [];
    const best = cs.find((c) => norm(stripCo(c.name)) === norm(name)) || (cs.length === 1 ? cs[0] : null);
    const ids = (best?._embedded?.leads || []).map((l) => l.id).sort((a, b) => b - a);
    if (ids.length) return ids[0];
    const lr = await amoGet(`/leads?query=${encodeURIComponent(name)}&limit=5`).catch(() => null);
    const ls = (lr?._embedded?.leads || []).sort((a, b) => b.id - a.id);
    if (ls.length) return ls[0].id;
  }
  const digits = String(row.tel || '').replace(/\D/g, '').slice(-8);
  if (digits.length === 8) {
    const lr = await amoGet(`/leads?query=${digits}&limit=5`).catch(() => null);
    const ls = (lr?._embedded?.leads || []).sort((a, b) => b.id - a.id);
    if (ls.length) return ls[0].id;
  }
  return null;
}
const ymdOf = (s) => String(s || '').slice(0, 10);
const DOC_BACK_DAYS = Number(process.env.FLOW_DOC_BACK_DAYS || 180);
async function docContractQueue(db) {
  if (!db) return [];
  const t0 = todayStart();
  const from = ymd(t0 - DOC_BACK_DAYS * DAY); const to = ymd(t0 + 30 * DAY);
  const all = await db.query('SELECT * FROM contract_docs').catch(() => []);
  // Клиент уже продлил: есть другой договор того же клиента с более поздней датой — этот пропускаем.
  const key = (c) => norm(stripCo(c));
  const latest = new Map();
  for (const r of all) { const k = key(r.client); if (k.length >= 3 && (!latest.has(k) || r.until > latest.get(k))) latest.set(k, r.until); }
  const seen = new Set();
  const rows = all.filter((r) => r.until >= from && r.until <= to && !/тестов|\btest/i.test(r.client)).sort((a, b) => (a.until < b.until ? 1 : -1))
    .filter((r) => { const k = key(r.client); if (k.length >= 3) { if (latest.get(k) > r.until || seen.has(k)) return false; seen.add(k); } return true; })
    .sort((a, b) => (a.until < b.until ? -1 : 1));
  const today = ymd(nowSec());
  const out = [];
  for (const r of rows) {
    let leadId = Number(r.lead_id) || null;
    if (!leadId && (!r.lead_checked || r.lead_checked < ymd(nowSec() - 7 * DAY))) {
      leadId = await leadForContract(r).catch(() => null);
      await db.query('UPDATE contract_docs SET lead_id = $1, lead_checked = $2 WHERE doc_id = $3', [leadId ? String(leadId) : '', today, r.doc_id]).catch(() => {});
    }
    if (leadId) out.push({ leadId, row: r });
  }
  if (!out.length) return [];
  const leads = await leadsByIds(out.map((x) => x.leadId));
  const fmt = (d) => d.split('-').reverse().join('.');
  return out.filter((x) => leads.get(x.leadId)).map(({ leadId, row }) => ({
    lead: leads.get(leadId), kind: 'contract', price: Number(leads.get(leadId).price) || 0,
    reason: `${ymdOf(row.until) < today ? 'Договор истёк' : 'Договор кончается'} ${fmt(row.until)}${row.no ? ` (№${row.no})` : ''} — продлить`,
    say: 'Ваш договор заканчивается — продлеваем на год на тех же условиях? Сразу запишу на обработку.' }));
}
/** v164: кандидаты потока — по очереди договоры (±30 дн.), повторная обработка по графику (срок прошёл), новые обращения. */
/** v168: сделки, по которым за N дней кто-либо ставил/менял задачу (в т.ч. уже закрытую) — повторно не ставим. */
async function recentTaskLeads(days = 30) {
  const from = nowSec() - days * DAY;
  const tasks = await all(`/tasks?filter[entity_type]=leads&filter[updated_at][from]=${from}`, 'tasks', 40).catch((e) => { console.error('recent tasks', e.message); return null; });
  return tasks ? new Set(tasks.map((t) => t.entity_id)) : null;
}
async function flowCandidates(state, limit, db = null) {
  const open = await openTaskLeads();
  const touched = await recentTaskLeads(30);
  if (!touched) throw new Error('не удалось проверить прошлые задачи amoCRM — новых не ставлю, чтобы не было дублей');
  const recent = state.leads || {};
  const cut = ymd(nowSec() - 30 * DAY);
  const marked = (k) => recent[k] && recent[k] >= cut;
  const ok = (l) => !open.has(l.id) && !touched.has(l.id) && !marked(l.id) && !(firstContact(l) && marked(`c${firstContact(l)}`));
  const t0 = todayStart();
  const leads = await pipelineLeads();
  // договоры: последний договор клиента, истёк за 30 дней или кончается в ближайшие 30
  const byClient = new Map();
  for (const l of leads) {
    const d = Number(fieldVal(l, F_CONTRACT)); if (!d) continue;
    const key = firstContact(l) || `n:${cleanName(l.name).toLowerCase()}`;
    const cur = byClient.get(key); if (!cur || d > cur.d) byClient.set(key, { d, lead: l });
  }
  const contracts = [...byClient.values()].filter((x) => x.d >= t0 - 30 * DAY && x.d <= t0 + 30 * DAY)
    .map((x) => ({ lead: x.lead, kind: 'contract', price: Number(x.lead.price) || 0,
      reason: x.d < t0 ? `Договор истёк ${fmtDate(x.d)} — продлить` : `Договор кончается ${fmtDate(x.d)} — продлить`,
      say: 'Ваш договор заканчивается — продлеваем на год на тех же условиях? Сразу запишу на обработку.' }));
  const repeat = (await repeatDue()).filter((d) => d.overdue >= 0 && d.overdue <= 365)
    .map((d) => ({ lead: d.lead, kind: 'repeat', price: d.price, overdue: d.overdue,
      reason: d.overdue === 0 ? `Сегодня срок повторной обработки (раз в ${d.per.label})` : `Повторная обработка по графику просрочена на ${d.overdue} дн. (раз в ${d.per.label})`,
      say: 'Подошёл срок плановой обработки — чтобы вредители не вернулись. Какой день вам удобен на этой неделе?' }));
  const fresh = (await watchCandidates()).filter((c) => c.kind === 'new');
  const byPrice = (a, b) => b.price - a.price;
  const docs = await docContractQueue(db).catch((e) => { console.error('contract docs:', e.message); return []; });
  const queues = [[...docs, ...contracts.sort(byPrice)], repeat.sort((a, b) => b.price - a.price || a.overdue - b.overdue), fresh.sort(byPrice)];
  const seen = new Set(); const out = [];
  const idx = [0, 0, 0];
  while (out.length < limit && queues.some((q, i) => idx[i] < q.length)) {
    for (let i = 0; i < queues.length && out.length < limit; i++) {
      while (idx[i] < queues[i].length) {
        const c = queues[i][idx[i]++]; const id = c.lead.id; const cid = firstContact(c.lead);
        // один клиент — одна задача: по сделке и по контакту
        if (seen.has(id) || (cid && seen.has(`c${cid}`)) || !ok(c.lead)) continue;
        seen.add(id); if (cid) seen.add(`c${cid}`); out.push(c); break;
      }
    }
  }
  return out;
}

const FLOW_REFILL_AT = Number(process.env.FLOW_REFILL_AT ?? 2);
// v169: меньше сообщений Ирине. FLOW_NOTIFY: first (по умолч. — один список в день), all (каждая пачка), off (без сообщений)
const FLOW_NOTIFY = String(process.env.FLOW_NOTIFY || 'first');
const FLOW_NUDGE_MAX = Number(process.env.FLOW_NUDGE_MAX ?? 2);
const localDay = (sec) => { const q = localParts(sec); return `${q.y}-${pad(q.m)}-${pad(q.d)}`; };
export async function runFlow({ db = null, getSetting, setSetting, force = false, dry = false, ignoreOpen = false } = {}) {
  if (flowRunning || !(await amoReady())) return { skipped: 'busy_or_no_amo' };
  const p = localParts(nowSec());
  const today = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  const sunday = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() === 0;
  if (!force && (!FLOW_ON || sunday || p.hh < FLOW_FROM || p.hh >= FLOW_TO)) return { skipped: 'off_hours' };
  if (await flowOffDay(getSetting, today)) return { skipped: 'day_off' };
  flowRunning = true;
  try {
    let st = (await getSetting('mgr_flow')) || {};
    if (st.day !== today) st = { day: today, added: 0, batches: 0, empty: false, nudges: 0, listed: false };
    const open = ignoreOpen && dry ? [] : await userOpenToday(FLOW_USER);
    const late = open.filter((t) => t.complete_till < nowSec() - 3600);
    // v167: новых добавляем, когда закрыта большая часть (открыто ≤ FLOW_REFILL_AT) и нет просроченных > 1 ч
    if (late.length || open.length > FLOW_REFILL_AT) {
      // v169: торопим не чаще FLOW_NUDGE_MAX (2) раз в день и не чаще раза в 3 ч
      if (late.length && !dry && (st.nudges || 0) < FLOW_NUDGE_MAX && (!st.nudged || Date.parse(st.nudged) < Date.now() - 3 * 3600e3)) {
        st.nudged = new Date().toISOString(); st.nudges = (st.nudges || 0) + 1; await setSetting('mgr_flow', st);
        await sendMessage(FLOW_TG, `⏰ Просрочено задач в amoCRM: <b>${late.length}</b> (открыто на сегодня — ${open.length}). Закройте их, пожалуйста, — как только большая часть будет сделана, я сразу добавлю следующих клиентов.`).catch(() => {});
      }
      return { open: open.length, late: late.length, skipped: late.length ? 'late' : 'has_open' };
    }
    const left = FLOW_DAY_MAX - (st.added || 0);
    if (left <= 0) return { skipped: 'day_max', added: st.added };
    const watch = (await getSetting('mgr_watch')) || {};
    const picked = await flowCandidates(watch, Math.min(Math.max(1, FLOW_BATCH - open.length), left), db);
    if (!picked.length) {
      if (!st.empty && !dry) { st.empty = true; await setSetting('mgr_flow', st); } // v169: без сообщения Ирине
      return { picked: 0 };
    }
    const contacts = await contactsByIds(picked.map((c) => firstContact(c.lead)));
    const html = watchMessage(picked, contacts, 'на сегодня').replace('🔔 <b>Не упустить клиентов</b>', open.length ? `👍 Большая часть закрыта (осталось ${open.length}) — <b>следующие клиенты</b>` : '✅ Все задачи закрыты — <b>следующие клиенты</b>').replace(/ · ~0 лей/, '');
    if (dry) return { picked, html };
    const due = dayStart(p.y, p.m, p.d) + 18 * 3600;
    const payload = picked.map((c) => ({ entity_id: c.lead.id, entity_type: 'leads', task_type_id: 1, complete_till: due, responsible_user_id: FLOW_USER,
      text: `${c.reason}. ${c.price ? `≈${lei(c.price)}. ` : ''}Что сказать: «${c.say}» ${CLOSE_RULE}` }));
    const r = await amoPost('/tasks', payload);
    const ids = (r?._embedded?.tasks || []).map((t) => t.id);
    const leadsMark = { ...(watch.leads || {}) };
    for (const c of picked) { leadsMark[c.lead.id] = today; if (firstContact(c.lead)) leadsMark[`c${firstContact(c.lead)}`] = today; }
    await setSetting('mgr_watch', { ...watch, leads: leadsMark });
    st = { ...st, added: (st.added || 0) + ids.length, batches: (st.batches || 0) + 1, empty: false, last: new Date().toISOString() };
    // v169: список в бот — только один раз в день (если утренний обход уже прислал список — молча, задачи видны в amoCRM)
    const listSentToday = st.listed || (watch.last?.at && localDay(Date.parse(watch.last.at) / 1000) === today);
    const notify = FLOW_NOTIFY === 'all' || (FLOW_NOTIFY === 'first' && !listSentToday);
    if (notify) st.listed = true;
    await setSetting('mgr_flow', st);
    if (notify) await sendLong(FLOW_TG, html).catch((e) => console.error('flow send', e.message));
    return { picked: picked.length, tasks: ids.length, added_today: st.added };
  } finally {
    flowRunning = false;
  }
}


// ---------- v176: контрольный звонок после 1-го этапа ----------
// Схема владельца: 1-й этап → через 5 дней менеджер звонит («как дела?») и записывает на 2-й этап (окно 7–10 дней после 1-го).
const CTRL_ON = process.env.CTRL_CALLS !== 'off';
const CTRL_AFTER = Number(process.env.CTRL_AFTER_DAYS || 5);
const ddmm = (at) => { const p = localParts(at); return `${String(p.d).padStart(2, '0')}.${String(p.m).padStart(2, '0')}`; };
const last8d = (s) => String(s || '').replace(/\D/g, '').slice(-8);
export async function runControlCalls({ db, getSetting, setSetting, force = false, dry = false } = {}) {
  if (!db || (!CTRL_ON && !force)) return { skipped: 'off' };
  const now = nowSec(); const p = localParts(now);
  const wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  if (!force && (wd === 0 || p.hh < FLOW_FROM || p.hh >= FLOW_TO)) return { skipped: 'off_hours' };
  const today = ymd(now);
  if (!force && await flowOffDay(getSetting, today)) return { skipped: 'day_off' };
  if (!(await amoReady())) return { skipped: 'no_amo' };
  const st = (await getSetting('ctrl_calls').catch(() => null)) || {};
  const doneMap = st.visits || {};
  const t0 = todayStart();
  // выезды, закончившиеся CTRL_AFTER..CTRL_AFTER+4 дня назад (догоняем выходные и пропуски)
  const from = new Date((t0 - (CTRL_AFTER + 4) * DAY) * 1000).toISOString();
  const to = new Date((t0 - (CTRL_AFTER - 1) * DAY) * 1000).toISOString();
  const rows = await db.query(`SELECT v.id, v.finished_at, v.tech_name, v.stage AS vstage, v.pests AS vpests, v.company_name AS vcompany, v.address AS vaddress,
      t.id AS task_id, t.stage, t.phone, t.address, t.company_name, t.pests, t.crm_lead_id, t.task_no
    FROM visits v LEFT JOIN tasks t ON t.id = v.task_id
    WHERE v.status = 'done' AND v.finished_at >= $1 AND v.finished_at < $2 ORDER BY v.finished_at`, [from, to]).catch(() => []);
  const pick = [];
  for (const r of rows) {
    if (doneMap[r.id]) continue;
    const stage = String(r.vstage || r.stage || '').trim();
    const m = /^1\s*\/\s*([2-9])/.exec(stage);
    if (!m) continue;
    const ph = last8d(r.phone);
    // 2-й этап уже записан: есть заявка этого клиента, созданная или назначенная после 1-го этапа
    if (ph.length === 8) {
      const later = await db.query("SELECT phone FROM tasks WHERE status <> 'cancelled' AND (created_at > $1 OR planned_at > $1) AND id <> $2", [r.finished_at, r.task_id || '']).catch(() => []);
      if (later.some((x) => last8d(x.phone) === ph)) { doneMap[r.id] = `${today}:booked`; continue; }
    }
    pick.push({ ...r, total: Number(m[1]) });
  }
  if (!pick.length) { if (!dry) await setSetting('ctrl_calls', { ...st, visits: doneMap, last: new Date().toISOString() }); return { created: 0 }; }
  const due = t0 + 18 * 3600;
  const out = []; const watch = (await getSetting('mgr_watch').catch(() => null)) || {}; const leadsMark = { ...(watch.leads || {}) };
  for (const r of pick.slice(0, 20)) {
    const fin = Math.floor(Date.parse(r.finished_at) / 1000);
    const who = r.company_name || r.vcompany || r.address || r.vaddress || 'клиент';
    let pests = []; try { pests = JSON.parse(r.pests || r.vpests || '[]'); } catch { /* текст */ }
    let leadId = Number(r.crm_lead_id) || null;
    if (!leadId && last8d(r.phone).length === 8) {
      try { const [res] = await amoFindLeads([last8d(r.phone)]); leadId = res?.found?.[0]?.lead_id || null; } catch { /* без сделки */ }
    }
    const text = `📞 Контрольный звонок после 1-го этапа: ${who}${r.phone ? `, тел. ${r.phone}` : ''}. Обработка ${ddmm(fin)}${r.tech_name ? ` (мастер ${r.tech_name})` : ''}${Array.isArray(pests) && pests.length ? `, ${pests.join(', ')}` : ''}. Спросить, как дела, и записать на 2-й этап — ${ddmm(fin + 7 * DAY)}–${ddmm(fin + 10 * DAY)}.`;
    const line = `${who}${r.phone ? ` · ${r.phone}` : ''} — 1-й этап ${ddmm(fin)}, 2-й: ${ddmm(fin + 7 * DAY)}–${ddmm(fin + 10 * DAY)}${leadId ? '' : ' (сделка не найдена — задача без сделки)'}`;
    if (dry) { out.push(line); continue; }
    const task = { task_type_id: 1, complete_till: due, responsible_user_id: FLOW_USER, text: `${text} ${CLOSE_RULE}` };
    if (leadId) { task.entity_id = leadId; task.entity_type = 'leads'; }
    try { await amoPost('/tasks', [task]); doneMap[r.id] = today; if (leadId) leadsMark[leadId] = today; out.push(line); }
    catch (e) { console.error('ctrl call', r.id, e.message); }
  }
  if (!dry) {
    await setSetting('ctrl_calls', { ...st, visits: doneMap, last: new Date().toISOString() });
    if (out.length) {
      await setSetting('mgr_watch', { ...watch, leads: leadsMark });
      await sendMessage(FLOW_TG, `📞 <b>Контрольные звонки на сегодня</b> (5 дней после 1-го этапа) — в amoCRM поставил задачи:\n\n${out.map((x, i) => `${i + 1}. ${escHtml(x)}`).join('\n')}\n\nСпросите, как дела, и запишите на 2-й этап в окно 7–10 дней.`).catch(() => {});
    }
  }
  return { created: out.length, list: out };
}

export function initMgrWatch(ctx) {
  getSettingRef = ctx.getSetting;
  setInterval(() => { runWatch(ctx).catch((e) => console.error('mgr watch:', e.message)); }, 5 * 60000).unref?.();
  setInterval(() => { runFlow(ctx).catch((e) => console.error('mgr flow:', e.message)); }, 10 * 60000).unref?.();
  setInterval(() => { runControlCalls(ctx).catch((e) => console.error('ctrl calls:', e.message)); }, 15 * 60000).unref?.();
  return {
    /** /obhod — показать, кого обход выберет сейчас (без задач и рассылки). */
    async preview(chatId) {
      const r = await runWatch({ ...ctx, force: true, dry: true });
      await sendLong(chatId, r.html || '✅ Сейчас некого добавлять: у всех потенциальных клиентов уже есть задачи.');
    },
  };
}

// ---------- v154: снимок продаж для ИИ-директора (director.js). Только чтение. ----------
const F_LOSS = Number(process.env.AMO_FIELD_LOSS || 862569);
let usersCache = null;
async function amoUsers() {
  if (usersCache && Date.now() - usersCache.at < 3600e3) return usersCache.map;
  const r = await all('/users', 'users', 5).catch(() => []);
  usersCache = { at: Date.now(), map: new Map(r.map((u) => [u.id, u.name])) };
  return usersCache.map;
}
async function allStatuses() {
  const r = await amoGet('/leads/pipelines').catch(() => null);
  const m = new Map();
  for (const p of r?._embedded?.pipelines || []) for (const s of p._embedded?.statuses || []) m.set(`${p.id}:${s.id}`, `${p.name} → ${s.name}`);
  return m;
}
/** Текст: выручка месяца по закрытым «успешно», отказы по причинам, воронка по этапам, зависшие и забытые сделки. Ссылки — с id сделки. */
export async function salesSnapshot() {
  const cr = await amoCreds();
  if (!cr) return 'amoCRM не подключена — данных о продажах нет.';
  crmDomain = cr.domain;
  const now = nowSec(); const p = localParts(now); const m0 = dayStart(p.y, p.m, 1);
  const leads = await all(`/leads?filter[updated_at][from]=${now - 75 * DAY}`, 'leads', 24);
  const users = await amoUsers(); const st = await allStatuses();
  const who = (id) => users.get(id) || `#${id}`;
  const won = leads.filter((l) => l.status_id === 142 && (l.closed_at || 0) >= m0);
  const lost = leads.filter((l) => l.status_id === 143 && (l.closed_at || 0) >= m0);
  const open = leads.filter((l) => l.status_id !== 142 && l.status_id !== 143);
  const sum = (a) => a.reduce((s, l) => s + (Number(l.price) || 0), 0);
  const by = (arr, key) => { const g = new Map(); for (const l of arr) { const k = key(l); const c = g.get(k) || { n: 0, s: 0 }; c.n += 1; c.s += Number(l.price) || 0; g.set(k, c); } return [...g].sort((a, b) => b[1].s - a[1].s || b[1].n - a[1].n); };
  const reason = (l) => { const f = (l.custom_fields_values || []).find((x) => x.field_id === F_LOSS); return f?.values?.[0]?.value || 'без причины'; };
  const busy = await openTaskLeads().catch(() => new Set());
  const L = [];
  L.push(`Месяц с ${fmtDate(m0)}, сейчас ${fmtDate(now)} (amoCRM, сделки, изменённые за 75 дней).`);
  L.push(`Успешно закрыто в этом месяце: ${won.length} сделок на ${lei(sum(won))}.`);
  for (const [k, v] of by(won, (l) => who(l.responsible_user_id))) L.push(`  • ${k}: ${v.n} на ${lei(v.s)}`);
  L.push(`Отказы в этом месяце: ${lost.length} на ${lei(sum(lost))}.`);
  for (const [k, v] of by(lost, reason).slice(0, 8)) L.push(`  • ${k}: ${v.n} (${lei(v.s)})`);
  L.push(`Открытые сделки: ${open.length} на ${lei(sum(open))}. По этапам:`);
  for (const [k, v] of by(open, (l) => st.get(`${l.pipeline_id}:${l.status_id}`) || `этап ${l.status_id}`).slice(0, 14)) L.push(`  • ${k}: ${v.n} (${lei(v.s)})`);
  const line = (l, extra) => `  • ${cleanName(l.name)} — ${lei(Number(l.price) || 0)} — ${st.get(`${l.pipeline_id}:${l.status_id}`) || ''} — отв. ${who(l.responsible_user_id)} — ${extra} — lead_id ${l.id} ${leadLink(l.id)}`;
  const forgot = open.filter((l) => !busy.has(l.id)).sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
  L.push(`Открытые сделки БЕЗ открытой задачи: ${forgot.length}. Самые дорогие:`);
  for (const l of forgot.slice(0, 10)) L.push(line(l, `без движения ${Math.floor((now - (l.updated_at || now)) / DAY)} дн.`));
  const stale = open.filter((l) => (l.updated_at || 0) < now - 7 * DAY).sort((a, b) => (Number(b.price) || 0) - (Number(a.price) || 0));
  L.push(`Зависли (не менялись 7+ дней): ${stale.length}. Самые дорогие:`);
  for (const l of stale.slice(0, 8)) L.push(line(l, `не менялась ${Math.floor((now - (l.updated_at || now)) / DAY)} дн.`));
  const fresh = open.filter((l) => (l.created_at || 0) >= now - 2 * DAY);
  L.push(`Новые сделки за 2 дня: ${fresh.length}; из них без задачи: ${fresh.filter((l) => !busy.has(l.id)).length}.`);
  return L.join('\n');
}
/** Одна задача «Связаться» по сделке (после кнопки владельца). Срок — сегодня 17:00, после 15:00 — завтра 12:00. */
export async function createLeadTask(leadId, text, responsible = null) {
  const [l] = [...(await leadsByIds([Number(leadId)])).values()];
  if (!l) throw new Error(`Сделка ${leadId} не найдена в amoCRM`);
  const p = localParts(nowSec()); const t0 = dayStart(p.y, p.m, p.d);
  const t1 = localParts(t0 + DAY + 3600);
  const due = p.hh < 15 ? t0 + 17 * 3600 : dayStart(t1.y, t1.m, t1.d) + 12 * 3600;
  const r = await amoPost('/tasks', [{ entity_id: l.id, entity_type: 'leads', task_type_id: 1, complete_till: due,
    responsible_user_id: Number(responsible) || l.responsible_user_id, text: `🧭 Директор: ${String(text).slice(0, 900)} ${CLOSE_RULE}` }]);
  return { id: r?._embedded?.tasks?.[0]?.id || null, lead: cleanName(l.name), due };
}

// ---------- v156: наблюдатель 24/7 (watch.js) — события amoCRM. Только чтение. ----------
/** События: неразобранные и новые заявки без задачи, крупные отказы, просроченные задачи. Каждое с уникальным key. */
export async function amoWatchEvents({ newMin = 30, lostMin = 2000, overdueH = 2 } = {}) {
  const cr = await amoCreds();
  if (!cr) return [];
  crmDomain = cr.domain;
  const now = nowSec(); const ev = [];
  const users = await amoUsers(); const st = await allStatuses();
  // 1) неразобранное
  const uns = await amoGet(`/leads/unsorted?filter[created_at][from]=${now - 2 * DAY}&limit=100`).catch(() => null);
  for (const u of uns?._embedded?.unsorted || []) {
    if (now - (u.created_at || now) < newMin * 60) continue;
    const l = u._embedded?.leads?.[0]; const ct = u._embedded?.contacts?.[0];
    const src = u.metadata?.from || u.metadata?.service || u.category || '';
    ev.push({ key: `unsorted:${u.uid}`, kind: 'lead', text: `📥 Неразобранная заявка ${Math.floor((now - u.created_at) / 60)} мин: ${cleanName(l?.name || ct?.name || 'без имени')}${src ? ` (${src})` : ''}${l?.id ? ` — ${leadLink(l.id)}` : ''}` });
  }
  // 2) новые сделки без задачи
  const fresh = await all(`/leads?filter[created_at][from]=${now - DAY}`, 'leads', 4).catch(() => []);
  const busy = fresh.length ? await openTaskLeads().catch(() => new Set()) : new Set();
  for (const l of fresh) {
    if (l.status_id === 142 || l.status_id === 143 || busy.has(l.id) || now - (l.created_at || now) < newMin * 60) continue;
    const stage = st.get(`${l.pipeline_id}:${l.status_id}`) || '';
    if (!/нов|неразоб/i.test(stage)) continue;
    ev.push({ key: `newlead:${l.id}`, kind: 'lead', text: `🆕 Новая сделка без задачи ${Math.floor((now - l.created_at) / 60)} мин: ${cleanName(l.name)} — ${stage} — отв. ${users.get(l.responsible_user_id) || '?'} — ${leadLink(l.id)}` });
  }
  // 3) крупные отказы за сутки
  const lost = await all(`/leads?filter[closed_at][from]=${now - DAY}&filter[statuses][0][status_id]=143`, 'leads', 4).catch(() => []);
  for (const l of lost) {
    if (l.status_id !== 143 || (Number(l.price) || 0) < lostMin) continue;
    const f = (l.custom_fields_values || []).find((x) => x.field_id === F_LOSS);
    ev.push({ key: `lost:${l.id}`, kind: 'info', text: `❌ Отказ ${lei(l.price)}: ${cleanName(l.name)} — причина: ${f?.values?.[0]?.value || 'не указана'} — отв. ${users.get(l.responsible_user_id) || '?'} — ${leadLink(l.id)}` });
  }
  // 4) просроченные задачи (больше overdueH часов, за последние 3 дня)
  const tasks = await all(`/tasks?filter[is_completed]=0&filter[complete_till][from]=${now - 3 * DAY}&filter[complete_till][to]=${now - overdueH * 3600}`, 'tasks', 4).catch(() => []);
  const leads = await leadsByIds(tasks.filter((t) => t.entity_type === 'leads').map((t) => t.entity_id)).catch(() => new Map());
  for (const t of tasks) {
    const l = leads.get(t.entity_id);
    ev.push({ key: `overdue:${t.id}`, kind: 'task', text: `⏰ Задача просрочена на ${Math.floor((now - t.complete_till) / 3600)} ч: ${cleanName(l?.name || '')} — «${String(t.text || '').slice(0, 90)}» — отв. ${users.get(t.responsible_user_id) || '?'}${l ? ` — ${leadLink(l.id)}` : ''}` });
  }
  return ev;
}

// ---------- v158: задача любому сотруднику amoCRM по названным сделкам (помощник, по кнопке) ----------
const USER_ALIASES = (() => {
  try { if (process.env.AMO_USER_ALIASES) return JSON.parse(process.env.AMO_USER_ALIASES); } catch { /* по умолчанию */ }
  return { 'раду': 14169510, 'radu': 14169510, 'раде': 14169510, 'саша': 12428850, 'саше': 12428850, 'сашу': 12428850, 'алекс': 12428850, 'alex': 12428850, 'александр': 12428850 };
})();
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-яăâîșşțţ0-9 ]/gi, ' ').replace(/\s+/g, ' ').trim();
/** Сотрудник amoCRM по имени («Раду», «Ирина», «ALEX»): псевдонимы → имя пользователя amoCRM. */
export async function amoFindUser(q) {
  const k = norm(q);
  if (!k) return null;
  const users = await amoUsers();
  for (const [a, id] of Object.entries(USER_ALIASES)) if (k === a || k.split(' ').includes(a)) return { id: Number(id), name: users.get(Number(id)) || q };
  const list = [...users].filter(([, n]) => norm(n).includes(k) || k.includes(norm(n)) || norm(n).split(' ').some((w) => w.length > 2 && k.split(' ').includes(w)));
  return list.length === 1 ? { id: list[0][0], name: list[0][1] } : list.length ? { many: list.map(([id, name]) => ({ id, name })) } : null;
}
/** Список пользователей amoCRM (для подсказки «кому можно»). */
export async function amoUserNames() { return [...(await amoUsers()).values()]; }
/** Сделки по словам: id, телефон или название (ищет и в закрытых). Каждое слово → лучшая сделка или варианты. */
export async function amoFindLeads(queries) {
  const cr = await amoCreds();
  if (!cr) throw new Error('amoCRM не подключена');
  crmDomain = cr.domain;
  const st = await allStatuses();
  const shape = (l) => ({ lead_id: l.id, name: cleanName(l.name), price: Number(l.price) || 0, status: st.get(`${l.pipeline_id}:${l.status_id}`) || (l.status_id === 143 ? 'Закрыто и не реализовано' : l.status_id === 142 ? 'Успешно' : ''), responsible: l.responsible_user_id, link: leadLink(l.id) });
  const out = [];
  for (const q0 of queries.slice(0, 40)) {
    const q = String(q0 || '').trim(); if (!q) continue;
    if (/^\d{6,10}$/.test(q)) { const m = await leadsByIds([Number(q)]); const l = m.get(Number(q)); out.push({ q, found: l ? [shape(l)] : [] }); continue; }
    const r = await amoGet(`/leads?query=${encodeURIComponent(q)}&limit=10`).catch(() => null);
    const found = (r?._embedded?.leads || []).map(shape);
    const exact = found.filter((x) => norm(x.name) === norm(q));
    out.push({ q, found: exact.length ? exact : found.slice(0, 5) });
  }
  return out;
}
/** Создать задачи пользователю по сделкам (+ по желанию сменить ответственного сделки). Без сделок — одна задача без привязки. */
export async function createTasksFor(userId, items, text, due, reassign = false) {
  const t = `${String(text || 'Обработать сделку').slice(0, 800)} ${CLOSE_RULE}`;
  const tasks = items.length ? items.map((c) => ({ entity_id: c.lead_id, entity_type: 'leads', task_type_id: 1, complete_till: due, responsible_user_id: Number(userId), text: t }))
    : [{ task_type_id: 1, complete_till: due, responsible_user_id: Number(userId), text: t }];
  let created = 0; let moved = 0;
  for (let i = 0; i < tasks.length; i += 50) { const r = await amoPost('/tasks', tasks.slice(i, i + 50)); created += (r?._embedded?.tasks || []).length; }
  if (reassign && items.length) {
    const p = items.map((c) => ({ id: c.lead_id, responsible_user_id: Number(userId) }));
    for (let i = 0; i < p.length; i += 50) { const r = await amoPatch('/leads', p.slice(i, i + 50)); moved += (r?._embedded?.leads || []).length; }
  }
  return { created, moved };
}
