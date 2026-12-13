// v173: «факт денег» компании за месяц — по правилу владельца (13.12.2026):
//   наличные — только столбец «PRET C» таблицы «Ip 2026» (строки с датой этого месяца);
//   безнал — только поступления по банковской выписке (setting `fin_bank` {ГГГГ-ММ: {income, outgo, to, updated_at, by}}).
//   Столбец «PRET F» таблицы НЕ учитывается.
// Используется для KPI менеджера (FIN_FACT_TG, по умолч. Ирина) и в сводке ИИ-директора.
import { sheetRows } from './dispatch.js';

const CACHE_MS = 15 * 60e3; // v174: только даты ≤ сегодня
const cache = new Map(); // ym → {at, data}

const num = (s) => { const v = parseFloat(String(s ?? '').replace(/\s/g, '').replace(',', '.')); return Number.isFinite(v) ? v : 0; };

export function finFactTgs() {
  return String(process.env.FIN_FACT_TG ?? '6517394548').split(',').map((x) => x.trim()).filter(Boolean);
}

/** Наличные месяца из «PRET C». Строки берутся только с датой ДД.ММ.ГГГГ этого месяца (если лист не найден, gviz отдаёт другой лист — такие строки отсеиваются). */
export async function sheetCash(ym) {
  const hit = cache.get(ym);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const [y, m] = ym.split('-').map(Number);
  const rows = await sheetRows(m);
  const head = (rows[0] || []).map((x) => String(x || '').trim().toUpperCase().replace(/\s+/g, ' '));
  const ic = head.indexOf('PRET C');
  if (ic < 0) throw new Error('в таблице не найден столбец «PRET C»');
  const suffix = `.${String(m).padStart(2, '0')}.${y}`;
  let cash = 0; let n = 0; let last = '';
  // будущие строки (запланированные выезды с уже вписанной ценой) — не деньги: берём только даты ≤ сегодня (Кишинёв)
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Chisinau' }).format(new Date()); // ГГГГ-ММ-ДД
  for (const r of rows.slice(1)) {
    const d = String(r[0] || '').trim();
    if (!d.endsWith(suffix)) continue;
    const iso = `${d.slice(6, 10)}-${d.slice(3, 5)}-${d.slice(0, 2)}`;
    if (iso > today) continue;
    const v = num(r[ic]);
    if (v > 0) { cash += v; n += 1; last = d; }
  }
  const data = { cash: Math.round(cash * 100) / 100, rows: n, last };
  cache.set(ym, { at: Date.now(), data });
  return data;
}

export function initFin({ route, must, getSetting, setSetting, audit }) {
  async function bankOf(ym) {
    const all = (await getSetting('fin_bank', null)) || {};
    return all[ym] || null;
  }

  /** {cash, cash_rows, cash_last, bank, bank_out, bank_to, total, ok, error} */
  async function companyFact(ym) {
    const bank = await bankOf(ym);
    let c = null; let error = '';
    try { c = await sheetCash(ym); } catch (e) { error = e.message; }
    const bankIn = Number(bank?.income) || 0;
    return {
      month: ym, ok: Boolean(c),
      cash: c?.cash ?? 0, cash_rows: c?.rows ?? 0, cash_last: c?.last || '',
      bank: bankIn, bank_out: Number(bank?.outgo) || 0, bank_to: bank?.to || '', bank_set: Boolean(bank),
      total: Math.round(((c?.cash ?? 0) + bankIn) * 100) / 100,
      error,
    };
  }

  const validMonth = (s) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(s || ''));

  route('GET', '/api/admin/fin', async ({ user, query }) => {
    must(user.isOwner, 403, 'Только главный администратор');
    const ym = query.get('month') || new Date().toISOString().slice(0, 7);
    must(validMonth(ym), 400, 'Месяц — ГГГГ-ММ');
    return { ...(await companyFact(ym)), managers: finFactTgs() };
  }, { access: 'admin', pin: false });

  // Владелец (или расписание Claude по выписке): поступления/расходы по банку за месяц нарастающим итогом
  route('PUT', '/api/admin/fin/bank', async ({ user, body }) => {
    must(user.isOwner, 403, 'Только главный администратор');
    const ym = String(body?.month || '');
    must(validMonth(ym), 400, 'Месяц — ГГГГ-ММ');
    const income = Number(body?.income);
    must(Number.isFinite(income) && income >= 0, 400, 'income — сумма поступлений');
    const outgo = body?.outgo == null ? null : Number(body.outgo);
    must(outgo == null || (Number.isFinite(outgo) && outgo >= 0), 400, 'outgo — сумма расходов');
    const to = String(body?.to || '').slice(0, 10);
    const all = (await getSetting('fin_bank', null)) || {};
    all[ym] = { income: Math.round(income * 100) / 100, ...(outgo != null ? { outgo: Math.round(outgo * 100) / 100 } : {}), to, updated_at: new Date().toISOString(), by: user.name || '' };
    await setSetting('fin_bank', all);
    cache.delete(ym);
    await audit(user, 'Факт денег: банк', ym, `поступления ${all[ym].income}${outgo != null ? `, расходы ${all[ym].outgo}` : ''}${to ? ` по ${to}` : ''}`);
    return { ok: true, ...(await companyFact(ym)) };
  }, { access: 'admin', pin: false });

  return { companyFact };
}
