// People-search landing classification (v1.6.33).
//
// Alex 2026-12-16: windows 03/04/06 all reported 「无法打开人员搜索。请检查
// Facebook 登录状态、网络和搜索链接」 while logged in, online and with no
// checkpoint. The old check was a single strict URL equality (pathname +
// q + filters byte-for-byte, tab status complete) with a 20s deadline and
// no landing diagnostics, so any Facebook URL rewrite (filters dropped or
// re-encoded, __tn__ added, redirect to /search/top), a slow render, an
// empty result set, or a search rate-limit page all collapsed into the
// same misleading "check your login" error.
//
// This module is pure (no chrome/DOM) so it is unit-testable: background.js
// feeds it a probe gathered by page.js searchProbe() plus the tab URL.

import { facebookUrl } from './profile-data.js';

const normQuery = value => String(value || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

// Relaxed search-URL match: /search/people, /search/top and bare /search
// all count; filters are ignored entirely (Facebook rewrites/drops them);
// q must match when both sides carry one, but a stripped q still counts.
export function isSearchUrl(value, expectedValue) {
  const actual = facebookUrl(value);
  const expected = facebookUrl(expectedValue);
  if (!actual || !expected) return false;
  if (!/^\/search(?:\/(?:people|top))?\/?$/.test(actual.pathname)) return false;
  const actualQ = normQuery(actual.searchParams.get('q'));
  const expectedQ = normQuery(expected.searchParams.get('q'));
  return !actualQ || !expectedQ || actualQ === expectedQ;
}

// Fallback URL shapes to retry when the original does not open: same
// people search without the city filter (a stale/invalid filter can make
// Facebook bounce the page), then the general /search/top shape.
export function searchUrlVariants(searchUrl) {
  const base = facebookUrl(searchUrl);
  if (!base) return [];
  const variants = [];
  const seen = new Set([base.href]);
  const push = (url, label) => {
    if (!seen.has(url.href)) { seen.add(url.href); variants.push({ url: url.href, label }); }
  };
  if (base.searchParams.has('filters')) {
    const noFilters = new URL(base.href);
    noFilters.searchParams.delete('filters');
    push(noFilters, '去掉城市筛选');
  }
  const top = new URL('https://www.facebook.com/search/top/');
  const q = base.searchParams.get('q');
  if (q) top.searchParams.set('q', q);
  push(top, '综合搜索页');
  return variants;
}

const RATE_LIMIT = /暂时无法使用|暫時無法使用|操作过于频繁|操作過於頻繁|请求过于频繁|請求過於頻繁|使用此功能的速度过快|使用此功能的速度過快|你的帐户已被限制|你的帳戶已被限制|帐户.*(?:暂时|暫時).*限制|请稍后再试|請稍後再試|temporarily blocked|you(?:'re| are) temporarily|too many requests|rate.?limit|try again later|please try again|vorübergehend gesperrt|zu viele anfragen|versuche es später/i;
const EMPTY = /找不到任何[结結]果|未找到.*[结結]果|没有.*搜索[结結]果|沒有.*搜索[结結]果|找不到.*結果|无搜索结果|無搜索結果|no results(?: found| for)?|we didn'?t find any results|keine ergebnisse/i;
const LOGIN = /登录 facebook|登入 facebook|log in to facebook|facebook 登录|facebook 登入|anmelden bei facebook/i;
const CHECKPOINT = /验证你的身份|驗證你的身分|确认你的身份|確認你的身分|安全检查|安全檢查|confirm your identity|security check|identität bestätigen/i;

// probe: { url, title, text, searchBox, candidates, busy, hasPassword,
// hasFilterUi } — every field optional; missing signals just narrow the
// classification instead of failing it.
export function classifyLanding(probe, expectedValue) {
  const url = facebookUrl(probe?.url);
  const pathname = url?.pathname || '';
  const text = String(probe?.text || '');
  const title = String(probe?.title || '').trim();
  const candidates = Number(probe?.candidates) || 0;
  const onSearchPath = /^\/search(?:\/(?:people|top))?\/?$/.test(pathname);
  const qMatches = isSearchUrl(probe?.url, expectedValue);
  const expectedQ = normQuery(facebookUrl(expectedValue)?.searchParams.get('q'));
  const boxMatches = Boolean(expectedQ) && normQuery(probe?.searchBox) === expectedQ;
  const done = kind => ({ kind, pathname, title });

  if (/^\/(?:login|checkpoint)\b/.test(pathname)) {
    return done(pathname.startsWith('/checkpoint') ? 'checkpoint' : 'login');
  }
  if (CHECKPOINT.test(text) && !onSearchPath) return done('checkpoint');
  if (probe?.hasPassword && (LOGIN.test(text) || LOGIN.test(title) || !onSearchPath)) return done('login');
  if (RATE_LIMIT.test(text) || RATE_LIMIT.test(title)) return done('rateLimit');
  if (onSearchPath && EMPTY.test(text) && !candidates) return done('empty');
  if (candidates > 0 && (onSearchPath || boxMatches || probe?.hasFilterUi)) return done('results');
  if (onSearchPath && (qMatches || boxMatches || probe?.hasFilterUi)) return done('search');
  if (boxMatches && probe?.hasFilterUi) return done('search');
  if (probe?.busy && onSearchPath) return done('loading');
  return done('unknown');
}

export const landingLabel = kind => ({
  results: '搜索结果页',
  empty: '搜索无结果',
  search: '搜索页（结果加载中）',
  loading: '搜索页加载中',
  login: '登录页',
  checkpoint: '验证页',
  rateLimit: '限流提示页',
  unknown: '未知页面'
}[kind] || '未知页面');

// Escalating pause after a rate-limit landing: 5, 10, then 20 minutes.
export const rateLimitPauseMs = hits => [5, 10, 20][Math.min(Math.max(hits, 1), 3) - 1] * 60000;
