// Картинка-дашборд итогов звонков менеджера (рисуется в браузере, без библиотек).
// Используют расписания Claude: const { renderDash } = await import('/claude-dash.js'); const png = renderDash(data);
// data = { title, subtitle, total, success, successSum, refused, noanswer, other, open, gone (компания закрылась — не минус),
//          rows: [{ client, result, kind: 'ok'|'no'|'na'|'open'|'other'|'gone', sum }] }

// Талисман — мультяшный таракан: весёлый, если день удачный, грустный — если нет.
function drawRoach(x, cx, cy, sc, happy) {
  x.save(); x.translate(cx, cy); x.scale(sc, sc);
  const BODY = '#7a4a24', DARK = '#4e2d14', LIGHT = '#a86a3a';
  x.lineCap = 'round'; x.lineJoin = 'round';
  // лапки
  x.strokeStyle = DARK; x.lineWidth = 7;
  [[-30, -10], [-34, 25], [-28, 58]].forEach(([lx, ly], i) => {
    const k = happy ? -1 : 1;
    x.beginPath(); x.moveTo(lx + 10, ly); x.lineTo(lx - 30, ly - 12 + i * 6); x.lineTo(lx - 46, ly + 12 * k + i * 8); x.stroke();
    x.beginPath(); x.moveTo(-lx - 10, ly); x.lineTo(-lx + 30, ly - 12 + i * 6); x.lineTo(-lx + 46, ly + 12 * k + i * 8); x.stroke();
  });
  // тело
  x.fillStyle = BODY; x.beginPath(); x.ellipse(0, 30, 44, 62, 0, 0, Math.PI * 2); x.fill();
  x.strokeStyle = DARK; x.lineWidth = 4; x.beginPath(); x.moveTo(0, -20); x.lineTo(0, 88); x.stroke();
  x.fillStyle = LIGHT; x.beginPath(); x.ellipse(-18, 18, 10, 26, -0.25, 0, Math.PI * 2); x.fill();
  // голова
  x.fillStyle = BODY; x.beginPath(); x.ellipse(0, -42, 40, 34, 0, 0, Math.PI * 2); x.fill();
  // усы
  x.strokeStyle = DARK; x.lineWidth = 4;
  const up = happy ? 1 : -1;
  x.beginPath(); x.moveTo(-14, -70); x.quadraticCurveTo(-40, -120 + (happy ? 0 : 40), -70, -110 + (happy ? 0 : 70) ); x.stroke();
  x.beginPath(); x.moveTo(14, -70); x.quadraticCurveTo(40, -120 + (happy ? 0 : 40), 70, -110 + (happy ? 0 : 70)); x.stroke();
  // глаза
  [[-15, -48], [15, -48]].forEach(([ex, ey]) => {
    x.fillStyle = '#fff'; x.beginPath(); x.ellipse(ex, ey, 12, 14, 0, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#141012'; x.beginPath(); x.arc(ex + (happy ? 2 : 0), ey + (happy ? -1 : 4), 6, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#fff'; x.beginPath(); x.arc(ex + 4, ey - 3, 2, 0, Math.PI * 2); x.fill();
  });
  // брови у грустного
  if (!happy) {
    x.strokeStyle = DARK; x.lineWidth = 4;
    x.beginPath(); x.moveTo(-27, -66); x.lineTo(-7, -60); x.stroke();
    x.beginPath(); x.moveTo(27, -66); x.lineTo(7, -60); x.stroke();
  }
  // рот
  x.strokeStyle = '#141012'; x.lineWidth = 4;
  x.beginPath();
  if (happy) { x.arc(0, -30, 13, 0.15 * Math.PI, 0.85 * Math.PI); }
  else { x.arc(0, -14, 11, 1.15 * Math.PI, 1.85 * Math.PI); }
  x.stroke();
  if (happy) { x.fillStyle = '#e86a7a'; x.beginPath(); x.ellipse(-26, -34, 6, 4, 0, 0, Math.PI * 2); x.ellipse(26, -34, 6, 4, 0, 0, Math.PI * 2); x.fill(); }
  else { x.fillStyle = '#5aa9e6'; x.beginPath(); x.moveTo(-18, -34); x.quadraticCurveTo(-24, -22, -18, -18); x.quadraticCurveTo(-12, -22, -18, -34); x.fill(); }
  x.restore();
}

export function renderDash(d) {
  const W = 1080, rowH = 64, rows = (d.rows || []).slice(0, 14);
  const H = 530 + rows.length * rowH + 90;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const x = c.getContext('2d');
  const G = '#8e1b2e', INK = '#141012', MUT = '#6b5d61', LINE = '#ecdde0', PALE = '#fbe3e7';
  const COL = { ok: '#1d7a46', no: '#c0392b', na: '#b9770e', open: '#6b5d61', other: '#2f6db5', gone: '#8a8a8a' };
  const F = (w, s) => `${w} ${s}px "Segoe UI", system-ui, sans-serif`;
  const lei = (v) => `${Math.round(Number(v) || 0).toLocaleString('ru-RU').replace(/ /g, ' ')} лей`;
  const fit = (t, max, font) => { x.font = font; let s = String(t || ''); while (s.length > 1 && x.measureText(s).width > max) s = s.slice(0, -2); return s === String(t || '') ? s : s + '…'; };

  x.fillStyle = '#ffffff'; x.fillRect(0, 0, W, H);
  // шапка
  x.fillStyle = G; x.fillRect(0, 0, W, 222);
  x.fillStyle = '#fff'; x.font = F('600', 30); x.fillText(fit(d.subtitle, W - 300, F('600', 30)), 48, 62);
  x.font = F('800', 44); x.fillText(fit(d.title, W - 290, F('800', 44)), 48, 130);
  const total = Math.max(1, d.total || 0), closed = (d.total || 0) - (d.open || 0);
  x.fillStyle = 'rgba(255,255,255,.25)'; x.fillRect(48, 166, W - 300, 16);
  x.fillStyle = '#fff'; x.fillRect(48, 166, (W - 300) * closed / total, 16);
  // настроение: успешно хотя бы половина закрытых и «не дозвонились» не больше одной задачи
  // «компания закрылась» (gone) — не минус: не входит в расчёт настроения
  const counted = closed - (d.gone || 0);
  const happy = d.mood ? d.mood === 'happy' : ((d.success || 0) >= Math.max(1, counted / 2) && (d.noanswer || 0) <= 1);
  x.fillStyle = 'rgba(255,255,255,.14)'; x.beginPath(); x.arc(W - 130, 108, 88, 0, Math.PI * 2); x.fill();
  drawRoach(x, W - 130, 116, 0.62, happy);
  x.fillStyle = '#fff'; x.font = F('700', 22); const mood = happy ? 'Отличный день!' : 'Можно лучше…'; x.fillText(mood, W - 130 - x.measureText(mood).width / 2, 204);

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
  x.fillText('Успешно — записан на дату или продлён договор.', 48, 470); x.fillText(`«Не дозвонились» — не результат: задача переносится.${d.gone ? `  Компания закрылась: ${d.gone} — не в минус.` : ''}`, 48, 498);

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
