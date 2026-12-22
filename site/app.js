/* US Weather Consensus — vanilla JS front end.
   Pre-generated data: data/weather.json (built by GitHub Actions from NOAA/NWS public-domain data).
   Any other US ZIP: located with the U.S. Census ZCTA table (data/zcta.json) and fetched live
   from api.weather.gov directly in the browser. No third-party weather services are used. */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var DATA = null;
  var ZCTA = null;
  var liveCache = {};
  var currentKey = null;

  // ---------------------------------------------------------------- utils
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function fmt(v, suffix, digits) {
    if (v == null || isNaN(v)) return "—";
    var n = digits ? Number(v).toFixed(digits) : Math.round(v);
    return n + (suffix || "");
  }
  function cToF(c) { return c == null ? null : c * 9 / 5 + 32; }
  function kmhToMph(k) { return k == null ? null : k * 0.621371; }
  function r0(v) { return v == null ? null : Math.round(v); }
  function compass(deg) {
    if (deg == null) return null;
    var d = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
    return d[Math.round((deg % 360) / 22.5) % 16];
  }
  function parseWind(s) {
    if (!s) return null;
    var m = String(s).match(/\d+(\.\d+)?/g);
    if (!m) return null;
    return Math.max.apply(null, m.map(Number));
  }
  function haversineMi(a, b, c, d) {
    var R = 3958.8, p1 = a * Math.PI / 180, p2 = c * Math.PI / 180;
    var dp = p2 - p1, dl = (d - b) * Math.PI / 180;
    var h = Math.sin(dp / 2) * Math.sin(dp / 2) + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return 2 * R * Math.asin(Math.sqrt(h));
  }
  function tzLabelFor(tz) {
    try {
      var parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date());
      var n = (parts.find(function (p) { return p.type === "timeZoneName"; }) || {}).value || "";
      var map = { EST: "ET", EDT: "ET", CST: "CT", CDT: "CT", MST: "MT", MDT: "MT", PST: "PT", PDT: "PT", AKST: "AKT", AKDT: "AKT", HST: "HT" };
      return map[n] || n;
    } catch (e) { return ""; }
  }
  function partsIn(iso, tz) {
    var d = new Date(iso);
    var o = {};
    new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", hour12: false, weekday: "short", minute: "2-digit" })
      .formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
    var hr = parseInt(o.hour, 10) % 24;
    return { date: o.year + "-" + o.month + "-" + o.day, hour: hr, weekday: o.weekday, minute: o.minute, month: o.month, day: o.day };
  }
  function hourLabel(h) { var s = h % 12 === 0 ? 12 : h % 12; return s + (h < 12 ? " am" : " pm"); }
  function localStamp(iso, tz, label) {
    if (!iso) return null;
    var p = partsIn(iso, tz);
    var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var h = p.hour % 12 === 0 ? 12 : p.hour % 12;
    return months[parseInt(p.month, 10) - 1] + " " + parseInt(p.day, 10) + ", " + h + ":" + p.minute + " " + (p.hour < 12 ? "AM" : "PM") + " " + (label || "");
  }
  function etStamp(iso) {
    var d = iso ? new Date(iso) : new Date();
    return d.toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).replace(/, (\d)/, " at $1") + " ET";
  }
  function icon(short, isDay) {
    var s = (short || "").toLowerCase();
    if (/thunder/.test(s)) return "⛈️";
    if (/snow|flurr|blizzard|sleet|ice|freezing|wintry/.test(s)) return "🌨️";
    if (/rain|shower|drizzle/.test(s)) return "🌧️";
    if (/fog|haze|mist/.test(s)) return "🌫️";
    if (/mostly cloudy|cloudy|overcast/.test(s)) return "☁️";
    if (/partly|mostly sunny|mostly clear/.test(s)) return isDay === false ? "🌙" : "⛅";
    if (/sunny|clear/.test(s)) return isDay === false ? "🌙" : "☀️";
    if (/wind/.test(s)) return "💨";
    return "🌤️";
  }
  function monDay(dateStr) {
    var m = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    var p = dateStr.split("-");
    return m[parseInt(p[1], 10) - 1] + " " + parseInt(p[2], 10);
  }
  function dowOf(dateStr) {
    var p = dateStr.split("-").map(Number);
    return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(Date.UTC(p[0], p[1] - 1, p[2], 12)).getUTCDay()];
  }

  // ---------------------------------------------------------------- live NWS (browser) for arbitrary ZIPs
  function getJSON(url) {
    return fetch(url, { headers: { "Accept": "application/geo+json" } }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status + " for " + url);
      return r.json();
    });
  }
  var DUR = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?$/;
  function durHours(s) {
    var m = DUR.exec(s || "");
    if (!m) return 1;
    var d = +(m[1] || 0), h = +(m[2] || 0), mi = +(m[3] || 0);
    return Math.max(1, d * 24 + h + (mi ? 1 : 0));
  }
  function utcKey(d) { return d.toISOString().slice(0, 13) + ":00Z"; }
  function expandGrid(series, durations) {
    var out = {};
    if (!series || !series.values) return out;
    series.values.forEach(function (it) {
      if (it.value == null || !it.validTime || it.validTime.indexOf("/") < 0) return;
      var sp = it.validTime.split("/"), start = new Date(sp[0]), n = durHours(sp[1]);
      for (var i = 0; i < n; i++) {
        var k = utcKey(new Date(start.getTime() + i * 3600000));
        out[k] = durations ? n : it.value;
      }
    });
    return out;
  }
  function gridPeriods(series) {
    var res = [];
    if (!series || !series.values) return res;
    series.values.forEach(function (it) {
      if (it.value == null || !it.validTime || it.validTime.indexOf("/") < 0) return;
      res.push([new Date(it.validTime.split("/")[0]), it.value]);
    });
    return res;
  }
  function speedMph(m) {
    if (!m || m.value == null) return null;
    var u = m.unitCode || "";
    if (u.indexOf("km_h") >= 0) return kmhToMph(m.value);
    if (u.indexOf("m_s") >= 0) return m.value * 2.23694;
    if (u.indexOf("kn") >= 0) return m.value * 1.15078;
    return m.value;
  }

  function fetchObservation(stationsUrl, lat, lon, tz, tzl) {
    return getJSON(stationsUrl).then(function (d) {
      var sts = (d.features || []).map(function (st) {
        var c = (st.geometry || {}).coordinates || [];
        return { dist: c.length ? haversineMi(lat, lon, c[1], c[0]) : 9999, id: st.properties.stationIdentifier, name: st.properties.name };
      }).filter(function (s) { return s.id; }).sort(function (a, b) { return a.dist - b.dist; }).slice(0, 5);
      function tryNext(i) {
        if (i >= sts.length) return Promise.resolve(null);
        var s = sts[i];
        return getJSON("https://api.weather.gov/stations/" + s.id + "/observations/latest").then(function (o) {
          var op = o.properties || {};
          var tc = op.temperature && op.temperature.value;
          if (tc == null || !op.timestamp || (Date.now() - new Date(op.timestamp).getTime()) > 3 * 3600000) return tryNext(i + 1);
          return {
            station: s.name ? s.name + " (" + s.id + ")" : s.id, stationId: s.id, distanceMi: Math.round(s.dist * 10) / 10,
            timeIso: op.timestamp, timeLocal: localStamp(op.timestamp, tz, tzl),
            tempF: r0(cToF(tc)), humidity: r0(op.relativeHumidity && op.relativeHumidity.value),
            dewpointF: r0(cToF(op.dewpoint && op.dewpoint.value)),
            windMph: r0(speedMph(op.windSpeed)), gustMph: r0(speedMph(op.windGust)),
            windDir: compass(op.windDirection && op.windDirection.value), sky: op.textDescription || ""
          };
        }).catch(function () { return tryNext(i + 1); });
      }
      return tryNext(0);
    }).catch(function () { return null; });
  }

  function buildLiveCity(zip, lat, lon, placeName) {
    if (liveCache[zip]) return Promise.resolve(liveCache[zip]);
    var city = { zip: zip, lat: lat, lon: lon, live: true, errors: [] };
    return getJSON("https://api.weather.gov/points/" + lat.toFixed(4) + "," + lon.toFixed(4)).then(function (pt) {
      var p = pt.properties;
      var tz = p.timeZone || "America/New_York";
      var tzl = tzLabelFor(tz);
      var rel = p.relativeLocation && p.relativeLocation.properties;
      city.city = placeName || (rel && rel.city) || ("ZIP " + zip);
      city.state = (rel && rel.state) || "";
      city.label = city.city + (city.state ? ", " + city.state : "") + " (" + zip + ")";
      city.tz = tz; city.tzLabel = tzl; city.office = p.gridId; city.radarStation = p.radarStation;
      return Promise.all([
        getJSON(p.forecastHourly),
        getJSON(p.forecast),
        getJSON(p.forecastGridData).catch(function (e) { city.errors.push("grid: " + e.message); return null; }),
        getJSON("https://api.weather.gov/alerts/active?point=" + lat.toFixed(4) + "," + lon.toFixed(4)).catch(function (e) { city.errors.push("alerts: " + e.message); return null; }),
        p.observationStations ? fetchObservation(p.observationStations, lat, lon, tz, tzl) : Promise.resolve(null)
      ]).then(function (res) {
        assemble(city, res[0].properties, res[1].properties, res[2] && res[2].properties, res[3], res[4], tz, tzl);
        liveCache[zip] = city;
        return city;
      });
    });
  }

  // Mirrors scripts/fetch_weather.py so live ZIPs and pre-built cities render identically.
  function assemble(city, hourlyProps, dailyProps, grid, alertsData, obs, tz, tzl) {
    city.hourlyIssued = localStamp(hourlyProps.updateTime || hourlyProps.updated, tz, tzl);
    var hourly = (hourlyProps.periods || []).slice(0, 48).map(function (p) {
      var t = p.temperature;
      if (t != null && p.temperatureUnit === "C") t = cToF(t);
      var lp = partsIn(p.startTime, tz);
      return {
        iso: p.startTime, utcKey: utcKey(new Date(p.startTime)), date: lp.date, hourLabel: hourLabel(lp.hour), dayLabel: lp.weekday,
        tempF: r0(t), rainPct: r0(p.probabilityOfPrecipitation && p.probabilityOfPrecipitation.value),
        humidity: r0(p.relativeHumidity && p.relativeHumidity.value),
        windMph: r0(parseWind(p.windSpeed)), windDir: p.windDirection, short: p.shortForecast, isDay: p.isDaytime
      };
    });
    city.officialIssued = localStamp(dailyProps.updateTime || dailyProps.updated, tz, tzl);
    var days = [], byDate = {};
    (dailyProps.periods || []).forEach(function (p) {
      var lp = partsIn(p.startTime, tz), key = lp.date;
      if (!byDate[key]) {
        byDate[key] = { date: key, dow: lp.weekday, monDay: monDay(key), highF: null, lowF: null, rainPct: null, wind: null, windDir: null };
        days.push(byDate[key]);
      }
      var d = byDate[key];
      var pop = r0(p.probabilityOfPrecipitation && p.probabilityOfPrecipitation.value);
      if (pop != null) d.rainPct = d.rainPct == null ? pop : Math.max(d.rainPct, pop);
      var temp = p.temperature;
      if (temp != null && p.temperatureUnit === "C") temp = r0(cToF(temp));
      if (p.isDaytime) {
        d.highF = temp; d.shortDay = p.shortForecast; d.detailDay = p.detailedForecast; d.dayName = p.name; d.wind = p.windSpeed; d.windDir = p.windDirection;
      } else {
        d.lowF = temp; d.shortNight = p.shortForecast; d.detailNight = p.detailedForecast; d.nightName = p.name;
        if (d.wind == null) { d.wind = p.windSpeed; d.windDir = p.windDirection; }
      }
    });
    city.daily = days.slice(0, 8);

    var gT = {}, gP = {}, gW = {}, gG = {}, gR = {}, gS = {}, gQ = {}, gQd = {};
    if (grid) {
      city.gridIssued = localStamp(grid.updateTime, tz, tzl);
      gT = expandGrid(grid.temperature); gP = expandGrid(grid.probabilityOfPrecipitation);
      gW = expandGrid(grid.windSpeed); gG = expandGrid(grid.windGust);
      gR = expandGrid(grid.relativeHumidity); gS = expandGrid(grid.skyCover);
      gQ = expandGrid(grid.quantitativePrecipitation); gQd = expandGrid(grid.quantitativePrecipitation, true);
      var maxP = gridPeriods(grid.maxTemperature), minP = gridPeriods(grid.minTemperature);
      city.daily.forEach(function (d) {
        maxP.forEach(function (m) { if (partsIn(m[0].toISOString(), tz).date === d.date) d.gridHighF = r0(cToF(m[1])); });
        minP.forEach(function (m) { if (partsIn(m[0].toISOString(), tz).date === d.date) d.gridLowF = r0(cToF(m[1])); });
      });
    }
    hourly.forEach(function (h) {
      var k = h.utcKey;
      h.gridTempF = gT[k] == null ? null : r0(cToF(gT[k]));
      h.gridRainPct = gP[k] == null ? null : r0(gP[k]);
      h.gridWindMph = gW[k] == null ? null : r0(kmhToMph(gW[k]));
      h.gridGustMph = gG[k] == null ? null : r0(kmhToMph(gG[k]));
      h.gridHumidity = gR[k] == null ? null : r0(gR[k]);
      h.gridSkyPct = gS[k] == null ? null : r0(gS[k]);
      h.gridQpfIn = gQ[k] == null ? null : gQ[k] / 25.4 / (gQd[k] || 1);
      delete h.utcKey;
    });
    city.hourly = hourly;

    city.alerts = ((alertsData && alertsData.features) || []).map(function (f) {
      var a = f.properties || {};
      return { event: a.event, severity: a.severity, headline: a.headline, areaDesc: a.areaDesc,
        endsLocal: localStamp(a.ends || a.expires, tz, tzl), description: (a.description || "").slice(0, 1500),
        instruction: a.instruction ? a.instruction.slice(0, 800) : null, sender: a.senderName };
    });
    city.obs = obs || null;
    summarize(city);
  }

  function vals(rows, key) { return rows.map(function (r) { return r[key]; }).filter(function (v) { return v != null; }); }
  function maxOr(a) { return a.length ? Math.max.apply(null, a) : null; }
  function minOr(a) { return a.length ? Math.min.apply(null, a) : null; }

  function summarize(city) {
    var hourly = city.hourly, h24 = hourly.slice(0, 24), h48 = hourly.slice(0, 48);
    var cur = hourly[0] || {}, today = city.daily[0] || {}, obs = city.obs;
    var todayLow = today.lowF;
    if (todayLow == null) {
      var nxt = city.daily.slice(1).find(function (d) { return d.lowF != null; });
      todayLow = nxt ? nxt.lowF : null;
    }
    var todayHigh = today.highF != null ? today.highF : maxOr(vals(h24, "tempF"));
    city.today = {
      highF: todayHigh, lowF: todayLow,
      rainPct: today.rainPct != null ? today.rainPct : maxOr(vals(h24, "rainPct")),
      wind: [today.windDir, today.wind].filter(Boolean).join(" ") || null,
      humidity: obs && obs.humidity != null ? obs.humidity : cur.humidity,
      short: today.shortDay || today.shortNight, gridHighF: today.gridHighF, gridLowF: today.gridLowF
    };
    city.current = {
      tempF: obs && obs.tempF != null ? obs.tempF : cur.tempF,
      source: obs && obs.tempF != null ? "observation" : "hourly forecast",
      sky: (obs && obs.sky) || cur.short,
      windMph: obs && obs.windMph != null ? obs.windMph : cur.windMph,
      windDir: obs && obs.windDir ? obs.windDir : cur.windDir,
      gustMph: obs ? obs.gustMph : null,
      humidity: city.today.humidity
    };
    function window_(rows) {
      var hp = maxOr(vals(rows, "rainPct")), gp = maxOr(vals(rows, "gridRainPct"));
      var pops = [hp, gp].filter(function (x) { return x != null; });
      var spread = hp != null && gp != null ? Math.abs(hp - gp) : null;
      var diffs = rows.filter(function (r) { return r.tempF != null && r.gridTempF != null; }).map(function (r) { return Math.abs(r.tempF - r.gridTempF); });
      var avgDiff = diffs.length ? diffs.reduce(function (a, b) { return a + b; }, 0) / diffs.length : null;
      var q = vals(rows, "gridQpfIn");
      var agreement = spread == null ? "Single product" : (spread <= 10 && (avgDiff == null || avgDiff <= 2) ? "High" : (spread <= 25 ? "Moderate" : "Low"));
      return {
        hourlyPeakRainPct: hp, gridPeakRainPct: gp, rainSpread: spread,
        consensusRainPct: pops.length ? Math.round(pops.reduce(function (a, b) { return a + b; }, 0) / pops.length) : null,
        hourlyHighF: maxOr(vals(rows, "tempF")), hourlyLowF: minOr(vals(rows, "tempF")),
        gridHighF: maxOr(vals(rows, "gridTempF")), gridLowF: minOr(vals(rows, "gridTempF")),
        avgTempDiffF: avgDiff == null ? null : Math.round(avgDiff * 10) / 10,
        hourlyPeakWindMph: maxOr(vals(rows, "windMph")), gridPeakWindMph: maxOr(vals(rows, "gridWindMph")),
        gridPeakGustMph: maxOr(vals(rows, "gridGustMph")),
        gridPrecipIn: q.length ? Math.round(q.reduce(function (a, b) { return a + b; }, 0) * 100) / 100 : null,
        agreement: agreement
      };
    }
    city.consensus = { h24: window_(h24), h48: window_(h48) };
  }

  // ---------------------------------------------------------------- rendering
  function renderAlerts(city) {
    var el = $("alerts");
    var a = city.alerts || [];
    if (!a.length) { el.innerHTML = ""; return; }
    el.innerHTML = a.map(function (x) {
      var sev = (x.severity || "").toLowerCase();
      return '<details class="alert ' + esc(sev) + '"><summary>⚠️ ' + esc(x.event) + '<span class="sev">' + esc(x.severity || "") + "</span></summary>" +
        "<p>" + esc(x.headline || "") + "</p>" +
        (x.description ? "<pre>" + esc(x.description) + "</pre>" : "") +
        (x.instruction ? "<pre><strong>Instructions:</strong>\n" + esc(x.instruction) + "</pre>" : "") +
        '<p class="fine">Source: ' + esc(x.sender || "National Weather Service") + "</p></details>";
    }).join("");
  }

  function renderHero(city) {
    var c = city.current || {}, t = city.today || {}, o = city.obs;
    var localNow = new Date().toLocaleString("en-US", { timeZone: city.tz, weekday: "short", hour: "numeric", minute: "2-digit" }) + " " + (city.tzLabel || "");
    var obsLine = o ? "Observed at " + esc(o.station) + (o.distanceMi != null ? " · " + o.distanceMi + " mi away" : "") + (o.timeLocal ? " · " + esc(o.timeLocal) : "")
      : "Current conditions from the NWS hourly forecast";
    $("hero").innerHTML =
      '<div class="hero-head"><h2>' + esc(city.label) + (city.stale ? ' <span class="badge Moderate">last saved data</span>' : "") + (city.live ? ' <span class="badge High">live NWS</span>' : "") + "</h2>" +
      '<span class="local">Local time ' + esc(localNow) + "</span></div>" +
      '<div class="now"><span class="t">' + fmt(c.tempF, "°") + '</span><span class="sky">' + icon(c.sky, true) + " " + esc(c.sky || t.short || "") + "</span>" +
      '<span class="obs">' + obsLine + "</span></div>" +
      '<div class="tiles">' +
      '<div class="tile hl"><div class="k">Today high / low</div><div class="v"><span class="hi">' + fmt(t.highF, "°") + '</span> / <span class="lo">' + fmt(t.lowF, "°") + "</span></div><div class=\"s\">" + esc(t.short || "") + "</div></div>" +
      '<div class="tile"><div class="k">Rain chance today</div><div class="v">' + fmt(t.rainPct, "%") + '</div><div class="s">NWS official forecast</div></div>' +
      '<div class="tile"><div class="k">Wind now</div><div class="v">' + fmt(c.windMph, " mph") + '</div><div class="s">' + esc(c.windDir || "") + (c.gustMph != null ? " · gusts " + c.gustMph + " mph" : "") + (t.wind ? " · today " + esc(t.wind) : "") + "</div></div>" +
      '<div class="tile"><div class="k">Humidity</div><div class="v">' + fmt(c.humidity, "%") + '</div><div class="s">' + (o && o.dewpointF != null ? "Dew point " + o.dewpointF + "°" : "Relative humidity") + "</div></div>" +
      '<div class="tile"><div class="k">Active alerts</div><div class="v">' + (city.alerts ? city.alerts.length : 0) + '</div><div class="s">' + ((city.alerts && city.alerts.length) ? "See banner above" : "None for this location") + "</div></div>" +
      "</div>";
  }

  function renderConsensus(city) {
    var k = city.consensus;
    if (!k) { $("consensusSection").hidden = true; return; }
    var a = k.h24, b = k.h48;
    var today = city.today || {};
    function row(label, x, y, suffix, digits) { return "<tr><td>" + label + "</td><td>" + fmt(x, suffix, digits) + "</td><td>" + fmt(y, suffix, digits) + "</td></tr>"; }
    function grp(label) { return '<tr class="grp"><td colspan="3">' + label + "</td></tr>"; }
    var html = "<thead><tr><th>Measure</th><th>Next 24 h</th><th>Next 48 h</th></tr></thead><tbody>" +
      grp("Rain chance (peak)") +
      row("NWS Hourly Forecast", a.hourlyPeakRainPct, b.hourlyPeakRainPct, "%") +
      row("NWS Raw Grid (NDFD)", a.gridPeakRainPct, b.gridPeakRainPct, "%") +
      row("<strong>Consensus rain chance</strong>", a.consensusRainPct, b.consensusRainPct, "%") +
      row("Precipitation amount (grid)", a.gridPrecipIn, b.gridPrecipIn, " in", 2) +
      grp("Temperature") +
      row("NWS Hourly high / low", null, null).replace("<td>—</td><td>—</td>", "<td>" + fmt(a.hourlyHighF, "°") + " / " + fmt(a.hourlyLowF, "°") + "</td><td>" + fmt(b.hourlyHighF, "°") + " / " + fmt(b.hourlyLowF, "°") + "</td>") +
      row("NWS Raw Grid high / low", null, null).replace("<td>—</td><td>—</td>", "<td>" + fmt(a.gridHighF, "°") + " / " + fmt(a.gridLowF, "°") + "</td><td>" + fmt(b.gridHighF, "°") + " / " + fmt(b.gridLowF, "°") + "</td>") +
      row("Avg. hourly difference", a.avgTempDiffF, b.avgTempDiffF, "°", 1) +
      grp("Wind") +
      row("NWS Hourly peak wind", a.hourlyPeakWindMph, b.hourlyPeakWindMph, " mph") +
      row("NWS Raw Grid peak wind", a.gridPeakWindMph, b.gridPeakWindMph, " mph") +
      row("NWS Raw Grid peak gust", a.gridPeakGustMph, b.gridPeakGustMph, " mph") +
      grp("Agreement between products") +
      '<tr><td>Consistency</td><td><span class="badge ' + esc(a.agreement) + '">' + esc(a.agreement) + '</span></td><td><span class="badge ' + esc(b.agreement) + '">' + esc(b.agreement) + "</span></td></tr>" +
      "</tbody>";
    var official = '<p class="fine">NWS Official Forecast for today: high ' + fmt(today.highF, "°") + ", low " + fmt(today.lowF, "°") + ", rain chance " + fmt(today.rainPct, "%") +
      (today.gridHighF != null || today.gridLowF != null ? " · Raw grid today: high " + fmt(today.gridHighF, "°") + ", low " + fmt(today.gridLowF, "°") : "") +
      (city.hourlyIssued ? " · Hourly forecast issued " + esc(city.hourlyIssued) : "") + (city.gridIssued ? " · Grid updated " + esc(city.gridIssued) : "") + ".</p>";
    $("consensusTable").innerHTML = html;
    var old = $("consensusSection").querySelector(".fine.issued");
    if (old) old.remove();
    $("consensusTable").parentNode.insertAdjacentHTML("afterend", official.replace('class="fine"', 'class="fine issued"'));
    $("consensusSection").hidden = false;
  }

  function renderDays(city) {
    var days = city.daily || [];
    if (!days.length) { $("dailySection").hidden = true; return; }
    $("days").innerHTML = days.map(function (d, i) {
      var short = d.shortDay || d.shortNight || "";
      var name = i === 0 ? "Today" : d.dow;
      return '<div class="day" tabindex="0" role="button" aria-expanded="false">' +
        '<div class="dow">' + esc(name) + '</div><div class="dt">' + esc(d.monDay || monDay(d.date)) + "</div>" +
        '<div class="ico">' + icon(short, !!d.shortDay) + "</div>" +
        '<div class="hl"><span class="hi" style="color:#c2410c">' + fmt(d.highF, "°") + '</span> / <span style="color:#1d4ed8">' + fmt(d.lowF, "°") + "</span></div>" +
        '<div class="pp">💧 ' + fmt(d.rainPct, "%") + "</div>" +
        '<div class="sh">' + esc(short) + "</div>" +
        '<div class="det">' + (d.detailDay ? "<p><strong>" + esc(d.dayName || "Day") + ":</strong> " + esc(d.detailDay) + "</p>" : "") +
        (d.detailNight ? "<p><strong>" + esc(d.nightName || "Night") + ":</strong> " + esc(d.detailNight) + "</p>" : "") +
        (d.gridHighF != null || d.gridLowF != null ? '<p class="fine">Raw grid: ' + fmt(d.gridHighF, "°") + " / " + fmt(d.gridLowF, "°") + "</p>" : "") + "</div></div>";
    }).join("");
    Array.prototype.forEach.call($("days").children, function (el) {
      function toggle() { var open = el.classList.toggle("open"); el.setAttribute("aria-expanded", open ? "true" : "false"); }
      el.addEventListener("click", toggle);
      el.addEventListener("keydown", function (e) { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); } });
    });
    $("dailySection").hidden = false;
  }

  function renderChart(city) {
    var hs = city.hourly || [];
    if (!hs.length) { $("hourlySection").hidden = true; return; }
    var svg = $("chart");
    var colW = 30, padL = 38, padR = 12, W = padL + padR + colW * hs.length, H = 300;
    var topT = 16, botT = 170, topW = 196, botW = 262;
    svg.setAttribute("viewBox", "0 0 " + W + " " + H);
    svg.setAttribute("width", W); svg.setAttribute("height", H);
    var temps = vals(hs, "tempF").concat(vals(hs, "gridTempF"));
    var tMin = Math.floor((minOr(temps) == null ? 30 : minOr(temps)) / 5) * 5 - 5;
    var tMax = Math.ceil((maxOr(temps) == null ? 80 : maxOr(temps)) / 5) * 5 + 5;
    var winds = vals(hs, "windMph").concat(vals(hs, "gridGustMph"));
    var wMax = Math.max(10, Math.ceil((maxOr(winds) || 10) / 5) * 5);
    function x(i) { return padL + colW * i + colW / 2; }
    function yT(t) { return botT - (t - tMin) / (tMax - tMin) * (botT - topT); }
    function yW(w) { return botW - w / wMax * (botW - topW); }
    var s = "";
    // temperature gridlines
    for (var t = tMin; t <= tMax; t += 10) {
      s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + yT(t) + '" y2="' + yT(t) + '" stroke="#e3eaf2"/>';
      s += '<text x="' + (padL - 5) + '" y="' + (yT(t) + 4) + '" font-size="10" text-anchor="end" fill="#5b6b80">' + t + "°</text>";
    }
    // day separators + labels
    hs.forEach(function (h, i) {
      if (i > 0 && h.date !== hs[i - 1].date) {
        var sx = padL + colW * i;
        s += '<line x1="' + sx + '" x2="' + sx + '" y1="' + topT + '" y2="' + botW + '" stroke="#b9c7d8" stroke-dasharray="3 3"/>';
      }
      if (i === 0 || h.date !== hs[i - 1].date) {
        s += '<text x="' + (padL + colW * i + 3) + '" y="' + (topT - 4) + '" font-size="11" font-weight="700" fill="#0b3d6b">' + esc(h.dayLabel) + "</text>";
      }
      // rain bars (hourly chance), scaled to temp panel height
      if (h.rainPct != null) {
        var bh = h.rainPct / 100 * (botT - topT);
        s += '<rect x="' + (x(i) - colW / 2 + 4) + '" y="' + (botT - bh) + '" width="' + (colW - 8) + '" height="' + bh + '" fill="rgba(47,128,237,.35)"><title>' + esc(h.dayLabel + " " + h.hourLabel) + ": rain chance " + h.rainPct + "%</title></rect>";
      }
      if (i % 3 === 0) {
        s += '<text x="' + x(i) + '" y="' + (botT + 14) + '" font-size="10" text-anchor="middle" fill="#5b6b80">' + esc(h.hourLabel.replace(" ", "")) + "</text>";
        if (h.rainPct != null) s += '<text x="' + x(i) + '" y="' + (botT + 25) + '" font-size="9" text-anchor="middle" fill="#2f80ed">' + h.rainPct + "%</text>";
      }
    });
    function path(key, yfn) {
      var d = "", pen = false;
      hs.forEach(function (h, i) {
        if (h[key] == null) { pen = false; return; }
        d += (pen ? "L" : "M") + x(i).toFixed(1) + " " + yfn(h[key]).toFixed(1) + " ";
        pen = true;
      });
      return d;
    }
    s += '<path d="' + path("gridTempF", yT) + '" fill="none" stroke="#e07a1f" stroke-width="2" stroke-dasharray="5 4"/>';
    s += '<path d="' + path("tempF", yT) + '" fill="none" stroke="#e0533d" stroke-width="2.5"/>';
    hs.forEach(function (h, i) {
      if (h.tempF != null && i % 3 === 0) s += '<text x="' + x(i) + '" y="' + (yT(h.tempF) - 7) + '" font-size="10" text-anchor="middle" fill="#b23a28" font-weight="700">' + h.tempF + "°</text>";
    });
    // wind panel
    s += '<line x1="' + padL + '" x2="' + (W - padR) + '" y1="' + botW + '" y2="' + botW + '" stroke="#c9d5e3"/>';
    s += '<text x="' + (padL - 5) + '" y="' + (topW + 8) + '" font-size="10" text-anchor="end" fill="#7b61c9">' + wMax + "</text>";
    s += '<text x="' + (padL - 5) + '" y="' + (botW + 3) + '" font-size="10" text-anchor="end" fill="#7b61c9">0 mph</text>';
    s += '<path d="' + path("windMph", yW) + '" fill="none" stroke="#7b61c9" stroke-width="2"/>';
    svg.innerHTML = s;

    var rows = "<thead><tr><th>Hour (" + esc(city.tzLabel || "local") + ")</th><th>Temp</th><th>Grid temp</th><th>Rain %</th><th>Grid rain %</th><th>Wind</th><th>Gust</th><th>Humidity</th><th>Forecast</th></tr></thead><tbody>";
    hs.forEach(function (h) {
      rows += "<tr><td>" + esc(h.dayLabel + " " + h.hourLabel) + "</td><td>" + fmt(h.tempF, "°") + "</td><td>" + fmt(h.gridTempF, "°") + "</td><td>" + fmt(h.rainPct, "%") + "</td><td>" + fmt(h.gridRainPct, "%") + "</td><td>" + fmt(h.windMph, "") + " " + esc(h.windDir || "") + "</td><td>" + fmt(h.gridGustMph, "") + "</td><td>" + fmt(h.humidity, "%") + "</td><td>" + esc(h.short || "") + "</td></tr>";
    });
    $("hourlyTable").innerHTML = rows + "</tbody>";
    $("hourlySection").hidden = false;
  }

  function renderRadar() {
    var r = DATA.radar || {};
    var v = "?v=" + encodeURIComponent(DATA.updatedAtIso || "");
    function one(info, imgId, capId, fallbackLabel) {
      var img = $(imgId);
      if (info && info.ok !== false && info.file) {
        img.src = info.file + v;
        $(capId).textContent = (info.label || fallbackLabel) + " · saved " + (info.fetchedAtEt || DATA.updatedAtEt);
      } else {
        img.alt = fallbackLabel + " unavailable";
        $(capId).textContent = fallbackLabel + " · temporarily unavailable";
      }
    }
    one(r.kdox, "radarKdox", "radarKdoxCap", "Dover, DE (KDOX)");
    one(r.conus, "radarConus", "radarConusCap", "National CONUS");
    $("radarSection").hidden = false;
  }

  function renderCity(city) {
    currentKey = city.zip;
    renderAlerts(city);
    renderHero(city);
    renderConsensus(city);
    renderDays(city);
    renderChart(city);
    var sel = $("citySelect");
    sel.value = DATA.cities.some(function (c) { return c.zip === city.zip; }) ? city.zip : "";
    try { history.replaceState(null, "", city.live ? "?zip=" + city.zip : (city.zip === DATA.defaultZip ? location.pathname : "?city=" + city.zip)); } catch (e) {}
  }

  function note(msg, warn) {
    var n = $("searchNote");
    if (!msg) { n.hidden = true; n.textContent = ""; return; }
    n.hidden = false; n.textContent = msg; n.className = "note" + (warn ? " warn" : "");
  }

  function cityByZip(z) { return DATA.cities.find(function (c) { return c.zip === z; }); }

  function nearestTracked(lat, lon) {
    var best = null, bd = Infinity;
    DATA.cities.forEach(function (c) {
      var d = haversineMi(lat, lon, c.lat, c.lon);
      if (d < bd) { bd = d; best = c; }
    });
    return { city: best, dist: bd };
  }

  function loadZcta() {
    if (ZCTA) return Promise.resolve(ZCTA);
    return fetch("data/zcta.json").then(function (r) { return r.json(); }).then(function (j) { ZCTA = j; return j; });
  }

  function searchZip(zip) {
    var tracked = cityByZip(zip);
    if (tracked) { note(""); renderCity(tracked); return; }
    note("Looking up ZIP " + zip + "…");
    loadZcta().catch(function () { return null; }).then(function (z) {
      var ll = z && z[zip];
      if (!ll) {
        var near = DATA.zip3Nearest && DATA.zip3Nearest[zip.slice(0, 3)];
        var c = near && cityByZip(near);
        if (c) { renderCity(c); note("ZIP " + zip + " isn't in the Census ZIP table (it may be a PO-box-only ZIP). Showing the nearest tracked city, " + c.label + ".", true); }
        else note("Sorry, we couldn't locate ZIP " + zip + ". Please check the ZIP code.", true);
        return;
      }
      var nt = nearestTracked(ll[0], ll[1]);
      return buildLiveCity(zip, ll[0], ll[1]).then(function (live) {
        renderCity(live);
        note("Live NWS forecast for ZIP " + zip + " (" + live.city + (live.state ? ", " + live.state : "") + "), fetched directly from api.weather.gov. Nearest tracked city: " + nt.city.city + ", " + nt.city.state + " (~" + Math.round(nt.dist) + " mi).");
      }).catch(function (e) {
        renderCity(nt.city);
        note("Live NWS data for ZIP " + zip + " couldn't be loaded right now (" + e.message + "). Showing the nearest tracked city, " + nt.city.label + " (~" + Math.round(nt.dist) + " mi away).", true);
      });
    });
  }

  function searchText(q) {
    var s = q.toLowerCase().replace(/[^a-z ]/g, " ").replace(/\s+/g, " ").trim();
    if (!s) return;
    var hit = DATA.cities.find(function (c) {
      var full = (c.city + " " + c.state).toLowerCase();
      return c.city.toLowerCase() === s || full === s || (c.city + ", " + c.state).toLowerCase() === q.toLowerCase().trim();
    }) || DATA.cities.find(function (c) { return c.city.toLowerCase().indexOf(s) === 0 || s.indexOf(c.city.toLowerCase()) === 0; });
    if (/^(washington|dc|washington dc)$/.test(s)) hit = cityByZip("20001");
    if (/^(nyc|new york city)$/.test(s)) hit = cityByZip("10001");
    if (/^(philly)$/.test(s)) hit = cityByZip("19103");
    if (/^(la)$/.test(s)) hit = cityByZip("90012");
    if (/^(sf)$/.test(s)) hit = cityByZip("94102");
    if (hit) { note(""); renderCity(hit); return; }
    note('"' + q + '" isn\'t one of the tracked cities. Try a 5-digit US ZIP code to get a live NWS forecast for any US location, or pick a city from the list.', true);
  }

  function doSearch(q) {
    q = (q || "").trim();
    if (!q) return;
    var zipMatch = q.match(/\b(\d{5})(?:-\d{4})?\b/);
    if (zipMatch) { searchZip(zipMatch[1]); return; }
    if (/^\d+$/.test(q)) { note("Please enter a 5-digit US ZIP code.", true); return; }
    searchText(q);
  }

  // ---------------------------------------------------------------- init
  fetch("data/weather.json", { cache: "no-cache" }).then(function (r) {
    if (!r.ok) throw new Error("HTTP " + r.status);
    return r.json();
  }).then(function (d) {
    DATA = d;
    $("updated").textContent = "Last updated: " + d.updatedAtEt;
    var sel = $("citySelect");
    sel.innerHTML = d.cities.map(function (c) { return '<option value="' + esc(c.zip) + '">' + esc(c.city + ", " + c.state) + "</option>"; }).join("") +
      '<option value="" disabled>Other ZIP (search)…</option>';
    sel.addEventListener("change", function () { var c = cityByZip(sel.value); if (c) { note(""); renderCity(c); } });
    $("searchForm").addEventListener("submit", function (e) { e.preventDefault(); doSearch($("searchInput").value); });
    renderRadar();
    var params = new URLSearchParams(location.search);
    var startZip = params.get("zip"), startCity = params.get("city");
    if (startZip && /^\d{5}$/.test(startZip)) { $("searchInput").value = startZip; searchZip(startZip); }
    else if (startCity && cityByZip(startCity)) renderCity(cityByZip(startCity));
    else renderCity(cityByZip(d.defaultZip) || d.cities[0]);
  }).catch(function (e) {
    $("hero").innerHTML = '<p class="loading">Sorry, the forecast data could not be loaded (' + esc(e.message) + "). Please refresh the page.</p>";
    $("updated").textContent = "Data unavailable";
  });
})();
