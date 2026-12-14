/* Footprints: animated replay of journeys over time.
 * Local trips appear as time passes. Long trips (flights, long train or road journeys) are animated
 * along their path while the camera follows. */
(function (global) {
  'use strict';

  const DAY = 86400000;
  const CINEMATIC_KM = 150;

  let ctx = null; // { map, trips, color, path, onExit }
  let layer, renderer, head, ui;
  let clock, t0, t1, idx, playing, raf, lastTs, km, countries, cine, lastPos;
  let speed = 7; // days per second

  function el(html) { const d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }

  function buildUi(container) {
    ui = el(`
      <div class="replay-ui">
        <div class="replay-date"><div class="rd-date" id="rdDate"></div><div class="rd-sub" id="rdSub"></div></div>
        <div class="replay-bar">
          <button class="btn btn-primary btn-sm" id="rpPlay" type="button" aria-label="Pause">❚❚</button>
          <input type="range" id="rpScrub" min="0" max="1000" value="0" aria-label="Replay position" />
          <select id="rpSpeed" aria-label="Replay speed">
            <option value="1">1 day / s</option>
            <option value="7" selected>1 week / s</option>
            <option value="30">1 month / s</option>
            <option value="90">3 months / s</option>
          </select>
          <button class="btn btn-ghost btn-sm" id="rpClose" type="button">Exit replay</button>
        </div>
      </div>`);
    container.appendChild(ui);
    L.DomEvent.disableClickPropagation(ui);
    L.DomEvent.disableScrollPropagation(ui);
    ui.querySelector('#rpPlay').onclick = () => (playing ? pause() : play());
    ui.querySelector('#rpSpeed').value = String(speed);
    ui.querySelector('#rpSpeed').onchange = (e) => { speed = +e.target.value; };
    ui.querySelector('#rpClose').onclick = stop;
    ui.querySelector('#rpScrub').oninput = (e) => seek(t0 + ((t1 - t0) * +e.target.value) / 1000);
  }

  function setPlayIcon() {
    const b = ui.querySelector('#rpPlay');
    b.textContent = playing ? '❚❚' : '▶';
    b.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  function drawTrip(t) {
    L.polyline(ctx.path(t), {
      renderer, color: ctx.color(t), weight: t.group === 'flight' ? 1.8 : 2, opacity: t.group === 'flight' ? 0.9 : 0.65,
      dashArray: t.group === 'flight' ? '6 6' : null, lineCap: 'round', interactive: false,
    }).addTo(layer);
    km += t.km;
    const c = Geo.countryAt(t.end[0], t.end[1]);
    if (c) countries.add(c);
    lastPos = t.end;
  }

  function moveHead(p) {
    if (!p) return;
    if (!head) {
      head = L.marker(p, { icon: L.divIcon({ className: 'replay-head', iconSize: [18, 18] }), interactive: false, keyboard: false }).addTo(layer);
    } else head.setLatLng(p);
    if (!layer.hasLayer(head)) head.addTo(layer);
  }

  function updateLabel() {
    const d = new Date(clock);
    ui.querySelector('#rdDate').textContent = d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    ui.querySelector('#rdSub').textContent = `${Math.round(km).toLocaleString()} km · ${countries.size} countr${countries.size === 1 ? 'y' : 'ies'}`;
    ui.querySelector('#rpScrub').value = String(Math.round(((clock - t0) / Math.max(1, t1 - t0)) * 1000));
  }

  function lerpPath(pts, f) {
    if (pts.length < 2) return pts[0];
    const x = f * (pts.length - 1), i = Math.min(pts.length - 2, Math.floor(x)), r = x - i;
    return [pts[i][0] + (pts[i + 1][0] - pts[i][0]) * r, pts[i][1] + (pts[i + 1][1] - pts[i][1]) * r];
  }

  function frame(ts) {
    if (!playing) return;
    const dt = Math.min(0.1, (ts - (lastTs || ts)) / 1000);
    lastTs = ts;
    const trips = ctx.trips;

    if (cine) {
      // animate a long trip over ~2.5 s of real time, whatever the speed
      cine.f = Math.min(1, cine.f + dt / cine.dur);
      const p = lerpPath(cine.pts, cine.f);
      cine.line.setLatLngs(cine.pts.slice(0, Math.max(2, Math.ceil(cine.f * cine.pts.length))).concat([p]));
      moveHead(p);
      clock = cine.t.startMs + (cine.t.endMs - cine.t.startMs) * cine.f;
      if (cine.f >= 1) {
        layer.removeLayer(cine.line);
        drawTrip(cine.t);
        idx++;
        ctx.map.flyTo(cine.t.end, 11, { duration: 1.2 });
        cine = null;
      }
    } else {
      clock += dt * speed * DAY;
      while (idx < trips.length && trips[idx].startMs <= clock) {
        const t = trips[idx];
        if (t.km >= CINEMATIC_KM) {
          clock = t.startMs;
          const pts = ctx.path(t);
          cine = {
            t, pts, f: 0, dur: t.group === 'flight' ? 2.6 : 1.8,
            line: L.polyline([pts[0], pts[0]], { renderer, color: ctx.color(t), weight: 3, opacity: 1, dashArray: t.group === 'flight' ? '6 6' : null, interactive: false }).addTo(layer),
          };
          ctx.map.flyToBounds(L.latLngBounds([t.start, t.end]).pad(0.35), { duration: 1.1, maxZoom: 9 });
          break;
        }
        drawTrip(t);
        idx++;
      }
      if (!cine) moveHead(lastPos);
    }
    updateLabel();
    if (!cine && idx >= trips.length && clock >= t1) { clock = t1; updateLabel(); pause(); return; }
    raf = requestAnimationFrame(frame);
  }

  function play() {
    if (idx >= ctx.trips.length) seek(t0);
    playing = true; lastTs = 0; setPlayIcon();
    raf = requestAnimationFrame(frame);
  }
  function pause() { playing = false; cancelAnimationFrame(raf); setPlayIcon(); }

  function seek(t) {
    if (cine) { layer.removeLayer(cine.line); cine = null; }
    layer.clearLayers(); head = null;
    km = 0; countries = new Set(); idx = 0; lastPos = null;
    clock = t;
    while (idx < ctx.trips.length && ctx.trips[idx].endMs <= clock) drawTrip(ctx.trips[idx++]);
    moveHead(lastPos);
    updateLabel();
  }

  /** opts: { map, container, trips (sorted), color(t), path(t), onExit() } */
  function start(opts) {
    if (ctx) stop();
    ctx = opts;
    if (!ctx.trips.length) return;
    renderer = L.canvas({ padding: 0.5 });
    layer = L.layerGroup().addTo(ctx.map);
    buildUi(opts.container);
    t0 = ctx.trips[0].startMs - DAY / 2;
    t1 = ctx.trips[ctx.trips.length - 1].endMs + DAY / 2;
    seek(t0);
    const first = ctx.trips[0];
    ctx.map.setView(first.start, 11, { animate: false });
    play();
  }

  function stop() {
    if (!ctx) return;
    pause();
    ctx.map.removeLayer(layer);
    ui.remove();
    const done = ctx.onExit;
    ctx = null; cine = null; head = null;
    done && done();
  }

  global.Replay = { start, stop, active: () => !!ctx };
})(window);
