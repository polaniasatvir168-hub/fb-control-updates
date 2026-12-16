// Landing probe (v1.6.33): raw signals from whatever page the search tab
// actually landed on, classified in search-open.js. Self-contained for
// chrome.scripting serialization; never throws on odd pages.
export function searchProbe() {
  const root = document.querySelector('[role="main"], main') || document.body;
  const text = (root?.innerText || '').slice(0, 6000);
  let searchBox = '';
  for (const input of document.querySelectorAll('input[type="search"], input[aria-label], input[placeholder]')) {
    const label = `${input.getAttribute('aria-label') || ''} ${input.getAttribute('placeholder') || ''}`;
    if (input.type === 'search' || /搜索|search|suche/i.test(label)) { searchBox = input.value || ''; break; }
  }
  const ignored = /^(?:search|groups|pages|watch|marketplace|events|gaming|messages|photo|photos|reel|reels|stories|login|help|home\.php|settings|friends|notifications|checkpoint)$/i;
  const seen = new Set();
  for (const anchor of root.querySelectorAll('a[href]')) {
    if (!anchor.querySelector('img, svg image, [role="img"]')) continue;
    let url;
    try { url = new URL(anchor.href, location.href); } catch { continue; }
    if (!/(?:^|\.)facebook\.com$/i.test(url.hostname)) continue;
    const path = url.pathname.split('/').filter(Boolean);
    if (path.length === 1 && !ignored.test(path[0]) && /^[a-z0-9._-]+$/i.test(path[0]) && !/\.php$/i.test(path[0])) seen.add(path[0].toLowerCase());
    else if (path[0] === 'profile.php' && /^\d+$/.test(url.searchParams.get('id') || '')) seen.add('id:' + url.searchParams.get('id'));
    else if (path[0] === 'people' && path.length === 3 && /^\d+$/.test(path[2])) seen.add('id:' + path[2]);
  }
  return {
    url: location.href,
    title: document.title || '',
    text,
    searchBox,
    candidates: seen.size,
    busy: Boolean(root.querySelector('[role="progressbar"], [aria-busy="true"]')),
    hasPassword: Boolean(document.querySelector('input[type="password"]')),
    hasFilterUi: /筛选|篩選|filters?\b/i.test(text) || Boolean(document.querySelector('[role="complementary"]'))
  };
}

