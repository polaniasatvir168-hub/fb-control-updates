'use strict';

// MY small tools (v1.6.30): market/news/sun-air data proxied + cached by the
// console server (free, no-key sources; failures keep the last good cache or
// return null, never invented numbers), plus local lunar calendar / huangli /
// holiday countdown computed with the built-in Chinese calendar.

const MUNICH = { lat: 48.14, lon: 11.58 };
const FX_SYMBOLS = ['USD', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD', 'HKD', 'SGD', 'KRW',
  'THB', 'SEK', 'NOK', 'DKK', 'PLN', 'CZK', 'HUF', 'TRY', 'AED', 'CNY'];
const FX_NAMES = {
  EUR: '欧元', USD: '美元', GBP: '英镑', JPY: '日元', CHF: '瑞士法郎', AUD: '澳元',
  CAD: '加元', NZD: '新西兰元', HKD: '港币', SGD: '新加坡元', KRW: '韩元', THB: '泰铢',
  SEK: '瑞典克朗', NOK: '挪威克朗', DKK: '丹麦克朗', PLN: '波兰兹罗提', CZK: '捷克克朗',
  HUF: '匈牙利福林', TRY: '土耳其里拉', AED: '阿联酋迪拉姆', CNY: '人民币'
};
const CRYPTO_IDS = ['bitcoin', 'ethereum', 'binancecoin', 'solana', 'ripple',
  'dogecoin', 'cardano', 'tron', 'chainlink', 'avalanche-2'];
const TTL = { fx: 30 * 60e3, crypto: 5 * 60e3, metals: 30 * 60e3, fuel: 30 * 60e3, news: 30 * 60e3, sunAir: 30 * 60e3 };

async function fetchJson(fetchFn, url) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'FB-Control/1.6.31' } });
  if (!res.ok) throw new Error('http ' + res.status);
  return res.json();
}
async function fetchText(fetchFn, url) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(15000), headers: { 'User-Agent': 'FB-Control/1.6.31' } });
  if (!res.ok) throw new Error('http ' + res.status);
  return res.text();
}

// --- Parsers (pure, unit-tested with fixtures) ---
function parseFx(data) {
  if (!data || data.base !== 'EUR' || !data.rates || typeof data.rates.CNY !== 'number') throw new Error('fx payload');
  const cnyPerEur = data.rates.CNY;
  const list = [{ code: 'EUR', name: FX_NAMES.EUR, cny: cnyPerEur, perEur: 1 }];
  for (const code of FX_SYMBOLS) {
    const perEur = data.rates[code];
    if (typeof perEur !== 'number' || perEur <= 0) continue;
    list.push({ code, name: FX_NAMES[code] || code, cny: code === 'CNY' ? 1 : cnyPerEur / perEur, perEur });
  }
  return { date: String(data.date || ''), source: 'Frankfurter / 欧洲央行', list };
}

function parseCrypto(data) {
  if (!Array.isArray(data) || !data.length) throw new Error('crypto payload');
  const list = data.filter(c => c && typeof c.current_price === 'number').map(c => ({
    symbol: String(c.symbol || '').toUpperCase(),
    name: String(c.name || ''),
    priceUsd: c.current_price,
    change24h: typeof c.price_change_percentage_24h === 'number' ? c.price_change_percentage_24h : null
  }));
  if (!list.length) throw new Error('crypto payload');
  return { source: 'CoinGecko', list };
}

function parseMetal(data, symbol) {
  if (!data || typeof data.price !== 'number' || data.price <= 0) throw new Error('metal payload');
  return { symbol, usdPerOz: data.price, updatedAt: String(data.updatedAt || '') };
}

function parseFuel(data) {
  if (!data || data.ok !== true || !Array.isArray(data.stations) || !data.stations.length) throw new Error('fuel payload');
  const open = data.stations.filter(s => s && s.isOpen !== false);
  const pool = open.length ? open : data.stations;
  const cheapest = key => {
    let best = null;
    for (const s of pool) {
      if (typeof s[key] === 'number' && s[key] > 0 && (!best || s[key] < best.price)) {
        best = { price: s[key], station: String(s.name || s.brand || ''), dist: typeof s.dist === 'number' ? s.dist : null };
      }
    }
    return best;
  };
  const e5 = cheapest('e5'), e10 = cheapest('e10'), diesel = cheapest('diesel');
  if (!e5 && !e10 && !diesel) throw new Error('fuel payload');
  return { source: 'Tankerkönig / MTS-K（慕尼黑 5km 内最低）', e5, e10, diesel };
}

