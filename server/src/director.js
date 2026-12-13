// v154: ИИ-директор. Дважды в день (пн–сб, DIRECTOR_TIMES, по умолчанию 09:40 и 17:40 по Кишинёву)
// смотрит продажи amoCRM, менеджеров (KPI, звонки, пунктуальность, незаполненные заявки), выезды приложения
// и пропущенные звонки АТС (их присылает расписание на ноутбуке владельца → /api/admin/director/feed),
// пишет владельцу сводку и до 5 советов. Каждый совет выполняется ТОЛЬКО после кнопки владельца «✅ Сделать»:
//   nudge — сообщение менеджеру от бота, job — поручение менеджеру в приложении, amo_task — задача по сделке в amoCRM.
// Обучение: правила владельца («запомни: …» помощнику → dir_memory) и его решения по советам (✅/✖ + причина) —
// всё это уходит в следующий разбор, чтобы директор подстраивался.
import crypto from 'node:crypto';
import { sendMessage, editMessage, escHtml, answerCallback } from './tgbot.js';
import { salesSnapshot, amoToolText, createLeadTask, amoReady } from './mgrbot.js';

const KEY = () => process.env.ANTHROPIC_API_KEY || '';
const MODEL = () => process.env.DIRECTOR_MODEL || process.env.ASSISTANT_MODEL || 'claude-sonnet-5-5';
const TZ = process.env.TZ_DISPLAY || 'Europe/Chisinau';
const OWNERS = () => String(process.env.DIRECTOR_TO || '146327733').split(',').map((x) => x.trim()).filter(Boolean);
const TIMES = () => String(process.env.DIRECTOR_TIMES || '09:40,17:40').split(',').map((x) => x.trim()).filter((x) => /^\d{1,2}:\d{2}$/.test(x));
const MANAGERS = (() => {
  try { if (process.env.DIRECTOR_MANAGERS) return JSON.parse(process.env.DIRECTOR_MANAGERS); } catch { /* по умолчанию */ }
  return { irina: { name: 'Ирина', tg: '6517394548' }, sasha: { name: 'Саша', tg: '8253918452', amo: 12428850 } };
})();
const TYPES = { nudge: 'Сообщение', job: 'Поручение', amo_task: 'Задача в amoCRM' };
export const isDirectorOwner = (tg) => OWNERS().includes(String(tg));
const directorOn = () => Boolean(KEY()) && String(process.env.DIRECTOR || 'on') !== 'off';

