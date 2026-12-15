/* Footprints: place names and place types from OpenStreetMap (Nominatim), used only with the user's consent.
 * Results are cached on this device (localStorage) so each place is looked up once. */
(function (global) {
  'use strict';

  const CACHE_KEY = 'footprints.placeNames.v1';
  const CONSENT_KEY = 'footprints.namesConsent';
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { cache = {}; }
  const save = () => { try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (e) { /* storage full or blocked */ } };

  const key = (lat, lng) => `${lat.toFixed(3)},${lng.toFixed(3)}`;
  const cityKey = (lat, lng) => `c:${lat.toFixed(2)},${lng.toFixed(2)}`;

  // OpenStreetMap category/type -> friendly kind of place
  const KINDS = {
    office: 'Office', company: 'Office', coworking_space: 'Coworking space', it: 'Office', government: 'Government office',
    cafe: 'Café', restaurant: 'Restaurant', fast_food: 'Restaurant', food_court: 'Food court', bar: 'Bar', pub: 'Pub',
    fuel: 'Petrol station', charging_station: 'EV charger', parking: 'Parking',
    hospital: 'Hospital', clinic: 'Clinic', doctors: 'Clinic', dentist: 'Dentist', pharmacy: 'Pharmacy',
    school: 'School', college: 'College', university: 'University', library: 'Library', kindergarten: 'School',
    place_of_worship: 'Place of worship', bank: 'Bank', atm: 'ATM', post_office: 'Post office',
    cinema: 'Cinema', theatre: 'Theatre', fitness_centre: 'Gym', sports_centre: 'Sports centre', stadium: 'Stadium',
    park: 'Park', garden: 'Garden', playground: 'Playground', beach: 'Beach',
    mall: 'Mall', supermarket: 'Supermarket', department_store: 'Store', marketplace: 'Market', convenience: 'Shop',
    hotel: 'Hotel', guest_house: 'Guest house', hostel: 'Hostel', motel: 'Hotel', apartment: 'Holiday flat',
    aerodrome: 'Airport', terminal: 'Airport', station: 'Station', halt: 'Station', bus_station: 'Bus station', subway_entrance: 'Metro',
    attraction: 'Attraction', museum: 'Museum', viewpoint: 'Viewpoint', zoo: 'Zoo',
    apartments: 'Residential building', residential: 'Residential area', house: 'Residential area', detached: 'Residential area',
    commercial: 'Commercial area', industrial: 'Industrial area', retail: 'Shopping area',
  };

  function toEntry(j) {
    const a = j.address || {};
    const area = a.suburb || a.neighbourhood || a.quarter || a.city_district || a.village || a.town || '';
    const city = a.city || a.town || a.village || a.county || a.state || '';
    const kind = (j.category === 'office' && 'Office') || KINDS[j.type] || KINDS[j.category] || null;
    const name = j.name && j.name !== area && j.name !== city ? j.name : null;
    const near = area || city;
    let label;
    if (name && kind && !/area$/.test(kind)) label = `${name} · ${kind}`;
    else if (name) label = near ? `${name}, ${near}` : name;
    else if (kind) label = near ? `${kind} · ${near}` : kind;
    else label = [a.road, near].filter(Boolean).join(', ') || city || null;
    return { label, name, kind, area, city };
  }

  async function nominatim(lat, lng, zoom) {
    const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=${zoom}&lat=${lat.toFixed(5)}&lon=${lng.toFixed(5)}`;
    const r = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!r.ok) throw new Error(`Nominatim ${r.status}`);
    return r.json();
  }

  let lastCall = 0;
  async function politeWait() {
    // Nominatim usage policy: at most 1 request per second.
    const wait = lastCall + 1100 - Date.now();
    if (wait > 0) await new Promise((ok) => setTimeout(ok, wait));
    lastCall = Date.now();
  }

  async function lookup(lat, lng, cityOnly) {
    const k = cityOnly ? cityKey(lat, lng) : key(lat, lng);
    if (cache[k]) return cache[k];
    await politeWait();
    try {
      const j = await nominatim(lat, lng, cityOnly ? 10 : 18);
      const e = toEntry(j);
      cache[k] = cityOnly ? { city: e.city || e.area || null } : e;
      save();
      return cache[k];
    } catch (err) {
      console.warn('Place lookup failed', err);
      return null;
    }
  }

  global.Names = {
    get: (lat, lng) => cache[key(lat, lng)] || null,
    getCity: (lat, lng) => (cache[cityKey(lat, lng)] || {}).city || null,
    lookup,
    consent: () => { try { return localStorage.getItem(CONSENT_KEY); } catch (e) { return null; } },
    setConsent: (v) => { try { localStorage.setItem(CONSENT_KEY, v); } catch (e) { /* ignore */ } },
  };
})(window);
