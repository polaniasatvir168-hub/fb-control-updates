import { fitFeed } from './compact-scale.js';
import { recoverFeed } from './feed-recovery.js';
import { currentWorkTab, facebookHome, isFacebookHome } from './work-tab.js';

const random = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

export async function browsePage(action, state) {
  const visible = element => {
    const box = element.getBoundingClientRect();
    return box.width > 40 && box.height > 40 && box.top < innerHeight && box.bottom > 60;
  };
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  function activeVideo(root) {
    return [...root.querySelectorAll('video')].filter(visible).sort((a,b) => {
      const area = video => { const r=video.getBoundingClientRect(); return Math.max(0,Math.min(r.bottom,innerHeight)-Math.max(60,r.top))*r.width; };
      return area(b)-area(a);
    })[0];
  }
  function videoState(video) {
    if (video && video.paused && !video.ended) { video.muted=true; void video.play().catch(()=>{}); }
    return {ended:video?.ended === true, playing:Boolean(video && !video.paused && video.readyState >= 3),
      loading:!video || video.readyState < 3, position:video?.currentTime || 0,
      duration:video && Number.isFinite(video.duration) ? video.duration : null};
  }
  const articles = [...document.querySelectorAll('[role="feed"] [role="article"], main article, [role="main"] [role="article"], [data-pagelet^="FeedUnit"]')];
  const articleKey = element => {
    const link = element.querySelector('a[href*="/posts/"],a[href*="/permalink/"],a[href*="story_fbid="],a[href*="fbid="]');
    const value = link ? link.href.split('&__')[0] : clean(element.innerText).slice(0, 90);
    let hash = 0;
    for (const character of value) hash = ((hash << 5) - hash + character.charCodeAt(0)) | 0;
    return 'post-' + Math.abs(hash);
  };
  const unique = articles.filter(element => !articles.some(other => other !== element && other.contains(element)));
  if (action === 'next') {
    const article = unique.find(element => {
      if (!visible(element)) return false;
      if (!clean(element.innerText) && !element.querySelector('video') &&
          ![...element.querySelectorAll('img')].some(img => img.complete && img.naturalWidth > 100)) return false;
      const key = element.dataset.fbBrowseKey ||= articleKey(element);
      return !key || !state.seen.includes(key);
    });
    if (!article) {
      if (!document.querySelector('[role="main"],main')) return { waiting: true };
      // Small windows: a single instant jump can skip Facebook's lazy-load
      // sentinel and fires no wheel events, leaving skeleton placeholders
      // until a manual scroll. Scroll in small steps with wheel events,
      // sized to the viewport, and jiggle when loading stalls.
      let scrolling = document.scrollingElement || document.documentElement;
      let ancestor = unique[0] || document.querySelector('[role="feed"],[role="main"],main');
      for (;ancestor && ancestor !== scrolling;ancestor=ancestor.parentElement) {
        if (ancestor.scrollHeight > ancestor.clientHeight + 8 && /auto|scroll|overlay/.test(getComputedStyle(ancestor).overflowY)) { scrolling=ancestor; break; }
      }
      const viewport = Math.max(120, scrolling.clientHeight || innerHeight || 600);
      const skeleton = Boolean(document.querySelector('[role="main"] [role="progressbar"],[role="feed"] [aria-busy="true"],[role="main"] [aria-busy="true"]'));
      const metrics = { height: scrolling.scrollHeight || 0, count: unique.length };
      const prev = state.scrollDiag || {};
      const stalled = prev.height === metrics.height && prev.count === metrics.count && (skeleton || prev.moved === false);
      const stall = stalled ? Math.min(9, (prev.stall || 0) + 1) : 0;
      const delay = Number.isFinite(state.scrollStepDelayMs) ? state.scrollStepDelayMs : 110;
      const sleep = ms => ms > 0 ? new Promise(resolve => setTimeout(resolve, ms)) : Promise.resolve();
      let wheelEvents = 0, steps = 0;
      const stepScroll = async total => {
        const stepSize = Math.max(44, Math.min(130, viewport * .16));
        const count = Math.max(1, Math.ceil(Math.abs(total) / stepSize));
        const each = total / count;
        for (let i = 0; i < count; i++) {
          scrolling.scrollBy({ top: each, behavior: 'instant' });
          steps++;
          try {
            const target = scrolling === document.documentElement || scrolling === document.body ? document : scrolling;
            if (typeof WheelEvent === 'function') {
              target.dispatchEvent(new WheelEvent('wheel', { deltaY: each, bubbles: true, cancelable: true,
                clientX: Math.max(1, (innerWidth || 2) / 2), clientY: Math.max(1, (innerHeight || 2) / 2) }));
              wheelEvents++;
            }
            if (typeof Event === 'function') target.dispatchEvent(new Event('scroll', { bubbles: true }));
          } catch {}
          if (i + 1 < count) await sleep(delay);
        }
      };
      const before = scrolling.scrollTop;
      const remaining = metrics.height - viewport - before;
      const nearBottom = remaining <= viewport * 1.5;
      let jiggled = false;
      if (stall >= 1 && stall <= 3) {
        // Loading stalled on skeleton placeholders: scroll up a little,
        // pause, then back down past the sentinel, like a manual nudge.
        jiggled = true;
        await stepScroll(-Math.max(70, viewport * .35));
        await sleep(delay > 0 ? 280 : 0);
        await stepScroll(Math.max(150, viewport * .75));
      } else {
        await stepScroll(Math.max(110, Math.min(520, viewport * .55)));
      }
      if (nearBottom) {
        const sentinel = document.querySelector('[role="main"] [role="progressbar"]') || unique[unique.length - 1];
        try { sentinel?.scrollIntoView({ block: 'end', behavior: 'instant' }); } catch {}
        await sleep(delay > 0 ? 200 : 0);
      }
      const moved = scrolling.scrollTop > before;
      return { scrolling: true, moved, waiting: skeleton && !moved, steps, wheelEvents, jiggled, nearBottom, skeleton,
        scrollDiag: { ...metrics, stall, moved } };
    }
    const key = article.dataset.fbBrowseKey ||= crypto.randomUUID();
    article.scrollIntoView({ block: 'center', behavior: 'instant' });
    const video = activeVideo(article);
    if(video) video.dataset.fbBrowseVideo = key;
    const reelLink = [...article.querySelectorAll('a[href]')].find(link => /\/reel\/\d+/.test(link.pathname));
    const reel = Boolean(reelLink);
    const kind = reel ? 'Reels' : video ? '视频' : article.querySelector('img') ? '图片或图文' : '帖子或新闻';
    if (video) {
      video.muted = true;
      void video.play().catch(() => {});
    }
    return { key, kind, duration: video && Number.isFinite(video.duration) ? video.duration : null,
      position: video?.currentTime || 0,
      mediaUrl: reel ? reelLink.href : null, title: clean(article.innerText).slice(0, 70) };
  }
  const article = state.detail ? null : document.querySelector('[data-fb-browse-key="' + state.key + '"]');
  let surface = article || (state.detail || state.commentUntil ? document.querySelector('[role="main"],main') || document.body : null);
  let scoped = Boolean(article);
  if (!article && state.detail) {
    const video = [...document.querySelectorAll('video')].find(visible);
    let parent = video?.parentElement;
    while (parent && parent !== document.body) {
      const controls = [...parent.querySelectorAll('[role="button"],button')];
      const labels = controls.map(button => clean(button.getAttribute('aria-label') || button.innerText));
      if (labels.filter(label => /^(赞|取消赞|Like|Unlike)(?:$|[，,])/i.test(label)).length === 1 &&
          labels.some(label => /^(评论|Comment)(?:$|[，,])/i.test(label))) {
        surface = parent;
        scoped = true;
        break;
      }
      parent = parent.parentElement;
    }
  }
  if (action === 'scrollComments' || action === 'closeComments') {
    const dialog = [...document.querySelectorAll('[role="dialog"]')].find(element => element.contains(article) || /评论|留言|Comments/i.test(element.innerText)) || (state.detail || state.commentUntil ? surface : null);
    if (!dialog) return {};
    if (action === 'scrollComments') {
      const pane = [...dialog.querySelectorAll('div')].find(element =>
        element.scrollHeight > element.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(element).overflowY));
      pane?.scrollBy(0, 240);
      return {};
    }
    const close = [...dialog.querySelectorAll('[role="button"],button')].find(button =>
      /^(关闭|關閉|Close)$/i.test(clean(button.getAttribute('aria-label') || button.innerText)));
    close?.click();
    return {};
  }
  if (!article && action === 'video' && state.detail) {
    return videoState(activeVideo(document));
  }
  if (!surface) return { missing: true };
  const buttons = [...surface.querySelectorAll('[role="button"],button')].filter(button => {
    const box = button.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && (scoped || box.top >= 40 && box.bottom <= innerHeight);
  });
  const label = button => clean(button.getAttribute('aria-label') || button.innerText);
  const selectedLike = button => {
    if (/^(取消赞|收回赞|移除赞|移除讚|Unlike|Remove Like)(?:$|[，,])/i.test(label(button)) || button.getAttribute('aria-pressed') === 'true') return true;
    return [button,...button.querySelectorAll('svg,path,i,span')].some(element => {
      const style = getComputedStyle(element);
      return [style.color,style.fill].some(color => /^rgb\((?:8, 102, 255|24, 119, 242|45, 136, 255|27, 116, 228)\)$/.test(color));
    });
  };
  const likeLabel = button => /^(赞|讚|赞一下|讚好|Like|取消赞|收回赞|移除赞|Unlike)(?:$|[，,])|^给.+的帖子留下心情[：:]赞$/i.test(label(button));
  if (action === 'like') {
    const already = buttons.some(button => likeLabel(button) && selectedLike(button));
    const matches = buttons.filter(button => /^(赞|讚|赞一下|讚好|Like)(?:$|[，,])|^给.+的帖子留下心情[：:]赞$/i.test(label(button)) && button.getAttribute('aria-disabled') !== 'true');
    if (already || matches.length !== 1) return { liked: false, reason: already ? '这条帖子已赞过' : '可用赞按钮 ' + matches.length, labels: buttons.map(label).filter(value=>/赞|Like/i.test(value)).slice(0,4) };
    matches[0].scrollIntoView({block:'center', behavior:'instant'});
    matches[0].click();
    return { attempted: true };
  }
  if (action === 'confirmLike') return { liked: buttons.some(button => likeLabel(button) && selectedLike(button)) };
  if (action === 'comments') {
    const matches = buttons.filter(button => /^(?:查看|显示|View|See).*?(?:评论|留言|comments)|^\d+\s*(?:条评论|則留言|comments)$|^评论.+的帖子，\d+\s*条评论$|^(评论|留言|Comment|Comments)(?:$|[，,])/i.test(label(button)));
    if (matches.length) { matches[0].scrollIntoView({block:'center',behavior:'instant'}); matches[0].click(); return { opened: true }; }
    return {};
  }
  return videoState(article.querySelector('[data-fb-browse-video="' + state.key + '"]') || activeVideo(article));
}

