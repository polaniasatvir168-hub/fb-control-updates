'use strict';

// Weather (v1.6.15, unchanged in v1.6.24): Munich beside the Germany clock, plus an expandable
// panel with every European country (capital) and every Chinese province
// (provincial capital). Free Open-Meteo API (no key), one multi-location
// request; the console server proxies and caches for 30 minutes so
// dashboards only call the local /api/weather. World clocks are unchanged.

const MUNICH = { name: '慕尼黑', lat: 48.14, lon: 11.58 };
const EUROPE = [
  { name: '德国·柏林', lat: 52.52, lon: 13.4 }, { name: '法国·巴黎', lat: 48.85, lon: 2.35 }, { name: '英国·伦敦', lat: 51.51, lon: -0.13 },
  { name: '意大利·罗马', lat: 41.9, lon: 12.5 }, { name: '西班牙·马德里', lat: 40.42, lon: -3.7 }, { name: '荷兰·阿姆斯特丹', lat: 52.37, lon: 4.9 },
  { name: '瑞士·伯尔尼', lat: 46.95, lon: 7.45 }, { name: '奥地利·维也纳', lat: 48.21, lon: 16.37 }, { name: '波兰·华沙', lat: 52.23, lon: 21.01 },
  { name: '捷克·布拉格', lat: 50.08, lon: 14.44 }, { name: '瑞典·斯德哥尔摩', lat: 59.33, lon: 18.07 }, { name: '挪威·奥斯陆', lat: 59.91, lon: 10.75 },
  { name: '丹麦·哥本哈根', lat: 55.68, lon: 12.57 }, { name: '芬兰·赫尔辛基', lat: 60.17, lon: 24.94 }, { name: '爱尔兰·都柏林', lat: 53.35, lon: -6.26 },
  { name: '葡萄牙·里斯本', lat: 38.72, lon: -9.14 }, { name: '希腊·雅典', lat: 37.98, lon: 23.73 }, { name: '匈牙利·布达佩斯', lat: 47.5, lon: 19.04 },
  { name: '罗马尼亚·布加勒斯特', lat: 44.43, lon: 26.1 }, { name: '保加利亚·索非亚', lat: 42.7, lon: 23.32 }, { name: '克罗地亚·萨格勒布', lat: 45.81, lon: 15.98 },
  { name: '斯洛伐克·布拉迪斯拉发', lat: 48.15, lon: 17.11 }, { name: '斯洛文尼亚·卢布尔雅那', lat: 46.05, lon: 14.51 }, { name: '立陶宛·维尔纽斯', lat: 54.69, lon: 25.28 },
  { name: '拉脱维亚·里加', lat: 56.95, lon: 24.11 }, { name: '爱沙尼亚·塔林', lat: 59.44, lon: 24.75 }, { name: '卢森堡', lat: 49.61, lon: 6.13 },
  { name: '比利时·布鲁塞尔', lat: 50.85, lon: 4.35 }, { name: '冰岛·雷克雅未克', lat: 64.15, lon: -21.94 }, { name: '乌克兰·基辅', lat: 50.45, lon: 30.52 },
  { name: '白俄罗斯·明斯克', lat: 53.9, lon: 27.56 }, { name: '俄罗斯·莫斯科', lat: 55.76, lon: 37.62 }, { name: '塞尔维亚·贝尔格莱德', lat: 44.82, lon: 20.46 },
  { name: '波黑·萨拉热窝', lat: 43.86, lon: 18.41 }, { name: '黑山·波德戈里察', lat: 42.44, lon: 19.26 }, { name: '北马其顿·斯科普里', lat: 42.0, lon: 21.43 },
  { name: '阿尔巴尼亚·地拉那', lat: 41.33, lon: 19.82 }, { name: '摩尔多瓦·基希讷乌', lat: 47.01, lon: 28.86 }, { name: '马耳他', lat: 35.9, lon: 14.51 },
  { name: '塞浦路斯·尼科西亚', lat: 35.19, lon: 33.38 }, { name: '安道尔', lat: 42.51, lon: 1.52 }, { name: '摩纳哥', lat: 43.74, lon: 7.42 },
  { name: '列支敦士登·瓦杜兹', lat: 47.14, lon: 9.52 }, { name: '圣马力诺', lat: 43.94, lon: 12.46 }, { name: '梵蒂冈', lat: 41.9, lon: 12.45 },
  { name: '科索沃·普里什蒂纳', lat: 42.66, lon: 21.17 }, { name: '土耳其·安卡拉', lat: 39.93, lon: 32.86 },
];
const CHINA = [
  { name: '北京', lat: 39.9, lon: 116.4 }, { name: '天津', lat: 39.13, lon: 117.2 }, { name: '上海', lat: 31.23, lon: 121.47 },
  { name: '重庆', lat: 29.56, lon: 106.55 }, { name: '河北·石家庄', lat: 38.04, lon: 114.51 }, { name: '山西·太原', lat: 37.87, lon: 112.55 },
  { name: '辽宁·沈阳', lat: 41.81, lon: 123.43 }, { name: '吉林·长春', lat: 43.89, lon: 125.32 }, { name: '黑龙江·哈尔滨', lat: 45.8, lon: 126.53 },
  { name: '江苏·南京', lat: 32.06, lon: 118.8 }, { name: '浙江·杭州', lat: 30.27, lon: 120.15 }, { name: '安徽·合肥', lat: 31.86, lon: 117.28 },
  { name: '福建·福州', lat: 26.08, lon: 119.3 }, { name: '江西·南昌', lat: 28.68, lon: 115.86 }, { name: '山东·济南', lat: 36.65, lon: 117.12 },
  { name: '河南·郑州', lat: 34.75, lon: 113.63 }, { name: '湖北·武汉', lat: 30.59, lon: 114.31 }, { name: '湖南·长沙', lat: 28.23, lon: 112.94 },
  { name: '广东·广州', lat: 23.13, lon: 113.26 }, { name: '海南·海口', lat: 20.04, lon: 110.32 }, { name: '四川·成都', lat: 30.67, lon: 104.07 },
  { name: '贵州·贵阳', lat: 26.65, lon: 106.63 }, { name: '云南·昆明', lat: 25.04, lon: 102.71 }, { name: '陕西·西安', lat: 34.34, lon: 108.94 },
  { name: '甘肃·兰州', lat: 36.06, lon: 103.83 }, { name: '青海·西宁', lat: 36.62, lon: 101.78 }, { name: '台湾·台北', lat: 25.03, lon: 121.57 },
  { name: '内蒙古·呼和浩特', lat: 40.84, lon: 111.75 }, { name: '广西·南宁', lat: 22.82, lon: 108.37 }, { name: '西藏·拉萨', lat: 29.65, lon: 91.1 },
  { name: '宁夏·银川', lat: 38.49, lon: 106.23 }, { name: '新疆·乌鲁木齐', lat: 43.83, lon: 87.62 }, { name: '香港', lat: 22.32, lon: 114.17 },
  { name: '澳门', lat: 22.2, lon: 113.54 },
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

const ALL = [MUNICH, ...EUROPE, ...CHINA];

async function fetchAll(fetchFn) {
  const url = 'https://api.open-meteo.com/v1/forecast?latitude=' +
    ALL.map(p => p.lat).join(',') + '&longitude=' + ALL.map(p => p.lon).join(',') +
    '&current=temperature_2m,weather_code&timezone=auto';
  const res = await fetchFn(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error('weather http ' + res.status);
  const data = await res.json();
  const list = Array.isArray(data) ? data : [data];
  if (list.length !== ALL.length) throw new Error('weather payload');
  const out = ALL.map((p, i) => {
    const temp = list[i]?.current?.temperature_2m;
    const code = list[i]?.current?.weather_code;
    if (typeof temp !== 'number' || typeof code !== 'number') return null;
    return { name: p.name, temp: Math.round(temp), code, ...describe(code) };
  });
  if (!out.some(Boolean)) throw new Error('weather payload');
  return {
    munich: out[0],
    europe: out.slice(1, 1 + EUROPE.length).filter(Boolean),
    china: out.slice(1 + EUROPE.length).filter(Boolean)
  };
}

function createWeather(fetchFn = fetch, now = Date.now) {
  let cache = null; // { at, data }
  let pending = null;
  async function refresh() {
    const data = await fetchAll(fetchFn);
    cache = { at: now(), data };
    return cache;
  }
  return {
    // Returns { updatedAt, munich, europe, china } — fresh cache, refreshed
    // data, the last good cache on failure, or empty when nothing loaded.
    async get() {
      if (!cache || now() - cache.at >= CACHE_MS) {
        if (!pending) pending = refresh().finally(() => { pending = null; });
        await pending.catch(() => null);
      }
      return cache
        ? { updatedAt: cache.at, ...cache.data }
        : { updatedAt: 0, munich: null, europe: [], china: [] };
    }
  };
}

module.exports = { MUNICH, EUROPE, CHINA, CACHE_MS, describe, createWeather };