export function searchPage(action, requestedUrl) {
  if (!/^\/search(?:\/(?:people|top))?\/?$/.test(location.pathname)) return { invalidPage: true };

  const root = document.querySelector('[role="main"], main') || document.body;
  const ignored = /^(?:search|groups|pages|watch|marketplace|events|gaming|messages|photo|photos|reel|reels|stories|login|help|home\.php|settings|friends|notifications)$/i;

  function profileUrl(anchor) {
    const url = new URL(anchor.href, location.href);
    if (url.protocol !== 'https:' || !/^(?:[\w-]+\.)*facebook\.com$/i.test(url.hostname)) return null;
    const path = url.pathname.split('/').filter(Boolean);
    if (!path.length || ignored.test(path[0])) return null;
    if (path[0] === 'profile.php' && /^\d+$/.test(url.searchParams.get('id') || '')) {
      return `https://www.facebook.com/profile.php?id=${url.searchParams.get('id')}`;
    }
    if (path.length === 1 && /^[a-z0-9._-]+$/i.test(path[0]) && !/\.php$/i.test(path[0])) {
      return `https://www.facebook.com/${path[0].toLowerCase()}`;
    }
    if (path[0] === 'people' && path.length === 3 && /^\d+$/.test(path[2])) {
      return `https://www.facebook.com/profile.php?id=${path[2]}`;
    }
    return null;
  }


  // Avatar URL extraction (v1.6.21). Facebook renders profile pictures in
  // several shapes: <img>, <svg><image href> (the common circular avatar —
  // v1.6.20 only read <img>, so on the real machine no avatar URL was ever
  // found and every check passed with 没取到头像地址）, background-image on a
  // div/[role=img], srcset-only or lazy data-src images. Cover all of them;
  // only http(s) fbcdn/facebook image URLs are accepted.
  function avatarImageUrl(raw) {
    if (!raw) return '';
    try {
      const url = new URL(String(raw).trim(), location.href);
      if (!/^https?:$/.test(url.protocol)) return '';
      if (!/(?:^|\.)fbcdn\.net$/i.test(url.hostname) &&
          !/(?:^|\.)facebook\.com$/i.test(url.hostname)) return '';
      return url.href;
    } catch { return ''; }
  }
  function avatarSrcsetEntries(srcset) {
    const entries = [];
    for (const entry of String(srcset || '').split(',')) {
      const [raw, descriptor] = entry.trim().split(/\s+/);
      const width = descriptor?.endsWith('w') ? parseFloat(descriptor)
        : descriptor?.endsWith('x') ? parseFloat(descriptor) * 100 : 0;
      const url = avatarImageUrl(raw);
      if (url) entries.push({ url, width });
    }
    return entries.sort((a, b) => b.width - a.width);
  }
  function avatarSrcsetUrl(srcset) {
    return avatarSrcsetEntries(srcset)[0]?.url || '';
  }
  // Declared size in a CDN URL (…_s50x50): a tiny variant is unrecognisable
  // (v1.6.32), so rank larger declared sizes first and penalise <=72px.
  function avatarUrlSizeScore(url) {
    const match = String(url || '').match(/[_/][sp](\d{2,4})x(\d{2,4})(?=[_&./]|$)/i);
    if (!match) return 0;
    const size = Math.min(Number(match[1]), Number(match[2]));
    return size <= 72 ? -40 : size >= 320 ? 25 : size >= 160 ? 12 : 0;
  }
  function avatarUrlsFrom(scope) {
    if (!scope) return [];
    const found = [];
    const push = (raw, score) => { const url = avatarImageUrl(raw); if (url) found.push({ url, score: score + avatarUrlSizeScore(url) }); };
    const elements = [scope, ...scope.querySelectorAll('img, svg image, image, [role="img"], div, span, i')];
    for (const element of elements) {
      const tag = element.tagName?.toLowerCase();
      if (tag === 'img') {
        push(element.currentSrc, 60);
        // Every srcset entry (v1.6.32), largest first: the single best entry
        // can still be a small variant while a larger one sits in the list.
        for (const entry of avatarSrcsetEntries(element.getAttribute('srcset'))) {
          push(entry.url, 70 + Math.min(20, entry.width / 36));
        }
        push(element.getAttribute('src'), 50);
        for (const attr of ['data-src', 'data-original', 'data-lazy-src', 'data-url']) {
          push(element.getAttribute(attr), 40);
        }
      } else if (tag === 'image') {
        push(element.getAttribute('href'), 80);
        push(element.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href'), 80);
        push(element.getAttribute('xlink:href'), 80);
      }
      const style = element.getAttribute?.('style') || '';
      const inline = style.match(/background(?:-image)?\s*:[^;]*url\((['"]?)(.*?)\1\)/i);
      if (inline) push(inline[2], 45);
      else if (element.getAttribute?.('role') === 'img') {
        const computed = getComputedStyle(element).backgroundImage || '';
        const match = computed.match(/url\((['"]?)(.*?)\1\)/);
        if (match) push(match[2], 45);
      }
    }
    found.sort((a, b) => b.score - a.score);
    const urls = [];
    for (const item of found) if (!urls.includes(item.url)) urls.push(item.url);
    return urls.slice(0, 5);
  }
  function avatarUrlFrom(scope) {
    return avatarUrlsFrom(scope)[0] || '';
  }

  const items = new Map();
  const names = new Map();
  const nameLinks = new Map();
  for (const anchor of root.querySelectorAll('a[href]')) {
    const url = profileUrl(anchor);
    if (!url) continue;
    const label = (anchor.innerText || '').trim();
    if (label && label.length <= 90) {
      names.set(url, label);
      if (!anchor.querySelector('img, svg image, [role="img"]')) nameLinks.set(url, anchor);
    }
    if (!anchor.querySelector('img, svg image, [role="img"]')) continue;
    const bounds = anchor.getBoundingClientRect();
    if (bounds.width < 26 || bounds.height < 26 || items.has(url)) continue;
    items.set(url, anchor);
  }

  if (action === 'resultOnly') {
    if ([...items.keys()].some(url => names.has(url))) return 'found';
    if (root.querySelector('[role="progressbar"],[aria-busy="true"]')) return 'waiting';
    return /找不到任何[结結]果|未找到.*[结結]果|没有.*搜索[结結]果|沒有.*搜索[结結]果|找不到.*結果|无搜索结果|無搜索結果|no results(?: found| for)?|we didn'?t find any results|keine ergebnisse/i.test(root.innerText) ? 'empty' : 'waiting';
  }
  if (action === 'labels') {
    const kept = new Set();
    for (const record of requestedUrl) {
      const anchor = nameLinks.get(record.url) || items.get(record.url);
      if (!anchor) continue;
      const existing = anchor.nextElementSibling;
      const badge = existing?.hasAttribute('data-fb-control-update') ? existing : document.createElement('span');
      badge.setAttribute('data-fb-control-update', '');
      badge.style.cssText = 'display:inline-block;margin:3px 6px;padding:2px 7px;border-radius:7px;background:#dbeafe;color:#173c6d;font:600 12px/1.4 system-ui,sans-serif;vertical-align:middle;';
      badge.textContent = record.updated ? `主页更新 · ${record.updated}` : '已检查 · 暂无更新时间';
      badge.title = record.observedAt ? `检查时显示的时间（${new Date(record.observedAt).toLocaleString()}）` : '';
      if (badge !== existing) anchor.insertAdjacentElement('afterend', badge);
      kept.add(badge);
    }
    for (const badge of root.querySelectorAll('[data-fb-control-update]')) {
      if (!kept.has(badge)) badge.remove();
    }
    return true;
  }

  if (action === 'open') {
    const anchor = items.get(requestedUrl);
    if (!anchor) return { missing: true };
    anchor.scrollIntoView({ block: 'center' });
    const oldTarget = anchor.getAttribute('target');
    anchor.setAttribute('target', '_self');
    anchor.click();
    if (oldTarget === null) anchor.removeAttribute('target');
    else anchor.setAttribute('target', oldTarget);
    return { opened: true };
  }

  const documentScroll = document.scrollingElement || document.documentElement;
  function nearestScrollContainer(element) {
    for (let candidate = element; candidate && candidate !== documentScroll; candidate = candidate.parentElement) {
      if (candidate.clientHeight < 120 || candidate.scrollHeight - candidate.clientHeight <= 8) continue;
      if (/^(?:auto|scroll|overlay)$/.test(getComputedStyle(candidate).overflowY)) return candidate;
    }
    return null;
  }

  const resultContainers = new Map();
  for (const anchor of [...items.values()].slice(0, 12)) {
    const container = nearestScrollContainer(anchor);
    if (container) resultContainers.set(container, (resultContainers.get(container) || 0) + 1);
  }
  const scrolling = [...resultContainers].sort((a, b) => b[1] - a[1])[0]?.[0] ||
    nearestScrollContainer(root) || nearestScrollContainer(root.querySelector('[role="feed"], [role="list"]')) ||
    documentScroll;
  if (action === 'restoreScroll') {
    const position = Math.min(requestedUrl, scrolling.scrollHeight - scrolling.clientHeight);
    if (position > scrolling.scrollTop + 8) {
      scrolling.scrollTo({ top: position, behavior: 'instant' });
    }
    return true;
  }
  if (action === 'scrollRetry') {
    scrolling.scrollBy({ top: -Math.min(240, scrolling.clientHeight / 3), behavior: 'instant' });
    return true;
  }
  if (action === 'scroll') {
    scrolling.scrollBy({ top: Math.max(120, Math.round(scrolling.clientHeight * .85)), behavior: 'instant' });
    return { position: scrolling.scrollTop, height: scrolling.scrollHeight };
  }

  function listedLocation(url, avatar) {
    const label = /(?:^|[\n·•])[^\S\r\n]*(?:目前所在地|所在地區|所在地|所在地区|現居地?|现居地?|居住地|居住在|居住於|居住于|住在|來自|来自|Lives in|Current city|Location|From|Wohnt in|Wohnort)[^\S\r\n]*(?:[:：]\s*|[ \t]+|\r?\n[ \t]*)([^\r\n·•]+)/i;
    let card = nameLinks.get(url) || avatar;
    for (let level = 0; card && card !== root && level < 10; level += 1, card = card.parentElement) {
      const others = [...card.querySelectorAll('a[href]')].some(link => {
        const other = profileUrl(link);
        return other && other !== url && items.has(other);
      });
      if (others) break;
      const match = (card.innerText || '').normalize('NFKC').replace(/[\u200b-\u200f\u2066-\u2069\ufeff]/g, '').match(label);
      if (match) return match[1].trim();
    }
    return '';
  }

  return {
    candidates: Array.from(items, ([url, anchor]) => ({
      url,
      name: names.get(url) || anchor.getAttribute('aria-label') || anchor.querySelector('img')?.alt || '',
      location: listedLocation(url, anchor),
      ...(() => {
        // Up to 3 distinct avatar candidates (v1.6.29): the first URL is
        // sometimes a wrong/blank image, so the checker tries each in turn.
        const urls = avatarUrlsFrom(anchor);
        if (!urls.length) {
          // The picture sometimes sits next to the link inside the result card.
          for (let card = anchor.parentElement, level = 0; card && card !== root && level < 3; level += 1, card = card.parentElement) {
            const others = [...card.querySelectorAll('a[href]')].some(link => {
              const other = profileUrl(link);
              return other && other !== url && items.has(other);
            });
            if (others) break;
            for (const found of avatarUrlsFrom(card)) if (!urls.includes(found)) urls.push(found);
            if (urls.length) break;
          }
        }
        return { avatar: urls[0] || '', avatars: urls.slice(0, 4) };
      })()
    })),
    position: scrolling.scrollTop,
    height: scrolling.scrollHeight,
    viewport: scrolling.clientHeight,
    nested: scrolling !== documentScroll,
    atEnd: scrolling.scrollHeight - scrolling.clientHeight - scrolling.scrollTop <= 8,
    waiting: Boolean(root.querySelector('[role="progressbar"], [aria-busy="true"]'))
  };
}

export async function profilePage(action, input = {}) {
  const root = document.querySelector('[role="main"], main') || document.body;
  const clean = value => (value || '').replace(/\s+/g, ' ').trim();
  const headingSelector = 'h1, [role="heading"][aria-level="1"]';
  const headings = [...root.querySelectorAll(headingSelector)]
    .filter(element => element.getBoundingClientRect().width > 0 && clean(element.innerText));

  function visible(element) {
    const bounds = element.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 &&
      getComputedStyle(element).visibility !== 'hidden' &&
      !element.closest('[aria-hidden="true"], [hidden]');
  }

  function expectedPage() {
    if (!input.url) return true;
    const expected = new URL(input.url);
    const sameHost = /(?:^|\.)facebook\.com$/i.test(expected.hostname) &&
      /(?:^|\.)facebook\.com$/i.test(location.hostname);
    if (!sameHost) return false;
    const path = value => value.replace(/\/$/, '');
    if (path(expected.pathname) === path(location.pathname) &&
        expected.searchParams.get('id') === new URL(location.href).searchParams.get('id')) return true;
    // Facebook often redirects profile.php?id=N to /username (or the reverse);
    // the canonical link still names the same profile.
    const canonical = document.querySelector('link[rel="canonical"]')?.href || '';
    if (!canonical) return false;
    try {
      const canon = new URL(canonical);
      return (path(canon.pathname) === path(expected.pathname) &&
          canon.searchParams.get('id') === expected.searchParams.get('id')) ||
        (path(canon.pathname) === path(location.pathname) &&
          canon.searchParams.get('id') === new URL(location.href).searchParams.get('id') &&
          Boolean(expected.searchParams.get('id')) === Boolean(canon.searchParams.get('id')) &&
          path(expected.pathname) === '/profile.php');
    } catch { return false; }
  }

  const nameElement = headings.find(element => clean(element.innerText) === input.name) || headings[0];
  const name = clean(nameElement?.innerText);
  const dialogs = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')].filter(visible);
  const lastDialog = dialogs[dialogs.length - 1];
  const addLabel = /^(?:添加好友|加好友|加为好友|加為好友|新增好友|Add Friend|Freund(?:in)? hinzufügen|Als Freund(?:in)? hinzufügen)$/i;
  const sentLabel = /^(?:取消请求|取消好友请求|取消好友邀[请請]|取消邀[请請]|已发送好友请求|(?:好友)?请求已发送|好友请求已送出|已送出交友邀請|Cancel (?:Friend )?Request|Friend Request Sent|Request Sent|Anfrage (?:abbrechen|gesendet)|Freundschaftsanfrage (?:zurückziehen|gesendet))$/i;
  const labels = element => [clean(element.innerText), clean(element.getAttribute('aria-label'))];
  const buttonSelector = 'button, [role="button"]';
  const outsideProfileActions = '[role="dialog"], [role="feed"], [role="article"]';
  const isSentButton = button => visible(button) && !button.closest(outsideProfileActions) &&
    [...labels(button), clean(button.getAttribute('title'))].some(label => sentLabel.test(label));

  function rememberFriendClick(button, scope) {
    const containers = [];
    for (let parent = button.parentElement; parent && containers.length < 6; parent = parent.parentElement) {
      if (parent === document.body) break;
      const controls = [...parent.querySelectorAll(buttonSelector)].filter(visible);
      if (controls.filter(item => labels(item).some(label => addLabel.test(label))).length !== 1 ||
        controls.some(isSentButton)) break;
      const box = button.getBoundingClientRect();
      const parentBox = parent.getBoundingClientRect();
      containers.push({ parent, x: box.left - parentBox.left, y: box.top - parentBox.top });
      if (parent === scope) break;
    }
    return { button, containers };
  }

  function clickedRequestWasSent(click) {
    if (click.button.isConnected && isSentButton(click.button)) return true;
    if (click.button.isConnected && visible(click.button) && labels(click.button).some(label => addLabel.test(label))) return false;
    return click.containers.some(({ parent, x, y }) => {
      if (!parent.isConnected) return false;
      const box = parent.getBoundingClientRect();
      const matches = [...parent.querySelectorAll(buttonSelector)].filter(button => {
        if (!isSentButton(button)) return false;
        const target = button.getBoundingClientRect();
        return Math.abs(target.top - box.top - y) <= 40 && Math.abs(target.left - box.left - x) <= 120;
      });
      return matches.length === 1;
    });
  }

  // Names often carry a bracketed nickname on one page but not the other
  // (v1.6.29 real-machine miss: 姓名未核对通过 blocked the whole review).
  // Compare bracket-stripped, space/punctuation-free, case-folded forms.
  // Common traditional->simplified characters in names (v1.6.32): search
  // results and the profile heading can render the same name in different
  // scripts, which exact comparison read as a different person.
  const tradToSimp = { '張': '张', '劉': '刘', '陳': '陈', '楊': '杨', '黃': '黄', '吳': '吴', '鄭': '郑',
    '謝': '谢', '韓': '韩', '馮': '冯', '鄧': '邓', '許': '许', '呂': '吕', '蘇': '苏', '盧': '卢', '蔣': '蒋',
    '賈': '贾', '葉': '叶', '閻': '阎', '餘': '余', '鍾': '钟', '譚': '谭', '鄒': '邹', '陸': '陆', '顧': '顾',
    '龍': '龙', '萬': '万', '錢': '钱', '湯': '汤', '賀': '贺', '賴': '赖', '龔': '龚', '傑': '杰', '偉': '伟',
    '強': '强', '軍': '军', '豔': '艳', '濤': '涛', '華': '华', '靜': '静', '麗': '丽', '國': '国', '慶': '庆',
    '榮': '荣', '興': '兴', '發': '发', '達': '达', '進': '进', '遠': '远', '運': '运', '連': '连', '選': '选',
    '鄉': '乡', '雲': '云', '靈': '灵', '鳳': '凤', '飛': '飞', '馬': '马', '駿': '骏', '騰': '腾', '歡': '欢',
    '樂': '乐', '悅': '悦', '愛': '爱', '寶': '宝', '貝': '贝', '瑩': '莹', '瑤': '瑶', '嫻': '娴', '嬌': '娇',
    '剛': '刚', '範': '范' };
  function normalizeName(value) {
    return clean(value).normalize('NFKC').toLowerCase()
      .replace(/[\(\uff08\[\u3010][^\)\uff09\]\u3011]*[\)\uff09\]\u3011]/g, ' ')
      // Alt-text / aria-label forms: 「张三的头像」, "Zhang San's profile picture".
      .replace(/(?:的(?:头像|頭像|个人主页|個人主頁|主页|主頁)|['\u2019]s (?:profile picture|profile|photo)|profile picture)\s*$/i, '')
      .replace(/[\s\u00b7\u30fb.,'\u2019\u2018"\u201c\u201d\-\u2013\u2014_]+/g, '')
      .replace(/./g, char => tradToSimp[char] || char);
  }
  // Name from every source the page offers (v1.6.32): h1 can lag or render
  // in a shape the heading selector misses, while document.title and
  // og:title already carry the profile name.
  function pageNameSources() {
    const sources = [];
    const og = document.querySelector('meta[property="og:title"]')?.content || '';
    if (og) sources.push(clean(og));
    const title = clean(document.title).replace(/\s*[|·\-–—]\s*Facebook\s*$/i, '');
    if (title && !/^facebook$/i.test(title)) sources.push(title);
    return sources;
  }
  function nameMatches(text, names) {
    const actual = normalizeName(text);
    if (!actual) return false;
    return names.some(expected => {
      const wanted = normalizeName(expected);
      return wanted && (actual === wanted || actual.startsWith(wanted) || wanted.startsWith(actual));
    });
  }

  function friendControls(allowAlternateHeading) {
    const profileRoot = document.querySelector('[role="main"], main') || document.body;
    const names = [input.name, input.resultName].filter(Boolean);
    // The caller already verified this is the expected profile by URL /
    // canonical link; a name-format difference must not block review then.
    // v1.6.32: document.title / og:title matching the candidate also counts
    // as verified — the h1 alone kept failing on the real machine while the
    // page plainly showed the right person.
    const urlVerified = Boolean(input.url) && expectedPage();
    const titleVerified = names.length > 0 &&
      pageNameSources().some(source => nameMatches(source, names));
    const verified = urlVerified || titleVerified;
    const matchesHeading = element => visible(element) &&
      !element.closest('[role="dialog"], [role="feed"], [role="article"], nav') &&
      (!names.length || verified || nameMatches(element.innerText, names));
    let heading = [...profileRoot.querySelectorAll(headingSelector)].find(matchesHeading) ||
      [...document.querySelectorAll(headingSelector)].find(matchesHeading);
    if (!heading && allowAlternateHeading) {
      heading = [...profileRoot.querySelectorAll('h2, [role="heading"], span[dir="auto"]')]
        .filter(element => matchesHeading(element) &&
          parseFloat(getComputedStyle(element).fontSize) >= 20)
        .sort((a, b) => parseFloat(getComputedStyle(b).fontSize) - parseFloat(getComputedStyle(a).fontSize))[0];
    }
    if (!heading) {
      // No usable heading (v1.6.32): on a verified profile, anchor on the
      // header add/sent button itself instead of declaring the name
      // unverified — that error masked the real screening result and left
      // clear adult males sitting in manual review.
      if (!verified) return { error: '当前资料页姓名未核对通过。' };
      const headerButtons = [...profileRoot.querySelectorAll(buttonSelector)].filter(button => {
        if (!visible(button) || button.closest('[role="dialog"], [role="feed"], [role="article"], nav, [aria-disabled="true"], [disabled]')) return false;
        const bounds = button.getBoundingClientRect();
        return bounds.top >= -200 && bounds.top <= 1100 &&
          [...labels(button), clean(button.getAttribute('title'))]
            .some(label => addLabel.test(label) || sentLabel.test(label));
      });
      if (headerButtons.some(button => [...labels(button), clean(button.getAttribute('title'))]
          .some(label => sentLabel.test(label)))) return { sent: true };
      const targets = headerButtons.filter(button => labels(button).some(label => addLabel.test(label)));
      if (targets.length === 1) return { button: targets[0], scope: profileRoot };
      if (targets.length > 1) return { error: '检测到多个添加按钮，请在 Facebook 内手动核对。' };
      return {};
    }
    const header = heading.getBoundingClientRect();
    for (let scope = heading.parentElement; scope && scope !== profileRoot && scope !== document.body; scope = scope.parentElement) {
      const buttons = [...scope.querySelectorAll(buttonSelector)].filter(button => {
        if (!visible(button) || button.closest('[role="dialog"], [role="feed"], [role="article"], [aria-disabled="true"], [disabled]')) return false;
        const bounds = button.getBoundingClientRect();
        return bounds.top >= header.top - 75 && bounds.top <= header.bottom + 190;
      });
      if (buttons.some(button => labels(button).some(label => sentLabel.test(label)))) return { sent: true };
      const targets = buttons.filter(button => labels(button).some(label => addLabel.test(label)));
      if (targets.length > 1) return { error: '检测到多个添加按钮，请在 Facebook 内手动核对。' };
      if (targets.length === 1) return { button: targets[0], scope };
    }
    return {};
  }

  function clearReviewBar() {
    const review = globalThis.fbControlManualReview;
    review?.controller.abort();
    review?.stopWatching?.();
    delete globalThis.fbControlManualReview;
    clearInterval(globalThis.fbControlReviewCountdown?.timer);
    delete globalThis.fbControlReviewCountdown;
    document.querySelector('#fb-control-review-bar')?.remove();
    delete globalThis.fbControlReviewBarSignature;
  }

  function startCountdown(host, caption, feedback, countdown) {
    caption.textContent = `窗口 ${String(input.slot).padStart(2, '0')} · 好友请求已发送`;
    const paused = Number.isFinite(countdown.remaining);
    let notified = false;
    const update = () => {
      if (!host.isConnected || !expectedPage()) {
        clearReviewBar();
        return;
      }
      const remaining = paused ? countdown.remaining : Math.max(0, countdown.deadline - Date.now());
      const seconds = Math.ceil(remaining / 1000);
      const message = paused ? `已暂停 · 剩余 ${seconds} 秒`
        : seconds ? `${seconds} 秒后寻找下一位` : '正在寻找下一位…';
      if (feedback.textContent !== message) feedback.textContent = message;
      if (!paused && !seconds && !notified) {
        notified = true;
        chrome.runtime.sendMessage({ type: 'manualCooldownElapsed', key: input.key })
          .catch(() => { if (host.isConnected) feedback.textContent = '寻找下一位时未能联系扩展，请查看中控。'; });
      }
    };
    const timer = paused ? null : setInterval(update, 250);
    globalThis.fbControlReviewCountdown = { ...countdown, host, key: input.key, timer };
    update();
  }

  function profileLocations() {
    const detailsLabel = /^(?:个人详情|個人詳情|个人详细信息|個人詳細資料|Intro|Details|Steckbrief)$/i;
    const currentLabel = /^(?:(?:目前所在地|所在地区|所在地|現居地?|现居地?|居住地|住在)|(?:Lives in|Current city|Wohnt in|Wohnort)(?=\s|[:：]|$))\s*[:：]?\s*/i;
    const hometownLabel = /^(?:(?:来自|來自|家乡|家鄉|故乡|故鄉)|(?:From|Hometown|Kommt aus|Heimatort)(?=\s|[:：]|$))\s*[:：]?\s*/i;
    const unrelatedLabel = /^(?:工作(?:单位|單位|于|於)|就读|就讀|在.+工作|毕业|畢業|Works? at\b|Studied at\b|Went to\b|Schule\b|Arbeitet bei\b)/i;
    const outsideDetails = '[role="dialog"], [role="feed"], [role="article"], article, nav';
    const fieldText = value => clean((value || '').normalize('NFKC').replace(/[\u200b-\u200f\u2066-\u2069\ufeff]/g, ''));
    const lines = element => (element.innerText || '').split(/[\r\n]+/).map(fieldText).filter(Boolean);
    const fields = { currentCity: '', hometown: '' };

    function displayed(element) {
      const bounds = element.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0 || getComputedStyle(element).visibility === 'hidden' ||
          element.closest(`[hidden], ${outsideDetails}`)) return false;
      const hidden = element.closest('[aria-hidden="true"]');
      // The details dialog can hide the whole profile from assistive technology while leaving it rendered.
      return !hidden || hidden.contains(root);
    }

    function valueFromRow(row, label) {
      const parts = lines(row);
      const prefix = parts[0]?.match(label)?.[0];
      if (!prefix || parts.length > 2) return '';
      const inline = fieldText(parts[0].slice(prefix.length));
      if (inline && parts.length === 1) return inline;
      if (inline || parts.length !== 2 || [currentLabel, hometownLabel, unrelatedLabel].some(pattern => pattern.test(parts[1]))) return '';
      const sameValue = element => displayed(element) && fieldText(element.innerText) === parts[1];
      if (row.matches('li, [role="listitem"]') || [...row.querySelectorAll('a[href]')].some(sameValue)) return parts[1];
      const children = [...row.children].filter(element => displayed(element) && fieldText(element.innerText));
      if (children.length === 2 && !fieldText(children[0].innerText).replace(label, '') && sameValue(children[1])) return parts[1];
      return '';
    }

    const title = [...root.querySelectorAll('h2, h3, [role="heading"], strong, b, span, div, p')]
      .find(element => detailsLabel.test(fieldText(element.innerText)) && displayed(element));
    for (let card = title?.parentElement, level = 0; card && card !== root && level < 8; card = card.parentElement, level += 1) {
      if (!displayed(card) || card.querySelector(outsideDetails) || lines(card).length > 45) break;
      const rows = [...card.querySelectorAll('li, [role="listitem"], div, p, span')].filter(displayed);
      for (const [field, label] of [['currentCity', currentLabel], ['hometown', hometownLabel]]) {
        if (fields[field]) continue;
        for (const row of rows) {
          const value = valueFromRow(row, label);
          if (!value || value.length > 200 || unrelatedLabel.test(value)) continue;
          fields[field] = value;
          break;
        }
      }
      if (fields.currentCity && fields.hometown) break;
    }
    // The title and its location rows can be rendered in separate cards.
    if (!fields.currentCity || !fields.hometown) {
      const rows = [...root.querySelectorAll('li, [role="listitem"], p, span, div')]
        .filter(row => row.children.length <= 3 && displayed(row) && !row.closest('aside, [role="complementary"]'));
      for (const [field, label] of [['currentCity', currentLabel], ['hometown', hometownLabel]]) {
        if (fields[field]) continue;
        for (const row of rows) {
          const value = valueFromRow(row, label);
          if (!value || value.length > 120 || unrelatedLabel.test(value)) continue;
          fields[field] = value;
          break;
        }
      }
    }
    return fields;
  }


  // Avatar URL extraction (v1.6.21). Facebook renders profile pictures in
  // several shapes: <img>, <svg><image href> (the common circular avatar —
  // v1.6.20 only read <img>, so on the real machine no avatar URL was ever
  // found and every check passed with 没取到头像地址）, background-image on a
  // div/[role=img], srcset-only or lazy data-src images. Cover all of them;
  // only http(s) fbcdn/facebook image URLs are accepted.
  function avatarImageUrl(raw) {
    if (!raw) return '';
    try {
      const url = new URL(String(raw).trim(), location.href);
      if (!/^https?:$/.test(url.protocol)) return '';
      if (!/(?:^|\.)fbcdn\.net$/i.test(url.hostname) &&
          !/(?:^|\.)facebook\.com$/i.test(url.hostname)) return '';
      return url.href;
    } catch { return ''; }
  }
  function avatarSrcsetEntries(srcset) {
    const entries = [];
    for (const entry of String(srcset || '').split(',')) {
      const [raw, descriptor] = entry.trim().split(/\s+/);
      const width = descriptor?.endsWith('w') ? parseFloat(descriptor)
        : descriptor?.endsWith('x') ? parseFloat(descriptor) * 100 : 0;
      const url = avatarImageUrl(raw);
      if (url) entries.push({ url, width });
    }
    return entries.sort((a, b) => b.width - a.width);
  }
  function avatarSrcsetUrl(srcset) {
    return avatarSrcsetEntries(srcset)[0]?.url || '';
  }
  // Declared size in a CDN URL (…_s50x50): a tiny variant is unrecognisable
  // (v1.6.32), so rank larger declared sizes first and penalise <=72px.
  function avatarUrlSizeScore(url) {
    const match = String(url || '').match(/[_/][sp](\d{2,4})x(\d{2,4})(?=[_&./]|$)/i);
    if (!match) return 0;
    const size = Math.min(Number(match[1]), Number(match[2]));
    return size <= 72 ? -40 : size >= 320 ? 25 : size >= 160 ? 12 : 0;
  }
  function avatarUrlsFrom(scope) {
    if (!scope) return [];
    const found = [];
    const push = (raw, score) => { const url = avatarImageUrl(raw); if (url) found.push({ url, score: score + avatarUrlSizeScore(url) }); };
    const elements = [scope, ...scope.querySelectorAll('img, svg image, image, [role="img"], div, span, i')];
    for (const element of elements) {
      const tag = element.tagName?.toLowerCase();
      if (tag === 'img') {
        push(element.currentSrc, 60);
        // Every srcset entry (v1.6.32), largest first: the single best entry
        // can still be a small variant while a larger one sits in the list.
        for (const entry of avatarSrcsetEntries(element.getAttribute('srcset'))) {
          push(entry.url, 70 + Math.min(20, entry.width / 36));
        }
        push(element.getAttribute('src'), 50);
        for (const attr of ['data-src', 'data-original', 'data-lazy-src', 'data-url']) {
          push(element.getAttribute(attr), 40);
        }
      } else if (tag === 'image') {
        push(element.getAttribute('href'), 80);
        push(element.getAttributeNS?.('http://www.w3.org/1999/xlink', 'href'), 80);
        push(element.getAttribute('xlink:href'), 80);
      }
      const style = element.getAttribute?.('style') || '';
      const inline = style.match(/background(?:-image)?\s*:[^;]*url\((['"]?)(.*?)\1\)/i);
      if (inline) push(inline[2], 45);
      else if (element.getAttribute?.('role') === 'img') {
        const computed = getComputedStyle(element).backgroundImage || '';
        const match = computed.match(/url\((['"]?)(.*?)\1\)/);
        if (match) push(match[2], 45);
      }
    }
    found.sort((a, b) => b.score - a.score);
    const urls = [];
    for (const item of found) if (!urls.includes(item.url)) urls.push(item.url);
    return urls.slice(0, 5);
  }
  function avatarUrlFrom(scope) {
    return avatarUrlsFrom(scope)[0] || '';
  }

  function profileAvatars() {
    // Ranked large profile-picture candidates for the second avatar check
    // (v1.6.29). v1.6.28 tried only the single best-scoring image; on the
    // real machine that image was apparently not the avatar (clear frontal
    // avatar reported 未检测到脸）, so return up to 3 and let the checker try
    // each. Anchor on the header: avatar sits left of / level with the h1,
    // is roughly square and usually circular-cropped; the wide cover photo
    // above and the photos grid / post images below are excluded.
    const heading = nameElement?.getBoundingClientRect();
    const candidates = [];
    for (const element of root.querySelectorAll('img, svg, [role="img"]')) {
      if (element.closest('[role="dialog"], [role="feed"], [role="article"], nav')) continue;
      const bounds = element.getBoundingClientRect();
      if (bounds.width < 40 || bounds.height < 40 || !visible(element)) continue; // small tiled windows shrink the avatar element
      if (bounds.width > bounds.height * 2.2) continue; // cover photo, not avatar
      if (heading) {
        if (bounds.top > heading.bottom + 180) continue; // photos grid / posts below header
        if (bounds.width > 320 && bounds.bottom < heading.top - 40) continue; // cover band above
        if (bounds.left > heading.right + 40) continue; // right-side media, not header avatar
      }
      const urls = avatarUrlsFrom(element);
      if (!urls.length) continue;
      const label = clean(element.alt) + ' ' + clean(element.getAttribute('aria-label')) +
        ' ' + clean(element.querySelector?.('img')?.alt) +
        ' ' + clean(element.closest('a')?.getAttribute('aria-label'));
      let score = Math.min(bounds.width, bounds.height);
      if (name && label.includes(name)) score += 500;
      if (/profile picture|头像|頭像|Profilbild/i.test(label)) score += 300;
      if (heading && Math.abs(bounds.top - heading.top) < 260 && bounds.left < heading.left + 40) score += 200;
      if (heading && bounds.bottom > heading.top - 160 && bounds.top < heading.bottom + 60) score += 150;
      if (Math.abs(bounds.width - bounds.height) < bounds.width * 0.25) score += 100;
      const radius = parseFloat(getComputedStyle(element).borderRadius) || 0;
      if (radius >= Math.min(bounds.width, bounds.height) * 0.4) score += 150; // circular crop
      if (bounds.width >= 100 && bounds.width <= 280) score += 80;
      for (const src of urls) candidates.push({ src, score });
    }
    candidates.sort((a, b) => b.score - a.score);
    const urls = [];
    for (const item of candidates) if (!urls.includes(item.src)) urls.push(item.src);
    for (const selector of ['meta[property="og:image"]', 'meta[property="og:image:url"]',
        'meta[name="twitter:image"]', 'link[rel="image_src"]']) {
      const found = avatarImageUrl(document.querySelector(selector)?.content ||
        document.querySelector(selector)?.href);
      if (found && !urls.includes(found)) urls.push(found);
    }
    return urls.slice(0, 5);
  }
  function profileAvatar() {
    return profileAvatars()[0] || '';
  }

  // Profile gender field (v1.6.30): the 个人详情/Intro card often states
  // 男性/女性 (Male/Female, Männlich/Weiblich) outright — far more reliable
  // than guessing from the avatar. Only a standalone row inside the details
  // card counts; post text, comments and friend lists are never read.
  function genderFromText(text) {
    const value = clean(text).normalize('NFKC')
      .replace(/^(?:性别|性別|Gender|Sex|Geschlecht)\s*[:：]\s*/i, '');
    if (/^(?:男性|男|Male|Man|Männlich|Mann)$/i.test(value)) return 'male';
    if (/^(?:女性|女|Female|Woman|Weiblich|Frau)$/i.test(value)) return 'female';
    return '';
  }
  function profileGender() {
    const detailsLabel = /^(?:个人详情|個人詳情|个人详细信息|個人詳細資料|Intro|Details|Steckbrief)$/i;
    const title = [...root.querySelectorAll('h2, h3, [role="heading"], strong, b, span, div, p')]
      .find(element => detailsLabel.test(clean(element.innerText)) && visible(element) &&
        !element.closest('[role="dialog"], [role="feed"], [role="article"], nav'));
    for (let card = title?.parentElement, level = 0; card && card !== root && level < 8;
        card = card.parentElement, level += 1) {
      if (!visible(card) || card.querySelector('[role="feed"], [role="article"]')) break;
      const rows = [...card.querySelectorAll('li, [role="listitem"], div, p, span')];
      if (rows.length > 120) break;
      for (const row of rows) {
        if (!visible(row) || row.closest('[role="dialog"], [role="feed"], [role="article"], nav')) continue;
        const lines = (row.innerText || '').split(/[\r\n]+/).map(clean).filter(Boolean);
        if (lines.length !== 1) continue;
        const gender = genderFromText(lines[0]);
        if (gender) return gender;
      }
    }
    return '';
  }

  // Cover photo + photos-grid images (v1.6.30 multi-image check): used only
  // when the avatar and gender field are inconclusive. Post/feed images and
  // the header avatar itself are excluded by the caller via URL dedupe.
  function profileExtraPhotos() {
    const heading = nameElement?.getBoundingClientRect();
    let cover = '';
    const photos = [];
    const photosLabel = /^(?:照片|相片|Photos|Fotos)$/i;
    const photosTitle = [...root.querySelectorAll('h2, h3, [role="heading"], strong, span, div')]
      .find(element => photosLabel.test(clean(element.innerText)) && visible(element) &&
        !element.closest('[role="dialog"], [role="feed"], [role="article"], nav'));
    let photosCard = null;
    for (let card = photosTitle?.parentElement, level = 0; card && card !== root && level < 6;
        card = card.parentElement, level += 1) {
      if (card.querySelectorAll('img, svg, [role="img"]').length >= 2) { photosCard = card; break; }
    }
    for (const element of root.querySelectorAll('img, svg, [role="img"]')) {
      if (element.closest('[role="dialog"], [role="feed"], [role="article"], nav')) continue;
      if (!visible(element)) continue;
      const bounds = element.getBoundingClientRect();
      const urls = avatarUrlsFrom(element);
      if (!urls.length) continue;
      if (!cover && bounds.width >= 240 && bounds.width > bounds.height * 2.2 &&
          (!heading || bounds.bottom < heading.top + 40)) {
        cover = urls[0];
        continue;
      }
      const inPhotosCard = photosCard && photosCard.contains(element);
      const leftColumn = heading && bounds.left < heading.left + 520 &&
        bounds.top > heading.bottom + 60;
      if ((inPhotosCard || leftColumn) && bounds.width >= 48 && bounds.height >= 48 &&
          bounds.width <= 480 && bounds.height <= 480 &&
          bounds.width < bounds.height * 2.2 && bounds.height < bounds.width * 2.2) {
        for (const url of urls) if (!photos.includes(url)) photos.push(url);
      }
      if (photos.length >= 4 && cover) break;
    }
    return { cover, photos: photos.slice(0, 4) };
  }

  // "更换了头像" post images (v1.6.32): a profile with no cover and no
  // photos grid still shows its own avatar full-size in that post — often
  // larger/clearer than the header crop. Only avatar-change posts count;
  // ordinary post photos may show other people and stay excluded.
  function profilePostPhotos() {
    const changed = /(?:更换了头像|更新了头像|更換了頭像|更新了頭像|更换了个人资料照片|updated (?:his|her|their) profile picture|changed (?:his|her|their) profile picture|Profilbild (?:aktualisiert|geändert))/i;
    const urls = [];
    for (const article of root.querySelectorAll('[role="article"], article')) {
      if (!changed.test(article.innerText || '')) continue;
      for (const element of article.querySelectorAll('img, svg, [role="img"]')) {
        const bounds = element.getBoundingClientRect();
        if (bounds.width < 80 || bounds.height < 80) continue; // header thumb, not the post image
        if (bounds.width > bounds.height * 2.2) continue;
        for (const url of avatarUrlsFrom(element)) {
          if (!urls.includes(url)) urls.push(url);
        }
      }
      if (urls.length >= 3) break;
    }
    return urls.slice(0, 3);
  }

  if (action === 'identify') {
    // The header/avatar/details may still be rendering (v1.6.32): a single
    // early read returned one wrong/small image, no gender and no extras,
    // and the gate passed a clear adult male. Wait until the heading and
    // at least one avatar candidate exist, up to ~4s, then take the best
    // read; the caller re-runs this gate once more before manual review.
    let avatars = profileAvatars();
    let gender = profileGender();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const headingReady = headings.some(element => visible(element)) ||
        pageNameSources().length > 0;
      if (avatars.length && headingReady && attempt >= 1) break;
      if (avatars.length && gender) break;
      await new Promise(resolve => setTimeout(resolve, 500));
      avatars = profileAvatars();
      gender = profileGender();
    }
    const extra = profileExtraPhotos();
    const displayName = name || pageNameSources()[0] || '';
    return { name: displayName, canonical: document.querySelector('link[rel="canonical"]')?.href || '', url: location.href, avatar: avatars[0] || '', avatars, gender, cover: extra.cover, photos: extra.photos, postPhotos: profilePostPhotos(), ...profileLocations() };
  }

  if (action === 'clearBar') {
    clearReviewBar();
    return true;
  }

  if (!expectedPage()) {
    if (input.key && (globalThis.fbControlManualReview?.key === input.key ||
      globalThis.fbControlReviewCountdown?.key === input.key)) clearReviewBar();
    return { changed: true };
  }
  if (action === 'locations') return profileLocations();

  if (action === 'markWindow') {
    if (!/^FBReview-[0-9a-f]{32}$/.test(input.marker || '')) return false;
    globalThis.fbControlPreviousTitle = { marker: input.marker, title: document.title };
    document.title = input.marker;
    return true;
  }
  if (action === 'restoreWindowTitle') {
    const previous = globalThis.fbControlPreviousTitle;
    if (previous?.marker === input.marker) {
      if (document.title === previous.marker) document.title = previous.title;
      delete globalThis.fbControlPreviousTitle;
    }
    return true;
  }

  if (action === 'read') {
    const label = /(?:个人主页更新时间|个人主页更新于|個人主頁更新於|個人檔案更新(?:於|時間)|Profile (?:was )?updated(?: on)?|Profil aktualisiert(?: am| vor)?)/i;
    const joined = /(?:开始使用\s*Facebook|開始使用\s*Facebook|加入\s*Facebook|Joined Facebook|Bei Facebook seit|Seit .+ auf Facebook)(?:\s|[:：]|$)/i;
    let missingUpdate = false;
    let dialogGender = '';
    // The details dialog can sit under an aria-hidden ancestor while fully
    // rendered (v1.6.34): visible() excluded it, read found no dialog, and
    // after retries the candidate went to manual review with its (often
    // years-old) update date plainly on screen. Accept rendered dialogs
    // regardless of aria-hidden; fall back to scanning the page text for
    // the label when no dialog element matches at all.
    const rendered = [...document.querySelectorAll('[role="dialog"], [aria-modal="true"]')]
      .filter(element => { const b = element.getBoundingClientRect();
        return b.width > 0 && b.height > 0 && getComputedStyle(element).visibility !== 'hidden'; });
    const scopes = rendered.length ? rendered : [document.body];
    for (const dialog of scopes) {
      const lines = (dialog.innerText || '').replace(/[\u200b-\u200f\u2066-\u2069\ufeff]/g, ' ')
        .split(/[\r\n]+/).map(clean).filter(Boolean);
      if (!dialogGender) {
        for (const line of lines) { dialogGender = genderFromText(line); if (dialogGender) break; }
      }
      for (let index = 0; index < lines.length; index += 1) {
        const match = lines[index].match(label);
        if (!match) continue;
        const value = lines[index].slice(match.index + match[0].length)
          .replace(/^[^\p{L}\p{N}]+/u, '').trim();
        const next = (lines[index + 1] || '').replace(/^[^\p{L}\p{N}]+/u, '').trim();
        return { updated: value || next, dialog: true, gender: dialogGender };
      }
      const loading = dialog.matches('[aria-busy="true"]') ||
        [...dialog.querySelectorAll('[role="progressbar"], [aria-busy="true"]')].some(visible);
      if (!loading && lines.some(line => joined.test(line))) missingUpdate = true;
    }
    return { dialog: rendered.length > 0, missingUpdate, gender: dialogGender };
  }

  if (action === 'openDetails') {
    if (lastDialog) return { opened: true };
    const expectedNames = [input.name, input.resultName].filter(Boolean);
    const normalize = normalizeName;
    const candidates = [];
    for (const element of document.querySelectorAll('h1, h2, [role="heading"], span[dir="auto"], strong, div[role="button"], a')) {
      if (element.closest('nav, form, [role="banner"], [role="feed"], [role="article"]') || !visible(element)) continue;
      const text = clean(element.innerText || element.textContent);
      const size = Number.parseFloat(getComputedStyle(element).fontSize);
      const bounds = element.getBoundingClientRect();
      if (!text || text.length > 80 || bounds.width <= 20 || bounds.height <= 10 || size < 18) continue;
      const exact = expectedNames.some(expected => normalize(expected) === normalize(text));
      if (!exact && (bounds.top <= 60 || bounds.top >= 650 || size < 24 ||
          /好友|简介|照片|搜索结果|facebook|followers|friends/i.test(text))) continue;
      candidates.push({ element, score: (exact ? 1000 : 0) + size });
    }
    candidates.sort((a, b) => b.score - a.score);
    const target = candidates[0]?.element;
    if (!target) return { missing: true };
    target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
    await new Promise(resolve => setTimeout(resolve, 250));
    if (!expectedPage() || !target.isConnected) return { changed: true };
    const bounds = target.getBoundingClientRect();
    const clientX = bounds.left + bounds.width / 2;
    const clientY = bounds.top + bounds.height / 2;
    const hit = document.elementFromPoint(clientX, clientY);
    const element = hit && (target.contains(hit) || hit.contains(target)) ? hit : target;
    const opts = { bubbles: true, cancelable: true, composed: true, clientX, clientY, button: 0, view: window };
    element.dispatchEvent(new PointerEvent('pointerdown', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
    element.dispatchEvent(new MouseEvent('mousedown', { ...opts, buttons: 1 }));
    element.dispatchEvent(new PointerEvent('pointerup', { ...opts, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
    element.dispatchEvent(new MouseEvent('mouseup', opts));
    element.dispatchEvent(new MouseEvent('click', opts));
    return { opened: true };
  }

  if (action === 'showBar') {
    const countdown = input.countdown;
    const currentCountdown = globalThis.fbControlReviewCountdown;
    if (countdown && currentCountdown?.key === input.key && currentCountdown.host.isConnected &&
      currentCountdown.deadline === countdown.deadline && currentCountdown.remaining === countdown.remaining) return true;
    const watch = globalThis.fbControlManualReview;
    if (input.watchManualAdd && watch?.key === input.key && watch.host.isConnected && !watch.controller.signal.aborted) return true;
    // Watchdog re-injection (v1.6.30): if the same bar is already on the
    // page, keep it instead of rebuilding (no flicker, no lost feedback).
    const signature = [input.key, input.canAdd ? 1 : 0, input.watchManualAdd ? 1 : 0].join('|');
    const existingBar = document.querySelector('#fb-control-review-bar');
    if (!countdown && existingBar?.isConnected &&
        globalThis.fbControlReviewBarSignature === signature) return true;
    clearReviewBar();
    globalThis.fbControlReviewBarSignature = signature;
    const host = document.createElement('div');
    host.id = 'fb-control-review-bar';
    host.style.cssText = 'position:fixed!important;inset:10px 12px auto auto!important;z-index:2147483647!important;';
    const shadow = host.attachShadow({ mode: 'closed' });
    const bar = document.createElement('div');
    bar.style.cssText = 'font:600 13px/1.4 system-ui,sans-serif;background:#fff;color:#202828;padding:9px;border:1px solid #c7d1c8;border-radius:9px;box-shadow:0 4px 22px #171d2028;display:flex;align-items:center;gap:8px;';
    const caption = document.createElement('span');
    caption.textContent = `窗口 ${String(input.slot).padStart(2, '0')} · 人工审核`;
    const feedback = document.createElement('span');
    feedback.setAttribute('role', 'status');
    bar.append(caption);
    if (countdown) {
      bar.append(feedback);
      shadow.append(bar);
      document.documentElement.append(host);
      startCountdown(host, caption, feedback, countdown);
      return true;
    }
    const buttons = [];
    for (const [type, label] of [['skip', '跳过 / 下一位'], ['add', '添加好友']]) {
      if (type === 'add' && !input.canAdd) continue;
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.style.cssText = `font:inherit;cursor:pointer;border:0;border-radius:5px;padding:6px 9px;background:${type === 'add' ? '#145747;color:white' : '#e7eee7;color:#1a322c'};`;
      button.addEventListener('click', async event => {
        if (!event.isTrusted) return;
        if (type === 'add' && !window.confirm(`为当前用户「${input.name}」发送好友请求？`)) return;
        buttons.forEach(item => { item.disabled = true; });
        try {
          const reply = await chrome.runtime.sendMessage({ type: 'quickReview', action: type, key: input.key });
          feedback.textContent = reply?.error || '';
        } catch {
          feedback.textContent = '请在中控台操作。';
        } finally {
          buttons.forEach(item => { item.disabled = false; });
        }
      });
      buttons.push(button);
      bar.append(button);
    }
    bar.append(feedback);
    shadow.append(bar);
    document.documentElement.append(host);
    if (input.watchManualAdd && input.url && input.key) {
      const controller = new AbortController();
      const review = { key: input.key, host, controller, click: null, stopWatching: null };
      globalThis.fbControlManualReview = review;
      const initial = friendControls(true);
      if (initial.button) review.initialControl = rememberFriendClick(initial.button, initial.scope);
      window.addEventListener('click', event => {
        if (!host.isConnected || !expectedPage()) {
          clearReviewBar();
          return;
        }
        if (!event.isTrusted) return;
        const { button, scope } = friendControls(true);
        if (!button || !event.composedPath().includes(button)) return;
        review.stopWatching?.();
        review.click = rememberFriendClick(button, scope);
        feedback.textContent = '等待 Facebook 确认发送…';
        let notifying = false;
        const checkSent = async () => {
          if (!host.isConnected || !expectedPage()) {
            review.stopWatching?.();
            return;
          }
          if (notifying || !clickedRequestWasSent(review.click)) return;
          notifying = true;
          feedback.textContent = 'Facebook 已显示请求发送，正在启动倒计时…';
          try {
            const reply = await chrome.runtime.sendMessage({ type: 'manualFriendSent', key: input.key });
            if (reply?.ok) {
              review.stopWatching?.();
              if (host.isConnected && expectedPage() && Number.isFinite(reply.deadline)) {
                controller.abort();
                buttons.forEach(button => button.remove());
                startCountdown(host, caption, feedback, { deadline: reply.deadline });
              }
              return;
            }
            if (host.isConnected) feedback.textContent = '已发送，但当前审核任务未接收确认。请查看中控。';
            review.stopWatching?.();
          } catch {
            if (host.isConnected) feedback.textContent = '已发送，正在重试联系扩展…';
            notifying = false;
          }
        };
        const observer = new MutationObserver(() => { if (!notifying) void checkSent(); });
        observer.observe(document.documentElement, {
          subtree: true, childList: true, characterData: true, attributes: true,
          attributeFilter: ['aria-label', 'aria-hidden', 'title', 'hidden']
        });
        const fallback = setInterval(checkSent, 1000);
        const expires = setTimeout(() => {
          review.stopWatching?.();
          if (host.isConnected) feedback.textContent = '等待确认超时。请在中控检查当前状态。';
        }, 60000);
        review.stopWatching = () => {
          observer.disconnect();
          clearInterval(fallback);
          clearTimeout(expires);
          review.stopWatching = null;
        };
      }, { capture: true, signal: controller.signal });
    }
    return true;
  }

  if (action === 'add' || action === 'sent' || action === 'closeDetails') {
    if (action === 'closeDetails' && (!lastDialog ||
      !/(?:个人主页更新时间|个人主页更新于|個人主頁更新於|個人檔案更新(?:於|時間)|Profile (?:was )?updated(?: on)?|Profil aktualisiert(?: am| vor)?)/i.test(lastDialog.innerText))) return false;
    if (lastDialog && (action === 'add' || action === 'closeDetails')) {
      const closeLabel = /^(?:Close(?: dialog)?|Schließen|关闭(?:弹窗|对话框)?|關閉(?:視窗|對話框)?)$/i;
      const close = [...lastDialog.querySelectorAll('button, [role="button"]')]
        .filter(visible);
      const labelled = close.find(button => [...labels(button), clean(button.title)].some(label => closeLabel.test(label)));
      const dialogBounds = lastDialog.getBoundingClientRect();
      const corner = close.filter(button => {
        const bounds = button.getBoundingClientRect();
        return Math.abs(bounds.right - dialogBounds.right) <= 32 &&
          Math.abs(bounds.top - dialogBounds.top) <= 32 && bounds.width <= 64 && bounds.height <= 64;
      });
      const closeButton = labelled || (action === 'closeDetails' && corner.length === 1 ? corner[0] : null);
      if (!closeButton) return { error: '请手动关闭资料弹窗，然后再试。' };
      closeButton.click();
      return { closedDialog: true };
    }
    let manualClicked = false;
    if (action === 'sent') {
      if (input.watchManualAdd) {
        const watch = globalThis.fbControlManualReview;
        if (watch?.key !== input.key || !watch.host.isConnected || watch.controller.signal.aborted) {
          return { watchMissing: true };
        }
        manualClicked = Boolean(watch.click);
        if (!lastDialog && watch.initialControl && clickedRequestWasSent(watch.initialControl)) {
          return { sent: true, manualClicked: true };
        }
        if (!watch.initialControl && !lastDialog) {
          const current = friendControls(true);
          if (current.button) watch.initialControl = rememberFriendClick(current.button, current.scope);
        }
        if (watch.click) {
          if (clickedRequestWasSent(watch.click)) return { sent: true, manualClicked };
          return lastDialog ? { dialog: true, manualClicked } : { sent: false, manualClicked };
        }
      }
      if (lastDialog) return { dialog: true, manualClicked };
    }
    const { button, sent, error } = friendControls(action === 'sent' && Boolean(input.url));
    if (sent || error) return sent ? { sent: true, manualClicked } : { error, manualClicked };
    if (button) {
      if (input.checkOnly || action === 'sent') return { ready: true, manualClicked };
      button.click();
      return { clicked: true };
    }
    return action === 'sent' ? { sent: false, manualClicked } : { error: '资料页头部没有可确认的添加好友按钮。' };
  }

  return null;
}

