/* Footprints: CO2e estimates, in kg CO2e per passenger-km.
 * Values roughly follow the UK DESNZ / DEFRA greenhouse-gas conversion factors (2024).
 * Flights include radiative forcing and an 8% uplift for non-direct routing. */
(function (global) {
  'use strict';

  const FACTORS = {
    taxi: 0.149,
    motorcycle: 0.114,
    bus: 0.102,      // local bus
    coach: 0.027,    // long-distance coach (bus trips > 80 km)
    train: 0.035,    // national rail
    subway: 0.028,
    tram: 0.029,
    ferry: 0.019,    // foot passenger
    walk: 0, cycle: 0, sail: 0, other: 0,
  };

  const settings = { carPerKm: 0.17, occupancy: 1 };

  function flightFactor(km) {
    if (km < 500) return 0.246;   // domestic
    if (km < 3700) return 0.151;  // short-haul economy
    return 0.148;                 // long-haul economy
  }

  function tripKg(trip) {
    const km = trip.km || 0;
    switch (trip.sub) {
      case 'flight': return km * 1.08 * flightFactor(km);
      case 'car': return (km * settings.carPerKm) / settings.occupancy;
      default: return km * (FACTORS[trip.sub] ?? 0);
    }
  }

  global.Emissions = { FACTORS, settings, tripKg, flightFactor };
})(typeof window !== 'undefined' ? window : globalThis);
