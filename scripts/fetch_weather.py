#!/usr/bin/env python3
"""US Weather Consensus - static site data fetcher (GitHub Pages).

100% deterministic Python (standard library + Pillow). No AI, no third-party
weather APIs. Every weather value comes from U.S. Government public-domain
NOAA / National Weather Service sources:

  * api.weather.gov  /points                      -> forecast office + grid
  * api.weather.gov  forecast                     -> NWS Official 7-day forecast
  * api.weather.gov  forecast/hourly              -> NWS Hourly forecast
  * api.weather.gov  gridpoints/{office}/{x},{y}  -> NWS raw digital grid (NDFD)
  * api.weather.gov  alerts/active?point=         -> live NWS alerts
  * api.weather.gov  stations/.../observations    -> latest NWS station observation
  * radar.weather.gov ridge loops                 -> KDOX Dover DE + CONUS radar

Outputs (into site/):
  site/data/weather.json
  site/radar/kdox_loop.gif, site/radar/conus_loop.gif
"""
from __future__ import annotations

import io
import json
import math
import re
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parent.parent
SITE = ROOT / "site"
DATA_OUT = SITE / "data" / "weather.json"
RADAR_DIR = SITE / "radar"
ET = ZoneInfo("America/New_York")

UA = "(USWeatherConsensusSite/1.0; +https://github.com/micahjadams674-max/us-weather-consensus)"
HEADERS = {"User-Agent": UA, "Accept": "application/geo+json, application/json"}

DEFAULT_ZIP = "19709"

CITIES = [
    {"zip": "19709", "city": "Middletown", "state": "DE", "lat": 39.4496, "lon": -75.7163, "tz": "America/New_York", "tzLabel": "ET"},
    {"zip": "19103", "city": "Philadelphia", "state": "PA", "lat": 39.9526, "lon": -75.1652, "tz": "America/New_York", "tzLabel": "ET"},
    {"zip": "10001", "city": "New York", "state": "NY", "lat": 40.7128, "lon": -74.0060, "tz": "America/New_York", "tzLabel": "ET"},
    {"zip": "20001", "city": "Washington", "state": "DC", "lat": 38.9072, "lon": -77.0369, "tz": "America/New_York", "tzLabel": "ET"},
    {"zip": "02108", "city": "Boston", "state": "MA", "lat": 42.3601, "lon": -71.0589, "tz": "America/New_York", "tzLabel": "ET"},
    {"zip": "33101", "city": "Miami", "state": "FL", "lat": 25.7617, "lon": -80.1918, "tz": "America/New_York", "tzLabel": "ET"},
    {"zip": "30303", "city": "Atlanta", "state": "GA", "lat": 33.7490, "lon": -84.3880, "tz": "America/New_York", "tzLabel": "ET"},
    {"zip": "60601", "city": "Chicago", "state": "IL", "lat": 41.8781, "lon": -87.6298, "tz": "America/Chicago", "tzLabel": "CT"},
    {"zip": "75201", "city": "Dallas", "state": "TX", "lat": 32.7767, "lon": -96.7970, "tz": "America/Chicago", "tzLabel": "CT"},
    {"zip": "77002", "city": "Houston", "state": "TX", "lat": 29.7604, "lon": -95.3698, "tz": "America/Chicago", "tzLabel": "CT"},
    {"zip": "80202", "city": "Denver", "state": "CO", "lat": 39.7392, "lon": -104.9903, "tz": "America/Denver", "tzLabel": "MT"},
    {"zip": "85004", "city": "Phoenix", "state": "AZ", "lat": 33.4484, "lon": -112.0740, "tz": "America/Phoenix", "tzLabel": "MST"},
    {"zip": "98101", "city": "Seattle", "state": "WA", "lat": 47.6062, "lon": -122.3321, "tz": "America/Los_Angeles", "tzLabel": "PT"},
    {"zip": "90012", "city": "Los Angeles", "state": "CA", "lat": 34.0522, "lon": -118.2437, "tz": "America/Los_Angeles", "tzLabel": "PT"},
    {"zip": "94102", "city": "San Francisco", "state": "CA", "lat": 37.7749, "lon": -122.4194, "tz": "America/Los_Angeles", "tzLabel": "PT"},
]

