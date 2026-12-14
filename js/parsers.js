/* Footprints: parsers for every Google Timeline / Location History export format.
 *
 * Supported:
 *  1. Android on-device export (Timeline.json):     { semanticSegments: [...], rawSignals, userLocationProfile }
 *  2. iOS on-device export (location-history.json): [ { startTime, endTime, visit | activity | timelinePath } ]
 *  3. Legacy Takeout "Semantic Location History":   { timelineObjects: [ { placeVisit } | { activitySegment } ] }
 *  4. Legacy Takeout Records.json (raw GPS):        { locations: [ { latitudeE7, longitudeE7, timestamp } ] }
 *
 * Everything is normalised into:
 *  trip  = { sub, group, start:[lat,lng], end:[lat,lng], startMs, endMs, km, path:[[lat,lng]..], inferred, local, src }
 *  visit = { pos:[lat,lng], startMs, endMs, placeId, semType, name, address, local }
 */
(function (global) {
  'use strict';

  const toRad = (d) => (d * Math.PI) / 180;
  function haversineKm(a, b) {
    const R = 6371.0088;
    const dLat = toRad(b[0] - a[0]);
    const dLng = toRad(b[1] - a[1]);
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  function valid(p) {
    if (!p || !isFinite(p[0]) || !isFinite(p[1])) return null;
    if (Math.abs(p[0]) > 90 || Math.abs(p[1]) > 180) return null;
    if (p[0] === 0 && p[1] === 0) return null;
    return p;
  }
  // Google had a known overflow bug in E7 values: fix by wrapping 2^32.
  function e7(v, max) {
    let x = Number(v);
    if (x > max * 1e7) x -= 4294967296;
    return x / 1e7;
  }

  function parseCoord(v) {
    if (v == null) return null;
    if (typeof v === 'string') {
      const parts = v.replace(/^geo:/i, '').replace(/°/g, '').split(',').map((x) => parseFloat(x.trim()));
      return parts.length >= 2 ? valid([parts[0], parts[1]]) : null;
    }
    if (typeof v === 'object') {
      if (v.latitudeE7 != null) return valid([e7(v.latitudeE7, 90), e7(v.longitudeE7, 180)]);
      if (v.latE7 != null) return valid([e7(v.latE7, 90), e7(v.lngE7, 180)]);
      if (v.latLng != null) return parseCoord(v.latLng);
      if (v.point != null) return parseCoord(v.point);
      if (v.latitude != null) return valid([Number(v.latitude), Number(v.longitude)]);
    }
    return null;
  }

  function parseTime(v) {
    if (v == null) return NaN;
    if (typeof v === 'number') return v;
    if (/^\d+$/.test(v)) return Number(v);
    return Date.parse(v);
  }

  /** Local calendar parts. If the ISO string carries its own UTC offset we trust its wall-clock time,
   *  otherwise (UTC "Z" or epoch ms) we fall back to the viewer's local time. */
  function localParts(iso, ms) {
    if (typeof iso === 'string') {
      const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2})/);
      if (m && /[+-]\d{2}:?\d{2}$/.test(iso)) {
        const y = +m[1], mo = +m[2], d = +m[3];
        return { date: `${m[1]}-${m[2]}-${m[3]}`, year: y, month: mo, hour: +m[4], dow: new Date(Date.UTC(y, mo - 1, d)).getUTCDay() };
      }
    }
    const dt = new Date(ms);
    const p2 = (n) => String(n).padStart(2, '0');
    return {
      date: `${dt.getFullYear()}-${p2(dt.getMonth() + 1)}-${p2(dt.getDate())}`,
      year: dt.getFullYear(), month: dt.getMonth() + 1, hour: dt.getHours(), dow: dt.getDay(),
    };
  }

  // ---------- activity types ----------
  const TYPE_TO_SUB = {
    FLYING: 'flight',
    IN_PASSENGER_VEHICLE: 'car', IN_VEHICLE: 'car', DRIVING: 'car', IN_CAR: 'car', IN_ROAD_VEHICLE: 'car',
    IN_TAXI: 'taxi', MOTORCYCLING: 'motorcycle',
    IN_TRAIN: 'train', IN_RAIL_VEHICLE: 'train', IN_SUBWAY: 'subway', IN_TRAM: 'tram',
    IN_CABLECAR: 'tram', IN_FUNICULAR: 'tram', IN_GONDOLA_LIFT: 'tram',
    IN_BUS: 'bus',
    WALKING: 'walk', ON_FOOT: 'walk', RUNNING: 'walk', HIKING: 'walk', WALKING_NORDIC: 'walk', IN_WHEELCHAIR: 'walk', CATCHING_POKEMON: 'walk',
    CYCLING: 'cycle', ON_BICYCLE: 'cycle',
    IN_FERRY: 'ferry', SAILING: 'sail', BOATING: 'sail', KAYAKING: 'sail', ROWING: 'sail', SURFING: 'sail',
    SKIING: 'other', SKATING: 'other', HORSEBACK_RIDING: 'other', SNOWMOBILE: 'other', SNOWSHOEING: 'other',
    STILL: null, TILTING: null,
  };
  const SUB_TO_GROUP = {
    flight: 'flight', car: 'car', taxi: 'car', motorcycle: 'car',
    train: 'rail', subway: 'rail', tram: 'rail', bus: 'bus', coach: 'bus',
    walk: 'walk', cycle: 'cycle', ferry: 'boat', sail: 'boat', other: 'other',
  };
  const normType = (t) => String(t || '').trim().toUpperCase().replace(/[\s-]+/g, '_');

  function inferSub(km, hours) {
    const v = km / Math.max(hours, 1 / 60);
    if (km > 150 && v > 180) return 'flight';
    if (v >= 10) return 'car';
    if (v < 7) return 'walk';
    return 'other';
  }

  function downsample(arr, max) {
    if (arr.length <= max) return arr;
    const out = [];
    const step = (arr.length - 1) / (max - 1);
    for (let i = 0; i < max; i++) out.push(arr[Math.round(i * step)]);
    return out;
  }

  function makeTrip(start, end, st, et, km, rawType, iso, src) {
    const t = normType(rawType);
    let sub = t in TYPE_TO_SUB ? TYPE_TO_SUB[t] : 'unknown';
    if (sub === null) return null; // STILL etc.
    const straight = haversineKm(start, end);
    if (!(km > 0)) km = straight;
    const hours = (et - st) / 3.6e6;
    let inferred = false;
    if (sub === 'unknown') { sub = inferSub(km, hours); inferred = true; }
    else if (sub !== 'flight' && hours > 0 && straight > 200 && straight / hours > 250) { sub = 'flight'; inferred = true; }
    if (sub === 'flight') km = Math.max(km, straight);
    if (sub === 'bus' && km > 80) sub = 'coach';
    if (!isFinite(st)) return null;
    return {
      sub, group: SUB_TO_GROUP[sub] || 'other', start, end, startMs: st, endMs: isFinite(et) ? et : st,
      km, path: null, inferred, local: localParts(iso, st), src,
    };
  }

  function attachPaths(trips, pts) {
    if (!pts.length) return;
    for (const tr of trips) {
      if (tr.group === 'flight') continue;
      // binary search for first point >= startMs
      let lo = 0, hi = pts.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid].t < tr.startMs) lo = mid + 1; else hi = mid; }
      const inner = [];
      for (let i = lo; i < pts.length && pts[i].t <= tr.endMs; i++) inner.push(pts[i].p);
      if (inner.length) tr.path = [tr.start, ...downsample(inner, 160), tr.end];
    }
  }

  const normSem = (s) => {
    const t = normType(s).replace(/^TYPE_/, '');
    if (t === 'HOME' || t === 'INFERRED_HOME') return 'HOME';
    if (t === 'WORK' || t === 'INFERRED_WORK') return 'WORK';
    return t || null;
  };

  // ---------- 1 + 2: on-device exports ----------
  function parseSegments(segs, src) {
    const visits = [], trips = [], pts = [];
    for (const s of segs) {
      if (!s || typeof s !== 'object') continue;
      const st = parseTime(s.startTime), et = parseTime(s.endTime);
      if (s.visit) {
        const v = s.visit;
        if (Number(v.hierarchyLevel || 0) !== 0) continue; // keep the finest level only
        const tc = v.topCandidate || {};
        const pos = parseCoord(tc.placeLocation);
        if (!pos || !isFinite(st)) continue;
        visits.push({
          pos, startMs: st, endMs: isFinite(et) ? et : st, placeId: tc.placeId || tc.placeID || null,
          semType: normSem(tc.semanticType), name: null, address: null, local: localParts(s.startTime, st),
        });
      } else if (s.activity) {
        const a = s.activity, tc = a.topCandidate || {};
        const start = parseCoord(a.start), end = parseCoord(a.end);
        if (!start || !end) continue;
        const km = a.distanceMeters != null ? Number(a.distanceMeters) / 1000 : null;
        const tr = makeTrip(start, end, st, et, km, tc.type, s.startTime, src);
        if (tr) trips.push(tr);
      } else if (Array.isArray(s.timelinePath)) {
        for (const p of s.timelinePath) {
          const pos = parseCoord(p.point);
          if (!pos) continue;
          const t = p.time != null ? parseTime(p.time)
            : p.durationMinutesOffsetFromStartTime != null ? st + Number(p.durationMinutesOffsetFromStartTime) * 60000 : NaN;
          if (isFinite(t)) pts.push({ t, p: pos });
        }
      }
    }
    pts.sort((a, b) => a.t - b.t);
    attachPaths(trips, pts);
    return { visits, trips, points: pts.map((x) => x.p), kind: 'semantic' };
  }

  // ---------- 3: legacy semantic location history ----------
  function parseTimelineObjects(objs, src) {
    const visits = [], trips = [];
    for (const o of objs) {
      if (o.placeVisit) {
        const pv = o.placeVisit, loc = pv.location || {}, d = pv.duration || {};
        const pos = parseCoord(loc) || (pv.centerLatE7 != null ? parseCoord({ latE7: pv.centerLatE7, lngE7: pv.centerLngE7 }) : null);
        const st = parseTime(d.startTimestamp ?? d.startTimestampMs), et = parseTime(d.endTimestamp ?? d.endTimestampMs);
        if (!pos || !isFinite(st)) continue;
        visits.push({
          pos, startMs: st, endMs: isFinite(et) ? et : st, placeId: loc.placeId || null,
          semType: normSem(loc.semanticType), name: loc.name || null, address: loc.address || null,
          local: localParts(d.startTimestamp, st),
        });
      } else if (o.activitySegment) {
        const a = o.activitySegment, d = a.duration || {};
        const start = parseCoord(a.startLocation), end = parseCoord(a.endLocation);
        if (!start || !end) continue;
        const st = parseTime(d.startTimestamp ?? d.startTimestampMs), et = parseTime(d.endTimestamp ?? d.endTimestampMs);
        const km = a.distance != null ? a.distance / 1000 : a.waypointPath && a.waypointPath.distanceMeters != null ? a.waypointPath.distanceMeters / 1000 : null;
        const tr = makeTrip(start, end, st, et, km, a.activityType, d.startTimestamp, src);
        if (!tr) continue;
        const raw = (a.waypointPath && a.waypointPath.waypoints) || (a.simplifiedRawPath && a.simplifiedRawPath.points) || [];
        const path = raw.map(parseCoord).filter(Boolean);
        if (path.length && tr.group !== 'flight') tr.path = [start, ...downsample(path, 160), end];
        trips.push(tr);
      }
    }
    return { visits, trips, points: [], kind: 'semantic' };
  }

  // ---------- 4: raw Records.json ----------
  function parseRecords(locs, src) {
    const pts = [];
    for (const l of locs) {
      const p = parseCoord(l);
      const t = parseTime(l.timestamp ?? l.timestampMs);
      if (!p || !isFinite(t)) continue;
      if (l.accuracy != null && l.accuracy > 250) continue;
      pts.push({ t, p, iso: typeof l.timestamp === 'string' ? l.timestamp : null });
    }
    pts.sort((a, b) => a.t - b.t);
    const n = pts.length;
    const visits = [], trips = [];

    // Stay detection: points within 200 m of an anchor for >= 20 min.
    const stays = [];
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && pts[j + 1].t - pts[j].t < 3 * 3.6e6 && haversineKm(pts[i].p, pts[j + 1].p) < 0.2) j++;
      if (pts[j].t - pts[i].t >= 20 * 60000) { stays.push([i, j]); i = j + 1; } else i++;
    }
    for (const [a, b] of stays) {
      let la = 0, ln = 0;
      for (let k = a; k <= b; k++) { la += pts[k].p[0]; ln += pts[k].p[1]; }
      const c = b - a + 1;
      visits.push({ pos: [la / c, ln / c], startMs: pts[a].t, endMs: pts[b].t, placeId: null, semType: null, name: null, address: null, local: localParts(pts[a].iso, pts[a].t) });
    }

    // Movement between stays, split into flight / ground runs.
    const moves = [];
    let prevEnd = 0;
    for (const [a, b] of stays) { if (a > prevEnd) moves.push([prevEnd, a]); prevEnd = b; }
    if (prevEnd < n - 1) moves.push([prevEnd, n - 1]);

    for (const [a, b] of moves) {
      let run = null;
      const flush = () => {
        if (!run || run.km < 0.3) { run = null; return; }
        const hours = (pts[run.j].t - pts[run.i].t) / 3.6e6;
        const sub = run.cls === 'air' ? 'flight' : inferSub(run.km, hours) === 'walk' ? 'walk' : 'car';
        const path = run.cls === 'air' ? null : downsample(pts.slice(run.i, run.j + 1).map((x) => x.p), 160);
        trips.push({
          sub, group: SUB_TO_GROUP[sub], start: pts[run.i].p, end: pts[run.j].p, startMs: pts[run.i].t, endMs: pts[run.j].t,
          km: run.km, path, inferred: true, local: localParts(pts[run.i].iso, pts[run.i].t), src,
        });
        run = null;
      };
      for (let k = a; k < b; k++) {
        const d = haversineKm(pts[k].p, pts[k + 1].p);
        const h = (pts[k + 1].t - pts[k].t) / 3.6e6;
        const v = d / Math.max(h, 1 / 3600);
        if (v > 1100) continue; // GPS glitch
        let cls;
        if (d > 50 && (v > 200 || (d > 300 && h < 24))) cls = 'air';
        else if (h > 6) { flush(); continue; } // data gap
        else cls = 'ground';
        if (run && run.cls !== cls) flush();
        if (!run) run = { cls, i: k, j: k + 1, km: 0 };
        run.j = k + 1;
        run.km += d;
        if (cls === 'air') flush();
      }
      flush();
    }
    return { visits, trips, points: downsample(pts.map((x) => x.p), 60000), kind: 'raw' };
  }

  // ---------- detection ----------
  function detectAndParse(json, name) {
    if (Array.isArray(json)) {
      if (json.length && json.some((x) => x && (x.visit || x.activity || x.timelinePath))) return parseSegments(json, 'ios');
      return null;
    }
    if (json && typeof json === 'object') {
      if (Array.isArray(json.semanticSegments)) return parseSegments(json.semanticSegments, 'android');
      if (Array.isArray(json.timelineObjects)) return parseTimelineObjects(json.timelineObjects, 'takeout');
      if (Array.isArray(json.locations)) return parseRecords(json.locations, 'records');
    }
    return null;
  }

  /** Merge parsed chunks; raw Records only provide trips/visits when no semantic data exists. */
  function merge(chunks) {
    const semantic = chunks.filter((c) => c.kind === 'semantic');
    const raw = chunks.filter((c) => c.kind === 'raw');
    const use = semantic.length ? semantic : raw;
    const tripKeys = new Set(), visitKeys = new Set();
    const trips = [], visits = [], points = [];
    for (const c of use) {
      for (const t of c.trips) {
        const k = `${t.startMs}|${t.start[0].toFixed(3)}|${t.start[1].toFixed(3)}`;
        if (!tripKeys.has(k)) { tripKeys.add(k); trips.push(t); }
      }
      for (const v of c.visits) {
        const k = `${v.startMs}|${v.pos[0].toFixed(3)}|${v.pos[1].toFixed(3)}`;
        if (!visitKeys.has(k)) { visitKeys.add(k); visits.push(v); }
      }
    }
    for (const c of chunks) for (const p of c.points) points.push(p);
    trips.sort((a, b) => a.startMs - b.startMs);
    visits.sort((a, b) => a.startMs - b.startMs);
    return {
      trips, visits, points: downsample(points, 80000),
      onlyRaw: !semantic.length && raw.length > 0,
    };
  }

  const api = { haversineKm, parseCoord, parseTime, localParts, detectAndParse, merge, downsample, SUB_TO_GROUP };
  global.Parsers = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
