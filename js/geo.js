/* Footprints: geography helpers. Offline country lookup (point-in-polygon on Natural Earth borders)
 * and great-circle arcs. No coordinates are sent anywhere. */
(function (global) {
  'use strict';

  const BORDERS_URL = 'https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json';
  let features = null;
  let loading = null;

  function bboxOfRings(rings) {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const r of rings) for (const [x, y] of r) {
      if (x < a) a = x; if (y < b) b = y; if (x > c) c = x; if (y > d) d = y;
    }
    return [a, b, c, d];
  }

  function loadCountries() {
    if (loading) return loading;
    loading = fetch(BORDERS_URL)
      .then((r) => r.json())
      .then((topo) => {
        const fc = global.topojson.feature(topo, topo.objects.countries);
        features = [];
        for (const f of fc.features) {
          const g = f.geometry;
          if (!g) continue;
          const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
          for (const rings of polys) features.push({ name: f.properties.name, rings, bbox: bboxOfRings([rings[0]]) });
        }
        return true;
      })
      .catch((e) => { console.warn('Country borders unavailable', e); features = []; return false; });
    return loading;
  }

  function inRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  const cache = new Map();
  function countryAt(lat, lng) {
    if (!features) return null;
    const key = `${lat.toFixed(2)},${lng.toFixed(2)}`;
    if (cache.has(key)) return cache.get(key);
    let found = null;
    for (const f of features) {
      const [a, b, c, d] = f.bbox;
      if (lng < a || lng > c || lat < b || lat > d) continue;
      if (!inRing(lng, lat, f.rings[0])) continue;
      let hole = false;
      for (let k = 1; k < f.rings.length; k++) if (inRing(lng, lat, f.rings[k])) { hole = true; break; }
      if (!hole) { found = f.name; break; }
    }
    cache.set(key, found);
    return found;
  }

  /** Great-circle arc between two [lat,lng] points, longitudes unwrapped so Leaflet draws it continuously. */
  function greatCircle(a, b, n = 64) {
    const r = Math.PI / 180;
    const [la1, lo1, la2, lo2] = [a[0] * r, a[1] * r, b[0] * r, b[1] * r];
    const d = 2 * Math.asin(Math.sqrt(Math.sin((la2 - la1) / 2) ** 2 + Math.cos(la1) * Math.cos(la2) * Math.sin((lo2 - lo1) / 2) ** 2));
    if (d < 1e-6) return [a, b];
    const out = [];
    let prevLng = null;
    for (let i = 0; i <= n; i++) {
      const f = i / n;
      const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
      const x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
      const y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
      const z = A * Math.sin(la1) + B * Math.sin(la2);
      const lat = Math.atan2(z, Math.sqrt(x * x + y * y)) / r;
      let lng = Math.atan2(y, x) / r;
      if (prevLng != null) { while (lng - prevLng > 180) lng -= 360; while (lng - prevLng < -180) lng += 360; }
      prevLng = lng;
      out.push([lat, lng]);
    }
    return out;
  }

  global.Geo = { loadCountries, countryAt, greatCircle, ready: () => !!(features && features.length), features: () => features || [] };
})(typeof window !== 'undefined' ? window : globalThis);