# First 3 digits of a ZIP -> nearest tracked city ZIP (same table as the original dashboard).
ZIP3_RANGES = [
    (5, 5, "10001"), (6, 9, "33101"),
    (10, 27, "02108"), (28, 29, "10001"),
    (30, 59, "02108"),
    (60, 89, "10001"),
    (100, 149, "10001"),
    (150, 168, "19103"),
    (169, 169, "10001"),
    (170, 196, "19103"),
    (197, 199, "19709"),
    (200, 268, "20001"),
    (270, 299, "30303"),
    (300, 319, "30303"),
    (320, 349, "33101"),
    (350, 399, "30303"),
    (400, 427, "60601"),
    (430, 567, "60601"),
    (570, 599, "80202"),
    (600, 658, "60601"),
    (660, 679, "75201"),
    (680, 693, "80202"),
    (700, 714, "77002"),
    (716, 769, "75201"),
    (770, 789, "77002"),
    (790, 799, "75201"),
    (800, 831, "80202"),
    (832, 838, "98101"),
    (840, 847, "80202"),
    (850, 884, "85004"),
    (889, 898, "90012"),
    (900, 935, "90012"),
    (936, 961, "94102"),
    (970, 999, "98101"),
]


def log(*a):
    print(*a, flush=True)


def http_get(url, accept=None, timeout=30, retries=3):
    headers = dict(HEADERS)
    if accept:
        headers["Accept"] = accept
    last = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read()
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (400, 404):
                break
        except Exception as e:  # noqa: BLE001
            last = e
        time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"GET {url} failed: {last}")


def get_json(url):
    return json.loads(http_get(url).decode("utf-8"))


def c_to_f(c):
    return None if c is None else c * 9 / 5 + 32


def kmh_to_mph(k):
    return None if k is None else k * 0.621371


def r0(v):
    return None if v is None else int(round(v))


def r1(v):
    return None if v is None else round(v, 1)


def r2(v):
    return None if v is None else round(v, 2)


def compass(deg):
    if deg is None:
        return None
    dirs = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"]
    return dirs[int((deg % 360) / 22.5 + 0.5) % 16]


def parse_wind(s):
    """'5 mph' or '5 to 10 mph' -> max mph."""
    if not s:
        return None
    nums = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", s)]
    return max(nums) if nums else None


def haversine_mi(lat1, lon1, lat2, lon2):
    r = 3958.8
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp = p2 - p1
    dl = math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(a))


def et_stamp(dt=None):
    dt = (dt or datetime.now(timezone.utc)).astimezone(ET)
    return dt.strftime("%a, %b %-d, %Y at %-I:%M %p ET")


def local_stamp(iso, tz, label):
    if not iso:
        return None
    dt = datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(tz)
    return dt.strftime("%b %-d, %-I:%M %p ") + label


# ---------------------------------------------------------------- gridpoint

_DUR = re.compile(r"^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$")


def parse_duration_hours(s):
    m = _DUR.match(s)
    if not m:
        return 1
    d, h, mi = (int(x) if x else 0 for x in m.groups())
    return max(1, d * 24 + h + (1 if mi else 0))


def expand_grid(series):
    """NWS gridpoint series -> {hour_start_utc_iso: value}."""
    out = {}
    if not series:
        return out
    for item in series.get("values", []):
        vt = item.get("validTime", "")
        val = item.get("value")
        if val is None or "/" not in vt:
            continue
        start_s, dur_s = vt.split("/", 1)
        start = datetime.fromisoformat(start_s).astimezone(timezone.utc)
        for i in range(parse_duration_hours(dur_s)):
            t = start + timedelta(hours=i)
            out[t.strftime("%Y-%m-%dT%H:00Z")] = val
    return out