function decodeXml(text) {
  return String(text || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, '').trim();
}

function parseRss(xml, source, limit = 10) {
  const items = [];
  const blocks = String(xml || '').match(/<item[\s>][\s\S]*?<\/item>/g) || [];
  for (const block of blocks) {
    const title = decodeXml((block.match(/<title>([\s\S]*?)<\/title>/) || [])[1]);
    const link = decodeXml((block.match(/<link>([\s\S]*?)<\/link>/) || [])[1]);
    const rawDate = decodeXml((block.match(/<pubDate>([\s\S]*?)<\/pubDate>/) ||
      block.match(/<dc:date>([\s\S]*?)<\/dc:date>/) || [])[1]);
    const ts = rawDate ? Date.parse(rawDate) : NaN;
    if (title && /^https?:\/\//.test(link)) {
      items.push({ title, link, source, publishedAt: Number.isFinite(ts) ? ts : null });
    }
    if (items.length >= limit) break;
  }
  return items;
}

// Chinese-language headline sources (free, no key; verified 2026-12-16).
const NEWS_SOURCES = [
  { name: '德国之声中文', url: 'https://rss.dw.com/xml/rss-chi-all' },
  { name: '纽约时报中文', url: 'https://cn.nytimes.com/rss/' },
  { name: 'FT中文网', url: 'https://www.ftchinese.com/rss/feed' }
];
function mergeNews(perSource, limit = 18) {
  const list = perSource.flat().filter(n => n && n.title && n.link);
  list.sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
  return list.slice(0, limit);
}

function aqiLabel(aqi) {
  if (typeof aqi !== 'number') return '';
  if (aqi <= 20) return '优';
  if (aqi <= 40) return '良';
  if (aqi <= 60) return '中等';
  if (aqi <= 80) return '较差';
  if (aqi <= 100) return '差';
  return '很差';
}

function parseSunAir(sun, air) {
  const sunrise = sun?.daily?.sunrise?.[0];
  const sunset = sun?.daily?.sunset?.[0];
  const aqi = air?.current?.european_aqi;
  if (!sunrise || !sunset) throw new Error('sun payload');
  return {
    source: 'Open-Meteo',
    sunrise: String(sunrise).slice(11, 16),
    sunset: String(sunset).slice(11, 16),
    aqi: typeof aqi === 'number' ? Math.round(aqi) : null,
    aqiLabel: aqiLabel(aqi),
    pm25: typeof air?.current?.pm2_5 === 'number' ? air.current.pm2_5 : null
  };
}

// --- Lunar calendar / huangli / holidays (local, no network) ---
const lunarFmt = new Intl.DateTimeFormat('zh-CN-u-ca-chinese', {
  timeZone: 'Europe/Berlin', year: 'numeric', month: 'long', day: 'numeric'
});
const DAY_NAMES = ['初一', '初二', '初三', '初四', '初五', '初六', '初七', '初八', '初九', '初十',
  '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十',
  '廿一', '廿二', '廿三', '廿四', '廿五', '廿六', '廿七', '廿八', '廿九', '三十'];
const ZODIAC = ['鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊', '猴', '鸡', '狗', '猪'];
const STEMS = '甲乙丙丁戊己庚辛壬癸';
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥';

function berlinDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(now);
  const get = t => Number(parts.find(p => p.type === t).value);
  return { y: get('year'), m: get('month'), d: get('day') };
}
function utcDate(y, m, d) { return new Date(Date.UTC(y, m - 1, d, 12)); }

function lunarOf(date) {
  const parts = lunarFmt.formatToParts(date);
  const get = t => (parts.find(p => p.type === t) || {}).value || '';
  const monthName = get('month');
  const day = Number(get('day'));
  const yearName = get('yearName');
  const relatedYear = Number(get('relatedYear'));
  return {
    relatedYear, yearName,
    zodiac: ZODIAC[((relatedYear - 4) % 12 + 12) % 12],
    monthName, day,
    text: `${yearName}${ZODIAC[((relatedYear - 4) % 12 + 12) % 12]}年${monthName}${DAY_NAMES[day - 1] || day}`
  };
}

function dayGanzhi(y, m, d) {
  const days = Math.floor(Date.UTC(y, m - 1, d) / 86400000);
  const idx = ((days + 2440588 + 49) % 60 + 60) % 60; // 1949-10-01 = 甲子
  return { index: idx, text: STEMS[idx % 10] + BRANCHES[idx % 12] };
}

