// Помощник Claude в личке бота (v131): менеджер/админ пишет боту обычным сообщением — отвечает Claude.
// Нужен ANTHROPIC_API_KEY в Render (модель — ASSISTANT_MODEL, по умолчанию claude-sonnet-5-5).
// Данные: заявки приложения (только чтение) и списки amoCRM через те же функции, что команды /zadachi и т.д.
// Ничего не меняет ни в приложении, ни в amoCRM. История — таблица bot_chat (последние 16 реплик за 2 дня).
import crypto from 'node:crypto';
import { sendMessage, escHtml, tgCall } from './tgbot.js';
import { amoToolText } from './mgrbot.js';

const KEY = () => process.env.ANTHROPIC_API_KEY || '';
const MODEL = () => process.env.ASSISTANT_MODEL || 'claude-sonnet-5-5';
const TZ = process.env.TZ_DISPLAY || 'Europe/Chisinau';
const DAY_LIMIT = Number(process.env.ASSISTANT_DAY_LIMIT || 80); // сообщений на человека в день

export const assistantOn = () => Boolean(KEY()) && String(process.env.ASSISTANT || 'on') !== 'off';

const TOOLS = [
  { name: 'crm_tasks', description: 'Задачи менеджеров в amoCRM на день (клиент, телефон, сумма, текст задачи). date: "today", "tomorrow" или "ДД.ММ".', input_schema: { type: 'object', properties: { date: { type: 'string' } } } },
  { name: 'crm_overdue', description: 'Просроченные открытые задачи в amoCRM.', input_schema: { type: 'object', properties: {} } },
  { name: 'crm_repeat', description: 'Клиенты, которым пора повторная обработка (по периодичности), из amoCRM.', input_schema: { type: 'object', properties: {} } },
  { name: 'crm_contracts', description: 'Договоры, которые кончаются или истекли (±30 дней), из amoCRM.', input_schema: { type: 'object', properties: {} } },
  { name: 'crm_client', description: 'Карточка клиента из amoCRM: история сделок, последняя обработка, договор. query — телефон, имя или название фирмы.', input_schema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'app_tasks', description: 'Заявки (выезды) техникам в приложении на день: время, техник, клиент, адрес, вредители, статус. date: "today", "tomorrow" или "ДД.ММ".', input_schema: { type: 'object', properties: { date: { type: 'string' } } } },
];

function localNow() {
  return new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date());
}
// начало дня по Кишинёву (UTC ISO) для даты «today/tomorrow/ДД.ММ»
function dayRange(arg) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
  let y = Number(parts.year); let m = Number(parts.month); let d = Number(parts.day);
  const a = String(arg || 'today').toLowerCase();
  if (a === 'tomorrow' || a === 'завтра') { const t = new Date(Date.UTC(y, m - 1, d + 1)); y = t.getUTCFullYear(); m = t.getUTCMonth() + 1; d = t.getUTCDate(); } else {
    const mm = a.match(/(\d{1,2})[./-](\d{1,2})/);
    if (mm) { d = Number(mm[1]); m = Number(mm[2]); }
  }
  const guess = Date.UTC(y, m - 1, d);
  const off = (new Date(new Date(guess).toLocaleString('en-US', { timeZone: TZ })) - new Date(new Date(guess).toLocaleString('en-US', { timeZone: 'UTC' })));
  const start = new Date(guess - off);
  return { from: start.toISOString(), to: new Date(start.getTime() + 86400e3).toISOString(), label: `${String(d).padStart(2, '0')}.${String(m).padStart(2, '0')}` };
}

