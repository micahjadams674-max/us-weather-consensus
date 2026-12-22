# US Weather Consensus

Live site: https://micahjadams674-max.github.io/us-weather-consensus/

A free, mobile-first static weather dashboard. Middletown, DE (19709) is the default, with a dropdown for 15 US cities and a city / ZIP code search. Any other US 5-digit ZIP code is located with the U.S. Census Bureau ZCTA Gazetteer and its forecast is loaded live from the National Weather Service API in the visitor's browser (with the nearest tracked city as a fallback).

## Data sources (100% U.S. Government public domain)

- NWS Official 7-day forecast, NWS Hourly forecast, NWS raw forecast grid (NDFD): https://api.weather.gov
- NWS active alerts and station observations: https://api.weather.gov
- NOAA NEXRAD radar loops (KDOX Dover, DE and national CONUS): https://radar.weather.gov
- ZIP code center points: U.S. Census Bureau 2024 ZCTA Gazetteer (location lookup only)

No Open-Meteo, no commercial weather APIs, and no AI in the refresh pipeline. `scripts/fetch_weather.py` is plain deterministic Python (standard library + Pillow).

## Automatic refresh

`.github/workflows/update-weather.yml` runs at about 6:00 AM and 1:00 PM Eastern Time every day (cron fires at 10, 11, 17 and 18 UTC and a check keeps only the run that is 06:00 or 13:00 in America/New_York, so it stays correct through daylight saving time). It also runs on every push to `main` and on manual "Run workflow". GitHub scheduled runs can start several minutes late.

## Layout

- `site/` - the static site deployed to GitHub Pages
- `scripts/fetch_weather.py` - fetches data and radar loops into `site/`
- `data/zcta.json` - source Census ZIP table (copied to `site/data/zcta.json`)
