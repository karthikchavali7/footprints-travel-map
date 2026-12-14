/* Footprints: small hand-built SVG charts with hover tooltips. */
(function (global) {
  'use strict';

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (n, d = 0) => Number(n).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });

  // ---------- shared tooltip ----------
  const tip = () => document.getElementById('tooltip');
  function showTip(html, evt) {
    const t = tip();
    t.innerHTML = html;
    t.hidden = false;
    moveTip(evt);
  }
  function moveTip(evt) {
    const t = tip();
    const pad = 14;
    const w = t.offsetWidth, h = t.offsetHeight;
    let x = evt.clientX + pad, y = evt.clientY + pad;
    if (x + w > window.innerWidth - 8) x = evt.clientX - w - pad;
    if (y + h > window.innerHeight - 8) y = evt.clientY - h - pad;
    t.style.left = `${x}px`;
    t.style.top = `${y}px`;
  }
  const hideTip = () => { tip().hidden = true; };

  /** Wire hover on every element carrying data-tip (an index into tips[]). */
  function bindTips(root, tips, onEnter, onLeave) {
    root.querySelectorAll('[data-tip]').forEach((el) => {
      const i = +el.dataset.tip;
      el.addEventListener('mouseenter', (e) => { showTip(tips[i], e); onEnter && onEnter(i, el); });
      el.addEventListener('mousemove', moveTip);
      el.addEventListener('mouseleave', () => { hideTip(); onLeave && onLeave(i, el); });
    });
  }

  function niceMax(v) {
    if (v <= 0) return 1;
    const p = 10 ** Math.floor(Math.log10(v));
    const n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }

  /** Column chart: months = [{key:'2025-01', label, km, parts:[{label,color,km}]}] */
  function monthColumns(el, months) {
    const W = Math.max(320, el.clientWidth), H = 260;
    const m = { t: 12, r: 8, b: 28, l: 52 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const max = niceMax(Math.max(1, ...months.map((x) => x.km)));
    const band = iw / Math.max(1, months.length);
    const bw = Math.max(2, Math.min(28, band - Math.max(2, band * 0.28)));
    const y = (v) => m.t + ih - (v / max) * ih;
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Distance travelled per month">`;
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i, yy = y(v);
      svg += `<line x1="${m.l}" x2="${W - m.r}" y1="${yy}" y2="${yy}" class="${i === 0 ? 'axis' : 'gridline'}"/>`;
      svg += `<text x="${m.l - 8}" y="${yy + 4}" class="tick" text-anchor="end">${fmt(v)}</text>`;
    }
    const tips = [];
    const labelEvery = Math.ceil(months.length / Math.max(1, Math.floor(iw / 56)));
    months.forEach((mo, i) => {
      const cx = m.l + band * i + band / 2;
      const h = (mo.km / max) * ih;
      const x0 = cx - bw / 2, top = m.t + ih - h, r = Math.min(4, bw / 2, h);
      if (h > 0.5) {
        svg += `<path class="bar" d="M${x0},${m.t + ih} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + bw - r} Q${x0 + bw},${top} ${x0 + bw},${top + r} V${m.t + ih} Z" fill="var(--series-1)"/>`;
      }
      if (i % labelEvery === 0) svg += `<text x="${cx}" y="${H - 8}" class="tick" text-anchor="middle">${esc(mo.short)}</text>`;
      svg += `<rect data-tip="${i}" class="hit" x="${m.l + band * i}" y="${m.t}" width="${band}" height="${ih}"/>`;
      const rows = mo.parts.filter((p) => p.km > 0.05).sort((a, b) => b.km - a.km)
        .map((p) => `<div class="tt-row"><span class="sw" style="background:${p.color}"></span>${esc(p.label)}<b>${fmt(p.km)} km</b></div>`).join('');
      tips.push(`<div class="tt-title">${esc(mo.label)}</div><div class="tt-big">${fmt(mo.km)} km</div>${rows || '<div class="muted">No trips</div>'}`);
    });
    svg += '</svg>';
    el.innerHTML = svg;
    bindTips(el, tips, (i, n) => n.classList.add('on'), (i, n) => n.classList.remove('on'));
  }

  /** Weekday x hour grid. grid[dow][hour] = count. Sequential single hue; near-zero recedes to surface. */
  const RAMP = ['#0e3d7e', '#0f4a96', '#1757ac', '#1b64be', '#2370cd', '#257de0', '#338ced', '#519ced', '#6aabf1', '#84b9f3'];
  function rhythm(el, grid) {
    const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
    const order = [1, 2, 3, 4, 5, 6, 0];
    const W = Math.max(320, el.clientWidth);
    const m = { t: 8, r: 4, b: 24, l: 40 };
    const cw = (W - m.l - m.r) / 24;
    const ch = Math.min(28, Math.max(16, cw * 0.9));
    const H = m.t + ch * 7 + m.b;
    let max = 0;
    for (const row of grid) for (const v of row) max = Math.max(max, v);
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Trips by weekday and hour">`;
    const tips = [];
    order.forEach((dw, ri) => {
      svg += `<text x="${m.l - 8}" y="${m.t + ri * ch + ch / 2 + 4}" class="tick" text-anchor="end">${days[ri]}</text>`;
      for (let h = 0; h < 24; h++) {
        const v = grid[dw][h];
        const fill = v === 0 ? 'var(--cell-empty)' : RAMP[Math.min(RAMP.length - 1, Math.floor((Math.sqrt(v / max)) * (RAMP.length - 1)))];
        const idx = tips.length;
        svg += `<rect data-tip="${idx}" class="cell" x="${m.l + h * cw + 1}" y="${m.t + ri * ch + 1}" width="${cw - 2}" height="${ch - 2}" rx="3" fill="${fill}"/>`;
        tips.push(`<div class="tt-title">${days[ri]} · ${String(h).padStart(2, '0')}:00–${String(h).padStart(2, '0')}:59</div><div class="tt-big">${fmt(v)} trip${v === 1 ? '' : 's'}</div>`);
      }
    });
    for (let h = 0; h < 24; h += 3) svg += `<text x="${m.l + h * cw + cw / 2}" y="${H - 6}" class="tick" text-anchor="middle">${String(h).padStart(2, '0')}h</text>`;
    svg += '</svg>';
    svg += `<div class="ramp-legend"><span class="muted small">fewer</span>${RAMP.filter((_, i) => i % 2 === 0).map((c) => `<i style="background:${c}"></i>`).join('')}<span class="muted small">more</span></div>`;
    el.innerHTML = svg;
    bindTips(el, tips, (i, n) => n.classList.add('on'), (i, n) => n.classList.remove('on'));
  }

  global.Charts = { monthColumns, rhythm, bindTips, showTip, hideTip, moveTip, esc, fmt };
})(window);
