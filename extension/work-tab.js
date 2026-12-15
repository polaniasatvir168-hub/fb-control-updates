import { facebookUrl } from './profile-data.js';

export const facebookHome = 'https://www.facebook.com/';

export function isFacebookHome(value) {
  const url = facebookUrl(value);
  return Boolean(url && (url.pathname === '/' || url.pathname === '/home.php'));
}

export async function currentWorkTab(windowId, { allowOtherPage = false } = {}) {
  const [tab] = await chrome.tabs.query({ windowId, active: true });
  if (!Number.isSafeInteger(tab?.id) || tab.windowId !== windowId) {
    throw new Error('没有找到绑定窗口的当前标签页。');
  }
  const url = tab.pendingUrl || tab.url || '';
  if (!facebookUrl(url) && !/^(?:about:blank|chrome:\/\/newtab\/?|edge:\/\/newtab\/?|about:newtab)$/i.test(url)) {
    if (allowOtherPage) return null;
    throw new Error('请将当前标签页切到 Facebook 或空白页。扩展会沿用当前标签页。');
  }
  return tab;
}

export function readAndScrollFeed(scroll) {
  if (location.pathname !== '/' && location.pathname !== '/home.php') return 'other';
  if (document.readyState !== 'complete') return 'loading';
  const main = document.querySelector('[role="main"], main');
  const feed = main?.querySelector('[role="feed"]') || main;
  if (!feed) return 'loading';
  const visible = element => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 80;
  };
  const articles = [...feed.querySelectorAll('article, [role="article"], [data-pagelet^="FeedUnit"]')];
  const readable = articles.some(article => {
    if (!visible(article) || article.getAttribute('aria-busy') === 'true') return false;
    // Offscreen posts and empty skeleton cards must not reset the recovery timer.
    const text = (article.innerText || '').replace(/\s/g, '');
    if (text.length >= 12) return true;
    return [...article.querySelectorAll('img, video')].some(media =>
      visible(media) && (media.tagName === 'VIDEO' ? media.readyState >= 2 :
        media.complete && media.naturalWidth > 100 && media.naturalHeight > 80));
  });
  if (!readable) return 'loading';
  const inflight = feed.getAttribute('aria-busy') === 'true' ||
    [...feed.querySelectorAll('[role="progressbar"], [aria-busy="true"]')].some(element => {
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0 && rect.top < innerHeight && rect.bottom > 0;
    });
  if (inflight) return 'loading';
  let scrolling = document.scrollingElement || document.documentElement;
  for (let element = feed; element && element !== scrolling; element = element.parentElement) {
    if (element.scrollHeight > element.clientHeight + 8 && /auto|scroll|overlay/.test(getComputedStyle(element).overflowY)) {
      scrolling = element;
      break;
    }
  }
  const before = scrolling.scrollTop;
  if (scroll) scrolling.scrollBy({top:Math.min(620, Math.max(180, Math.round(innerHeight * .58))), behavior:'instant'});
  return scrolling.scrollTop > before ? 'scrolled' : 'ready';
}
