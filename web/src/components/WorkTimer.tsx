import { useEffect, useState } from 'react';
import { CheckCircle2, Lock, Timer } from 'lucide-react';
import { api } from '../api';
import { haptic } from '../telegram';
import { Button, Field, Input, Spinner, Toggle, cx, useToast } from './ui';
import type { Visit } from '../types';

/* ================================================================================================
 * v119: таймер обработки. Считает от начала выезда (started_at); акт закрывается не раньше минимума
 * (visit.work_min_need, настройка владельца work_timer). Раньше — только с причиной (офису уведомление).
 * ================================================================================================ */

export const mmss = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.max(0, sec) % 60).padStart(2, '0')}`;
const hhmmss = (sec: number) => (sec >= 3600 ? `${Math.floor(sec / 3600)}:${String(Math.floor((sec % 3600) / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}` : `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`);

/** Сколько идёт обработка и сколько осталось до минимума. need = 0 — таймер выключен. */
export function useWorkTimer(visit: Pick<Visit, 'started_at' | 'status' | 'work_min_need'> | null | undefined) {
  const need = visit && visit.status === 'open' ? Number(visit.work_min_need || 0) : 0;
  const [nowMs, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!need) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [need]);
  const elapsed = visit?.started_at ? Math.max(0, Math.floor((nowMs - new Date(visit.started_at).getTime()) / 1000)) : 0;
  const left = Math.max(0, need * 60 - elapsed);
  return { need, elapsed, left, done: need > 0 && left === 0, active: need > 0 };
}

export function WorkTimerCard({ visit }: { visit: Visit }) {
  const w = useWorkTimer(visit);
  if (!w.active) return null;
  const pct = Math.min(1, w.elapsed / (w.need * 60));
  const C = 2 * Math.PI * 31;
  const color = w.done ? '#34C759' : '#FF9500';
  const started = new Date(visit.started_at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return (
    <div data-panel className={cx('mb-4 rounded-[22px] bg-card p-4 ring-2 ring-inset', w.done ? 'ring-[#34C759]' : 'ring-[#FF9500]')}>
      <div className="flex items-center gap-4">
        <svg width="74" height="74" viewBox="0 0 74 74" className="shrink-0">
          <circle cx="37" cy="37" r="31" fill="none" stroke="currentColor" strokeWidth="8" className="text-fill" />
          <circle cx="37" cy="37" r="31" fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * (1 - pct)} transform="rotate(-90 37 37)" />
          {w.done
            ? <path d="M26 38 l8 8 l15 -17" fill="none" stroke={color} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
            : <text x="37" y="42" textAnchor="middle" fontSize="14" fontWeight="700" fill={color}>{Math.floor(pct * 100)}%</text>}
        </svg>
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-[13px] text-muted"><Timer size={14} /> Обработка {w.done ? '' : 'идёт'}</div>
          <div className={cx('text-[38px] font-extrabold leading-none tabular-nums tracking-tight', w.done && 'text-[#1F7A35] dark:text-[#5FE08A]')}>{hhmmss(w.elapsed)}</div>
          <div className="mt-1 text-[13px] text-muted">{w.done ? `минимум ${w.need} мин выполнен` : `начали в ${started} · можно закрыть через ${mmss(w.left)}`}</div>
        </div>
      </div>
      <div className="mt-3 h-2.5 overflow-hidden rounded-full bg-fill"><div className="h-full rounded-full transition-all" style={{ width: `${pct * 100}%`, background: color }} /></div>
      <div className="mt-1 flex justify-between text-[12px] text-muted"><span>0</span><span>минимум {w.need} мин</span></div>
    </div>
  );
}

/** Подпись для кнопки «Завершить», пока минимум не выполнен. */
export function FinishLockLabel({ left }: { left: number }) {
  return <span className="inline-flex items-center gap-1.5"><Lock size={16} /> Завершить через {mmss(left)}</span>;
}

/** Блок в листе «Завершить»: время ещё не вышло — нужна причина. */
export function EarlyReason({ visit, value, onChange }: { visit: Visit; value: string; onChange: (v: string) => void }) {
  const w = useWorkTimer(visit);
  if (!w.active) return null;
  if (w.done) {
    return (
      <div className="mb-5 flex items-center gap-2.5 rounded-2xl bg-[#34C759]/12 px-4 py-3 text-[14.5px]">
        <CheckCircle2 size={18} className="shrink-0 text-[#34C759]" /> Обработка {Math.round(w.elapsed / 60)} мин — минимум {w.need} мин выполнен
      </div>
    );
  }
  return (
    <div className="mb-5 rounded-2xl bg-[#FF9500]/12 p-4">
      <div className="flex items-center gap-2 text-[15px] font-semibold"><Timer size={18} className="text-[#FF9500]" />Прошло {Math.floor(w.elapsed / 60)} мин из {w.need}</div>
      <div className="mt-1 text-[13.5px] text-muted">Можно закрыть через {mmss(w.left)}. Если нужно раньше — напишите причину, менеджеру придёт уведомление.</div>
      <div className="mt-2.5"><Input placeholder="Например: клиент попросил уйти" value={value} onChange={(e) => onChange(e.target.value)} /></div>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {['Клиент попросил уйти', 'Маленький объект', 'Нет доступа в помещения', 'Повторный осмотр'].map((x) => (
          <button key={x} onClick={() => { haptic.tap(); onChange(x); }} className="rounded-full bg-card px-3 py-1.5 text-[13px]">{x}</button>
        ))}
      </div>
    </div>
  );
}

/** Настройки (владелец). */
export function WorkTimerSettings() {
  const toast = useToast();
  const [s, setS] = useState<{ on: boolean; def: number; per: Record<string, number>; stations: number; big_m2: number; big_add: number } | null>(null);
  const [procs, setProcs] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.workTimer().then((r) => { setS(r.settings); setProcs(r.procedures); }).catch((e: Error) => toast(e.message, 'error')); }, [toast]);
  if (!s) return <div className="flex justify-center py-4"><Spinner /></div>;
  const n = (v: string) => Math.max(0, Math.round(Number(String(v).replace(',', '.')) || 0));
  async function save() {
    setBusy(true);
    try { const r = await api.saveWorkTimer(s!); setS(r.settings); haptic.success(); toast('Сохранено', 'ok'); }
    catch (e) { toast((e as Error).message, 'error'); } finally { setBusy(false); }
  }
  return (
    <div className="flex flex-col gap-3">
      <Toggle label="Включить таймер обработки" checked={s.on} onChange={(on) => setS({ ...s, on })} />
      <div className="px-1 text-[12.5px] leading-snug text-muted">Дезинсектор видит, сколько идёт обработка. Закрыть акт можно не раньше минимума; раньше — только с причиной, менеджерам и вам приходит уведомление.</div>
      {s.on && (
        <>
          <Field label="Минимум по умолчанию, мин"><Input inputMode="numeric" value={String(s.def)} onChange={(e) => setS({ ...s, def: n(e.target.value) })} /></Field>
          <div className="text-[13px] font-semibold text-muted">Своё время по виду обработки (пусто — по умолчанию)</div>
          <div className="grid grid-cols-2 gap-3">
            {procs.map((p) => (
              <Field key={p} label={p}>
                <Input inputMode="numeric" placeholder={String(s.def)} value={s.per[p] != null ? String(s.per[p]) : ''}
                  onChange={(e) => { const per = { ...s.per }; if (e.target.value.trim() === '') delete per[p]; else per[p] = n(e.target.value); setS({ ...s, per }); }} />
              </Field>
            ))}
            <Field label="🎯 Только станции"><Input inputMode="numeric" value={String(s.stations)} onChange={(e) => setS({ ...s, stations: n(e.target.value) })} /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Большой объект от, м²"><Input inputMode="numeric" value={String(s.big_m2)} onChange={(e) => setS({ ...s, big_m2: n(e.target.value) })} /></Field>
            <Field label="…добавить, мин"><Input inputMode="numeric" value={String(s.big_add)} onChange={(e) => setS({ ...s, big_add: n(e.target.value) })} /></Field>
          </div>
        </>
      )}
      <Button variant="secondary" loading={busy} onClick={save}>Сохранить</Button>
    </div>
  );
}
