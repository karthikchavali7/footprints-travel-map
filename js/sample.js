/* Footprints: generates a made-up traveller's history in the Android Timeline.json format,
 * so the sample goes through exactly the same parser as real data. */
(function (global) {
  'use strict';

  function rng(seed) {
    return function () {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const CITIES = {
    blr: { tz: 330, airport: [13.1986, 77.7066], station: [12.9781, 77.5695], center: [12.9716, 77.5946] },
    bom: { tz: 330, airport: [19.0896, 72.8656], station: [18.9398, 72.8355], center: [19.076, 72.8777] },
    goi: { tz: 330, airport: [15.3808, 73.8314], station: [15.2993, 74.124], center: [15.4909, 73.8278] },
    del: { tz: 330, airport: [28.5562, 77.1], station: [28.6428, 77.2197], center: [28.6139, 77.209] },
    maa: { tz: 330, airport: [12.9941, 80.1709], station: [13.0827, 80.2707], center: [13.0827, 80.2707] },
    mys: { tz: 330, airport: null, station: [12.3164, 76.6457], center: [12.3051, 76.6551] },
    cok: { tz: 330, airport: [10.152, 76.4019], station: [9.9696, 76.2906], center: [9.9312, 76.2673] },
    hyd: { tz: 330, airport: [17.2403, 78.4294], station: [17.4344, 78.5013], center: [17.385, 78.4867] },
    sin: { tz: 480, airport: [1.3644, 103.9915], station: null, center: [1.2834, 103.8607] },
    lhr: { tz: 0, airport: [51.47, -0.4543], station: null, center: [51.5074, -0.1278] },
    tyo: { tz: 540, airport: [35.5494, 139.7798], station: null, center: [35.6762, 139.6503] },
  };

  const HOME = [12.9784, 77.6408];
  const WORK = [12.9352, 77.6245];
  const LOCAL = {
    cafe: [12.9719, 77.6412], gym: [12.9698, 77.6499], park: [12.9763, 77.5929],
    mall: [12.9592, 77.6974], lake: [12.9352, 77.6646], fuel: [12.9655, 77.6408],
  };

  const NAMES = {
    'sample-home': 'Home', 'sample-work': 'Office · Koramangala', 'sample-cafe': 'Corner café, Indiranagar',
    'sample-gym': 'Gym', 'sample-park': 'Cubbon Park', 'sample-mall': 'Phoenix Marketcity',
    'sample-lake': 'Bellandur Lake trail', 'sample-lunch': 'Lunch spots near the office', 'sample-fuel': 'Petrol pump · 100 Feet Road',
    'sample-hotel-bom': 'Hotel · Mumbai', 'sample-hotel-goi': 'Beach stay · Goa', 'sample-hotel-del': 'Hotel · New Delhi',
    'sample-hotel-maa': 'Hotel · Chennai', 'sample-hotel-mys': 'Guesthouse · Mysuru', 'sample-hotel-cok': 'Homestay · Kochi',
    'sample-hotel-hyd': 'Hotel · Hyderabad', 'sample-hotel-sin': 'Hotel · Singapore', 'sample-hotel-lhr': 'Hotel · London',
    'sample-hotel-tyo': 'Hotel · Tokyo',
  };

  // [start date, city, nights, mode to get there]
  const TRAVEL = [
    ['2025-02-13', 'bom', 3, 'FLYING'], ['2025-04-10', 'goi', 4, 'FLYING'], ['2025-06-07', 'mys', 1, 'IN_TRAIN'],
    ['2025-08-14', 'sin', 5, 'FLYING'], ['2025-10-23', 'del', 3, 'FLYING'], ['2025-12-19', 'maa', 2, 'IN_BUS'],
    ['2026-03-05', 'lhr', 7, 'FLYING'], ['2026-06-11', 'hyd', 2, 'FLYING'], ['2026-08-20', 'cok', 3, 'IN_TRAIN'],
    ['2026-10-08', 'tyo', 6, 'FLYING'],
  ];

  function generate() {
    const r = rng(20251);
    const segs = [];
    const toRad = (d) => (d * Math.PI) / 180;
    const hav = (a, b) => {
      const s = Math.sin(toRad(b[0] - a[0]) / 2) ** 2 + Math.cos(toRad(a[0])) * Math.cos(toRad(b[0])) * Math.sin(toRad(b[1] - a[1]) / 2) ** 2;
      return 2 * 6371 * Math.asin(Math.sqrt(s));
    };
    const ll = (p) => `${p[0].toFixed(7)}°, ${p[1].toFixed(7)}°`;
    const iso = (ms, tz) => {
      const d = new Date(ms + tz * 60000).toISOString().slice(0, 19);
      const sign = tz >= 0 ? '+' : '-', a = Math.abs(tz);
      return `${d}.000${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
    };
    const jitter = (p, m) => [p[0] + (r() - 0.5) * m, p[1] + (r() - 0.5) * m];

    let clock = Date.parse('2025-01-01T00:00:00+05:30');
    let tz = 330;
    let here = HOME, hereId = 'sample-home', hereSem = 'HOME', hereSince = clock;

    function closeVisit(until) {
      if (until - hereSince > 5 * 60000) {
        segs.push({
          startTime: iso(hereSince, tz), endTime: iso(until, tz), startTimeTimezoneUtcOffsetMinutes: tz,
          visit: { hierarchyLevel: 0, probability: 0.9, topCandidate: { placeId: hereId, semanticType: hereSem, probability: 0.85, placeLocation: { latLng: ll(here) } } },
        });
      }
    }
    function move(to, toId, toSem, type, speedKmh, newTz) {
      closeVisit(clock);
      const flight = type === 'FLYING';
      const straight = hav(here, to);
      const km = flight ? straight : straight * (1.25 + r() * 0.15);
      const mins = flight ? 45 + (km / speedKmh) * 60 : Math.max(4, (km / speedKmh) * 60 * (0.85 + r() * 0.3));
      const st = clock, et = clock + mins * 60000;
      segs.push({
        startTime: iso(st, tz), endTime: iso(et, newTz ?? tz), startTimeTimezoneUtcOffsetMinutes: tz,
        activity: { start: { latLng: ll(here) }, end: { latLng: ll(to) }, distanceMeters: Math.round(km * 1000), probability: 0.9, topCandidate: { type, probability: 0.8 } },
      });
      if (!flight) {
        const n = Math.max(3, Math.min(14, Math.round(km / 2)));
        const pts = [];
        const wob = Math.min(0.02, km / 400);
        for (let i = 1; i < n; i++) {
          const f = i / n;
          const p = jitter([here[0] + (to[0] - here[0]) * f, here[1] + (to[1] - here[1]) * f], wob);
          pts.push({ point: ll(p), time: iso(st + (et - st) * f, tz) });
        }
        segs.push({ startTime: iso(st, tz), endTime: iso(et, tz), timelinePath: pts });
      }
      clock = et;
      if (newTz != null) tz = newTz;
      here = to; hereId = toId; hereSem = toSem; hereSince = clock;
    }
    const at = (dayMs, h) => dayMs + h * 3.6e6; // dayMs = local midnight in ms (absolute)
    const wait = (until) => { if (until > clock) clock = until; };

    const travelByDate = new Map();
    for (const [d, city, nights, mode] of TRAVEL) travelByDate.set(d, { city, nights, mode });

    const end = Date.parse('2026-11-30T23:59:00+05:30');
    let day = Date.parse('2025-01-01T00:00:00+05:30');
    while (day < end) {
      const dateStr = new Date(day + 330 * 60000).toISOString().slice(0, 10);
      const dow = new Date(day + 330 * 60000).getUTCDay();
      const trip = travelByDate.get(dateStr);

      if (trip) {
        const C = CITIES[trip.city], B = CITIES.blr;
        const hotelId = `sample-hotel-${trip.city}`;
        const hotel = jitter(C.center, 0.02);
        const fly = trip.mode === 'FLYING';
        wait(at(day, 6 + r() * 3));
        // there
        if (fly) {
          move(B.airport, 'sample-blr-air', 'UNKNOWN', 'IN_TAXI', 35);
          wait(clock + 90 * 60000);
          const startTz = tz;
          move(C.airport, `sample-air-${trip.city}`, 'UNKNOWN', 'FLYING', 780, C.tz);
          // local midnight shift so wall-clock stays plausible abroad
          day += (C.tz - startTz) * -60000;
          move(hotel, hotelId, 'UNKNOWN', 'IN_TAXI', 30);
        } else {
          move(B.station, 'sample-blr-stn', 'UNKNOWN', 'IN_PASSENGER_VEHICLE', 22);
          wait(clock + 30 * 60000);
          move(C.station, `sample-stn-${trip.city}`, 'UNKNOWN', trip.mode, trip.mode === 'IN_TRAIN' ? 65 : 50);
          move(hotel, hotelId, 'UNKNOWN', 'IN_PASSENGER_VEHICLE', 20);
        }
        // days at destination
        for (let k = 0; k < trip.nights; k++) {
          const d0 = day + (k + 1) * 86400000;
          wait(at(d0, 9 + r() * 2));
          for (let s = 0; s < 2 + Math.floor(r() * 3); s++) {
            const spot = jitter(C.center, 0.08);
            const walk = r() < 0.55;
            const transit = trip.city === 'tyo' || trip.city === 'lhr' || trip.city === 'sin' ? 'IN_SUBWAY' : 'IN_PASSENGER_VEHICLE';
            const near = walk ? jitter(here, 0.025) : spot;
            move(near, `sample-spot-${trip.city}-${k}-${s}`, 'UNKNOWN', walk ? 'WALKING' : r() < 0.5 ? transit : 'IN_TAXI', walk ? 4.5 : 22);
            wait(clock + (40 + r() * 120) * 60000);
          }
          move(hotel, hotelId, 'UNKNOWN', 'IN_TAXI', 22);
        }
        // back
        const back = day + (trip.nights + 1) * 86400000;
        wait(at(back, 10 + r() * 4));
        if (fly) {
          move(C.airport, `sample-air-${trip.city}`, 'UNKNOWN', 'IN_TAXI', 30);
          wait(clock + 120 * 60000);
          const startTz = tz;
          move(B.airport, 'sample-blr-air', 'UNKNOWN', 'FLYING', 780, 330);
          day -= (330 - startTz) * 60000;
          move(HOME, 'sample-home', 'HOME', 'IN_TAXI', 35);
        } else {
          move(C.station, `sample-stn-${trip.city}`, 'UNKNOWN', 'IN_PASSENGER_VEHICLE', 20);
          move(B.station, 'sample-blr-stn', 'UNKNOWN', trip.mode, trip.mode === 'IN_TRAIN' ? 65 : 50);
          move(HOME, 'sample-home', 'HOME', 'IN_PASSENGER_VEHICLE', 22);
        }
        day = Date.parse(new Date(back + 330 * 60000).toISOString().slice(0, 10) + 'T00:00:00+05:30') + 86400000;
        continue;
      }

      if (dow >= 1 && dow <= 5 && r() > 0.06) {
        // commute
        wait(at(day, 8.3 + r() * 1.2));
        const c = r();
        const mode = c < 0.55 ? 'IN_PASSENGER_VEHICLE' : c < 0.8 ? 'IN_BUS' : c < 0.93 ? 'IN_SUBWAY' : 'CYCLING';
        const sp = { IN_PASSENGER_VEHICLE: 18, IN_BUS: 14, IN_SUBWAY: 28, CYCLING: 15 }[mode];
        move(WORK, 'sample-work', 'WORK', mode, sp);
        if (r() < 0.35) {
          wait(at(day, 13 + r()));
          move(jitter(WORK, 0.01), 'sample-lunch', 'UNKNOWN', 'WALKING', 4.5);
          wait(clock + 45 * 60000);
          move(WORK, 'sample-work', 'WORK', 'WALKING', 4.5);
        }
        wait(at(day, 18 + r() * 1.5));
        if (r() < 0.3) {
          move(LOCAL.gym, 'sample-gym', 'UNKNOWN', mode, sp);
          wait(clock + 70 * 60000);
          move(HOME, 'sample-home', 'HOME', 'WALKING', 4.5);
        } else {
          if (mode === 'IN_PASSENGER_VEHICLE' && r() < 0.12) { move(LOCAL.fuel, 'sample-fuel', 'UNKNOWN', mode, sp); wait(clock + (6 + r() * 6) * 60000); }
          move(HOME, 'sample-home', 'HOME', mode, sp);
        }
        if (r() < 0.25) {
          wait(at(day, 20 + r()));
          move(LOCAL.cafe, 'sample-cafe', 'UNKNOWN', 'WALKING', 4.5);
          wait(clock + 50 * 60000);
          move(HOME, 'sample-home', 'HOME', 'WALKING', 4.5);
        }
      } else if (dow === 0 || dow === 6) {
        if (r() < 0.5) {
          wait(at(day, 6.5 + r()));
          const dest = r() < 0.5 ? ['park', LOCAL.park] : ['lake', LOCAL.lake];
          move(dest[1], `sample-${dest[0]}`, 'UNKNOWN', 'CYCLING', 16);
          wait(clock + 60 * 60000);
          move(HOME, 'sample-home', 'HOME', 'CYCLING', 16);
        }
        if (r() < 0.45) {
          wait(at(day, 16 + r() * 2));
          move(LOCAL.mall, 'sample-mall', 'UNKNOWN', r() < 0.7 ? 'IN_PASSENGER_VEHICLE' : 'IN_TAXI', 20);
          wait(clock + 150 * 60000);
          move(HOME, 'sample-home', 'HOME', 'IN_PASSENGER_VEHICLE', 20);
        }
      }
      day += 86400000;
    }
    closeVisit(end);
    return { semanticSegments: segs };
  }

  global.Sample = { generate, NAMES };
})(typeof window !== 'undefined' ? window : globalThis);
