/* Footprints: main app. Loads files, builds the map and all stats. */
(function () {
  'use strict';
  const { esc, fmt } = Charts;
  const $ = (id) => document.getElementById(id);

  // Transport groups: fixed categorical order (validated for the dark surface).
  const GROUPS = [
    { id: 'flight', label: 'Flights', color: '#338ced', icon: '✈' },
    { id: 'car', label: 'Car & taxi', color: '#e76624', icon: '🚗' },
    { id: 'rail', label: 'Train & metro', color: '#00a888', icon: '🚆' },
    { id: 'bus', label: 'Bus & coach', color: '#d28e05', icon: '🚌' },
    { id: 'walk', label: 'Walking', color: '#e24d8b', icon: '🚶' },
    { id: 'cycle', label: 'Cycling', color: '#0aac23', icon: '🚲' },
    { id: 'boat', label: 'Boat & ferry', color: '#9887ef', icon: '⛴' },
    { id: 'other', label: 'Other', color: '#8a8a8a', icon: '•' },
  ];
  const G = Object.fromEntries(GROUPS.map((g) => [g.id, g]));
  const EARTH_KM = 40075;
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const state = {
    data: null, isSample: false, year: 'all',
    enabled: new Set(GROUPS.map((g) => g.id)),
    placeNames: {}, // cluster key -> name from lookup / sample
    shared: null, // { name, period, created } when viewing someone's shared link
  };

  // ---------------- loading ----------------
  function setLoading(on, text) {
    $('loading').hidden = !on;
    if (text) $('loadingText').textContent = text;
  }

  async function readFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    setLoading(true, 'Reading your timeline…');
    await new Promise((r) => setTimeout(r, 30));
    const chunks = [];
    const skipped = [];
    try {
      for (const f of files) {
        if (/\.zip$/i.test(f.name)) {
          setLoading(true, `Unzipping ${f.name}…`);
          const zip = await JSZip.loadAsync(f);
          const entries = Object.values(zip.files).filter((e) => !e.dir && /\.json$/i.test(e.name) && !/(Settings|Timeline Edits|Encrypted Backups)/i.test(e.name));
          let i = 0;
          for (const e of entries) {
            i++;
            setLoading(true, `Parsing ${i}/${entries.length}: ${e.name.split('/').pop()}`);
            const parsed = tryParse(await e.async('string'), e.name);
            if (parsed) chunks.push(parsed); else skipped.push(e.name);
          }
        } else {
          setLoading(true, `Parsing ${f.name}…`);
          const parsed = tryParse(await f.text(), f.name);
          if (parsed) chunks.push(parsed); else skipped.push(f.name);
        }
      }
    } catch (err) {
      console.error(err);
      setLoading(false);
      alert(`Couldn't read that file: ${err.message}`);
      return;
    }
    if (!chunks.length) {
      setLoading(false);
      alert('No Timeline data was found in those files. Use the Timeline export (Timeline.json or location-history.json) or a Location History file from Google Takeout.');
      return;
    }
    const data = Parsers.merge(chunks);
    if (!data.trips.length && !data.visits.length) {
      setLoading(false);
      alert('The file was read, but it has no trips or visits.');
      return;
    }
    state.isSample = false;
    state.shared = null;
    state.placeNames = {};
    await start(data);
  }

  function tryParse(text, name) {
    try { return Parsers.detectAndParse(JSON.parse(text), name); } catch (e) { console.warn('Skipping', name, e); return null; }
  }

  async function loadSample() {
    setLoading(true, 'Generating sample traveller…');
    await new Promise((r) => setTimeout(r, 30));
    const chunk = Parsers.detectAndParse(Sample.generate(), 'sample');
    state.isSample = true;
    state.shared = null;
    state.placeNames = {};
    for (const v of chunk.visits) if (Sample.NAMES[v.placeId]) v.name = Sample.NAMES[v.placeId];
    await start(Parsers.merge([chunk]));
  }

  async function start(data) {
    state.data = data;
    setLoading(true, 'Mapping countries…');
    await Geo.loadCountries();
    setLoading(false);
    $('welcome').hidden = true;
    $('dashboard').hidden = false;
    $('topbarActions').hidden = false;
    $('sampleBanner').hidden = !state.isSample;
    const sb = $('sharedBanner');
    sb.hidden = !state.shared;
    if (state.shared) {
      const who = state.shared.name ? `${state.shared.name}'s travels` : 'A shared travel timeline';
      $('sharedTitle').textContent = `${who} · ${state.shared.period}`;
    }
    $('shareBtn').hidden = !!state.shared;
    $('loadOtherBtn').textContent = state.shared ? 'Map your own timeline' : 'Load another file';
    const note = $('sourceNote');
    note.hidden = !data.onlyRaw;
    note.textContent = data.onlyRaw ? 'This is raw GPS data (Records.json), so trips and transport modes are estimated from speed. The semantic Timeline files give more accurate results.' : '';

    const years = [...new Set([...data.trips.map((t) => t.local.year), ...data.visits.map((v) => v.local.year)])].sort((a, b) => b - a);
    $('yearFilter').innerHTML = `<option value="all">All time</option>` + years.map((y) => `<option value="${y}">${y}</option>`).join('');
    state.year = 'all';
    vehicleResult = null;
    if (Replay.active()) Replay.stop();
    state.enabled = new Set(GROUPS.map((g) => g.id));
    initMap();
    render(true);
  }

  // ---------------- selection ----------------
  function filtered(y = state.year) {
    const inYear = (x) => y === 'all' || x.local.year === +y;
    return {
      trips: state.data.trips.filter(inYear),
      visits: state.data.visits.filter(inYear),
    };
  }

  // ---------------- place clustering ----------------
  function clusterPlaces(visits) {
    const map = new Map();
    for (const v of visits) {
      const key = placeKey(v);
      let c = map.get(key);
      if (!c) { c = { key, lat: 0, lng: 0, n: 0, ms: 0, name: null, address: null, sem: null, first: v.startMs, last: v.startMs, nightMs: 0, workMs: 0, weekendMs: 0, eveMs: 0, role: null }; map.set(key, c); }
      c.lat += v.pos[0]; c.lng += v.pos[1]; c.n++;
      c.ms += Math.max(0, v.endMs - v.startMs);
      addPattern(c, v);
      c.name = c.name || v.name; c.address = c.address || v.address; c.sem = c.sem || v.semType;
      c.first = Math.min(c.first, v.startMs); c.last = Math.max(c.last, v.startMs);
    }
    const out = [...map.values()].map((c) => ({ ...c, lat: c.lat / c.n, lng: c.lng / c.n }));
    out.sort((a, b) => b.ms - a.ms);
    // Home = where you spend nights; Work = where you spend weekday working hours.
    const home = out.find((p) => p.sem === 'HOME') || out.filter((p) => p.nightMs > 0).sort((a, b) => b.nightMs - a.nightMs)[0];
    if (home) home.role = 'home';
    const work = out.find((p) => p.sem === 'WORK' && p !== home)
      || out.filter((p) => p !== home && p.n >= 5 && p.workMs >= 20 * 3.6e6).sort((a, b) => b.workMs - a.workMs)[0];
    if (work) work.role = 'work';
    return out;
  }

  function placeKey(v) {
    return v.placeId || `g${(v.pos[0] / 0.002).toFixed(0)}_${(v.pos[1] / 0.002).toFixed(0)}`;
  }

  /** Splits a visit's time into night / weekday-work / weekend / evening buckets (viewer's local time). */
  function addPattern(c, v) {
    const STEP = 30 * 60000;
    const end = Math.min(v.endMs, v.startMs + 14 * 86400000);
    for (let t = v.startMs; t < end; t += STEP) {
      const d = new Date(t), h = d.getHours(), dow = d.getDay(), part = Math.min(STEP, end - t);
      if (h >= 22 || h < 6) c.nightMs += part;
      else if (dow >= 1 && dow <= 5 && h >= 9 && h < 18) c.workMs += part;
      else if (dow === 0 || dow === 6) c.weekendMs += part;
      else c.eveMs += part;
    }
  }
  const ROLE = { home: 'Home', work: 'Work' };
  function placeLabel(p) {
    const found = Names.get(p.lat, p.lng);
    if (p.role) {
      const where = p.name || (found && (found.name || found.area || found.city));
      return where && where !== ROLE[p.role] ? `${ROLE[p.role]} · ${where}` : ROLE[p.role];
    }
    if (p.name) return p.name;
    if (found && found.label) return found.label;
    return describePlace(p);
  }

  /** No name available: describe the place from when you go there and how far it is from home. */
  function describePlace(p) {
    const home = state.home;
    const country = Geo.countryAt(p.lat, p.lng);
    const homeCountry = home ? Geo.countryAt(home.lat, home.lng) : null;
    let where = '';
    if (country && homeCountry && country !== homeCountry) where = `, ${country}`;
    else if (home) {
      const d = Parsers.haversineKm([home.lat, home.lng], [p.lat, p.lng]);
      where = ` · ${d < 10 ? fmt(d, 1) : fmt(d)} km from home`;
    }
    const tot = p.nightMs + p.workMs + p.weekendMs + p.eveMs || 1;
    let kind;
    if (p.nightMs / tot > 0.4) kind = 'Overnight stay';
    else if (p.workMs / tot > 0.6 && p.n >= 3) kind = 'Weekday daytime spot';
    else if (p.weekendMs / tot > 0.6) kind = 'Weekend spot';
    else if (p.eveMs / tot > 0.5) kind = 'Evening spot';
    else kind = p.n >= 5 ? 'Regular spot' : 'Visited place';
    return kind + where;
  }

  // ---------------- stats ----------------
  function computeStats(trips, visits) {
    const byGroup = Object.fromEntries(GROUPS.map((g) => [g.id, { km: 0, n: 0, ms: 0, kg: 0 }]));
    let km = 0, kg = 0, moveMs = 0;
    const byDay = new Map();
    const grid = Array.from({ length: 7 }, () => new Array(24).fill(0));
    for (const t of trips) {
      const k = Emissions.tripKg(t);
      t.kg = k;
      const b = byGroup[t.group];
      b.km += t.km; b.n++; b.kg += k; b.ms += Math.max(0, t.endMs - t.startMs);
      km += t.km; kg += k; moveMs += Math.max(0, t.endMs - t.startMs);
      byDay.set(t.local.date, (byDay.get(t.local.date) || 0) + t.km);
      grid[t.local.dow][t.local.hour]++;
    }
    const places = clusterPlaces(visits);

    // countries: from visits + trip endpoints
    const countries = new Map();
    const addC = (lat, lng, ms) => {
      const c = Geo.countryAt(lat, lng);
      if (!c) return;
      const e = countries.get(c);
      if (!e) countries.set(c, { name: c, first: ms, n: 1 }); else { e.n++; e.first = Math.min(e.first, ms); }
    };
    for (const p of places) addC(p.lat, p.lng, p.first);
    for (const t of trips) { addC(t.start[0], t.start[1], t.startMs); addC(t.end[0], t.end[1], t.endMs); }

    // home = semantic HOME, else where most nights are spent, else most time spent
    const home = places.find((p) => p.role === 'home') || places[0] || null;

    const flights = trips.filter((t) => t.group === 'flight');
    const longest = (arr) => arr.reduce((a, b) => (!a || b.km > a.km ? b : a), null);
    let farthest = null;
    if (home) {
      for (const p of places) {
        const d = Parsers.haversineKm([home.lat, home.lng], [p.lat, p.lng]);
        if (!farthest || d > farthest.d) farthest = { d, p };
      }
    }
    let busiest = null;
    for (const [d, k] of byDay) if (!busiest || k > busiest.km) busiest = { date: d, km: k };

    const dates = [...trips.map((t) => t.startMs), ...visits.map((v) => v.startMs)];
    const span = dates.length ? { from: Math.min(...dates), to: Math.max(...dates) } : null;
    const activeDays = new Set([...trips.map((t) => t.local.date), ...visits.map((v) => v.local.date)]).size;

    return {
      km, kg, moveMs, byGroup, grid, places, countries: [...countries.values()].sort((a, b) => a.first - b.first),
      home, flights, longestFlight: longest(flights), longestDrive: longest(trips.filter((t) => t.group === 'car')),
      longestTrain: longest(trips.filter((t) => t.group === 'rail')), farthest, busiest, span, activeDays,
    };
  }

  // ---------------- map ----------------
  let map, routeLayer, placeLayer, heatLayer, canvas;
  function initMap() {
    if (map) return;
    canvas = L.canvas({ padding: 0.5, tolerance: 6 });
    map = L.map('map', { worldCopyJump: true, zoomControl: true, preferCanvas: true, minZoom: 2 });
    // Esri dark-gray canvas: free with attribution, needs no API key (works from file://).
    const esri = 'https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/';
    L.tileLayer(`${esri}World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}`, {
      maxZoom: 16, attribution: 'Tiles &copy; Esri, HERE, Garmin, &copy; OpenStreetMap contributors',
    }).addTo(map);
    map.createPane('labels');
    map.getPane('labels').style.zIndex = 450;
    map.getPane('labels').style.pointerEvents = 'none';
    L.tileLayer(`${esri}World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16, pane: 'labels', opacity: 0.8 }).addTo(map);
    routeLayer = L.layerGroup().addTo(map);
    placeLayer = L.layerGroup().addTo(map);
    $('layerRoutes').onchange = (e) => (e.target.checked ? routeLayer.addTo(map) : map.removeLayer(routeLayer));
    $('layerPlaces').onchange = (e) => (e.target.checked ? placeLayer.addTo(map) : map.removeLayer(placeLayer));
    $('layerHeat').onchange = (e) => { if (!heatLayer) return; e.target.checked ? heatLayer.addTo(map) : map.removeLayer(heatLayer); };
  }

  const dateFmt = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  const durFmt = (ms) => {
    const m = Math.round(ms / 60000);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h ${String(m % 60).padStart(2, '0')}m`;
    return `${fmt(h / 24, 1)} days`;
  };
  const kgFmt = (kg) => (kg >= 1000 ? `${fmt(kg / 1000, 2)} t` : `${fmt(kg, kg < 10 ? 1 : 0)} kg`);

  function drawMap(trips, stats, fit) {
    routeLayer.clearLayers();
    placeLayer.clearLayers();
    const bounds = [];
    // draw ground first, flights on top
    const ordered = trips.filter((t) => state.enabled.has(t.group)).sort((a, b) => (a.group === 'flight') - (b.group === 'flight'));
    for (const t of ordered) {
      const g = G[t.group];
      const flight = t.group === 'flight';
      const pts = flight ? Geo.greatCircle(t.start, t.end) : t.path || [t.start, t.end];
      const line = L.polyline(pts, {
        renderer: canvas, color: g.color, weight: flight ? 1.6 : 2, opacity: flight ? 0.85 : 0.6,
        dashArray: flight ? '6 6' : null, lineCap: 'round', lineJoin: 'round',
      });
      line.bindTooltip(
        `<div class="tt-title">${g.icon} ${esc(g.label)}${t.inferred ? ' <span class="muted">(estimated)</span>' : ''}</div>` +
        `<div class="tt-big">${fmt(t.km, t.km < 10 ? 1 : 0)} km</div>` +
        `<div>${dateFmt(t.startMs)} · ${durFmt(t.endMs - t.startMs)}</div>` +
        `<div class="muted">≈ ${kgFmt(t.kg || 0)} CO₂e</div>`,
        { sticky: true, className: 'map-tip', direction: 'top', offset: [0, -6] },
      );
      line.on('mouseover', () => line.setStyle({ weight: flight ? 3 : 4, opacity: 1 }));
      line.on('mouseout', () => line.setStyle({ weight: flight ? 1.6 : 2, opacity: flight ? 0.85 : 0.6 }));
      line.addTo(routeLayer);
      bounds.push(t.start, t.end);
    }
    // places sized by time spent (area ∝ hours)
    const top = stats.places.slice(0, 1500);
    const maxMs = top.length ? top[0].ms : 1;
    for (const p of top) {
      const r = 3 + 15 * Math.sqrt(p.ms / maxMs);
      const isHome = stats.home && p.key === stats.home.key;
      const c = L.circleMarker([p.lat, p.lng], {
        renderer: canvas, radius: r, color: '#191919', weight: 1.5,
        fillColor: isHome ? '#ffffff' : '#efefef', fillOpacity: isHome ? 0.95 : 0.55,
      });
      c.bindTooltip(
        `<div class="tt-title">${isHome ? '⌂ ' : ''}${esc(placeLabel(p))}</div>` +
        `<div class="tt-big">${durFmt(p.ms)}</div><div>${fmt(p.n)} visit${p.n === 1 ? '' : 's'} · last ${dateFmt(p.last)}</div>` +
        (p.address ? `<div class="muted">${esc(p.address)}</div>` : ''),
        { sticky: true, className: 'map-tip', direction: 'top', offset: [0, -6] },
      );
      c.addTo(placeLayer);
      bounds.push([p.lat, p.lng]);
    }
    // heat
    const heatPts = [];
    for (const t of ordered) if (t.path && t.group !== 'flight') for (const p of t.path) heatPts.push([p[0], p[1], 0.4]);
    for (const p of top) heatPts.push([p.lat, p.lng, Math.min(1, 0.3 + p.n / 20)]);
    if (state.year === 'all') for (const p of state.data.points) heatPts.push([p[0], p[1], 0.3]);
    if (heatLayer) map.removeLayer(heatLayer);
    heatLayer = L.heatLayer(Parsers.downsample(heatPts, 120000), {
      radius: 14, blur: 18, maxZoom: 12, minOpacity: 0.25,
      gradient: { 0.2: '#0f4a96', 0.45: '#257de0', 0.7: '#519ced', 0.9: '#9dc8f7', 1: '#ffffff' },
    });
    if ($('layerHeat').checked) heatLayer.addTo(map);

    if (fit) {
      if (bounds.length) map.fitBounds(L.latLngBounds(bounds), { padding: [30, 30], maxZoom: 13 });
      else map.setView([20, 0], 2);
    }
    const nFlights = ordered.filter((t) => t.group === 'flight').length;
    $('mapSubtitle').textContent = `${fmt(ordered.length)} trips · ${fmt(nFlights)} flights · ${fmt(stats.places.length)} places. Hover a line or a dot for details. Flights are dashed.`;
  }

  // ---------------- panels ----------------
  function renderKpis(s) {
    const tiles = [
      { label: 'Distance travelled', value: `${fmt(s.km)} km`, sub: `${fmt(s.km / EARTH_KM, 2)}× around the Earth` },
      { label: 'Carbon footprint', value: `${kgFmt(s.kg)} CO₂e`, sub: s.km ? `${fmt((s.kg / s.km) * 1000, 0)} g per km on average` : '—' },
      { label: 'Countries', value: fmt(s.countries.length), sub: s.countries.length ? s.countries.slice(0, 3).map((c) => c.name).join(', ') + (s.countries.length > 3 ? '…' : '') : 'No borders data' },
      { label: 'Flights', value: fmt(s.flights.length), sub: `${fmt(s.byGroup.flight.km)} km in the air` },
      { label: 'Places visited', value: fmt(s.places.length), sub: `${fmt(s.activeDays)} days recorded` },
      { label: 'Time on the move', value: durFmt(s.moveMs), sub: s.span ? `${dateFmt(s.span.from)} – ${dateFmt(s.span.to)}` : '' },
    ];
    $('kpis').innerHTML = tiles.map((t) => `<div class="kpi"><div class="kpi-label">${t.label}</div><div class="kpi-value">${t.value}</div><div class="kpi-sub">${esc(t.sub)}</div></div>`).join('');
  }

  function renderChips(s) {
    $('modeChips').innerHTML = GROUPS.filter((g) => s.byGroup[g.id].n > 0).map((g) => `
      <button type="button" class="chip ${state.enabled.has(g.id) ? 'on' : ''}" data-g="${g.id}" aria-pressed="${state.enabled.has(g.id)}">
        <span class="sw ${g.id === 'flight' ? 'dashed' : ''}" style="--c:${g.color}"></span>${g.label}<span class="chip-n">${fmt(s.byGroup[g.id].n)}</span>
      </button>`).join('');
    $('modeChips').querySelectorAll('.chip').forEach((b) => (b.onclick = () => {
      const id = b.dataset.g;
      state.enabled.has(id) ? state.enabled.delete(id) : state.enabled.add(id);
      render(false, true);
    }));
  }

  function renderModeTable(s) {
    const rows = GROUPS.filter((g) => s.byGroup[g.id].n > 0).sort((a, b) => s.byGroup[b.id].km - s.byGroup[a.id].km);
    const max = Math.max(1, ...rows.map((g) => s.byGroup[g.id].km));
    $('modeTable').innerHTML = `<table class="mode-table">
      <thead><tr><th>Mode</th><th class="bar-col">Distance</th><th class="num">km</th><th class="num">Trips</th><th class="num">Time</th><th class="num">CO₂e</th></tr></thead>
      <tbody>${rows.map((g) => {
        const b = s.byGroup[g.id];
        return `<tr>
          <td><span class="sw" style="--c:${g.color}"></span>${g.label}</td>
          <td class="bar-col"><div class="hbar"><i style="width:${Math.max(0.6, (b.km / max) * 100)}%;background:${g.color}"></i></div></td>
          <td class="num">${fmt(b.km)}</td><td class="num">${fmt(b.n)}</td><td class="num">${durFmt(b.ms)}</td><td class="num">${kgFmt(b.kg)}</td></tr>`;
      }).join('')}</tbody>
      <tfoot><tr><td>Total</td><td></td><td class="num">${fmt(s.km)}</td><td class="num">${fmt(rows.reduce((a, g) => a + s.byGroup[g.id].n, 0))}</td><td class="num">${durFmt(s.moveMs)}</td><td class="num">${kgFmt(s.kg)}</td></tr></tfoot>
    </table>`;
  }

  function renderCo2(s) {
    const rows = GROUPS.filter((g) => s.byGroup[g.id].kg > 0.01).sort((a, b) => s.byGroup[b.id].kg - s.byGroup[a.id].kg);
    const total = s.kg || 1;
    const carKm = s.byGroup.car.km;
    const carKg = s.byGroup.car.kg;
    const saveRail = Math.max(0, carKg - carKm * Emissions.FACTORS.train);
    const zeroKm = s.byGroup.walk.km + s.byGroup.cycle.km;
    const avoided = zeroKm * (Emissions.settings.carPerKm / Emissions.settings.occupancy);
    const treeYears = s.kg / 21;
    const seg = rows.map((g, i) => `<i data-tip="${i}" style="flex:${s.byGroup[g.id].kg};background:${g.color}"></i>`).join('');
    const tips = rows.map((g) => `<div class="tt-title">${g.icon} ${g.label}</div><div class="tt-big">${kgFmt(s.byGroup[g.id].kg)}</div><div>${fmt((s.byGroup[g.id].kg / total) * 100, 1)}% of your footprint</div>`);
    const el = $('co2Card');
    el.innerHTML = `
      <div class="co2-hero">${kgFmt(s.kg)}<span> CO₂e</span></div>
      <div class="stackbar" role="img" aria-label="CO2 share by mode">${seg || '<i style="flex:1;background:var(--grid)"></i>'}</div>
      <ul class="co2-legend">${rows.slice(0, 5).map((g) => `<li><span class="sw" style="--c:${g.color}"></span>${g.label}<b>${fmt((s.byGroup[g.id].kg / total) * 100, 0)}%</b></li>`).join('')}</ul>
      <div class="facts">
        <div class="fact"><span class="fact-icon">🌳</span><div><b>${fmt(treeYears, treeYears < 10 ? 1 : 0)} tree-years</b><span class="muted small">to absorb this (≈21 kg CO₂ per tree per year)</span></div></div>
        <div class="fact"><span class="fact-icon">🚲</span><div><b>${kgFmt(avoided)} avoided</b><span class="muted small">by walking and cycling ${fmt(zeroKm)} km instead of driving</span></div></div>
        ${carKm > 0 ? `<div class="fact"><span class="fact-icon">🚆</span><div><b>${kgFmt(saveRail)} less</b><span class="muted small">if your car km had been made by train</span></div></div>` : ''}
      </div>`;
    Charts.bindTips(el, tips);
  }

  function monthsSeries(trips) {
    if (!trips.length) return [];
    const map = new Map();
    for (const t of trips) {
      const k = `${t.local.year}-${String(t.local.month).padStart(2, '0')}`;
      let m = map.get(k);
      if (!m) { m = { km: 0, g: {} }; map.set(k, m); }
      m.km += t.km;
      m.g[t.group] = (m.g[t.group] || 0) + t.km;
    }
    const keys = [...map.keys()].sort();
    let [y, mo] = keys[0].split('-').map(Number);
    const [y2, mo2] = keys[keys.length - 1].split('-').map(Number);
    const out = [];
    const multiYear = y !== y2;
    while (y < y2 || (y === y2 && mo <= mo2)) {
      const k = `${y}-${String(mo).padStart(2, '0')}`;
      const m = map.get(k) || { km: 0, g: {} };
      out.push({
        key: k, km: m.km, label: `${MONTHS[mo - 1]} ${y}`,
        short: multiYear ? (mo === 1 || out.length === 0 ? `${MONTHS[mo - 1]} ’${String(y).slice(2)}` : MONTHS[mo - 1]) : MONTHS[mo - 1],
        parts: GROUPS.map((g) => ({ label: g.label, color: g.color, km: m.g[g.id] || 0 })),
      });
      mo++; if (mo > 12) { mo = 1; y++; }
    }
    return out;
  }

  function renderHighlights(s) {
    const items = [];
    const where = (p) => {
      const c = Names.getCity(p[0], p[1]);
      return c || Geo.countryAt(p[0], p[1]) || 'somewhere at sea';
    };
    if (s.longestFlight) {
      const f = s.longestFlight;
      items.push(['✈', 'Longest flight', `${fmt(f.km)} km`, `${where(f.start)} → ${where(f.end)} · ${dateFmt(f.startMs)}`]);
    }
    if (s.longestDrive) items.push(['🚗', 'Longest drive', `${fmt(s.longestDrive.km)} km`, dateFmt(s.longestDrive.startMs)]);
    if (s.longestTrain) items.push(['🚆', 'Longest train ride', `${fmt(s.longestTrain.km)} km`, dateFmt(s.longestTrain.startMs)]);
    if (s.farthest && s.farthest.d > 1) items.push(['🧭', 'Farthest from home', `${fmt(s.farthest.d)} km`, placeLabel(s.farthest.p)]);
    if (s.busiest) items.push(['📅', 'Biggest travel day', `${fmt(s.busiest.km)} km`, new Date(s.busiest.date + 'T12:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })]);
    const days = s.span ? Math.max(1, (s.span.to - s.span.from) / 86400000) : 1;
    items.push(['📏', 'Daily average', `${fmt(s.km / days, 1)} km`, `${fmt(s.kg / days, 2)} kg CO₂e per day`]);
    $('highlights').innerHTML = `<ul class="highlights">${items.map(([i, l, v, sub]) => `<li><span class="hl-icon">${i}</span><div><div class="hl-label">${l}</div><div class="hl-value">${v}</div><div class="muted small">${esc(sub)}</div></div></li>`).join('')}</ul>`;
  }

  function renderCountries(s) {
    $('countryCount').textContent = s.countries.length ? `${s.countries.length} visited` : '';
    $('countries').innerHTML = s.countries.length
      ? `<ol class="countries">${s.countries.map((c) => `<li><b>${esc(c.name)}</b><span class="muted small">since ${new Date(c.first).toLocaleDateString(undefined, { month: 'short', year: 'numeric' })}</span></li>`).join('')}</ol>`
      : `<p class="muted">Country borders couldn't be loaded. Check your internet connection.</p>`;
  }

  function renderPlaces(s) {
    const top = s.places.slice(0, 12);
    const max = top.length ? top[0].ms : 1;
    $('topPlaces').innerHTML = top.length ? `<ol class="places">${top.map((p, i) => `
      <li data-i="${i}" tabindex="0">
        <span class="rank">${i + 1}</span>
        <div class="pl-main"><div class="pl-name">${esc(placeLabel(p))}</div>
          <div class="hbar thin"><i style="width:${Math.max(1, (p.ms / max) * 100)}%;background:var(--series-1)"></i></div></div>
        <div class="pl-stats"><b>${durFmt(p.ms)}</b><span class="muted small">${fmt(p.n)} visits</span></div>
      </li>`).join('')}</ol>` : '<p class="muted">No visits recorded.</p>';
    $('topPlaces').querySelectorAll('li').forEach((li) => {
      const go = () => { const p = top[+li.dataset.i]; map.flyTo([p.lat, p.lng], 15, { duration: 1.2 }); $('map').scrollIntoView({ behavior: 'smooth', block: 'center' }); };
      li.onclick = go;
      li.onkeydown = (e) => { if (e.key === 'Enter') go(); };
    });
    state.topPlaces = top;
  }

  // ---------------- place names (OpenStreetMap, asked once) ----------------
  function nameTargets() {
    const s = lastStats;
    if (!s || state.isSample || state.shared) return [];
    const t = [];
    for (const p of s.places.slice(0, 15)) if (!p.name && !Names.get(p.lat, p.lng)) t.push({ lat: p.lat, lng: p.lng, city: false });
    if (s.farthest && !Names.get(s.farthest.p.lat, s.farthest.p.lng)) t.push({ lat: s.farthest.p.lat, lng: s.farthest.p.lng, city: false });
    for (const f of [s.longestFlight].filter(Boolean)) for (const e of [f.start, f.end]) if (!Names.getCity(e[0], e[1])) t.push({ lat: e[0], lng: e[1], city: true });
    return t;
  }

  let naming = false;
  async function fetchNames() {
    if (naming || Names.consent() !== 'on') return;
    const targets = nameTargets();
    if (!targets.length) return;
    naming = true;
    renderNamePrompt(targets.length);
    let done = 0;
    for (const t of targets) {
      await Names.lookup(t.lat, t.lng, t.city);
      done++;
      renderNamePrompt(targets.length - done);
      if (done % 4 === 0 || done === targets.length) render(false);
    }
    naming = false;
    renderNamePrompt(0);
  }

  function renderNamePrompt(remaining) {
    const box = $('namePrompt');
    const consent = Names.consent();
    if (state.isSample || state.shared || consent === 'off' || (consent === 'on' && !remaining) || (!consent && !nameTargets().length)) { box.hidden = true; return; }
    box.hidden = false;
    if (consent === 'on') {
      box.innerHTML = `<span class="spinner sm" aria-hidden="true"></span> Looking up place names… ${remaining} left`;
      return;
    }
    box.innerHTML = `<div><b>Show real place names?</b> <span class="muted small">Your phone export doesn't include them. Footprints can look up your top places on OpenStreetMap (this sends their coordinates there) and remember the names on this device.</span></div>
      <div class="np-actions"><button class="btn btn-primary btn-sm" id="npYes" type="button">Show names</button><button class="btn btn-ghost btn-sm" id="npNo" type="button">Not now</button></div>`;
    $('npYes').onclick = () => { Names.setConsent('on'); fetchNames(); };
    $('npNo').onclick = () => { Names.setConsent('off'); box.hidden = true; };
  }

  // ---------------- main render ----------------
  let lastStats = null;
  function render(fit, mapOnly) {
    const { trips, visits } = filtered();
    if (!mapOnly || !lastStats) lastStats = computeStats(trips, visits);
    const s = lastStats;
    if (!mapOnly) state.home = s.home;
    renderChips(s);
    drawMap(trips, s, fit);
    if (mapOnly) return;
    renderKpis(s);
    renderModeTable(s);
    renderCo2(s);
    renderVehicle();
    Charts.monthColumns($('monthChart'), monthsSeries(trips));
    Charts.rhythm($('rhythmChart'), s.grid);
    renderHighlights(s);
    renderCountries(s);
    renderPlaces(s);
    renderNamePrompt(0);
    if (!naming) fetchNames();
  }

  // ---------------- replay ----------------
  function startReplay() {
    if (Replay.active()) { Replay.stop(); return; }
    const trips = filtered().trips.filter((t) => state.enabled.has(t.group)).sort((a, b) => a.startMs - b.startMs);
    if (!trips.length) return;
    [routeLayer, placeLayer, heatLayer].forEach((l) => l && map.removeLayer(l));
    $('replayBtn').textContent = '■ Stop replay';
    $('map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    Replay.start({
      map, container: $('map'), trips,
      color: (t) => G[t.group].color,
      path: (t) => (t.group === 'flight' ? Geo.greatCircle(t.start, t.end) : t.path || [t.start, t.end]),
      onExit: () => {
        $('replayBtn').textContent = '▶ Replay journeys';
        if ($('layerRoutes').checked) routeLayer.addTo(map);
        if ($('layerPlaces').checked) placeLayer.addTo(map);
        if ($('layerHeat').checked && heatLayer) heatLayer.addTo(map);
      },
    });
  }

  // ---------------- year in review ----------------
  function openWrapped() {
    const years = [...new Set(state.data.trips.map((t) => t.local.year))].sort((a, b) => b - a);
    const opts = ['all', ...years.map(String)];
    Wrapped.open({
      years: opts,
      initial: state.year !== 'all' ? state.year : years[0] != null ? String(years[0]) : 'all',
      groups: GROUPS,
      build: (y) => {
        const { trips, visits } = filtered(y);
        const s = computeStats(trips, visits);
        return { label: y === 'all' ? 'All time' : y, s, trips, months: monthsSeries(trips), groups: GROUPS };
      },
    });
  }

  // ---------------- car type ----------------
  const CAR_VALUE = { ev: '0.050', fuel: '0.170', hybrid: '0.120' };
  const CAR_NAME = { '0.170': 'Petrol / diesel', '0.120': 'Hybrid', '0.050': 'Electric', '0.220': 'Large SUV' };
  let vehicleResult = null;
  function renderVehicle() {
    const box = $('vehicleBox');
    if (!state.data) return;
    if (!vehicleResult) vehicleResult = Vehicle.analyse(state.data.trips, state.data.visits);
    const r = vehicleResult, v = Vehicle.verdict(r);
    const current = $('carType').value;
    const canApply = CAR_VALUE[v.kind] && CAR_VALUE[v.kind] !== current;
    const canLookup = !state.isSample && !state.shared && r.unnamed.length > 0 && !r.looked;
    box.innerHTML = `
      <div class="vehicle-head"><span class="fact-icon">🚘</span><div>
        <b>Your car: ${CAR_NAME[current]}${localStorage.getItem('footprints.car') ? '' : ' <span class="muted small">(default)</span>'}</b>
        <span class="muted small">${fmt(r.carKm)} km by car. Google Timeline doesn't record the vehicle type, so it is guessed from your stops.</span></div></div>
      <div class="vehicle-verdict ${v.kind}">${v.text}${r.looked ? ` <span class="muted small">(${r.looked} stop locations checked)</span>` : ''}</div>
      <div class="vehicle-actions">
        ${canApply ? `<button class="btn btn-primary btn-sm" id="vhApply" type="button">Use ${CAR_NAME[CAR_VALUE[v.kind]]}</button>` : ''}
        ${canLookup ? `<button class="btn btn-ghost btn-sm" id="vhLookup" type="button" title="Sends the coordinates of short stops between car trips to OpenStreetMap">Check ${Math.min(25, r.unnamed.length)} stops on OpenStreetMap</button>` : ''}
        <button class="btn btn-ghost btn-sm" id="vhPick" type="button">Set manually</button>
      </div>`;
    const apply = $('vhApply');
    if (apply) apply.onclick = () => { $('carType').value = CAR_VALUE[v.kind]; applyCar(); };
    const look = $('vhLookup');
    if (look) look.onclick = async () => {
      if (!confirm('This sends the coordinates of up to 25 short stops between car trips to OpenStreetMap Nominatim, to check whether they are fuel stations or EV chargers. It takes about 30 seconds. Do you want to continue?')) return;
      look.disabled = true;
      await Vehicle.lookupStops(r, 25, (i, n) => { look.textContent = `Checking ${i}/${n}…`; });
      renderVehicle();
    };
    $('vhPick').onclick = () => { const d = document.querySelector('.settings'); d.open = true; $('carType').focus(); };
  }

  // ---------------- sharing ----------------
  const R4 = (x) => Math.round(x * 1e4) / 1e4;
  const pt = (p) => [R4(p[0]), R4(p[1])];

  /** Builds a compact, privacy-trimmed copy of the selected period. */
  function buildSnapshot({ year, hideHomeWork, includeNames, name }) {
    const { trips, visits } = filtered(year);
    const places = clusterPlaces(visits);
    const byKey = new Map(places.map((p) => [p.key, p]));

    // Areas to hide: real home/work replaced by a point ~1.5 km away, in a fixed random direction.
    const zones = [];
    if (hideHomeWork) {
      for (const p of places) {
        if (!p.role) continue;
        const ang = Math.random() * 2 * Math.PI, d = 0.0135; // ≈1.5 km
        zones.push({ role: p.role, c: [p.lat, p.lng], fuzz: [p.lat + d * Math.sin(ang), p.lng + (d * Math.cos(ang)) / Math.cos((p.lat * Math.PI) / 180)] });
      }
    }
    const zoneOf = (q) => zones.find((z) => Parsers.haversineKm(z.c, q) < 0.8);
    const mask = (q) => { const z = zoneOf(q); return z ? z.fuzz : q; };

    const T = trips.map((t) => {
      let path = t.path ? t.path.filter((q) => !zoneOf(q)) : null;
      if (path) path = Parsers.downsample(path, 24).map(pt);
      return {
        s: t.sub, a: pt(mask(t.start)), b: pt(mask(t.end)), t0: t.startMs, t1: t.endMs, km: Math.round(t.km * 100) / 100,
        p: path && path.length ? path : undefined, i: t.inferred ? 1 : undefined, l: [t.local.date, t.local.hour, t.local.dow],
      };
    });
    const V = visits.map((v) => {
      const z = zoneOf(v.pos);
      const out = { q: pt(z ? z.fuzz : v.pos), t0: v.startMs, t1: v.endMs, l: [v.local.date, v.local.hour, v.local.dow] };
      if (z) { out.k = z.role; return out; }
      const pl = byKey.get(placeKey(v));
      if (pl && pl.role) out.k = pl.role;
      if (includeNames && pl) {
        const nm = pl.name || (Names.get(pl.lat, pl.lng) || {}).label;
        if (nm) out.n = nm;
      }
      return out;
    });
    return {
      v: 1, name: (name || '').slice(0, 40), period: year === 'all' ? 'All time' : String(year), created: Date.now(),
      car: { perKm: Emissions.settings.carPerKm, occ: Emissions.settings.occupancy }, trips: T, visits: V,
    };
  }

  function snapshotToData(snap) {
    const loc = (l, ms) => {
      if (!l) return Parsers.localParts(null, ms);
      const [y, m] = l[0].split('-').map(Number);
      return { date: l[0], year: y, month: m, hour: l[1], dow: l[2] };
    };
    const trips = snap.trips.map((t) => ({
      sub: t.s, group: Parsers.SUB_TO_GROUP[t.s] || 'other', start: t.a, end: t.b, startMs: t.t0, endMs: t.t1, km: t.km,
      path: t.p ? [t.a, ...t.p, t.b] : null, inferred: !!t.i, local: loc(t.l, t.t0), src: 'shared',
    }));
    const visits = snap.visits.map((v) => ({
      pos: v.q, startMs: v.t0, endMs: v.t1, placeId: v.k ? `shared-${v.k}` : null, semType: v.k === 'home' ? 'HOME' : v.k === 'work' ? 'WORK' : null,
      name: v.n || null, address: null, local: loc(v.l, v.t0),
    }));
    return { trips, visits, points: [], onlyRaw: false };
  }

  async function gzipB64(obj) {
    const stream = new Blob([JSON.stringify(obj)]).stream().pipeThrough(new CompressionStream('gzip'));
    const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  async function gunzipB64(b64) {
    const bytes = Uint8Array.from(atob(b64.trim()), (c) => c.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }

  const MY_SHARES = 'footprints.myShares';
  const myShares = () => { try { return JSON.parse(localStorage.getItem(MY_SHARES) || '[]'); } catch (e) { return []; } };
  const saveShares = (list) => { try { localStorage.setItem(MY_SHARES, JSON.stringify(list)); } catch (e) { /* ignore */ } };
  const shareUrl = (id) => `${location.origin}${location.pathname}?share=${id}`;

  let shareModal;
  function openShare() {
    if (!shareModal) {
      shareModal = document.createElement('div');
      shareModal.className = 'modal';
      document.body.appendChild(shareModal);
      shareModal.addEventListener('click', (e) => { if (e.target === shareModal) shareModal.hidden = true; });
    }
    const period = state.year === 'all' ? 'All time' : state.year;
    let savedName = '';
    try { savedName = localStorage.getItem('footprints.shareName') || ''; } catch (e) { /* ignore */ }
    shareModal.innerHTML = `
      <div class="modal-card share-card" role="dialog" aria-modal="true" aria-label="Share your timeline">
        <div class="modal-head"><h2>Share your timeline</h2><button class="btn btn-ghost btn-sm" id="shClose" type="button" aria-label="Close">✕</button></div>
        <p class="muted small">Anyone with the link can see a read-only copy of your map and stats for <b>${esc(period)}</b>. Change the Period at the top to share a different range.</p>
        <label class="field col"><span>Your name (optional)</span><input id="shName" type="text" maxlength="40" placeholder="e.g. Karthik" value="${esc(savedName)}" /></label>
        <label class="check"><input type="checkbox" id="shHide" checked /> <span><b>Hide my home and work</b> <span class="muted small">(recommended). Their exact spots are moved about 1.5 km away, and routes near them are trimmed.</span></span></label>
        <label class="check"><input type="checkbox" id="shNames" checked /> <span><b>Include place names</b> <span class="muted small">that you've looked up</span></span></label>
        <div class="share-actions"><button class="btn btn-primary" id="shCreate" type="button">Create link</button></div>
        <div id="shResult"></div>
        <div id="shList"></div>
      </div>`;
    shareModal.hidden = false;
    $('shClose').onclick = () => { shareModal.hidden = true; };
    $('shCreate').onclick = createShare;
    renderShareList();
  }

  async function createShare() {
    const btn = $('shCreate'), out = $('shResult');
    btn.disabled = true; btn.textContent = 'Creating link…';
    try {
      const name = $('shName').value.trim();
      try { localStorage.setItem('footprints.shareName', name); } catch (e) { /* ignore */ }
      const snap = buildSnapshot({ year: state.year, hideHomeWork: $('shHide').checked, includeNames: $('shNames').checked, name });
      const body = await gzipB64(snap);
      const r = await fetch('/api/share', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `Server said ${r.status}`);
      const list = myShares();
      list.unshift({ id: j.id, key: j.deleteKey, created: Date.now(), period: snap.period });
      saveShares(list);
      const url = shareUrl(j.id);
      out.innerHTML = `<div class="share-link"><input id="shUrl" readonly value="${esc(url)}" /><button class="btn btn-primary btn-sm" id="shCopy" type="button">Copy</button>${navigator.share ? '<button class="btn btn-ghost btn-sm" id="shNative" type="button">Share…</button>' : ''}</div>
        <p class="muted small">Send this link to anyone. You can delete it below at any time.</p>`;
      $('shCopy').onclick = async () => {
        try { await navigator.clipboard.writeText(url); $('shCopy').textContent = 'Copied ✓'; } catch (e) { $('shUrl').select(); }
      };
      if ($('shNative')) $('shNative').onclick = () => navigator.share({ title: 'My travel timeline', url }).catch(() => {});
      renderShareList();
    } catch (e) {
      out.innerHTML = `<p class="error">Couldn't create the link: ${esc(e.message)}${location.protocol === 'file:' ? '. Sharing only works on the website, not on a file opened from disk.' : ''}</p>`;
    } finally {
      btn.disabled = false; btn.textContent = 'Create link';
    }
  }

  function renderShareList() {
    const list = myShares();
    const box = $('shList');
    if (!box) return;
    box.innerHTML = list.length ? `<h3 class="share-list-title">Your links</h3><ul class="share-list">${list.map((s, i) => `
      <li><a href="${esc(shareUrl(s.id))}" target="_blank" rel="noopener">${esc(s.period)} · ${new Date(s.created).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}</a>
      <button class="btn btn-ghost btn-sm" data-del="${i}" type="button">Delete</button></li>`).join('')}</ul>` : '';
    box.querySelectorAll('[data-del]').forEach((b) => (b.onclick = async () => {
      const s = list[+b.dataset.del];
      b.disabled = true; b.textContent = 'Deleting…';
      const r = await fetch(`/api/share?id=${encodeURIComponent(s.id)}&key=${encodeURIComponent(s.key)}`, { method: 'DELETE' }).catch(() => null);
      if (r && (r.ok || r.status === 404)) { saveShares(myShares().filter((x) => x.id !== s.id)); renderShareList(); }
      else { b.disabled = false; b.textContent = 'Retry delete'; }
    }));
  }

  async function loadShared(id) {
    setLoading(true, 'Opening shared timeline…');
    try {
      const r = await fetch(`/api/share?id=${encodeURIComponent(id)}`);
      if (!r.ok) throw new Error(r.status === 404 ? 'This shared timeline was deleted or the link is wrong.' : `Server said ${r.status}`);
      const snap = await gunzipB64(await r.text());
      state.isSample = false;
      state.placeNames = {};
      state.shared = { name: snap.name, period: snap.period, created: snap.created };
      if (snap.car) { Emissions.settings.carPerKm = snap.car.perKm; Emissions.settings.occupancy = snap.car.occ; }
      await start(snapshotToData(snap));
    } catch (e) {
      setLoading(false);
      alert(`Couldn't open the shared timeline. ${e.message}`);
    }
  }

  // ---------------- wiring ----------------
  const input = $('fileInput');
  $('chooseBtn').onclick = (e) => { e.stopPropagation(); input.click(); };
  $('dropzone').onclick = () => input.click();
  $('dropzone').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } };
  $('sampleBtn').onclick = (e) => { e.stopPropagation(); loadSample(); };
  $('loadOtherBtn').onclick = () => (state.shared ? (location.href = location.pathname) : input.click());
  $('bannerLoadBtn').onclick = () => input.click();
  input.onchange = () => { readFiles(input.files); input.value = ''; };

  ['dragenter', 'dragover'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); $('dropzone').classList.add('drag'); }));
  ['dragleave', 'drop'].forEach((ev) => document.addEventListener(ev, (e) => { e.preventDefault(); if (ev === 'drop' || e.target === document.documentElement) $('dropzone').classList.remove('drag'); }));
  document.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) readFiles(e.dataTransfer.files); });

  $('yearFilter').onchange = (e) => { if (Replay.active()) Replay.stop(); state.year = e.target.value; render(true); };
  $('replayBtn').onclick = startReplay;
  $('wrappedBtn').onclick = openWrapped;
  $('shareBtn').onclick = openShare;
  $('sharedOwnBtn').onclick = () => { location.href = location.pathname; };
  function applyCar(save = true) {
    Emissions.settings.carPerKm = +$('carType').value;
    Emissions.settings.occupancy = +$('carOcc').value;
    if (save) localStorage.setItem('footprints.car', JSON.stringify({ type: $('carType').value, occ: $('carOcc').value }));
    if (state.data) render(false);
  }
  try {
    const saved = JSON.parse(localStorage.getItem('footprints.car') || 'null');
    if (saved) { $('carType').value = saved.type; $('carOcc').value = saved.occ; applyCar(false); }
  } catch (e) { /* ignore */ }
  $('carType').onchange = () => applyCar();
  $('carOcc').onchange = () => applyCar();

  let rt;
  window.addEventListener('resize', () => {
    clearTimeout(rt);
    rt = setTimeout(() => {
      if (!lastStats || $('dashboard').hidden) return;
      Charts.monthColumns($('monthChart'), monthsSeries(filtered().trips));
      Charts.rhythm($('rhythmChart'), lastStats.grid);
    }, 150);
  });

  const shareId = new URLSearchParams(location.search).get('share');
  if (shareId) loadShared(shareId);
  else if (/[?&]sample\b/.test(location.search)) loadSample();
})();
