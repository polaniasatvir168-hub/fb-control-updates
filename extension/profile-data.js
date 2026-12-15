export function facebookUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && /^(?:[\w-]+\.)*facebook\.com$/i.test(url.hostname) &&
        !url.username && !url.password && !url.port) return url;
  } catch {}
  return null;
}

export function profileKey(value) {
  const url = facebookUrl(value);
  if (!url) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 1 && parts[0] === 'profile.php' && /^\d+$/.test(url.searchParams.get('id') || '')) {
    return `https://www.facebook.com/profile.php?id=${url.searchParams.get('id')}`;
  }
  if (parts.length === 3 && parts[0].toLowerCase() === 'people' && /^\d+$/.test(parts[2])) {
    return `https://www.facebook.com/profile.php?id=${parts[2]}`;
  }
  if (parts.length === 1 && /^[a-z0-9._-]+$/i.test(parts[0]) && !/\.php$/i.test(parts[0]) &&
      !/^(?:search|groups|pages|watch|marketplace|events|gaming|messages|photos?|reels?|stories|login|help|settings|friends|notifications|checkpoint)$/i.test(parts[0])) {
    return `https://www.facebook.com/${parts[0].toLowerCase()}`;
  }
  return null;
}

export function peopleSearch(config) {
  let url;
  if (config?.url) {
    url = facebookUrl(config.url);
    if (!url || !/^\/search\/people\/?$/.test(url.pathname)) {
      throw new Error('请输入有效的 Facebook 人员搜索链接。');
    }
    url = new URL(url.href);
  } else {
    const query = String(config?.name || '').trim();
    if (!query) throw new Error('请输入要搜索的姓名。');
    url = new URL('https://www.facebook.com/search/people/');
    url.searchParams.set('q', query);
  }
  if (config?.cityId) {
    const filter = { 'city:0': JSON.stringify({ name: 'users_location', args: String(config.cityId) }) };
    const bytes = new TextEncoder().encode(JSON.stringify(filter));
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    url.searchParams.set('filters', btoa(binary));
  }
  return url.href;
}

function absoluteDays(year, month, day, now) {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  const from = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  const to = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return to >= from ? Math.round((to - from) / 86400000) : null;
}

export function parseUpdateDays(value, now = new Date()) {
  const text = String(value || '').normalize('NFKC').trim().toLowerCase();
  if (/^(?:刚刚|剛剛|今天|just now|today|gerade eben|heute)[。.]?$/.test(text)) return 0;
  if (/^(?:昨天|yesterday|gestern)[。.]?$/.test(text)) return 1;

  const cn = text.match(/^(\d+)\s*(年|個月|个月|月|週|周|星期|天|日|小时|小時|分鐘|分钟|秒)\s*前[。.]?$/);
  if (cn) {
    const units = { 年: 365, 個月: 30, 个月: 30, 月: 30, 週: 7, 周: 7, 星期: 7, 天: 1, 日: 1, 小时: 1 / 24, 小時: 1 / 24, 分鐘: 1 / 1440, 分钟: 1 / 1440, 秒: 1 / 86400 };
    return Number(cn[1]) * units[cn[2]];
  }

  const en = text.match(/^(\d+|a|an|one)\s+(year|month|week|day|hour|minute|second)s?\s+ago\.?$/);
  if (en) {
    const units = { year: 365, month: 30, week: 7, day: 1, hour: 1 / 24, minute: 1 / 1440, second: 1 / 86400 };
    return (/^\d+$/.test(en[1]) ? Number(en[1]) : 1) * units[en[2]];
  }

  const de = text.match(/^(?:vor\s+)?(\d+|ein(?:e[nm]?)?)\s+(jahr(?:e|en)?|monat(?:e|en)?|woche[n]?|tag(?:e|en)?|stunde[n]?|minute[n]?|sekunde[n]?)\.?$/);
  if (de) {
    const units = [365, 30, 7, 1, 1 / 24, 1 / 1440, 1 / 86400];
    const index = ['jahr', 'monat', 'woch', 'tag', 'stund', 'minut', 'sekund'].findIndex(unit => de[2].startsWith(unit));
    return (/^\d+$/.test(de[1]) ? Number(de[1]) : 1) * units[index];
  }

  const ymd = text.match(/^(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?$/);
  if (ymd) return absoluteDays(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]), now);
  const dmy = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
  if (dmy) return absoluteDays(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]), now);

  const months = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const english = text.match(/^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (english) {
    const month = months.findIndex(name => name === english[1] || name.slice(0, 3) === english[1]) + 1;
    if (month) return absoluteDays(Number(english[3]), month, Number(english[2]), now);
  }
  return null;
}
