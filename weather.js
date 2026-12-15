'use strict';

// World-clock weather (v1.6.14): current conditions for the five clock cities
// from the free Open-Meteo API (no key). The console server proxies and
// caches for 30 minutes so dashboards only call the local /api/weather.

const CITIES = [
  { id: 'beijing', lat: 39.90, lon: 116.40 },
  { id: 'berlin', lat: 52.52, lon: 13.40 },
  { id: 'london', lat: 51.51, lon: -0.13 },
  { id: 'sydney', lat: -33.87, lon: 151.21 },
  { id: 'newyork', lat: 40.71, lon: -74.01 }
];
const CACHE_MS = 30 * 60 * 1000;

// WMO weather codes (Open-Meteo `weather_code`) -> Chinese label + icon.
function describe(code) {
  if (code === 0) return { icon: '☀️', label: '晴' };
  if (code === 1) return { icon: '🌤️', label: '晴间多云' };
  if (code === 2) return { icon: '⛅', label: '多云' };
  if (code === 3) return { icon: '☁️', label: '阴' };
  if (code === 45 || code === 48) return { icon: '🌫️', label: '雾' };
  if (code >= 51 && code <= 57) return { icon: '🌦️', label: '毛毛雨' };
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return { icon: '🌧️', label: '雨' };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { icon: '❄️', label: '雪' };
  if (code >= 95) return { icon: '⛈️', label: '雷阵雨' };
  return { icon: '🌡️', label: '' };
}

async function fetchCity(city, fetchFn) {
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' + city.lat +
    '&longitude=' + city.lon + '&current=temperature_2m,weather_code&timezone=auto';
  const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error('weather http ' + res.status);
  const data = await res.json();
  const temp = data?.current?.temperature_2m;
  const code = data?.current?.weather_code;
  if (typeof temp !== 'number' || typeof code !== 'number') throw new Error('weather payload');
  return { id: city.id, temp: Math.round(temp), code, ...describe(code) };
}

function createWeather(fetchFn = fetch, now = Date.now) {
  let cache = null; // { at, cities }
  let pending = null;
  async function refresh() {
    const results = await Promise.allSettled(CITIES.map(c => fetchCity(c, fetchFn)));
    const cities = results.filter(r => r.status === 'fulfilled').map(r => r.value);
    if (cities.length) cache = { at: now(), cities };
    return cache;
  }
  return {
    // Returns { updatedAt, cities } — fresh cache, refreshed data, the last
    // good cache on failure, or an empty list when nothing ever loaded.
    async get() {
      if (cache && now() - cache.at < CACHE_MS) return { updatedAt: cache.at, cities: cache.cities };
      if (!pending) pending = refresh().finally(() => { pending = null; });
      const result = await pending.catch(() => cache);
      return result ? { updatedAt: result.at, cities: result.cities } : { updatedAt: 0, cities: [] };
    }
  };
}

module.exports = { CITIES, CACHE_MS, describe, createWeather };