def expand_grid_durations(series):
    out = {}
    if not series:
        return out
    for item in series.get("values", []):
        vt = item.get("validTime", "")
        if "/" not in vt:
            continue
        start_s, dur_s = vt.split("/", 1)
        start = datetime.fromisoformat(start_s).astimezone(timezone.utc)
        n = parse_duration_hours(dur_s)
        for i in range(n):
            out[(start + timedelta(hours=i)).strftime("%Y-%m-%dT%H:00Z")] = n
    return out


def grid_period_values(series):
    """Keep max/min temperature periods with their local start time."""
    res = []
    if not series:
        return res
    for item in series.get("values", []):
        if item.get("value") is None or "/" not in item.get("validTime", ""):
            continue
        start_s, dur_s = item["validTime"].split("/", 1)
        res.append((datetime.fromisoformat(start_s), parse_duration_hours(dur_s), item["value"]))
    return res


# ---------------------------------------------------------------- city

def fetch_observation(stations_url, lat, lon, tz, tz_label):
    try:
        feats = get_json(stations_url).get("features", [])
    except Exception as e:  # noqa: BLE001
        return None, f"stations: {e}"
    stations = []
    for st in feats:
        sp = st.get("properties", {})
        coords = (st.get("geometry") or {}).get("coordinates") or [None, None]
        if sp.get("stationIdentifier") and coords[0] is not None:
            stations.append((haversine_mi(lat, lon, coords[1], coords[0]), sp["stationIdentifier"], sp.get("name")))
    stations.sort(key=lambda s: s[0])
    for dist, sid, sname in stations[:6]:
        try:
            op = get_json(f"https://api.weather.gov/stations/{sid}/observations/latest").get("properties", {})
        except Exception:  # noqa: BLE001
            continue
        tc = (op.get("temperature") or {}).get("value")
        ts = op.get("timestamp")
        if tc is None or not ts:
            continue
        obs_dt = datetime.fromisoformat(ts.replace("Z", "+00:00"))
        if (datetime.now(timezone.utc) - obs_dt).total_seconds() > 3 * 3600:
            continue

        def spd(key):
            m = op.get(key) or {}
            v = m.get("value")
            if v is None:
                return None
            u = m.get("unitCode", "")
            if "km_h" in u:
                return kmh_to_mph(v)
            if "m_s" in u:
                return v * 2.23694
            if "kn" in u:
                return v * 1.15078
            return v

        def tempf(key):
            v = (op.get(key) or {}).get("value")
            return c_to_f(v)

        rh = (op.get("relativeHumidity") or {}).get("value")
        return {
            "station": f"{sname} ({sid})" if sname else sid,
            "stationId": sid,
            "distanceMi": round(dist, 1),
            "timeIso": ts,
            "timeLocal": local_stamp(ts, tz, tz_label),
            "tempF": r0(c_to_f(tc)),
            "humidity": r0(rh),
            "dewpointF": r0(tempf("dewpoint")),
            "windMph": r0(spd("windSpeed")),
            "gustMph": r0(spd("windGust")),
            "windDir": compass((op.get("windDirection") or {}).get("value")),
            "sky": op.get("textDescription") or "",
        }, None
    return None, "no recent station observation"


def fetch_alerts(lat, lon, tz, tz_label):
    alerts = []
    data = get_json(f"https://api.weather.gov/alerts/active?point={lat:.4f},{lon:.4f}")
    for feat in data.get("features", []):
        ap = feat.get("properties", {})
        alerts.append({
            "event": ap.get("event"),
            "severity": ap.get("severity"),
            "urgency": ap.get("urgency"),
            "headline": ap.get("headline"),
            "areaDesc": ap.get("areaDesc"),
            "endsLocal": local_stamp(ap.get("ends") or ap.get("expires"), tz, tz_label),
            "description": (ap.get("description") or "")[:1500],
            "instruction": (ap.get("instruction") or "")[:800] or None,
            "sender": ap.get("senderName"),
            "url": feat.get("id"),
        })
    return alerts