export function initAssistant({ db, audit }) {
  async function appTasks(arg) {
    const r = dayRange(arg);
    const rows = await db.query(
      `SELECT t.task_no, t.planned_at, t.has_time, t.company_name, t.address, t.pests, t.procedure, t.phone, t.status, t.price, u.name AS tech
       FROM tasks t LEFT JOIN users u ON u.tg_id = t.tech_tg_id
       WHERE t.planned_at >= $1 AND t.planned_at < $2 AND t.status NOT IN ('cancelled', 'rejected')
       ORDER BY t.planned_at`, [r.from, r.to]).catch(() => []);
    if (!rows.length) return `Заявок в приложении на ${r.label} нет.`;
    const time = (iso) => new Intl.DateTimeFormat('ru-RU', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
    let pests = (p) => { try { return JSON.parse(p || '[]').join(', '); } catch { return ''; } };
    return `Заявки на ${r.label}: ${rows.length}\n` + rows.map((t) => [
      `№${t.task_no}`, t.has_time ? time(t.planned_at) : 'без времени', t.tech || '—', t.company_name || '', t.address || '',
      pests(t.pests), t.procedure || '', t.phone || '', t.price != null ? `${t.price} лей` : '', `статус ${t.status}`,
    ].filter(Boolean).join(' · ')).join('\n');
  }

  async function runTool(name, input) {
    try {
      if (name === 'app_tasks') return await appTasks(input?.date);
      return await amoToolText(name, input || {});
    } catch (e) {
      return `Ошибка получения данных: ${e.message}`;
    }
  }

  async function history(tg) {
    const since = new Date(Date.now() - 2 * 86400e3).toISOString();
    const rows = await db.query('SELECT role, text FROM bot_chat WHERE tg_id = $1 AND created_at >= $2 ORDER BY created_at DESC LIMIT 16', [tg, since]);
    const msgs = rows.reverse().map((r) => ({ role: r.role, content: r.text }));
    while (msgs.length && msgs[0].role !== 'user') msgs.shift();
    return msgs;
  }
  async function save(tg, role, text) {
    await db.query('INSERT INTO bot_chat (id, tg_id, role, text, created_at) VALUES ($1,$2,$3,$4,$5)', [crypto.randomUUID(), tg, role, text.slice(0, 6000), new Date().toISOString()]);
  }
  async function usedToday(tg) {
    const [r] = await db.query("SELECT COUNT(*) AS n FROM bot_chat WHERE tg_id = $1 AND role = 'user' AND created_at >= $2", [tg, dayRange('today').from]);
    return Number(r?.n || 0);
  }

  async function callClaude(system, messages) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 90000);
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': KEY(), 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: MODEL(), max_tokens: 1500, system, tools: TOOLS, messages }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j?.error?.message || `Claude API: ошибка ${r.status}`);
      return j;
    } finally { clearTimeout(t); }
  }

  async function answer(user, text) {
    const system = [
      'Ты — Claude, помощник офиса компании Insect Protect (Garnet Lux S.R.L., Кишинёв): дезинсекция, дератизация, дезинфекция, договоры обслуживания с юрлицами.',
      `Ты отвечаешь в Telegram-боте компании сотруднику: ${user.name} (роль: ${user.role === 'manager' ? 'менеджер по продажам' : 'администратор'}). Сейчас ${localNow()} (Кишинёв).`,
      'Отвечай по-русски (если пишут по-румынски — по-румынски), коротко и по делу, дружелюбно. Обычный текст без markdown (без **, #, таблиц); списки — строками «1.», «•». Не больше ~2500 символов.',
      'Данные о задачах, клиентах, договорах и заявках бери ТОЛЬКО из инструментов. Ничего не выдумывай: если данных нет — так и скажи. Ты только смотришь данные, менять ничего не можешь — если просят что-то изменить в amoCRM или приложении, объясни, где это сделать самому.',
      'Помогай с работой менеджера: что делать сначала, кому позвонить, готовые фразы для звонков, ответы на возражения («дорого», «у нас чисто», «уже есть фирма»), тексты сообщений клиентам, подсказки по услугам.',
      'Правила компании: у каждого клиента в работе должна быть следующая задача с датой; «не дозвонился» — не результат: задачу переносим на завтра, а закрываем только с ответом «записан на дату», «продлён» или «отказ, потому что…»; отказ — всегда с причиной; новые заявки — взять в работу в тот же день; юрлица и договоры — в приоритете. План компании — 230 000 лей в месяц.',
      'Вопросы о зарплате, штрафах, увольнении, ценах вне прайса и всё, что решает руководитель, — вежливо переадресуй владельцу (АД).',
    ].join('\n');
    const messages = [...(await history(user.tg_id)), { role: 'user', content: text }];
    let final = '';
    for (let step = 0; step < 5; step += 1) {
      const res = await callClaude(system, messages);
      const blocks = res.content || [];
      const uses = blocks.filter((b) => b.type === 'tool_use');
      final = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      if (!uses.length || res.stop_reason !== 'tool_use') break;
      messages.push({ role: 'assistant', content: blocks });
      const results = [];
      for (const u of uses) results.push({ type: 'tool_result', tool_use_id: u.id, content: await runTool(u.name, u.input) });
      messages.push({ role: 'user', content: results });
    }
    return final || 'Не получилось сформулировать ответ — попробуйте спросить по-другому.';
  }

  /** Обычное сообщение в личке бота от активного admin/manager. Отвечает в фоне. */
  async function handle({ chatId, user, text, log }) {
    if (!assistantOn()) {
      await sendMessage(chatId, '🤖 Помощник Claude пока не подключён. Списки из amoCRM — командами: /komandy');
      return;
    }
    if ((await usedToday(user.tg_id)) >= DAY_LIMIT) {
      await sendMessage(chatId, `На сегодня лимит вопросов помощнику (${DAY_LIMIT}) исчерпан. Завтра продолжим 🙂`);
      return;
    }
    tgCall('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
    (async () => {
      try {
        const reply = await answer(user, text);
        await save(user.tg_id, 'user', text);
        await save(user.tg_id, 'assistant', reply);
        for (let i = 0; i < reply.length; i += 3800) await sendMessage(chatId, escHtml(reply.slice(i, i + 3800)));
        log?.('помощник Claude — ответ');
        audit?.({ id: user.tg_id, name: user.name }, 'Вопрос помощнику', user.name, text.slice(0, 200)).catch?.(() => {});
      } catch (e) {
        console.error('assistant', e);
        await sendMessage(chatId, '⚠️ Помощник сейчас не ответил. Попробуйте ещё раз через минуту.').catch(() => {});
        log?.('помощник Claude — ошибка');
      }
    })();
  }

  return { handle };
}
