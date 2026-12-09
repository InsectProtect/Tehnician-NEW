// Картинка-дашборд итогов звонков менеджера (рисуется в браузере, без библиотек).
// Используют расписания Claude: const { renderDash } = await import('/claude-dash.js'); const png = renderDash(data);
// data = { title, subtitle, total, success, successSum, refused, noanswer, other, open,
//          rows: [{ client, result, kind: 'ok'|'no'|'na'|'open'|'other', sum }] }
export function renderDash(d) {
  const W = 1080, rowH = 64, rows = (d.rows || []).slice(0, 14);
  const H = 530 + rows.length * rowH + 90;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  const G = '#8e1b2e', INK = '#141012', MUT = '#6b5d61', LINE = '#ecdde0', PALE = '#fbe3e7';
  const COL = { ok: '#1d7a46', no: '#c0392b', na: '#b9770e', open: '#6b5d61', other: '#2f6db5' };
  const F = (w, s) => `${w} ${s}px "Segoe UI", system-ui, sans-serif`;
  const lei = (v) => `${Math.round(Number(v) || 0).toLocaleString('ru-RU').replace(/ /g, ' ')} лей`;
  const fit = (t, max, font) => { x.font = font; let s = String(t || ''); while (s.length > 1 && x.measureText(s).width > max) s = s.slice(0, -2); return s === String(t || '') ? s : s + '…'; };

  x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
  // шапка
  x.fillStyle = G; x.fillRect(0, 0, W, 210);
  x.fillStyle = '#fff'; x.font = F('600', 30); x.fillText(fit(d.subtitle, W - 96, F('600', 30)), 48, 62);
  x.font = F('800', 54); x.fillText(fit(d.title, W - 96, F('800', 54)), 48, 132);
  const total = Math.max(1, d.total || 0), closed = (d.total || 0) - (d.open || 0);
  x.fillStyle = 'rgba(255,255,255,.25)'; x.fillRect(48, 166, W - 96, 16);
  x.fillStyle = '#fff'; x.fillRect(48, 166, (W - 96) * closed / total, 16);

  // плитки
  const tiles = [
    ['Закрыто', `${closed} из ${d.total || 0}`, INK],
    ['Успешно', `${d.success || 0}`, COL.ok],
    ['Отказы', `${d.refused || 0}`, COL.no],
    ['Не дозвонились', `${d.noanswer || 0}`, COL.na],
  ];
  const tw = (W - 96 - 3 * 20) / 4;
  tiles.forEach(([label, val, col], i) => {
    const tx = 48 + i * (tw + 20), ty = 240;
    x.fillStyle = PALE; x.beginPath(); x.roundRect(tx, ty, tw, 150, 18); x.fill();
    x.fillStyle = MUT; x.font = F('600', 24); x.fillText(label, tx + 22, ty + 44);
    x.fillStyle = col; x.font = F('800', 56); x.fillText(val, tx + 22, ty + 116);
  });
  x.fillStyle = INK; x.font = F('600', 28);
  x.fillText(`Записано / продлено на ~${lei(d.successSum)}`, 48, 440);
  x.fillStyle = MUT; x.font = F('400', 22);
  x.fillText('Успешно — записан на дату или продлён договор.', 48, 470); x.fillText('«Не дозвонились» — не результат: задача переносится.', 48, 498);

  // строки
  let y = 530;
  rows.forEach((r) => {
    x.strokeStyle = LINE; x.lineWidth = 2; x.beginPath(); x.moveTo(48, y); x.lineTo(W - 48, y); x.stroke();
    const col = COL[r.kind] || COL.other;
    x.fillStyle = col; x.beginPath(); x.arc(66, y + rowH / 2, 9, 0, Math.PI * 2); x.fill();
    x.fillStyle = INK; x.fillText(fit(r.client, 380, F('600', 26)), 92, y + 41);
    x.fillStyle = col; x.fillText(fit(r.result, 380, F('400', 24)), 500, y + 41);
    if (r.sum) { x.fillStyle = MUT; x.font = F('600', 24); const s = lei(r.sum); x.fillText(s, W - 48 - x.measureText(s).width, y + 41); }
    y += rowH;
  });
  x.fillStyle = MUT; x.font = F('400', 20);
  x.fillText('Garnet Lux · данные amoCRM', 48, H - 36);
  return c.toDataURL('image/png');
}
if (typeof window !== 'undefined') window.ClaudeDash = { renderDash };
