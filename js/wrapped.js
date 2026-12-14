/* Footprints: "Year in review" poster, an SVG built from the stats that can be downloaded as a PNG. */
(function (global) {
  'use strict';
  const { esc, fmt } = Charts;
  const W = 1080, H = 1350;
  const MAP = { x: 40, y: 196, w: 1000, h: 560 };
  const FONT = 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif';

  const mercY = (lat) => Math.log(Math.tan(Math.PI / 4 + (Math.max(-85, Math.min(85, lat)) * Math.PI) / 360)) * 180 / Math.PI;

  function projector(pts) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const [lat, lng] of pts) { const y = mercY(lat); if (lng < a) a = lng; if (lng > c) c = lng; if (y < b) b = y; if (y > d) d = y; }
    if (!isFinite(a)) { a = -150; c = 170; b = -50; d = 75; }
    let dx = Math.max(0.08, c - a), dy = Math.max(0.08, d - b);
    a -= dx * 0.12; c += dx * 0.12; b -= dy * 0.14; d += dy * 0.14;
    dx = c - a; dy = d - b;
    const s = Math.min(MAP.w / dx, MAP.h / dy);
    const ox = MAP.x + (MAP.w - dx * s) / 2, oy = MAP.y + (MAP.h - dy * s) / 2;
    const view = { lng0: a - (ox - MAP.x) / s, lng1: c + (ox - MAP.x) / s, y0: b - (oy - MAP.y) / s, y1: d + (oy - MAP.y) / s };
    const P = ([lat, lng]) => [ox + (lng - a) * s, oy + (d - mercY(lat)) * s];
    P.view = view; P.scale = s;
    return P;
  }

  function pathD(pts, P, minStep = 1.2) {
    let d = '', px = null, py = null;
    pts.forEach((p, i) => {
      const [x, y] = P(p);
      if (i && i < pts.length - 1 && Math.abs(x - px) + Math.abs(y - py) < minStep) return;
      d += `${d ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
      px = x; py = y;
    });
    return d;
  }

  function worldPaths(P) {
    const v = P.view;
    let d = '';
    for (const f of Geo.features()) {
      const [a, b, c, e] = f.bbox;
      if (c < v.lng0 || a > v.lng1 || mercY(e) < v.y0 || mercY(b) > v.y1) continue;
      for (const ring of f.rings) {
        const seg = pathD(ring.map(([x, y]) => [y, x]), P, 1.5);
        if (seg.length > 12) d += `${seg}Z`;
      }
    }
    return d;
  }

  /** data: { label, s (stats), trips, months, groups } */
  function poster(data) {
    const { label, s, trips, months, groups } = data;
    const G = Object.fromEntries(groups.map((g) => [g.id, g]));
    const linePts = (t) => (t.group === 'flight' ? Geo.greatCircle(t.start, t.end, 48) : t.path || [t.start, t.end]);
    const all = [];
    for (const t of trips) { all.push(t.start, t.end); if (t.group === 'flight') all.push(...Geo.greatCircle(t.start, t.end, 12)); }
    for (const p of s.places.slice(0, 200)) all.push([p.lat, p.lng]);
    const P = projector(all);

    const order = trips.slice().sort((a, b) => (a.group === 'flight') - (b.group === 'flight'));
    const lines = order.map((t) => {
      const g = G[t.group];
      return `<path d="${pathD(linePts(t), P)}" fill="none" stroke="${g.color}" stroke-width="${t.group === 'flight' ? 2.4 : 1.6}" stroke-opacity="${t.group === 'flight' ? 0.95 : 0.55}" stroke-linecap="round" stroke-linejoin="round"${t.group === 'flight' ? ' stroke-dasharray="8 7"' : ''}/>`;
    }).join('');
    const maxMs = s.places.length ? s.places[0].ms : 1;
    const dots = s.places.slice(0, 120).map((p) => {
      const [x, y] = P([p.lat, p.lng]);
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${(2.5 + 9 * Math.sqrt(p.ms / maxMs)).toFixed(1)}" fill="#efefef" fill-opacity="0.75" stroke="#141414" stroke-width="1.5"/>`;
    }).join('');

    const kgTxt = s.kg >= 1000 ? `${fmt(s.kg / 1000, 2)} t` : `${fmt(s.kg)} kg`;
    const tiles = [
      ['Countries', fmt(s.countries.length)], ['Flights', fmt(s.flights.length)],
      ['Places', fmt(s.places.length)], ['CO₂e', kgTxt],
    ];
    const tw = (W - 80 - 3 * 20) / 4;
    const tileSvg = tiles.map(([l, v], i) => {
      const x = 40 + i * (tw + 20);
      return `<rect x="${x}" y="960" width="${tw}" height="128" rx="22" fill="#191919" stroke="#ffffff" stroke-opacity="0.08"/>
        <text x="${x + 24}" y="1002" fill="#9c9c9c" font-size="22" font-weight="600">${l}</text>
        <text x="${x + 24}" y="1062" fill="#efefef" font-size="${v.length > 7 ? 40 : 50}" font-weight="750">${esc(v)}</text>`;
    }).join('');

    // mode split by distance
    const modes = groups.filter((g) => s.byGroup[g.id].km > 0).sort((a, b) => s.byGroup[b.id].km - s.byGroup[a.id].km);
    let bx = 40;
    const bw = W - 80, gaps = Math.max(0, modes.length - 1) * 3;
    const bar = modes.map((g) => {
      const w = ((bw - gaps) * s.byGroup[g.id].km) / Math.max(1, s.km);
      const r = `<rect x="${bx.toFixed(1)}" y="1128" width="${Math.max(2, w).toFixed(1)}" height="18" fill="${g.color}"/>`;
      bx += w + 3;
      return r;
    }).join('');
    const legend = modes.slice(0, 5).map((g, i) => {
      const x = 40 + i * 205;
      return `<rect x="${x}" y="1168" width="14" height="14" rx="4" fill="${g.color}"/><text x="${x + 22}" y="1181" fill="#efefef" font-size="20">${esc(g.label)} <tspan fill="#9c9c9c">${fmt((s.byGroup[g.id].km / Math.max(1, s.km)) * 100)}%</tspan></text>`;
    }).join('');

    const best = months.reduce((a, m) => (!a || m.km > a.km ? m : a), null);
    const where = (p) => Geo.countryAt(p[0], p[1]) || '';
    const lf = s.longestFlight;
    const facts = [
      lf ? ['Longest flight', `${fmt(lf.km)} km`, [where(lf.start), where(lf.end)].filter(Boolean).join(' → ')] : s.longestDrive ? ['Longest drive', `${fmt(s.longestDrive.km)} km`, ''] : null,
      best && best.km > 0 ? ['Busiest month', best.label, `${fmt(best.km)} km travelled`] : null,
    ].filter(Boolean);
    const factSvg = facts.map(([l, v, sub], i) => {
      const x = 40 + i * 520;
      return `<text x="${x}" y="1236" fill="#9c9c9c" font-size="20" font-weight="600">${esc(l)}</text>
        <text x="${x}" y="1272" fill="#efefef" font-size="30" font-weight="700">${esc(v)}<tspan fill="#9c9c9c" font-size="22" font-weight="500">  ${esc(sub)}</tspan></text>`;
    }).join('');

    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="${FONT}">
      <defs>
        <radialGradient id="glow" cx="50%" cy="0%" r="75%"><stop offset="0" stop-color="#257de0" stop-opacity="0.28"/><stop offset="1" stop-color="#257de0" stop-opacity="0"/></radialGradient>
        <clipPath id="mapclip"><rect x="${MAP.x}" y="${MAP.y}" width="${MAP.w}" height="${MAP.h}" rx="28"/></clipPath>
      </defs>
      <rect width="${W}" height="${H}" fill="#0b0b0b"/>
      <rect width="${W}" height="${H}" fill="url(#glow)"/>
      <circle cx="52" cy="80" r="9" fill="#338ced"/>
      <text x="72" y="88" fill="#efefef" font-size="24" font-weight="700" letter-spacing="1">FOOTPRINTS</text>
      <text x="${W - 40}" y="88" fill="#9c9c9c" font-size="24" font-weight="600" text-anchor="end">Year in review</text>
      <text x="40" y="160" fill="#efefef" font-size="58" font-weight="750" letter-spacing="-1.5">${esc(label)}, in motion</text>
      <g clip-path="url(#mapclip)">
        <rect x="${MAP.x}" y="${MAP.y}" width="${MAP.w}" height="${MAP.h}" fill="#121212"/>
        <path d="${worldPaths(P)}" fill="#1d1d1d" stroke="#2f2f2f" stroke-width="1" fill-rule="evenodd"/>
        ${lines}${dots}
      </g>
      <rect x="${MAP.x}" y="${MAP.y}" width="${MAP.w}" height="${MAP.h}" rx="28" fill="none" stroke="#ffffff" stroke-opacity="0.08"/>
      <text x="40" y="868" fill="#efefef" font-size="104" font-weight="800" letter-spacing="-3">${fmt(s.km)} km</text>
      <text x="40" y="916" fill="#9c9c9c" font-size="28">${fmt(s.km / 40075, 2)}× around the Earth · ${fmt(trips.length)} trips · ${fmt(s.activeDays)} days recorded</text>
      ${tileSvg}${bar}${legend}${factSvg}
      <text x="40" y="1322" fill="#6f6f6f" font-size="18">Distances from Google Timeline · CO₂e is an estimate · made with Footprints</text>
    </svg>`;
  }

  // ---------- modal ----------
  let modal, current;
  function open(opts) {
    if (!modal) {
      modal = document.createElement('div');
      modal.className = 'modal';
      modal.innerHTML = `
        <div class="modal-card" role="dialog" aria-modal="true" aria-label="Year in review">
          <div class="modal-head">
            <h2>Year in review</h2>
            <div class="modal-actions">
              <select id="wrYear" aria-label="Year"></select>
              <button class="btn btn-primary btn-sm" id="wrDownload" type="button">Download PNG</button>
              <button class="btn btn-ghost btn-sm" id="wrShare" type="button" hidden>Share</button>
              <button class="btn btn-ghost btn-sm" id="wrClose" type="button" aria-label="Close">✕</button>
            </div>
          </div>
          <div class="poster" id="wrPoster"></div>
        </div>`;
      document.body.appendChild(modal);
      modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
      modal.querySelector('#wrClose').onclick = close;
      modal.querySelector('#wrDownload').onclick = () => toPng().then((b) => download(b));
      const share = modal.querySelector('#wrShare');
      share.hidden = !(navigator.canShare && navigator.canShare({ files: [new File([''], 'x.png', { type: 'image/png' })] }));
      share.onclick = async () => {
        const b = await toPng();
        try { await navigator.share({ files: [new File([b], fileName(), { type: 'image/png' })], title: 'My year in motion' }); } catch (e) { /* cancelled */ }
      };
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });
    }
    const sel = modal.querySelector('#wrYear');
    sel.innerHTML = opts.years.map((y) => `<option value="${y}">${y === 'all' ? 'All time' : y}</option>`).join('');
    sel.value = String(opts.initial);
    sel.onchange = () => renderYear(opts, sel.value);
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    renderYear(opts, sel.value);
  }
  function renderYear(opts, y) {
    current = { y, data: opts.build(y) };
    modal.querySelector('#wrPoster').innerHTML = poster(current.data);
  }
  function close() { modal.hidden = true; document.body.style.overflow = ''; }
  const fileName = () => `footprints-${current.y === 'all' ? 'all-time' : current.y}.png`;

  function toPng() {
    const svg = modal.querySelector('#wrPoster svg');
    const xml = new XMLSerializer().serializeToString(svg);
    const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = W * 2; c.height = H * 2;
        const g = c.getContext('2d');
        g.scale(2, 2);
        g.drawImage(img, 0, 0, W, H);
        URL.revokeObjectURL(url);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG export failed'))), 'image/png');
      };
      img.onerror = reject;
      img.src = url;
    });
  }
  function download(blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = fileName();
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }

  global.Wrapped = { open, poster };
})(window);
