/* Footprints: guess whether the user drives an electric or a fuel car.
 * Timeline doesn't record the vehicle type, so we look at the stops made during car journeys:
 *   1. Offline: names/addresses of visited places (older Takeout data has them).
 *   2. Optional: reverse-geocode short stops between two car trips via OpenStreetMap
 *      and check whether they are fuel stations or EV chargers. */
(function (global) {
  'use strict';

  const EV_RE = /\b(ev\s?charg\w*|charging\s?(station|point|hub|plaza)|supercharger|chargepoint|electrify america|ionity|fastned|evgo|blink charging|tata power ez|statiq|chargezone|jio-bp pulse|ather grid|zeon|allego|pod point|osprey charging|gridserve)\b/i;
  const FUEL_RE = /\b(petrol|petroleum|gas station|filling station|fuel\w*|service station|indian ?oil|iocl|bharat petroleum|bpcl|hindustan petroleum|hpcl|nayara|shell|esso|exxon|mobil|chevron|texaco|valero|sunoco|arco|bp|total ?energies|aral|repsol|petronas|caltex|ampol|pemex|circle k)\b/i;

  /** Stops sandwiched between two car trips, lasting 3–75 minutes. */
  function carStops(trips, visits) {
    const tr = trips.slice().sort((a, b) => a.startMs - b.startMs);
    const ends = tr.map((t) => t.endMs);
    const find = (ms) => { // last trip ending <= ms
      let lo = 0, hi = ends.length - 1, ans = -1;
      while (lo <= hi) { const m = (lo + hi) >> 1; if (ends[m] <= ms + 60000) { ans = m; lo = m + 1; } else hi = m - 1; }
      return ans;
    };
    const out = [];
    for (const v of visits) {
      const dur = (v.endMs - v.startMs) / 60000;
      if (dur < 3 || dur > 75) continue;
      const i = find(v.startMs);
      if (i < 0) continue;
      const before = tr[i], after = tr[i + 1];
      if (!before || !after) continue;
      if (before.group !== 'car' || after.group !== 'car') continue;
      if (v.startMs - before.endMs > 15 * 60000 || after.startMs - v.endMs > 15 * 60000) continue;
      out.push({ v, dur });
    }
    return out;
  }

  function classifyText(s) {
    if (!s) return null;
    if (EV_RE.test(s)) return 'ev';
    if (FUEL_RE.test(s)) return 'fuel';
    return null;
  }

  /** Offline pass over every visit's name/address, plus counts of car stops. */
  function analyse(trips, visits) {
    let ev = 0, fuel = 0, evMin = 0, fuelMin = 0;
    const seen = new Set();
    for (const v of visits) {
      const k = classifyText(`${v.name || ''} ${v.address || ''}`);
      if (!k) continue;
      const d = (v.endMs - v.startMs) / 60000;
      if (k === 'ev') { ev++; evMin += d; } else { fuel++; fuelMin += d; }
      seen.add(v);
    }
    const stops = carStops(trips, visits);
    const unnamed = stops.filter((s) => !s.v.name && !seen.has(s.v));
    const carKm = trips.filter((t) => t.group === 'car').reduce((a, t) => a + t.km, 0);
    return { ev, fuel, evMin, fuelMin, stops, unnamed, carKm };
  }

  function verdict(r) {
    const total = r.ev + r.fuel;
    if (total === 0) return { kind: 'unknown', text: 'No visits to fuel stations or EV chargers were found.' };
    const share = r.ev / total;
    if (r.ev >= 2 && share >= 0.7) return { kind: 'ev', text: `Looks <b>electric</b>: ${r.ev} charger stop${r.ev === 1 ? '' : 's'} and ${r.fuel} fuel-station stop${r.fuel === 1 ? '' : 's'}.` };
    if (r.fuel >= 2 && share <= 0.3) return { kind: 'fuel', text: `Looks like a <b>petrol/diesel car</b>: ${r.fuel} fuel-station stop${r.fuel === 1 ? '' : 's'} and ${r.ev} EV-charger stop${r.ev === 1 ? '' : 's'}.` };
    if (share > 0.3 && share < 0.7 && total >= 3) return { kind: 'hybrid', text: `Mixed: ${r.fuel} fuel and ${r.ev} charger stops. This could be a plug-in hybrid, or more than one car.` };
    return { kind: 'unknown', text: `Not enough evidence yet (${r.fuel} fuel, ${r.ev} charger stops).` };
  }

  /** Reverse-geocode up to `max` distinct unnamed car stops (1 request / second). */
  async function lookupStops(r, max, onProgress) {
    const clusters = new Map();
    for (const s of r.unnamed) {
      const k = `${s.v.pos[0].toFixed(3)},${s.v.pos[1].toFixed(3)}`;
      const c = clusters.get(k) || { pos: s.v.pos, n: 0, mins: 0 };
      c.n++; c.mins += s.dur; clusters.set(k, c);
    }
    const list = [...clusters.values()].sort((a, b) => b.n - a.n).slice(0, max);
    let i = 0;
    for (const c of list) {
      onProgress && onProgress(++i, list.length);
      try {
        const res = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&lat=${c.pos[0].toFixed(5)}&lon=${c.pos[1].toFixed(5)}`, { headers: { Accept: 'application/json' } });
        const j = await res.json();
        const type = `${j.category || ''}:${j.type || ''}`;
        let k = type === 'amenity:charging_station' ? 'ev' : type === 'amenity:fuel' ? 'fuel' : classifyText(`${j.name || ''} ${j.display_name || ''}`);
        if (k === 'ev') { r.ev += c.n; r.evMin += c.mins; }
        if (k === 'fuel') { r.fuel += c.n; r.fuelMin += c.mins; }
      } catch (e) { console.warn(e); }
      await new Promise((ok) => setTimeout(ok, 1100));
    }
    r.looked = list.length;
    return r;
  }

  global.Vehicle = { analyse, verdict, lookupStops };
})(window);