const YI_POOL = ['出行', '会友', '开市', '交易', '签约', '搬家', '打扫', '理发', '学习', '运动', '探亲', '装修', '开业', '求职', '拜访', '种植', '购物', '聚餐'];
const JI_POOL = ['动土', '远行', '借贷', '争吵', '熬夜', '酗酒', '冲动消费', '签大合同', '搬重物', '夜行', '赌博', '拖延'];
function huangli(y, m, d) {
  const gz = dayGanzhi(y, m, d);
  const pick = (pool, seed, n) => {
    const out = [];
    for (let i = 0; out.length < n && i < pool.length * 2; i += 1) {
      const item = pool[(seed + i * 7) % pool.length];
      if (!out.includes(item)) out.push(item);
    }
    return out;
  };
  const yi = pick(YI_POOL, gz.index * 3 + 1, 4);
  const ji = pick(JI_POOL, gz.index * 5 + 2, 3).filter(x => !yi.includes(x));
  return { ganzhi: gz.text + '日', yi, ji };
}

function easterSunday(year) { // Gregorian computus
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { y: year, m: month, d: day };
}
function addDays(date, n) {
  const t = new Date(Date.UTC(date.y, date.m - 1, date.d + n, 12));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
// Find the solar date of a lunar month/day near a solar year by scanning.
function lunarFestival(year, monthName, day) {
  for (let offset = -40; offset < 400; offset += 1) {
    const date = addDays({ y: year, m: 1, d: 1 }, offset);
    const lunar = lunarOf(utcDate(date.y, date.m, date.d));
    if (lunar.relatedYear === year && lunar.monthName === monthName && lunar.day === day) return date;
  }
  return null;
}

function holidaysForYear(year) {
  const easter = easterSunday(year);
  const list = [
    { name: '元旦', region: '中/德', date: { y: year, m: 1, d: 1 } },
    { name: '三王节 Heilige Drei Könige', region: '德国·巴伐利亚', date: { y: year, m: 1, d: 6 } },
    { name: '耶稣受难日 Karfreitag', region: '德国', date: addDays(easter, -2) },
    { name: '复活节 Ostern', region: '德国', date: easter },
    { name: '复活节星期一 Ostermontag', region: '德国', date: addDays(easter, 1) },
    { name: '劳动节', region: '中/德', date: { y: year, m: 5, d: 1 } },
    { name: '耶稣升天日 Christi Himmelfahrt', region: '德国', date: addDays(easter, 39) },
    { name: '圣灵降临节 Pfingstmontag', region: '德国', date: addDays(easter, 50) },
    { name: '圣体节 Fronleichnam', region: '德国·巴伐利亚', date: addDays(easter, 60) },
    { name: '德国统一日', region: '德国', date: { y: year, m: 10, d: 3 } },
    { name: '国庆节', region: '中国', date: { y: year, m: 10, d: 1 } },
    { name: '万圣节 Allerheiligen', region: '德国·巴伐利亚', date: { y: year, m: 11, d: 1 } },
    { name: '平安夜 Heiligabend', region: '德国', date: { y: year, m: 12, d: 24 } },
    { name: '圣诞节 Weihnachten', region: '德国', date: { y: year, m: 12, d: 25 } },
    { name: '节礼日 2. Weihnachtstag', region: '德国', date: { y: year, m: 12, d: 26 } }
  ];
  const lunarFests = [
    ['春节', '正月', 1], ['元宵节', '正月', 15], ['端午节', '五月', 5],
    ['七夕', '七月', 7], ['中秋节', '八月', 15], ['重阳节', '九月', 9], ['腊八节', '腊月', 8]
  ];
  for (const [name, monthName, day] of lunarFests) {
    const date = lunarFestival(year, monthName, day);
    if (date) list.push({ name, region: '中国', date });
  }
  const nextSpring = lunarFestival(year + 1, '正月', 1);
  if (nextSpring) list.push({ name: '除夕', region: '中国', date: addDays(nextSpring, -1) });
  return list;
}

function upcomingHolidays(today, limit = 6) {
  const todayMs = Date.UTC(today.y, today.m - 1, today.d);
  const all = [...holidaysForYear(today.y), ...holidaysForYear(today.y + 1)];
  return all
    .map(h => ({ ...h, inDays: Math.round((Date.UTC(h.date.y, h.date.m - 1, h.date.d) - todayMs) / 86400000) }))
    .filter(h => h.inDays >= 0)
    .sort((a, b) => a.inDays - b.inDays)
    .slice(0, limit)
    .map(h => ({
      name: h.name, region: h.region, inDays: h.inDays,
      date: `${h.date.y}-${String(h.date.m).padStart(2, '0')}-${String(h.date.d).padStart(2, '0')}`
    }));
}

function calendarInfo(now = new Date()) {
  const today = berlinDate(now);
  const lunar = lunarOf(utcDate(today.y, today.m, today.d));
  return {
    date: `${today.y}-${String(today.m).padStart(2, '0')}-${String(today.d).padStart(2, '0')}`,
    lunar: lunar.text,
    huangli: huangli(today.y, today.m, today.d),
    holidays: upcomingHolidays(today)
  };
}

// --- Cached market/news fetchers ---
function createTools(fetchFn = fetch, now = Date.now) {
  const cache = {}; // key -> { at, data }
  const pending = {};
  async function cached(key, loader) {
    if (!cache[key] || now() - cache[key].at >= TTL[key]) {
      if (!pending[key]) {
        pending[key] = loader()
          .then(data => { cache[key] = { at: now(), data }; })
          .catch(() => null)
          .finally(() => { pending[key] = null; });
      }
      await pending[key];
    }
    return cache[key] ? { updatedAt: cache[key].at, ...cache[key].data } : null;
  }
  const loaders = {
    fx: async () => parseFx(await fetchJson(fetchFn,
      'https://api.frankfurter.dev/v1/latest?base=EUR&symbols=' + FX_SYMBOLS.join(','))),
    crypto: async () => parseCrypto(await fetchJson(fetchFn,
      'https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=10&page=1&price_change_percentage=24h&ids=' + CRYPTO_IDS.join(','))),
    metals: async () => {
      const [gold, silver] = await Promise.all([
        fetchJson(fetchFn, 'https://api.gold-api.com/price/XAU'),
        fetchJson(fetchFn, 'https://api.gold-api.com/price/XAG')
      ]);
      return { source: 'Gold API（美元/盎司）', gold: parseMetal(gold, 'XAU'), silver: parseMetal(silver, 'XAG') };
    },
    // Tankerkönig public demo key (documented for testing; MTS-K real data).
    // If it ever stops working the panel shows 暂无数据源 instead of numbers.
    fuel: async () => parseFuel(await fetchJson(fetchFn,
      'https://creativecommons.tankerkoenig.de/json/list.php?lat=' + MUNICH.lat + '&lng=' + MUNICH.lon +
      '&rad=5&sort=dist&type=all&apikey=00000000-0000-0000-0000-000000000002')),
    news: async () => {
      const settled = await Promise.allSettled(
        NEWS_SOURCES.map(s => fetchText(fetchFn, s.url)));
      const list = mergeNews(settled.map((r, i) =>
        r.status === 'fulfilled' ? parseRss(r.value, NEWS_SOURCES[i].name, 8) : []));
      if (!list.length) throw new Error('news payload');
      return { source: NEWS_SOURCES.map(s => s.name).join(' / ') + ' RSS', list };
    },
    sunAir: async () => {
      const [sun, air] = await Promise.all([
        fetchJson(fetchFn, 'https://api.open-meteo.com/v1/forecast?latitude=' + MUNICH.lat + '&longitude=' + MUNICH.lon +
          '&daily=sunrise,sunset&timezone=Europe%2FBerlin&forecast_days=1'),
        fetchJson(fetchFn, 'https://air-quality-api.open-meteo.com/v1/air-quality?latitude=' + MUNICH.lat +
          '&longitude=' + MUNICH.lon + '&current=european_aqi,pm2_5')
      ]);
      return parseSunAir(sun, air);
    }
  };
  return {
    async get() {
      const [fx, crypto, metals, fuel, news, sunAir] = await Promise.all(
        ['fx', 'crypto', 'metals', 'fuel', 'news', 'sunAir'].map(key => cached(key, loaders[key])));
      return { fx, crypto, metals, fuel, news, sunAir, calendar: calendarInfo(new Date(now())) };
    }
  };
}

module.exports = {
  FX_SYMBOLS, CRYPTO_IDS, TTL,
  parseFx, parseCrypto, parseMetal, parseFuel, parseRss, mergeNews, NEWS_SOURCES, parseSunAir, aqiLabel,
  lunarOf, dayGanzhi, huangli, easterSunday, lunarFestival, upcomingHolidays, calendarInfo,
  createTools
};