def build_city(city):
    tz = ZoneInfo(city["tz"])
    tzl = city["tzLabel"]
    lat, lon = city["lat"], city["lon"]
    out = {
        "zip": city["zip"], "city": city["city"], "state": city["state"],
        "label": f'{city["city"]}, {city["state"]} ({city["zip"]})',
        "lat": lat, "lon": lon, "tz": city["tz"], "tzLabel": tzl,
        "errors": [],
    }
    pts = get_json(f"https://api.weather.gov/points/{lat:.4f},{lon:.4f}")["properties"]
    out["office"] = pts.get("gridId")
    out["radarStation"] = pts.get("radarStation")
    out["forecastOffice"] = f'https://www.weather.gov/{(pts.get("gridId") or "").lower()}/' if pts.get("gridId") else "https://www.weather.gov/"

    # --- hourly forecast
    hourly_props = get_json(pts["forecastHourly"])["properties"]
    out["hourlyIssued"] = local_stamp(hourly_props.get("updateTime") or hourly_props.get("updated"), tz, tzl)
    hourly = []
    for p in hourly_props.get("periods", [])[:48]:
        dt = datetime.fromisoformat(p["startTime"])
        t = p.get("temperature")
        if t is not None and p.get("temperatureUnit", "F") == "C":
            t = c_to_f(t)
        hourly.append({
            "iso": dt.isoformat(),
            "utcKey": dt.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:00Z"),
            "date": dt.astimezone(tz).strftime("%Y-%m-%d"),
            "hourLabel": dt.astimezone(tz).strftime("%-I %p").lower(),
            "dayLabel": dt.astimezone(tz).strftime("%a"),
            "tempF": r0(t),
            "rainPct": r0((p.get("probabilityOfPrecipitation") or {}).get("value")),
            "humidity": r0((p.get("relativeHumidity") or {}).get("value")),
            "dewpointF": r0(c_to_f((p.get("dewpoint") or {}).get("value"))),
            "windMph": r0(parse_wind(p.get("windSpeed"))),
            "windDir": p.get("windDirection"),
            "short": p.get("shortForecast"),
            "isDay": p.get("isDaytime"),
        })

    # --- official 7-day forecast
    daily_props = get_json(pts["forecast"])["properties"]
    out["officialIssued"] = local_stamp(daily_props.get("updateTime") or daily_props.get("updated"), tz, tzl)
    periods = daily_props.get("periods", [])
    days = []
    by_date = {}
    for p in periods:
        dt = datetime.fromisoformat(p["startTime"]).astimezone(tz)
        key = dt.strftime("%Y-%m-%d")
        if key not in by_date:
            by_date[key] = {"date": key, "dow": dt.strftime("%a"), "monDay": dt.strftime("%b %-d"),
                            "highF": None, "lowF": None, "rainPct": None, "wind": None, "windDir": None,
                            "shortDay": None, "shortNight": None, "detailDay": None, "detailNight": None,
                            "dayName": None, "nightName": None}
            days.append(by_date[key])
        d = by_date[key]
        pop = r0((p.get("probabilityOfPrecipitation") or {}).get("value"))
        if pop is not None:
            d["rainPct"] = pop if d["rainPct"] is None else max(d["rainPct"], pop)
        temp = p.get("temperature")
        if temp is not None and p.get("temperatureUnit", "F") == "C":
            temp = r0(c_to_f(temp))
        if p.get("isDaytime"):
            d["highF"] = temp
            d["shortDay"] = p.get("shortForecast")
            d["detailDay"] = p.get("detailedForecast")
            d["dayName"] = p.get("name")
            d["wind"] = p.get("windSpeed")
            d["windDir"] = p.get("windDirection")
        else:
            d["lowF"] = temp
            d["shortNight"] = p.get("shortForecast")
            d["detailNight"] = p.get("detailedForecast")
            d["nightName"] = p.get("name")
            if d["wind"] is None:
                d["wind"] = p.get("windSpeed")
                d["windDir"] = p.get("windDirection")
    out["daily"] = days[:8]

    # --- raw gridpoint (NDFD digital forecast)
    grid = None
    try:
        grid = get_json(pts["forecastGridData"])["properties"]
    except Exception as e:  # noqa: BLE001
        out["errors"].append(f"gridpoint: {e}")
    g_temp = g_pop = g_wind = g_gust = g_rh = g_sky = g_qpf = g_qpf_dur = {}
    if grid:
        out["gridIssued"] = local_stamp(grid.get("updateTime"), tz, tzl)
        g_temp = expand_grid(grid.get("temperature"))
        g_pop = expand_grid(grid.get("probabilityOfPrecipitation"))
        g_wind = expand_grid(grid.get("windSpeed"))
        g_gust = expand_grid(grid.get("windGust"))
        g_rh = expand_grid(grid.get("relativeHumidity"))
        g_sky = expand_grid(grid.get("skyCover"))
        g_qpf = expand_grid(grid.get("quantitativePrecipitation"))
        g_qpf_dur = expand_grid_durations(grid.get("quantitativePrecipitation"))
        max_periods = grid_period_values(grid.get("maxTemperature"))
        min_periods = grid_period_values(grid.get("minTemperature"))
        for d in out["daily"]:
            for start, _dur, val in max_periods:
                if start.astimezone(tz).strftime("%Y-%m-%d") == d["date"]:
                    d["gridHighF"] = r0(c_to_f(val))
            # NWS min temp period starts the evening before (e.g. 7 PM local) -> the low belongs to the next morning
            for start, _dur, val in min_periods:
                # NWS min-temperature periods start at ~7 PM local (or earlier on the issue day);
                # the overnight low is labeled with that evening's calendar date ("Tonight").
                low_date = start.astimezone(tz).strftime("%Y-%m-%d")
                if low_date == d["date"]:
                    d["gridLowF"] = r0(c_to_f(val))

    for h in hourly:
        k = h["utcKey"]
        h["gridTempF"] = r0(c_to_f(g_temp.get(k)))
        h["gridRainPct"] = r0(g_pop.get(k))
        h["gridWindMph"] = r0(kmh_to_mph(g_wind.get(k)))
        h["gridGustMph"] = r0(kmh_to_mph(g_gust.get(k)))
        h["gridHumidity"] = r0(g_rh.get(k))
        h["gridSkyPct"] = r0(g_sky.get(k))
        q = g_qpf.get(k)
        # QPF is a period total (usually 6 h); spread it evenly across the period's hours.
        h["gridQpfIn"] = (q / 25.4 / g_qpf_dur.get(k, 1)) if q is not None else None
        h.pop("utcKey", None)
    out["hourly"] = hourly

    # --- alerts
    try:
        out["alerts"] = fetch_alerts(lat, lon, tz, tzl)
    except Exception as e:  # noqa: BLE001
        out["alerts"] = []
        out["errors"].append(f"alerts: {e}")

    # --- observation
    obs = None
    if pts.get("observationStations"):
        obs, err = fetch_observation(pts["observationStations"], lat, lon, tz, tzl)
        if err:
            out["errors"].append(err)
    out["obs"] = obs

    # --- summaries
    def vals(rows, key):
        return [r[key] for r in rows if r.get(key) is not None]

    h24 = hourly[:24]
    h48 = hourly[:48]
    cur = hourly[0] if hourly else {}
    today = out["daily"][0] if out["daily"] else {}
    # today's low: tonight's low if present, else the lowest hourly temp in the next 24h
    today_low = today.get("lowF")
    if today_low is None:
        nxt = next((d for d in out["daily"][1:] if d.get("lowF") is not None), None)
        today_low = nxt["lowF"] if nxt else None
    today_high = today.get("highF")
    if today_high is None and vals(h24, "tempF"):
        today_high = max(vals(h24, "tempF"))

    out["today"] = {
        "highF": today_high,
        "lowF": today_low,
        "rainPct": today.get("rainPct") if today.get("rainPct") is not None else (max(vals(h24, "rainPct")) if vals(h24, "rainPct") else None),
        "wind": " ".join(x for x in [today.get("windDir"), today.get("wind")] if x) or None,
        "humidity": (obs or {}).get("humidity") if obs and obs.get("humidity") is not None else cur.get("humidity"),
        "short": today.get("shortDay") or today.get("shortNight"),
        "gridHighF": today.get("gridHighF"),
        "gridLowF": today.get("gridLowF"),
    }
    out["current"] = {
        "tempF": obs["tempF"] if obs and obs.get("tempF") is not None else cur.get("tempF"),
        "source": "observation" if obs and obs.get("tempF") is not None else "hourly forecast",
        "sky": (obs or {}).get("sky") or cur.get("short"),
        "windMph": obs["windMph"] if obs and obs.get("windMph") is not None else cur.get("windMph"),
        "windDir": obs["windDir"] if obs and obs.get("windDir") else cur.get("windDir"),
        "gustMph": obs.get("gustMph") if obs else None,
        "humidity": out["today"]["humidity"],
    }

    def window(rows):
        hourly_pop = max(vals(rows, "rainPct")) if vals(rows, "rainPct") else None
        grid_pop = max(vals(rows, "gridRainPct")) if vals(rows, "gridRainPct") else None
        pops = [x for x in (hourly_pop, grid_pop) if x is not None]
        spread = (max(pops) - min(pops)) if len(pops) == 2 else None
        diffs = [abs(r["tempF"] - r["gridTempF"]) for r in rows if r.get("tempF") is not None and r.get("gridTempF") is not None]
        qpf = sum(vals(rows, "gridQpfIn")) if vals(rows, "gridQpfIn") else None
        if spread is None:
            agreement = "Single product"
        elif spread <= 10 and (not diffs or sum(diffs) / len(diffs) <= 2):
            agreement = "High"
        elif spread <= 25:
            agreement = "Moderate"
        else:
            agreement = "Low"
        return {
            "hourlyPeakRainPct": hourly_pop,
            "gridPeakRainPct": grid_pop,
            "rainSpread": spread,
            "consensusRainPct": r0(sum(pops) / len(pops)) if pops else None,
            "hourlyHighF": max(vals(rows, "tempF")) if vals(rows, "tempF") else None,
            "hourlyLowF": min(vals(rows, "tempF")) if vals(rows, "tempF") else None,
            "gridHighF": max(vals(rows, "gridTempF")) if vals(rows, "gridTempF") else None,
            "gridLowF": min(vals(rows, "gridTempF")) if vals(rows, "gridTempF") else None,
            "avgTempDiffF": r1(sum(diffs) / len(diffs)) if diffs else None,
            "hourlyPeakWindMph": max(vals(rows, "windMph")) if vals(rows, "windMph") else None,
            "gridPeakWindMph": max(vals(rows, "gridWindMph")) if vals(rows, "gridWindMph") else None,
            "gridPeakGustMph": max(vals(rows, "gridGustMph")) if vals(rows, "gridGustMph") else None,
            "gridPrecipIn": r2(qpf),
            "agreement": agreement,
        }

    out["consensus"] = {"h24": window(h24), "h48": window(h48)}
    out["productsOk"] = sum([bool(hourly), bool(periods), bool(grid), obs is not None])
    return out