export async function driveBrowse(binding, save) {
  const data = binding.data;
  const run = data.browse ||= { seen: [], viewed: 0, likes: 0, batch: 0, threshold: random(10, 15), remainingLikes: 0 };
  if (!Number.isFinite(run.batch)) run.batch = 0;
  if (!Number.isFinite(run.threshold)) run.threshold = random(10,15);
  if (!Number.isFinite(run.remainingLikes)) run.remainingLikes = 0;
  let tab;
  if (run.tabId) tab = await chrome.tabs.get(run.tabId).catch(() => null);
  if (!tab) { delete run.tabId; tab = await currentWorkTab(data.windowId); }
  if (tab.windowId !== data.windowId) throw new Error('浏览标签页已移出绑定窗口，请将它移回原窗口。');
  const time = Date.now();
  if (run.tabId && run.tabId !== tab.id) {
    data.state.message = '仅浏览 v1.6.11 · 当前标签页已切换，等待回到原标签页。';
    return;
  }
  await fitFeed(data, tab).catch(() => {});
  run.tabId = tab.id;
  const call = async action => (await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: browsePage, args: [action, run] }))[0]?.result || {};
  if (tab.status === 'loading') {
    const retry = isFacebookHome(tab.pendingUrl || tab.url)
      ? await recoverFeed(binding,tab,true).catch(() => false) : false;
    data.state.message = retry ? '首页正在加载，已触发鼠标上下滚动重试。' : '仅浏览 · 等待页面加载。';
    return;
  }
  if (!isFacebookHome(tab.url) && !run.detail && !run.commentUntil) {
    await chrome.tabs.update(tab.id, { url: facebookHome });
    run.current = false;
    data.state.message = '仅浏览 v1.6.11 · 正在回到首页。';
    return;
  }
  if (run.confirming) {
    const result = await call('confirmLike');
    if (result.liked) run.likes++;
    else data.state.message = '仅浏览 v1.6.11 · 点赞结果尚未确认，本轮不重试。';
    run.confirming = false;
  }
  if (run.commentUntil) {
    if (time < run.commentUntil) {
      if (!run.commentScrolled) { await call('scrollComments'); run.commentScrolled = true; }
      data.state.message = '仅浏览 v1.6.11 · 正在查看评论 · 已看 ' + run.viewed + ' 条 · 已赞 ' + run.likes + ' 条 · 本轮 ' + run.batch + '/' + run.threshold;
      return;
    }
    await call('closeComments');
    delete run.commentUntil;
    delete run.commentScrolled;
  }
  if (run.detail && !run.current) {
    run.detail = false;
    await chrome.tabs.update(tab.id, {url: facebookHome});
    data.state.message = '仅浏览 v1.6.11 · 看完视频，正在返回首页。';
    await save(binding);
    return;
  }
  if (run.current) {
    const video = await call('video');
    const watchingVideo = run.kind === 'Reels' || run.kind === '视频';
    const position = video.position || 0;
    const previous = run.lastPosition ?? run.position;
    const looped = position + .5 < previous;
    if (watchingVideo) {
      run.watchedMs ??= (run.played || 0) * 1000;
      if (video.playing && !video.loading) run.watchedMs += Math.min(5000,Math.max(0,time-(run.lastSampleAt || time)));
      run.lastSampleAt=time;
      run.played = run.watchedMs / 1000;
      run.lastPosition = position;
    }
    const finished = watchingVideo
      ? video.ended || looped || run.played >= run.seconds ||
        (video.duration > 0 && video.duration <= run.seconds && position >= video.duration - .2)
      : time >= run.until;
    if (!finished && !video.missing) {
      const left = watchingVideo ? Math.ceil(run.seconds - run.played) : Math.ceil((run.until - time) / 1000);
      data.state.message = '仅浏览 v1.6.11 · ' + (watchingVideo && !video.playing ? '视频缓冲中，' : '') + '正在看' + run.kind + ' · 还剩 ' + Math.max(0, left) + ' 秒 · 已看 ' + run.viewed + ' 条 · 已赞 ' + run.likes + ' 条';
      return;
    }
    run.viewed++;
    run.batch++;
    run.current = false;
    run.seen.push(run.key);
    run.seen = run.seen.slice(-250);
    if (run.batch >= run.threshold && !run.remainingLikes) {
      run.remainingLikes = random(1, 2);
      run.batch = 0;
      run.threshold = random(10, 15);
    }
    if (run.remainingLikes) {
      const result = await call('like');
      run.confirming = result.attempted === true;
      if (run.confirming) run.remainingLikes--;
      else data.state.message = '仅浏览 v1.6.11 · ' + (result.reason || '当前帖子无法点赞') + ' · ' + (result.labels || []).join(' / ');
    }
    if (Math.random() < .18) {
      const result = await call('comments');
      if (result.opened) run.commentUntil = time + random(3, 5) * 1000;
    }
    await save(binding);
    return;
  }
  const result = await call('next');
  if (result.scrollDiag) run.scrollDiag = result.scrollDiag;
  if (!result.key) {
    if (await recoverFeed(binding, tab, true)) {
      data.state.message = '仅浏览 · 内容加载停滞，正在上下滚动重试。';
      return;
    }
    data.state.message = result.jiggled ? '仅浏览 v1.6.11 · 内容加载停滞，正在上下滚动触发加载。' : result.waiting ? '仅浏览 v1.6.11 · 等待首页内容加载。' : '仅浏览 v1.6.11 · 正在向下浏览 · 已看 ' + run.viewed + ' 条 · 已赞 ' + run.likes + ' 条';
    return;
  }
  delete run.scrollDiag;
  await recoverFeed(binding, tab, false);
  Object.assign(run, result, { current: true, started: time, played: 0, watchedMs:0, lastSampleAt:time, lastPosition: result.position,
    seconds: result.kind === 'Reels' || result.kind === '视频' ? random(10, 20) : random(3, 5) });
  if (result.mediaUrl) {
    const url = new URL(result.mediaUrl);
    if (url.hostname.endsWith('facebook.com') && url.pathname.startsWith('/reel/')) {
      run.detail = true;
      run.position = 0; run.lastPosition = 0;
      await chrome.tabs.update(tab.id, {url:url.href});
    }
  }
  run.until = time + run.seconds * 1000;
  data.state.message = '仅浏览 v1.6.11 · 正在看' + run.kind + ' · ' + result.title;
  await save(binding);
}


