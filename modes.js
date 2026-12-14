// Per-window run modes (v1.6.4, search-news added v1.6.11). Exactly one of
// these is active per window; plain search stays outside the browse modes
// and is mutually exclusive with them, while search-news runs search and
// news forwarding together in one mode.
const MODES = ['off', 'browse-post', 'browse-news', 'browse-only', 'search-news'];
const MODE_NAMES = {
  off: '关闭',
  'browse-post': '浏览＋发帖',
  'browse-news': '浏览＋转发',
  'browse-only': '仅浏览',
  'search-news': '搜索＋转发'
};
// Daily-timer modes before v1.6.4.
const LEGACY_TIMER_MODES = { browse: 'browse-only', post: 'browse-post' };

function isMode(value) {
  return MODES.includes(value);
}

// Infer a mode from pre-v1.6.4 saved state so existing plans keep running.
function inferMode({ newsEnabled, postingEnabled, onlyPosting, browsing } = {}) {
  if (newsEnabled) return 'browse-news';
  if (postingEnabled && onlyPosting) return 'browse-post';
  if (browsing) return 'browse-only';
  return 'off';
}

function normalizeTimerMode(value) {
  return LEGACY_TIMER_MODES[value] || value;
}

// The extension's browseOnly flag drives plain browsing. In browse-post the
// posting controller browses between rounds instead, so the flag stays off.
function browsingFlag(mode) {
  return mode === 'browse-news' || mode === 'browse-only';
}

// Modes that run the news-forwarding plan (browse-news browses between
// rounds, search-news searches between rounds).
function newsMode(mode) {
  return mode === 'browse-news' || mode === 'search-news';
}

module.exports = { MODES, MODE_NAMES, isMode, inferMode, normalizeTimerMode, browsingFlag, newsMode };
