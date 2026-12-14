# Footprints: your Google Timeline, mapped

A private, browser-only dashboard for your Google Maps Timeline / Location History.
Open `index.html` in Chrome, Edge or Firefox. You don't need a build step or a server.

## What it shows
- **Map** (dark basemap): routes colored by transport mode, flights as great-circle arcs (dashed), places sized by time spent, and an optional heatmap. You can filter by mode and by year.
- **Headline stats**: distance, times around the Earth, CO₂e, countries, flights, places and time on the move.
- **By transport mode**: km, trips, time and CO₂e for each mode.
- **Carbon footprint**: share by mode, tree-year equivalent, CO₂ avoided by walking and cycling, and the saving you would make by switching car travel to train. You can change the car type and the number of people per car.
- **Distance by month**, **weekday × hour rhythm**, **highlights** (longest flight, farthest from home…), **countries** and **top places**.

## Getting your data
Google has no API for Timeline data, which is now stored on your phone, so you need to export it:
- **Android**: Settings → Location → Location services → Timeline → *Export Timeline data* (`Timeline.json`)
- **iPhone**: Google Maps → profile → Your Timeline → ⋯ → Location & privacy settings → *Export Timeline data* (`location-history.json`)
- **Old Google Takeout**: the `.zip` file, the `Semantic Location History/**.json` files, or `Records.json`

## Privacy
All parsing happens in the browser tab. The only network requests are for map tiles, the libraries (Leaflet, JSZip, topojson) and a world-borders file.
**Look up place names** is optional. It sends the coordinates of your top places to OpenStreetMap Nominatim, and it asks you first.

## CO₂ method
The factors are kg CO₂e per passenger-km, roughly following the UK DESNZ 2024 conversion factors (see `js/emissions.js`).
Flights include radiative forcing and an 8% routing uplift. Treat the results as estimates.

## Files
| File | Purpose |
|---|---|
| `js/parsers.js` | Detects and normalizes all 4 export formats |
| `js/emissions.js` | CO₂e factors |
| `js/geo.js` | Offline country lookup and great-circle arcs |
| `js/charts.js` | SVG charts and tooltips |
| `js/sample.js` | Sample data generator (made-up traveller) |
| `js/app.js` | Map, stats and UI |

Add `?sample` to the URL to open the app with sample data.