# ---------------------------------------------------------------- radar

def fetch_radar(candidates, out_path):
    last = "unknown"
    for station, label, url in candidates:
        try:
            raw = http_get(url, accept="image/gif,image/*", timeout=40)
            if len(raw) < 2000 or raw[:3] != b"GIF":
                last = f"{station}: not a GIF ({len(raw)} bytes)"
                continue
            from PIL import Image
            img = Image.open(io.BytesIO(raw))
            frames = getattr(img, "n_frames", 1)
            img.load()
            out_path.write_bytes(raw)
            return {"station": station, "label": label, "sourceUrl": url, "file": f"radar/{out_path.name}",
                    "width": img.width, "height": img.height, "frames": frames, "bytes": len(raw), "ok": True,
                    "fetchedAtEt": et_stamp()}
        except Exception as e:  # noqa: BLE001
            last = f"{station}: {e}"
    return {"ok": False, "error": f"radar fetch failed: {last}", "file": f"radar/{out_path.name}"}


def build_zip3_map():
    zmap = {}
    for a, b, z in ZIP3_RANGES:
        for n in range(a, b + 1):
            zmap[f"{n:03d}"] = z
    return zmap


def main():
    started = time.time()
    DATA_OUT.parent.mkdir(parents=True, exist_ok=True)
    RADAR_DIR.mkdir(parents=True, exist_ok=True)
    previous = None
    if DATA_OUT.exists():
        try:
            previous = json.loads(DATA_OUT.read_text())
        except Exception:  # noqa: BLE001
            previous = None
    prev_cities = {c["zip"]: c for c in (previous or {}).get("cities", [])}

    with ThreadPoolExecutor(max_workers=6) as ex:
        kdox_f = ex.submit(fetch_radar, [
            ("KDOX", "Dover AFB, DE (KDOX)", "https://radar.weather.gov/ridge/standard/KDOX_loop.gif"),
            ("KDIX", "Mt. Holly / Philadelphia (KDIX)", "https://radar.weather.gov/ridge/standard/KDIX_loop.gif"),
        ], RADAR_DIR / "kdox_loop.gif")
        conus_f = ex.submit(fetch_radar, [
            ("CONUS", "National CONUS", "https://radar.weather.gov/ridge/standard/CONUS_loop.gif"),
        ], RADAR_DIR / "conus_loop.gif")
        futs = [(c, ex.submit(build_city, c)) for c in CITIES]
        cities = []
        for c, f in futs:
            try:
                res = f.result()
                cities.append(res)
                log(f"OK   {res['label']}: products {res['productsOk']}/4, alerts {len(res['alerts'])}, errors {res['errors']}")
            except Exception as e:  # noqa: BLE001
                log(f"FAIL {c['city']}, {c['state']}: {e}")
                if c["zip"] in prev_cities:
                    stale = dict(prev_cities[c["zip"]])
                    stale["stale"] = True
                    cities.append(stale)
                    log(f"     kept previous data for {c['zip']}")
        kdox, conus = kdox_f.result(), conus_f.result()

    fresh = [c for c in cities if not c.get("stale")]
    if not any(c["zip"] == DEFAULT_ZIP for c in fresh) and DEFAULT_ZIP not in prev_cities:
        log("Default city Middletown, DE failed and no previous data; aborting.")
        return 1
    if len(fresh) < 8:
        log(f"Only {len(fresh)} cities refreshed; aborting to avoid publishing a degraded site.")
        return 1

    now = datetime.now(timezone.utc)
    payload = {
        "updatedAtEt": et_stamp(now),
        "updatedAtIso": now.isoformat(timespec="seconds"),
        "defaultZip": DEFAULT_ZIP,
        "citiesLoaded": len(cities),
        "citiesFresh": len(fresh),
        "sources": [
            {"name": "NWS Official Forecast (7-day)", "endpoint": "api.weather.gov/gridpoints/{office}/{x},{y}/forecast"},
            {"name": "NWS Hourly Forecast", "endpoint": "api.weather.gov/gridpoints/{office}/{x},{y}/forecast/hourly"},
            {"name": "NWS Raw Forecast Grid (NDFD digital data)", "endpoint": "api.weather.gov/gridpoints/{office}/{x},{y}"},
            {"name": "NWS Active Alerts", "endpoint": "api.weather.gov/alerts/active?point={lat},{lon}"},
            {"name": "NWS Station Observations", "endpoint": "api.weather.gov/stations/{id}/observations/latest"},
            {"name": "NOAA NEXRAD Radar loops (KDOX, CONUS)", "endpoint": "radar.weather.gov/ridge/standard/"},
        ],
        "radar": {"kdox": kdox, "conus": conus},
        "zip3Nearest": build_zip3_map(),
        "cities": cities,
    }
    DATA_OUT.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False))
    log(f"Wrote {DATA_OUT} ({DATA_OUT.stat().st_size} bytes) | {payload['updatedAtEt']} | fresh {len(fresh)}/{len(CITIES)} | {time.time() - started:.1f}s")
    log("KDOX radar:", kdox)
    log("CONUS radar:", conus)
    return 0


if __name__ == "__main__":
    sys.exit(main())