function lp(d = new Date()) {
  const f = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(d).map((p) => [p.type, p.value]));
  return { y: +f.year, m: +f.month, d: +f.day, h: +f.hour % 24, mi: +f.minute, wd: f.weekday, day: `${f.year}-${f.month}-${f.day}`, month: `${f.year}-${f.month}`, label: `${f.day}.${f.month}` };
}
const lei = (v) => `${Math.round(Number(v) || 0).toLocaleString('ru-RU').replace(/\s/g, ' ')} лей`;
const hm = (iso) => new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export function initDirector({ db, route, must, getSetting, setSetting, audit, sales, watch, fin, createJob, zonedIso }) {
  const nowIso = () => new Date().toISOString();
  const cfg = async () => ({ plan: 230000, ...((await getSetting('dir_cfg', null)) || {}) });

  // ---------- память ----------
  async function remember(text, by) {
    const t = String(text || '').trim().slice(0, 600);
    if (t.length < 3) return 'Пустое правило — нечего запоминать.';
    const id = crypto.randomUUID().slice(0, 8);
    await db.query('INSERT INTO dir_memory (id, kind, text, active, created_at, created_by) VALUES ($1,$2,$3,1,$4,$5)', [id, 'rule', t, nowIso(), String(by || '')]);
    await audit({ id: by, name: 'Владелец' }, 'Директор: запомнил правило', id, t);
    return `Запомнил правило #${id}: ${t}`;
  }
  async function rules() {
    return db.query("SELECT id, text, created_at FROM dir_memory WHERE active = 1 AND kind = 'rule' ORDER BY created_at LIMIT 60");
  }
  async function forget(id) {
    const k = String(id || '').replace('#', '').trim();
    const r = await db.query('SELECT id FROM dir_memory WHERE id = $1 AND active = 1', [k]);
    if (r.length) await db.query('UPDATE dir_memory SET active = 0 WHERE id = $1', [k]);
    return r.length ? `Правило #${id} больше не действует.` : 'Такого правила нет.';
  }
  async function rulesText() {
    const r = await rules();
    return r.length ? r.map((x) => `#${x.id} — ${x.text}`).join('\n') : 'Правил пока нет.';
  }

  // ---------- данные ----------
  async function section(title, fn) {
    try { return `${title}\n${String(await fn()).trim() || '—'}`; } catch (e) { return `${title}\nне получилось получить: ${e.message}`; }
  }
  async function gather(slot) {
    const t = lp(); const c = await cfg();
    const [y, m] = t.month.split('-').map(Number);
    const mFrom = zonedIso(y, m, 1, 0, 0);
    const dFrom = zonedIso(t.y, t.m, t.d, 0, 0);
    const parts = [];
    // v173: главный факт — реальные деньги (наличные «PRET C» из «Ip 2026» + поступления по банковской выписке; «PRET F» не считаем)
    if (fin) parts.push(await section('== ФАКТ ДЕНЕГ ЗА МЕСЯЦ (главный показатель плана) ==', async () => {
      const f = await fin.companyFact(t.month);
      if (!f.ok) return `не получилось посчитать: ${f.error}`;
      const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const pace = (f.total / Math.max(1, t.d)) * days;
      return [`План месяца: ${lei(c.plan)}. Факт денег с 1-го: ${lei(f.total)} = ${Math.round((f.total / c.plan) * 100)}% (наличные по таблице ${lei(f.cash)}, ${f.cash_rows} выездов; банк ${lei(f.bank)}${f.bank_to ? ` по выписке до ${f.bank_to}` : f.bank_set ? '' : ' — выписки за месяц ещё нет'}${f.bank_out ? `; расходы по банку ${lei(f.bank_out)}` : ''}).`,
        `Если так и дальше — к концу месяца ≈ ${lei(pace)} (${Math.round((pace / c.plan) * 100)}% плана). Нужно в день: ${lei(Math.max(0, c.plan - f.total) / Math.max(1, days - t.d + 1))}.`].join('\n');
    }));
    parts.push(await section('== ВЫРУЧКА ПО ВЫПОЛНЕННЫМ ВЫЕЗДАМ (приложение, справочно) ==', async () => {
      const [r] = await db.query(`SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(v.price, t.price)), 0) AS s FROM visits v LEFT JOIN tasks t ON t.id = v.task_id
        WHERE v.status = 'done' AND v.finished_at >= $1`, [mFrom]);
      const [d] = await db.query(`SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(v.price, t.price)), 0) AS s FROM visits v LEFT JOIN tasks t ON t.id = v.task_id
        WHERE v.status = 'done' AND v.finished_at >= $1`, [dFrom]);
      const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
      const pace = (Number(r.s) / Math.max(1, t.d)) * days;
      return [`План месяца: ${lei(c.plan)}. Факт с 1-го: ${lei(r.s)} (${r.n} выездов) = ${Math.round((Number(r.s) / c.plan) * 100)}%.`,
        `Прошло дней: ${t.d} из ${days}. Если так и дальше — к концу месяца ≈ ${lei(pace)} (${Math.round((pace / c.plan) * 100)}% плана).`,
        `Нужно в день до конца месяца: ${lei(Math.max(0, c.plan - Number(r.s)) / Math.max(1, days - t.d + 1))}.`,
        `Сегодня выполнено: ${d.n} выездов на ${lei(d.s)}.`].join('\n');
    }));
    if (await amoReady()) {
      parts.push(await section('== ПРОДАЖИ (amoCRM) ==', () => salesSnapshot()));
      parts.push(await section('== ПРОСРОЧЕННЫЕ ЗАДАЧИ (amoCRM) ==', async () => (await amoToolText('crm_overdue')).slice(0, 3000)));
      parts.push(await section(`== ЗАДАЧИ НА СЕГОДНЯ (amoCRM) ==`, async () => (await amoToolText('crm_tasks', { date: 'today' })).slice(0, 2500)));
    } else parts.push('== amoCRM == не подключена, данных о сделках нет.');
    parts.push(await section('== МЕНЕДЖЕРЫ ==', async () => {
      const L = [];
      for (const [key, mg] of Object.entries(MANAGERS)) {
        const [u] = await db.query('SELECT name, role, status FROM users WHERE tg_id = $1', [String(mg.tg)]);
        L.push(`${mg.name} (key ${key}, роль ${u?.role || '?'}):`);
        if (u?.role === 'manager') try {
          const { c: k } = await sales.monthCalc(String(mg.tg), t.month, { withRecord: false });
          if (k?.plan) L.push(`  KPI месяца: план ${lei(k.plan)}, факт ${lei(k.revenue)} (${Math.round(k.pct)}%), звонков в «Звонилке» ${k.auto?.calls ?? 0}, дозвонов ${k.auto?.reached ?? 0}, сделок ${k.auto?.deals ?? 0}.`);
        } catch { /* нет KPI — не менеджер в «Продажах» */ }
        const calls = await db.query('SELECT outcome FROM mgr_calls WHERE tg_id = $1 AND day = $2', [String(mg.tg), t.day]);
        const cnt = {}; for (const x of calls) cnt[x.outcome] = (cnt[x.outcome] || 0) + 1;
        L.push(`  Звонков записано сегодня: ${calls.length}${calls.length ? ` (${Object.entries(cnt).map(([a, b]) => `${a}: ${b}`).join(', ')})` : ''}.`);
        const [cb] = await db.query("SELECT COUNT(*) AS n FROM mgr_calls WHERE tg_id = $1 AND outcome = 'callback' AND cb_done_at IS NULL AND callback_at IS NOT NULL AND callback_at < $2", [String(mg.tg), nowIso()]);
        if (Number(cb?.n)) L.push(`  Просроченных перезвонов: ${cb.n}.`);
        const [att] = await db.query('SELECT in_at, late_min, status, in_mode FROM attend_days WHERE tg_id = $1 AND day = $2', [String(mg.tg), t.day]).catch(() => []);
        L.push(att ? `  Сегодня отметился в ${att.in_at ? hm(att.in_at) : '—'} (${att.in_mode || ''}), опоздание ${att.late_min || 0} мин, статус ${att.status}.` : '  Сегодня отметки прихода нет.');
        const [gp] = await db.query('SELECT COUNT(*) AS n FROM task_gaps WHERE author_id = $1 AND fixed_at IS NULL', [String(mg.tg)]).catch(() => [{ n: 0 }]);
        if (Number(gp?.n)) L.push(`  Заявок с незаполненными полями: ${gp.n}.`);
        const [tk] = await db.query('SELECT COUNT(*) AS n FROM tasks WHERE author_id = $1 AND created_at >= $2', [String(mg.tg), dFrom]);
        L.push(`  Заявок техникам создано сегодня: ${tk?.n || 0}.`);
      }
      return L.join('\n');
    }));
    parts.push(await section('== ВЫЕЗДЫ (приложение) ==', async () => {
      const open = await db.query("SELECT v.started_at, v.company_name, v.tech_name AS name FROM visits v WHERE v.status = 'open' AND v.started_at < $1 ORDER BY v.started_at LIMIT 10", [new Date(Date.now() - 3 * 3600e3).toISOString()]).catch(() => []);
      const noTech = await db.query("SELECT COUNT(*) AS n FROM tasks WHERE status IN ('new','pending','open') AND (tech_tg_id IS NULL OR tech_tg_id = '') AND planned_at >= $1 AND planned_at < $2", [dFrom, new Date(Date.parse(dFrom) + 2 * 86400e3).toISOString()]).catch(() => [{ n: 0 }]);
      return [`Незакрытых актов дольше 3 часов: ${open.length}${open.length ? ': ' + open.map((x) => `${x.name || '?'} — ${x.company_name || ''} с ${hm(x.started_at)}`).join('; ') : ''}.`,
        `Заявок на сегодня-завтра без техника: ${noTech[0]?.n || 0}.`].join('\n');
    }));
    if (watch) parts.push(await section('== СОБЫТИЯ НАБЛЮДАТЕЛЯ ЗА СУТКИ (amoCRM, таблица Ip 2026, АТС) ==', () => watch.digest(24)));
    parts.push(await section('== ЗВОНКИ АТС ЗА СУТКИ (вебхук Moldcell) ==', async () => {
      const c = await db.query('SELECT dir, status, phone FROM pbx_calls WHERE at >= $1', [new Date(Date.now() - 864e5).toISOString()]);
      if (!c.length) return 'Звонков с АТС не поступало (вебхук ещё не подключён или звонков не было) — не делай выводов о звонках.';
      const n = (f) => c.filter(f).length;
      return `Всего ${c.length}: входящих ${n((x) => x.dir !== 'out')}, исходящих ${n((x) => x.dir === 'out')}, пропущенных ${n((x) => x.status === 'missed')}.`;
    }));
    parts.push(await section('== ЗВОНКИ АТС (сводка с ноутбука, если была) ==', async () => {
      const f = await db.query("SELECT text, created_at FROM dir_feed WHERE kind = 'ats' AND created_at >= $1 ORDER BY created_at DESC LIMIT 3", [new Date(Date.now() - 36 * 3600e3).toISOString()]);
      return f.length ? f.map((x) => `[${hm(x.created_at)}] ${x.text}`).join('\n\n').slice(0, 3000) : 'Свежих данных АТС нет (не делай выводов о звонках АТС).';
    }));
    return { text: parts.join('\n\n'), slot, label: t.label };
  }

  async function memoryText() {
    const r = await rules();
    const d = await db.query("SELECT type, payload, text, status, reason, decided_at FROM dir_actions WHERE status IN ('ok','no','fail') ORDER BY decided_at DESC LIMIT 40");
    const who = (p) => { try { const x = JSON.parse(p || '{}'); return MANAGERS[x.to]?.name || ''; } catch { return ''; } };
    return [
      'ПРАВИЛА ВЛАДЕЛЬЦА (соблюдай всегда, они важнее твоих идей):',
      r.length ? r.map((x) => `- ${x.text}`).join('\n') : '- пока нет',
      '',
      'КАК ВЛАДЕЛЕЦ РЕШАЛ ПО ТВОИМ ПРОШЛЫМ СОВЕТАМ (учись: похожие отклонённые — не предлагай, похожие принятые — предлагай смелее):',
      d.length ? d.map((x) => `- ${x.status === 'ok' ? '✅ принял' : x.status === 'no' ? '✖ отклонил' : '⚠️ не выполнилось'}: ${TYPES[x.type] || x.type}${who(x.payload) ? ' → ' + who(x.payload) : ''}: ${x.text}${x.reason ? ` — причина владельца: ${x.reason}` : ''}`).join('\n') : '- пока нет',
    ].join('\n');
  }

  async function callClaude(system, content) {
    const ctrl = new AbortController(); const tm = setTimeout(() => ctrl.abort(), 120000);
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': KEY(), 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODEL(), max_tokens: 3500, system, messages: [{ role: 'user', content }] }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error?.message || `Claude API: ошибка ${r.status}`);
      return (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
    } finally { clearTimeout(tm); }
  }

  function parse(raw, dataText) {
    const m = String(raw || '').match(/\{[\s\S]*\}/);
    let j = {};
    try { j = JSON.parse(m ? m[0] : '{}'); } catch { j = { summary: String(raw || '').slice(0, 2500), actions: [] }; }
    const actions = (Array.isArray(j.actions) ? j.actions : []).map((a) => ({
      type: String(a.type || ''), to: String(a.to || '').toLowerCase(), lead_id: Number(a.lead_id) || null,
      text: String(a.text || '').trim().slice(0, 700), why: String(a.why || '').trim().slice(0, 400),
    })).filter((a) => TYPES[a.type] && a.text.length >= 5)
      .filter((a) => a.type === 'amo_task' ? a.lead_id && dataText.includes(`lead_id ${a.lead_id}`) : Boolean(MANAGERS[a.to]))
      .slice(0, 5);
    return { summary: String(j.summary || '').trim().slice(0, 3000), actions };
  }

  const SYSTEM = [
    'Ты — ИИ-директор по продажам и операционке компании Insect Protect (Garnet Lux S.R.L., Кишинёв): дезинсекция, дератизация, дезинфекция, договоры обслуживания с юрлицами.',
    'Ты отчитываешься владельцу (АД). Твоя задача — заметить, где теряются деньги и клиенты, и предложить конкретные действия. Ты не болтаешь, ты управляешь.',
    'ПРАВИЛА:',
    '1. Только факты из данных ниже. Не выдумывай цифры, имена, телефоны, сделки. Нет данных — так и скажи («данных АТС нет»).',
    '2. Сводка (summary) — простым текстом без markdown, до ~1200 символов: 1) деньги — план/факт/темп одной-двумя строками; 2) 2–4 главные проблемы с цифрами; 3) что хорошо (одной строкой, если есть). Утром — фокус «что сделать сегодня», вечером — «итог дня и что упало».',
    '3. Советы (actions) — максимум 5, только самые денежные и конкретные. Типы:',
    '   nudge — короткое сообщение менеджеру от бота (to: ключ менеджера), вежливое, конкретное, с именами клиентов/суммами из данных, без давления и угроз;',
    '   job — поручение менеджеру в приложении (to: ключ менеджера), text — что сделать до конца дня;',
    '   amo_task — задача «Связаться» по конкретной сделке в amoCRM: lead_id — ТОЛЬКО число из строки «lead_id N» в данных, to — ключ менеджера, если надо назначить ему (иначе пусто — ответственному сделки), text — что выяснить/сказать клиенту.',
    '4. Ничего не выполняется без кнопки владельца. Не пиши в советах «я сделал».',
    '5. Не предлагай: скидки, цены, штрафы, премии, увольнения, страйки, рассылки клиентам, массовые изменения — это решает владелец сам; можно только упомянуть в summary как наблюдение.',
    '6. Соблюдай ПРАВИЛА ВЛАДЕЛЬЦА. Не повторяй советы, похожие на отклонённые. Если совет уже давали и он принят, а проблема осталась — скажи об этом в summary.',
    '7. Ключи менеджеров: ' + Object.entries(MANAGERS).map(([k, v]) => `${k} = ${v.name}`).join(', ') + '.',
    'ОТВЕТ — строго один JSON без текста вокруг: {"summary": "…", "actions": [{"type": "nudge|job|amo_task", "to": "ключ", "lead_id": 0, "text": "…", "why": "почему это даст деньги, коротко"}]}',
  ].join('\n');

  async function run({ slot = 'manual', send = true, dataOnly = false } = {}) {
    if (dataOnly) { const d = await gather(slot); return { data: d.text, memory: await memoryText() }; }
    if (!KEY()) return { error: 'Нет ANTHROPIC_API_KEY' };
    const data = await gather(slot);
    const mem = await memoryText();
    const when = slot === 'evening' ? 'ВЕЧЕРНИЙ разбор (итог дня)' : slot === 'morning' ? 'УТРЕННИЙ разбор (план на день)' : 'разбор по запросу владельца';
    const raw = await callClaude(SYSTEM, `${when}. Сейчас ${new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, dateStyle: 'full', timeStyle: 'short' }).format(new Date())}.\n\n${mem}\n\nДАННЫЕ:\n${data.text}`);
    const out = parse(raw, data.text);
    const runId = crypto.randomUUID().slice(0, 10);
    await db.query('INSERT INTO dir_runs (id, slot, summary, created_at) VALUES ($1,$2,$3,$4)', [runId, slot, out.summary, nowIso()]);
    if (!send) return { run_id: runId, ...out };
    const title = slot === 'evening' ? 'итог дня' : slot === 'morning' ? 'утро' : 'разбор';
    for (const to of OWNERS()) {
      await sendMessage(to, `🧭 <b>Директор · ${title} ${data.label}</b>\n\n${escHtml(out.summary || 'Сводка пустая.')}${out.actions.length ? `\n\n💡 Советов: ${out.actions.length} — ниже, каждый выполняю только по кнопке «✅ Сделать».` : ''}`).catch((e) => console.error('director send', e.message));
    }
    for (const [i, a] of out.actions.entries()) {
      const id = crypto.randomUUID().slice(0, 10);
      await db.query('INSERT INTO dir_actions (id, run_id, type, payload, text, why, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)',
        [id, runId, a.type, JSON.stringify({ to: a.to, lead_id: a.lead_id }), a.text, a.why, 'new', nowIso()]);
      const whom = a.type === 'amo_task' ? `сделка ${a.lead_id}${MANAGERS[a.to] ? ` → ${MANAGERS[a.to].name}` : ''}` : `→ ${MANAGERS[a.to].name}`;
      for (const to of OWNERS()) {
        const r = await sendMessage(to, `💡 <b>${i + 1}. ${TYPES[a.type]}</b> ${escHtml(whom)}\n${escHtml(a.text)}${a.why ? `\n<i>Зачем: ${escHtml(a.why)}</i>` : ''}`,
          { replyMarkup: { inline_keyboard: [[{ text: '✅ Сделать', callback_data: `drk:${id}` }, { text: '✖️ Не надо', callback_data: `drn:${id}` }]] } }).catch(() => null);
        if (r?.message_id) await db.query('UPDATE dir_actions SET msg_id = $1 WHERE id = $2', [`${to}:${r.message_id}`, id]);
      }
    }
    await audit({ id: 'director', name: 'ИИ-директор' }, 'Директор: разбор', slot, `${out.summary.slice(0, 300)} · советов ${out.actions.length}`);
    return { run_id: runId, ...out };
  }

  async function execute(a, owner) {
    const p = JSON.parse(a.payload || '{}'); const mg = MANAGERS[p.to];
    if (a.type === 'nudge') {
      const r = await sendMessage(mg.tg, `🧭 <b>Сообщение от директора</b>\n${escHtml(a.text)}`);
      if (!r) throw new Error('Telegram не принял сообщение');
      return `Отправил ${mg.name}.`;
    }
    if (a.type === 'job') {
      await createJob({ id: owner, name: 'Директор (ИИ)' }, mg.tg, { title: a.text.slice(0, 200), descr: a.why || '', due_at: null, due_time: '' });
      return `Поручение поставлено: ${mg.name}.`;
    }
    if (a.type === 'amo_task') {
      const r = await createLeadTask(p.lead_id, a.text, mg?.amo || null);
      return `Задача в amoCRM по «${r.lead}» поставлена.`;
    }
    throw new Error('Неизвестный тип совета');
  }

  async function onCallback(q) {
    const data = String(q.data || '');
    if (!/^dr[kn]:/.test(data)) return false;
    const from = String(q.from?.id || '');
    if (!isDirectorOwner(from)) { await answerCallback(q.id, 'Только владелец'); return true; }
    const id = data.slice(4);
    const [a] = await db.query('SELECT * FROM dir_actions WHERE id = $1', [id]);
    if (!a) { await answerCallback(q.id, 'Совет не найден'); return true; }
    if (a.status !== 'new') { await answerCallback(q.id, 'Уже решено'); return true; }
    const chat = q.message?.chat?.id; const mid = q.message?.message_id;
    const base = escHtml(`${TYPES[a.type]}: ${a.text}`);
    if (data.startsWith('drn:')) {
      await db.query("UPDATE dir_actions SET status = 'no', decided_at = $1 WHERE id = $2", [nowIso(), id]);
      await answerCallback(q.id, 'Не делаю');
      await editMessage(chat, mid, `✖️ <s>${base}</s>`).catch(() => {});
      const ask = await sendMessage(chat, 'Почему не надо? Ответьте на это сообщение коротко — директор учтёт в следующий раз (можно не отвечать).',
        { replyMarkup: { force_reply: true, selective: true, input_field_placeholder: 'Причина…' } }).catch(() => null);
      if (ask?.message_id) await db.query('UPDATE dir_actions SET ask_msg_id = $1 WHERE id = $2', [String(ask.message_id), id]);
      await audit({ id: from, name: 'Владелец' }, 'Директор: совет отклонён', id, a.text.slice(0, 300));
      return true;
    }
    await db.query("UPDATE dir_actions SET status = 'working' WHERE id = $1 AND status = 'new'", [id]);
    await answerCallback(q.id, 'Делаю…');
    try {
      const res = await execute(a, from);
      await db.query("UPDATE dir_actions SET status = 'ok', decided_at = $1, result = $2 WHERE id = $3", [nowIso(), res, id]);
      await editMessage(chat, mid, `✅ ${base}\n<b>${escHtml(res)}</b>`).catch(() => {});
      await audit({ id: from, name: 'Владелец' }, 'Директор: совет выполнен', id, `${a.text.slice(0, 250)} → ${res}`);
    } catch (e) {
      await db.query("UPDATE dir_actions SET status = 'fail', decided_at = $1, result = $2 WHERE id = $3", [nowIso(), e.message.slice(0, 300), id]);
      await editMessage(chat, mid, `⚠️ ${base}\nНе получилось: ${escHtml(e.message.slice(0, 300))}`).catch(() => {});
    }
    return true;
  }

  /** Ответ владельца на «Почему не надо?» — сохраняем причину (обучение). */
  async function onReply(m) {
    const to = m?.reply_to_message?.message_id; const from = String(m?.from?.id || '');
    if (!to || !isDirectorOwner(from) || !m.text) return false;
    const [a] = await db.query('SELECT id FROM dir_actions WHERE ask_msg_id = $1', [String(to)]);
    if (!a) return false;
    await db.query('UPDATE dir_actions SET reason = $1 WHERE id = $2', [String(m.text).slice(0, 500), a.id]);
    await sendMessage(m.chat.id, '🧭 Запомнил причину — учту в следующих советах.', { replyTo: m.message_id }).catch(() => {});
    return true;
  }

  // ---------- расписание ----------
  async function tick() {
    if (!directorOn()) return;
    const t = lp();
    if (t.wd === 'Sun') return;
    const st = (await getSetting('dir_state', null)) || {};
    const mins = t.h * 60 + t.mi;
    for (const [i, s] of TIMES().entries()) {
      const [h, mi] = s.split(':').map(Number); const at = h * 60 + mi;
      const key = `${t.day}:${s}`;
      if (mins < at || mins > at + 120 || st[key]) continue;
      st[key] = nowIso();
      for (const k of Object.keys(st)) if (k < t.day) delete st[k];
      await setSetting('dir_state', st);
      try { await run({ slot: i === 0 ? 'morning' : 'evening' }); } catch (e) { console.error('director run', e); }
    }
  }
  setTimeout(() => { tick().catch(() => {}); setInterval(() => tick().catch((e) => console.error('director tick', e)), 5 * 60e3); }, 60e3);

  // ---------- API владельца ----------
  route('POST', '/api/admin/director/run', async ({ user, body }) => {
    must(user.isOwner, 403, 'Только главный администратор');
    return run({ slot: ['morning', 'evening'].includes(body?.slot) ? body.slot : 'manual', send: body?.send !== false, dataOnly: body?.data_only === true });
  }, { access: 'admin', pin: false });
  route('POST', '/api/admin/director/feed', async ({ user, body }) => {
    must(user.isOwner, 403, 'Только главный администратор');
    const kind = String(body?.kind || 'ats').slice(0, 20); const text = String(body?.text || '').trim().slice(0, 6000);
    must(text.length >= 3, 400, 'Пустые данные');
    await db.query('INSERT INTO dir_feed (id, kind, text, created_at) VALUES ($1,$2,$3,$4)', [crypto.randomUUID(), kind, text, nowIso()]);
    return { ok: true };
  }, { access: 'admin', pin: false });
  route('GET', '/api/admin/director', async ({ user }) => {
    must(user.isOwner, 403, 'Только главный администратор');
    return {
      rules: await rules(),
      actions: await db.query('SELECT id, type, payload, text, why, status, reason, result, created_at, decided_at FROM dir_actions ORDER BY created_at DESC LIMIT 60'),
      runs: await db.query('SELECT id, slot, summary, created_at FROM dir_runs ORDER BY created_at DESC LIMIT 10'),
      times: TIMES(), managers: MANAGERS, plan: (await cfg()).plan,
    };
  }, { access: 'admin', pin: false });
  route('PUT', '/api/admin/director', async ({ user, body }) => {
    must(user.isOwner, 403, 'Только главный администратор');
    const plan = Math.round(Number(body?.plan));
    must(plan >= 1000, 400, 'План — число');
    await setSetting('dir_cfg', { ...((await getSetting('dir_cfg', null)) || {}), plan });
    return { ok: true, plan };
  }, { access: 'admin', pin: false });

  return { run, onCallback, onReply, remember, forget, rulesText, isOwner: isDirectorOwner };
}
