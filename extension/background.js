import { driveNews } from './news.js';
import { restoreScale } from './compact-scale.js';
import { profilePage, searchPage, searchProbe } from './page.js';
import { classifyLanding, isSearchUrl, landingLabel, rateLimitPauseMs, searchUrlVariants } from './search-open.js';
import { blockedLocation } from './region-filter.js';
import { tileBounds } from './window-layout.js';
import { decideUpdate, facebookUrl, parseUpdateDays, peopleSearch, profileKey } from './profile-data.js';
import { capturePostingNavigation, drivePosting, restoreFrozenSearch } from './posting-controller.js';
import { driveBrowse } from './browse-controller.js';
import { currentWorkTab, pickReusableTab } from './work-tab.js';
import { avatarCacheable, avatarDiagnostic, decideMultiImage, largerAvatarVariants } from './avatar-filter.js';

const base = 'http://127.0.0.1:8765';
const prefix = 'fb-control-window:';
const bindings = new Map();
const emptyState = () => ({ status: 'idle', message: '已连接，等待开始。', checked: 0, hits: 0, current: null });
// Binding persistence (v1.6.18): identity (slot + clientId + device token)
// lives in chrome.storage.local, so it survives closing Chrome / restarting
// the computer. The pairing code is only needed for the first bind; after
// that the token reconnects automatically. Session storage only holds the
// live task state for the current browser session.
const identityKey = slot => `fb-control-identity:${slot}`;
const clientKey = slot => `fb-control-client:${slot}`;
const partition = binding => ({
  slot: binding.data.slot, clientId: binding.data.clientId,
  ...(binding.data.deviceToken ? { deviceToken: binding.data.deviceToken }
    : binding.data.reclaim ? { reclaim: true }
    : { password: binding.data.password })
});
const tabsFor = binding => chrome.tabs.get(binding.data.task.tabId);
const now = () => Date.now();

async function save(binding) {
  await chrome.storage.session.set({ [prefix + binding.data.windowId]: binding.data });
}

async function windowFingerprint(windowId) {
  try {
    const win = await chrome.windows.get(windowId, { populate: true });
    return {
      bounds: { left: win.left, top: win.top, width: win.width, height: win.height },
      urls: (win.tabs || []).map(tab => tab.url || '')
        .filter(url => url.includes('facebook.com/')).slice(0, 20)
    };
  } catch { return null; }
}

async function saveIdentity(binding) {
  const { slot, clientId, deviceToken, windowId } = binding.data;
  if (!deviceToken) return;
  const fingerprint = await windowFingerprint(windowId);
  const previous = (await chrome.storage.local.get(identityKey(slot)))[identityKey(slot)] || {};
  await chrome.storage.local.set({
    [identityKey(slot)]: {
      slot, clientId, deviceToken,
      bounds: fingerprint?.bounds || previous.bounds,
      urls: fingerprint?.urls?.length ? fingerprint.urls : previous.urls,
      updatedAt: now()
    },
    [clientKey(slot)]: clientId
  });
}

async function clearIdentity(slot) {
  await chrome.storage.local.remove([identityKey(slot), clientKey(slot)]);
}

async function storedIdentities() {
  const all = await chrome.storage.local.get(null);
  return Object.entries(all)
    .filter(([key, value]) => key.startsWith('fb-control-identity:') && value?.deviceToken && value?.clientId)
    .map(([, value]) => value);
}

async function api(binding, path, payload = {}, imageMime = null) {
  let reply;
  try {
    reply = await fetch(`${base}/api/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...partition(binding), ...payload }),
      signal: AbortSignal.timeout(5000)
    });
  } catch {
    throw new Error('无法连接本地中控，请确认中控已启动。');
  }
  if (reply.ok && imageMime) {
    if (reply.headers.get('Content-Type')?.split(';')[0].trim() !== imageMime) {
      throw new Error('照片格式与已安排的发帖任务不一致。');
    }
    const bytes = new Uint8Array(await reply.arrayBuffer());
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new Error('照片文件大小超出可处理范围。');
    let binary = '';
    for (let start = 0; start < bytes.length; start += 16384) {
      binary += String.fromCharCode(...bytes.subarray(start, start + 16384));
    }
    return btoa(binary);
  }
  const result = await reply.json();
  if (!reply.ok) {
    const error = new Error(result.error || result.message || '本地中控拒绝了请求。');
    error.httpStatus = reply.status;
    error.code = result.code || '';
    throw error;
  }
  return result;
}

function logRegion(state, name, source, raw, blocked) {
  const entry = { name, source, raw, result: !raw ? '未读到地区' : blocked ? '命中黑名单' : '未命中', at: now() };
  const entries = state.regionLog || [];
  if (entries.some(item => item.name === name && item.source === source && item.raw === raw && item.result === entry.result)) return;
  state.regionLog = [entry, ...entries].slice(0, 12);
}

function setState(binding, status, message) {
  const state = binding.data.state;
  if (['hit', 'review'].includes(status)) state.attentionAt ||= now();
  else state.attentionAt = null;
  if (status !== 'review') delete state.manualReview;
  Object.assign(state, { status, message });
}

function exclusive(binding, action) {
  const operation = binding.tail.then(action);
  binding.tail = operation.catch(() => {});
  return operation;
}

function runtime(data) {
  return { data, online: false, pending: false, tail: Promise.resolve() };
}

// Relaxed since v1.6.33: Facebook rewrites search URLs (filters dropped
// or re-encoded, __tn__ added, /search/top redirect); the old byte-equal
// q+filters check reported 无法打开人员搜索 on healthy logged-in windows.
function isSearch(value, task) {
  return isSearchUrl(value, task.searchUrl);
}

async function execute(binding, func, ...args) {
  const tab = await tabsFor(binding);
  if (tab.windowId !== binding.data.windowId || !facebookUrl(tab.url)) {
    throw new Error('任务标签页已移出绑定窗口，或已经离开 Facebook。');
  }
  const [entry] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func, args });
  return entry?.result;
}

function currentOptions(binding) {
  const { state, task, slot } = binding.data;
  return {
    url: task?.actualUrl,
    name: state.current?.name || '',
    resultName: task?.resultName || '',
    slot,
    key: task?.reviewKey,
    canAdd: Number.isFinite(state.current?.days) && task?.phase !== 'manualReview',
    watchManualAdd: task?.phase === 'manualReview'
  };
}

// Best-effort window restore (v1.6.22): collapse() must never throw.
// Restoring the tile/view size is cosmetic; if it fails (tile smaller than
// 360x240 on a small screen / high scaling / many rows+columns, no display
// info, windows.update rejected) the task must still advance — skip keeps
// searching, cooldown returns to search, stop/unbind still finish. Returns
// false only when a requested tile restore could not be applied, so callers
// can append a gentle note without replacing the main status message. The
// explicit 'tile' command does NOT use collapse() and still reports errors.
async function collapse(binding, restoreTile = false) {
  const { data } = binding;
  if (data.view || ['manualReview', 'manualCooldown', 'cooldown'].includes(data.task?.phase)) {
    await execute(binding, profilePage, 'clearBar').catch(() => {});
  }
  if (restoreTile) {
    try {
      const displays = await chrome.system.display.getInfo();
      const display = displays.find(item => item.isPrimary) || displays[0];
      if (!display?.workArea) throw new Error('无法读取屏幕可用区域。');
      const index = data.tileIndex ?? ((Number(data.slot) - 1) % 9);
      const bounds = tileBounds(display.workArea, index, data.grid);
      await chrome.windows.update(data.windowId, { state: 'normal' });
      await chrome.windows.update(data.windowId, bounds);
      data.view = null;
      return true;
    } catch {
      data.view = null;
      return false;
    }
  }
  if (!data.view) return true;
  const { windowId, view } = data;
  try {
    const win = await chrome.windows.get(windowId).catch(() => null);
    if (win) {
      if (view.bounds.state === 'normal') {
        await chrome.windows.update(windowId, { state: 'normal' }).catch(() => {});
        const { left, top, width, height } = view.bounds;
        await chrome.windows.update(windowId, { left, top, width, height }).catch(() => {});
        if (view.returnWindowId === undefined) {
          await chrome.windows.update(windowId, { state: 'minimized' }).catch(() => {});
        }
      } else {
        await chrome.windows.update(windowId, { state: 'minimized' }).catch(() => {});
      }
    }
    if (view.returnWindowId !== undefined && view.returnWindowId !== windowId) {
      await chrome.windows.update(view.returnWindowId, { focused: true }).catch(() => {});
    }
  } catch {
    // Keep the current window size; clearing view below is what matters.
  }
  data.view = null;
  return true;
}

async function viewWindow(binding) {
  const { data } = binding;
  if ((data.post && !data.post.dedicatedTab) || data.onlyPostingSince) {
    if (Number.isInteger(data.post?.tabId)) {
      const tab = await chrome.tabs.get(data.post.tabId).catch(() => null);
      if (tab?.windowId === data.windowId) await chrome.tabs.update(tab.id, { active: true }).catch(() => {});
    }
    await chrome.windows.update(data.windowId, { state: 'maximized' });
    await chrome.windows.update(data.windowId, { focused: true });
    return;
  }
  if (!data.view) {
    const { state, left, top, width, height } = await chrome.windows.get(data.windowId);
    const dashboardTabs = await chrome.tabs.query({ url: `${base}/*` });
    const dashboard = dashboardTabs.find(tab => tab.active && tab.windowId !== data.windowId);
    data.view = {
      bounds: { state, left, top, width, height },
      returnWindowId: dashboard?.windowId
    };
  }
  if (data.task?.tabId != null) await chrome.tabs.update(data.task.tabId, { active: true }).catch(() => {});
  await chrome.windows.update(data.windowId, { state: 'maximized' });
  await chrome.windows.update(data.windowId, { focused: true });
  if (['hit', 'review'].includes(data.state.status)) {
    const marker = 'FBReview-' + crypto.randomUUID().replaceAll('-', '');
    if (data.task.actualUrl) {
      try {
        if (await execute(binding, profilePage, 'markWindow', { ...currentOptions(binding), marker })) {
          await api(binding, 'review-focus', { marker });
        }
      } catch {
        // The Chromium focus request still applies if the desktop helper is unavailable.
      } finally {
        await execute(binding, profilePage, 'restoreWindowTitle', { marker }).catch(() => {});
      }
    }
    if (data.state.status === 'hit') setState(binding, 'review', '请审核当前主页，然后选择跳过或添加好友。');
    if (data.task.actualUrl) {
      await execute(binding, profilePage, 'showBar', currentOptions(binding)).catch(() => {});
    }
  }
}

async function release(binding) {
  for (const url of binding.data.task?.claims || []) {
    await api(binding, 'release', { url }).catch(() => {});
  }
  if (binding.data.task) binding.data.task.claims = [];
}

async function reuseOrCreateTab(binding, url, { recordedId = null, active = false } = {}) {
  const { data } = binding;
  const tabs = await chrome.tabs.query({ windowId: data.windowId }).catch(() => []);
  const tab = pickReusableTab(tabs, { windowId: data.windowId, recordedId,
    excludeId: data.post?.dedicatedTab ? null : data.post?.tabId });
  if (tab) {
    await chrome.tabs.update(tab.id, { url, active });
    return tab;
  }
  return chrome.tabs.create({ windowId: data.windowId, active, url });
}

async function begin(binding, config) {
  const { data } = binding;
  const searchUrl = peopleSearch(config);
  const tab = await reuseOrCreateTab(binding, searchUrl,
    { recordedId: data.task?.tabId || null });
  data.state = emptyState();
  data.task = {
    phase: 'waitSearch', searchUrl, config, tabId: tab.id, seen: [], claims: [],
    searchAttempt: 0, rateLimitHits: 0,
    deadline: now() + 25000, nextAt: now() + 700
  };
  setState(binding, 'running', '正在打开 Facebook 人员搜索。');
  if (config.avatarBlock !== false) warmupAvatar(binding).catch(() => {});
}

function onHold(binding, message) {
  const { data } = binding;
  data.task.phase = 'hold';
  data.task.nextBarAt = 0;
  setState(binding, 'review', message);
}

// Overlay watchdog (v1.6.29): candidates on hold （未检测到资料弹窗 etc.)
// previously got no on-page 跳过 bar at all — only manualReview injected
// one — so they sat stuck unless skipped from the console. While a
// candidate waits in review, keep re-injecting the bar if Facebook's SPA
// re-render removed it; showBar is idempotent when already present.
async function ensureReviewBar(binding) {
  const { task, state } = binding.data;
  if (!task || state.status !== 'review' || now() < (task.nextBarAt || 0)) return;
  task.nextBarAt = now() + 2500;
  try {
    const shown = await execute(binding, profilePage, 'showBar', currentOptions(binding));
    if (shown?.changed && !state.message.includes('浮层')) {
      state.message += '（页面已变化，跳过浮层未显示，请在中控跳过）';
    }
  } catch {
    // Tab may be navigating; next poll retries.
  }
}

async function decide(binding, action, expectedUrl, key) {
  if (binding.data.onlyPostingSince) throw new Error('此窗口处于仅发帖模式。');
  const { data } = binding;
  const { status, current } = data.state;
  const task = data.task;
  if (!current || !task || !['hit', 'review'].includes(status) ||
      ['adding', 'verifyAdd'].includes(task.phase)) {
    throw new Error('当前没有可处理的待审核用户，或正在确认好友请求。');
  }
  if (expectedUrl && profileKey(expectedUrl) !== profileKey(current.url)) throw new Error('审核对象已变化，请重新查看。');
  if (key && task.reviewKey !== key) throw new Error('审核对象已变化，请重新打开审核栏。');

  if (action === 'skip') {
    const restored = await collapse(binding, true);
    task.finishOutcome = 'return';
    task.phase = task.counted ? 'return' : 'finish';
    setState(binding, 'running', '已跳过当前用户，继续查找。' +
      (restored === false ? '（窗口太小，未恢复排列大小）' : ''));
    return;
  }
  if (task.phase === 'manualReview') throw new Error('请在 Facebook 主页点击原生的「添加好友」。');
  if (status !== 'review' || !Number.isFinite(current.days) || !task.actualUrl) {
    throw new Error('请先打开符合条件的主页进行人工审核。');
  }
  task.phase = 'adding';
  task.deadline = now() + 7500;
  setState(binding, 'review', '正在确认 Facebook 好友请求按钮。');
}

async function command(binding, entry) {
  const { data } = binding;
  const task = data.task;
  const { status } = data.state;
  switch (entry.type) {
    case 'tile': {
      const displays = await chrome.system.display.getInfo();
      const display = displays.find(item => item.isPrimary) || displays[0];
      if (!display?.workArea) throw new Error('无法读取屏幕可用区域。');
      const bounds = tileBounds(display.workArea, entry.config.index, entry.config);
      await chrome.windows.update(data.windowId, { state: 'normal' });
      const resized = await chrome.windows.update(data.windowId, bounds);
      data.tileIndex = entry.config.index;
      data.grid = entry.config;
      if (data.view) {
        await execute(binding, profilePage, 'clearBar').catch(() => {});
        data.view = null;
      }
      if (resized.width !== bounds.width || resized.height !== bounds.height) {
        data.state.message = `浏览器实际窗口大小为 ${resized.width} × ${resized.height}。`;
      }
      break;
    }
    case 'retry': {
      if (status !== 'error' || !task?.searchUrl || !data.state.canRetry || data.post) throw new Error('当前无法恢复搜索。');
      const tab = await reuseOrCreateTab(binding, task.searchUrl, { recordedId: task.tabId, active: true });
      if (!task.counted && data.state.current) task.seen = task.seen.filter(url => url !== data.state.current.url && url !== task.retryUrl);
      Object.assign(task, { tabId: tab.id, phase: 'waitSearch', deadline: now()+30000, nextAt: now()+700,
        actualUrl: null, searchRetries: 0, searchAttempt: 0, endSince: null });
      data.state.current = null;
      data.state.canRetry = false;
      setState(binding, 'running', '已在当前标签页继续原搜索，保留已检查记录。');
      break;
    }
    case 'start':
      if (data.post && !data.post.dedicatedTab) throw new Error('请等待原标签页的发帖任务结束再开始搜索。');
      if (!['idle', 'done', 'error'].includes(status)) throw new Error('请先结束当前任务。');
      await release(binding);
      await begin(binding, entry.config);
      break;
    case 'pause':
      if (!['running', 'cooldown'].includes(status)) throw new Error('当前状态无法暂停。');
      task.pausedStatus = status;
      task.remaining = Math.max(0, (task.deadline || now()) - now());
      setState(binding, 'paused', '已暂停。');
      if (['manualCooldown', 'cooldown'].includes(task.phase)) await showCountdown(binding, task.remaining);
      break;
    case 'resume':
      if (status !== 'paused') throw new Error('当前窗口未暂停。');
      if (data.post && !data.post.dedicatedTab) throw new Error('请等待原标签页的发帖任务结束再继续搜索。');
      if (task.postResumeUrl) {
        const tab = await currentWorkTab(data.windowId);
        if (tab.id !== task.tabId) throw new Error('请切回原搜索标签页后恢复。');
        await chrome.tabs.update(tab.id, { url: task.postResumeUrl });
        await release(binding);
        data.state.current = null;
        task.actualUrl = null;
        delete task.postResumeUrl;
        task.phase = 'waitSearch';
        task.nextAt = now() + 450;
      }
      task.deadline = now() + task.remaining;
      setState(binding, task.pausedStatus || 'running', '继续当前任务。');
      if (['manualCooldown', 'cooldown'].includes(task.phase)) await showCountdown(binding);
      break;
    case 'stop':
      await release(binding);
      await collapse(binding);
      if (task) task.phase = 'hold';
      data.state.current = null;
      setState(binding, 'idle', '任务已结束。');
      break;
    case 'view':
      await viewWindow(binding);
      break;
    case 'skip':
    case 'add':
      await decide(binding, entry.type, entry.expectedUrl);
      break;
  }
}

async function waitForSearch(binding) {
  const { data } = binding;
  const task = data.task;
  const tab = await tabsFor(binding);
  // Probe the actual landing page and classify it (v1.6.33) instead of
  // demanding a byte-equal URL: results / empty / still-loading search
  // pages proceed, login/checkpoint are named as such, a rate-limit page
  // pauses this window and retries on its own, and anything unknown is
  // retried with other URL shapes before it is reported — with the
  // landing in the message, never a blanket "check your login".
  let probe = null;
  if (facebookUrl(tab.url)) probe = await execute(binding, searchProbe).catch(() => null);
  const landing = classifyLanding(
    probe ? { ...probe, url: tab.url } : { url: tab.url, title: tab.title || '' },
    task.searchUrl);
  task.lastLanding = landing.kind;
  const where = `${landingLabel(landing.kind)}${landing.title ? `《${landing.title.slice(0, 40)}》` : ''}`;

  if (['results', 'empty', 'search', 'loading'].includes(landing.kind)) {
    if (task.config.randomSearch) {
      if (landing.kind === 'search' || landing.kind === 'loading') {
        if (now() < task.deadline) {
          setState(binding, 'running', `正在等待 Facebook 人员搜索页加载（落点：${where}）。`);
          task.nextAt = now() + 1200;
          return;
        }
        // Search page opened but never produced results or an empty
        // notice: for a surname+city combo that is an empty group, not
        // an error — move on instead of stopping the window.
        landing.kind = 'empty';
      }
      const label = landing.kind === 'results' ? '有结果' : '无结果';
      setState(binding, 'running', task.config.name + ' · ' + task.config.city + ' · ' + label);
      data.state.randomResult = { name: task.config.name, cityId: task.config.cityId, outcome: label };
      task.searchAttempt = 0;
      if (landing.kind === 'empty') { task.phase = 'nextGroup'; return; }
    }
    task.searchAttempt = 0;
    task.phase = 'scan';
    task.nextAt = now() + 450;
    return;
  }

  if (landing.kind === 'login' || landing.kind === 'checkpoint') {
    throw new Error(`人员搜索落点：${where}。请在该窗口${landing.kind === 'login' ? '重新登录' : '完成验证'}后重新启动搜索。`);
  }

  if (landing.kind === 'rateLimit') {
    task.rateLimitHits = (task.rateLimitHits || 0) + 1;
    const pause = rateLimitPauseMs(task.rateLimitHits);
    task.phase = 'searchPause';
    task.deadline = now() + pause;
    task.nextAt = now() + 1000;
    setState(binding, 'running',
      `疑似 Facebook 搜索限流（落点：${where}），本窗口暂停 ${Math.round(pause / 60000)} 分钟后自动重试。`);
    return;
  }

  if (now() < task.deadline) {
    setState(binding, 'running', `正在等待 Facebook 人员搜索页加载（落点：${where}）。`);
    task.nextAt = now() + (tab.status === 'loading' ? 2000 : 1200);
    return;
  }

  // Deadline passed on an unknown landing: reload once, then try the
  // no-filter and /search/top shapes with backoff before giving up.
  const fallbacks = [{ url: task.searchUrl, label: '重新加载原搜索' }, ...searchUrlVariants(task.searchUrl)];
  const attempt = (task.searchAttempt || 0) + 1;
  if (attempt <= fallbacks.length) {
    task.searchAttempt = attempt;
    const next = fallbacks[attempt - 1];
    task.deadline = now() + 25000;
    task.nextAt = now() + [2000, 5000, 10000][Math.min(attempt - 1, 2)];
    setState(binding, 'running',
      `人员搜索未打开（落点：${where}），第 ${attempt} 次自动重试：${next.label}。`);
    await chrome.tabs.update(task.tabId, { url: next.url });
    return;
  }
  throw new Error(`无法打开人员搜索（落点：${where}${landing.pathname ? ' ' + landing.pathname : ''}），已自动重试 ${fallbacks.length} 次。可点「恢复搜索」，或截图该窗口页面发来核对。`);
}

// Rate-limit pause (v1.6.33): hold this window's search, then reopen the
// original search URL on its own. Other windows are unaffected.
async function searchPause(binding) {
  const { data } = binding;
  const task = data.task;
  if (now() < task.deadline) {
    data.state.message =
      `疑似 Facebook 搜索限流，暂停中，约 ${Math.max(1, Math.ceil((task.deadline - now()) / 60000))} 分钟后自动重试。`;
    task.nextAt = now() + 15000;
    return;
  }
  task.phase = 'waitSearch';
  task.searchAttempt = 0;
  task.deadline = now() + 25000;
  task.nextAt = now() + 700;
  setState(binding, 'running', '限流暂停结束，正在重新打开人员搜索。');
  await chrome.tabs.update(task.tabId, { url: task.searchUrl });
}

async function nextGroup(binding) {
  const { data } = binding;
  const { task, state } = data;
  const { choice } = await api(binding, 'random-next', { result: state.randomResult });
  if (!choice) {
    setState(binding, 'done', '共享姓氏和城市组合已全部使用。');
    return;
  }
  const config = { ...task.config, ...choice, url: '' };
  const searchUrl = peopleSearch(config);
  data.task = { config, searchUrl, tabId: task.tabId, phase: 'waitSearch', claims: [], seen: [],
    regionSkipped: state.regionSkipped, searchAttempt: 0, rateLimitHits: task.rateLimitHits || 0,
    deadline: now() + 25000, nextAt: now() + 700 };
  delete state.randomResult;
  state.current = null;
  await save(binding);
  await chrome.tabs.update(task.tabId, { url: searchUrl });
  setState(binding, 'running', '正在搜索 ' + choice.name + ' · ' + choice.city);
}


// Avatar screening (v1.6.20): local recognition in an offscreen document.
// Returns a result object { blocked, reason, face, ... }; any failure passes
// but is reported with a reason code and shown on the console card, never
// cached as a pass. v1.6.20 silently passed everyone on the real machine:
// 3 passes at inputSize 416 on CPU always blew the 3-4s timeout.
const avatarCache = new Map();
let avatarDocReady = null;
let avatarReady = false;
function ensureAvatarDoc() {
  avatarDocReady ??= (async () => {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    if (!contexts.length) {
      await chrome.offscreen.createDocument({
        url: 'avatar.html',
        reasons: ['BLOBS', 'DOM_SCRAPING'],
        justification: '本地识别搜索结果头像，屏蔽成年男性头像，不上传图片。'
      });
    }
  })().catch(error => { avatarDocReady = null; throw error; });
  return avatarDocReady;
}

// Send to the offscreen document; if it was closed behind our back, recreate
// it once and resend instead of failing the check.
async function avatarMessage(message) {
  await ensureAvatarDoc();
  try {
    return await chrome.runtime.sendMessage(message);
  } catch {
    avatarDocReady = null;
    avatarReady = false;
    await ensureAvatarDoc();
    return chrome.runtime.sendMessage(message);
  }
}

// Warm-up/self-test on search start: load models + one inference up front and
// surface the result on the card （头像识别就绪 / 失败原因）.
async function warmupAvatar(binding) {
  const { state } = binding.data;
  state.avatarDiag = '头像识别预热中…';
  try {
    const reply = await Promise.race([
      avatarMessage({ type: 'avatarWarmup' }),
      new Promise(resolve => setTimeout(() => resolve(null), 20000))
    ]);
    if (reply?.ok) {
      avatarReady = true;
      state.avatarDiag = `头像识别就绪（${reply.backend || 'cpu'}）`;
    } else {
      state.avatarDiag = avatarDiagnostic(reply || { reason: 'timeout' });
    }
  } catch (error) {
    state.avatarDiag = avatarDiagnostic({ reason: 'model-error', error: error.message });
  }
  await save(binding).catch(() => {});
}

// Page-context fallback fetch (self-contained: serialised into the tab).
async function fetchAvatarInPage(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    const blob = await response.blob();
    if (!blob.size || blob.size > 2 * 1024 * 1024) return null;
    return await new Promise(resolve => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

async function avatarDataUrl(binding, url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('http ' + response.status);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 2 * 1024 * 1024) throw new Error('bad size');
    let binary = '';
    for (let start = 0; start < bytes.length; start += 16384) {
      binary += String.fromCharCode(...bytes.subarray(start, start + 16384));
    }
    const mime = response.headers.get('Content-Type')?.split(';')[0] || 'image/jpeg';
    return `data:${mime};base64,${btoa(binary)}`;
  } catch {
    // Fallback channel: fetch inside the Facebook page itself.
    if (!binding) return null;
    return execute(binding, fetchAvatarInPage, url).catch(() => null);
  }
}

async function avatarCheck(binding, candidate, profile = false) {
  const url = typeof candidate === 'string' ? candidate : candidate?.avatar;
  if (!url || !/^https?:\/\//.test(url)) return { blocked: false, reason: profile ? 'no-avatar-profile' : 'no-avatar-search' };
  const cacheKey = (profile ? 'profile:' : 'search:') + url;
  if (avatarCache.has(cacheKey)) return avatarCache.get(cacheKey);
  let result;
  try {
    const dataUrl = await avatarDataUrl(binding, url);
    if (!dataUrl) {
      result = { blocked: false, reason: 'fetch-failed' };
    } else {
      // Cold start (models not warmed) gets 20s; warm checks 10s — CPU
      // inference is ~1s/pass, crop passes only run on no-face, and the
      // recogniser itself stops starting passes after 6.5s (v1.6.32).
      const timeout = avatarReady ? 10000 : 20000;
      const reply = await Promise.race([
        avatarMessage({ type: 'avatarCheck', profile, dataUrl }),
        new Promise(resolve => setTimeout(() => resolve(null), timeout))
      ]);
      result = reply && typeof reply === 'object' && reply.reason
        ? { ...reply, blocked: reply.blocked === true }
        : { blocked: false, reason: 'timeout' };
      if (reply?.ok) avatarReady = true;
    }
  } catch (error) {
    result = { blocked: false, reason: 'model-error', error: error.message };
  }
  if (avatarCacheable(result)) {
    if (avatarCache.size >= 500) avatarCache.clear();
    avatarCache.set(cacheKey, result);
  }
  return result;
}

// Try each avatar candidate in turn (v1.6.29): the top-ranked image is
// sometimes not the avatar at all (real-machine clear frontal avatar came
// back 未检测到脸）, so a no-face/wrong-image verdict on candidate 1 must not
// end the check. Any candidate over the threshold blocks; the diagnostic
// names the source that decided.
async function avatarCheckCandidates(binding, urls, profile = false, label = '头像', deadlineAt = 0) {
  // Expand each candidate with larger CDN size variants (v1.6.32): the one
  // URL the page offered can be a <=50px variant that no crop can recognise,
  // while the same photo at 320/720px is a clear adult male. A rejected
  // variant just fetch-fails and the next candidate runs.
  // Interleave variants round-robin (v1.6.32): every candidate's best
  // variant runs before any candidate's second variant, so one no-face
  // image (e.g. a scenery cover) can never crowd the true avatar out of
  // the tried list — the whole pool is tried before deciding.
  const variantLists = (urls || [])
    .filter(url => typeof url === 'string' && /^https?:\/\//.test(url))
    .map(url => largerAvatarVariants(url));
  const expanded = [];
  for (let round = 0; round < 3; round += 1) {
    for (const variants of variantLists) {
      const variant = variants[round];
      if (variant && !expanded.includes(variant)) expanded.push(variant);
    }
  }
  const list = expanded.slice(0, 6);
  if (!list.length) {
    return { blocked: false, reason: profile ? 'no-avatar-profile' : 'no-avatar-search', source: label, tried: 0 };
  }
  const rank = { 'adult-male': 6, 'not-male': 5, 'low-probability': 4, 'under-age': 4,
    'multiple-faces': 3, 'no-face': 2, 'fetch-failed': 1, 'timeout': 1, 'model-error': 1 };
  const reasonText = { 'no-face': '未检测到脸', 'multiple-faces': '多人脸',
    'fetch-failed': '取图失败', timeout: '超时', 'model-error': '模型错误',
    'not-male': '女性', 'low-probability': '疑似男性未达线', 'under-age': '未成年' };
  let best = null;
  const seen = [];
  let budgetCut = false;
  for (let index = 0; index < list.length; index += 1) {
    if (index > 0 && deadlineAt && now() > deadlineAt) { budgetCut = true; break; }
    const result = await avatarCheck(binding, list[index], profile);
    result.source = list.length > 1 ? `${label}第${index + 1}候选` : label;
    result.tried = index + 1;
    seen.push(reasonText[result.reason] || result.reason);
    result.summary = `${label}${index + 1}张：${seen.join('/')}`;
    if (result.blocked) return result;
    if (!best || (rank[result.reason] || 0) > (rank[best.reason] || 0)) best = result;
    best.tried = index + 1;
    best.summary = result.summary;
  }
  if (best && (budgetCut || expanded.length > list.length)) {
    best.summary += `（共${expanded.length}张${budgetCut ? '，预算到未试完' : '，只试前6张'}）`;
  }
  return best;
}

async function scan(binding) {
  const { data } = binding;
  const { task, state } = data;
  if (state.checked >= task.config.maxCount) {
    setState(binding, 'done', `已达到最大检查人数（${task.config.maxCount}）。`);
    return;
  }
  const tab = await tabsFor(binding);
  if (!isSearch(tab.url, task)) throw new Error('任务标签页已离开原搜索结果。');
  const result = await execute(binding, searchPage, 'list');
  if (!result || result.invalidPage) { task.nextAt = now() + 1500; return; }
  task.searchRetries = 0;
  const resume = task.searchScroll;
  if (resume && resume.nested === result.nested && result.position >= resume.position - 8) {
    delete task.searchScroll;
  }
  const seen = new Set(task.seen);
  const busy = task.busyUntil ||= {};
  const time = now();
  const candidate = result.candidates.find(item => !seen.has(item.url) && (busy[item.url]?.retryAt ?? 0) <= time) ||
    Object.values(busy).find(entry => entry.retryAt <= time && !seen.has(entry.candidate.url))?.candidate;
  if (candidate) {
    delete task.endSince;
    const blocked = blockedLocation(candidate.location, task.config);
    if (task.config.regionBlock !== false) logRegion(state, candidate.name, '搜索结果', candidate.location, blocked);
    if (blocked) {
      task.seen.push(candidate.url);
      delete busy[candidate.url];
      task.regionSkipped = (task.regionSkipped || 0) + 1;
      state.regionSkipped = task.regionSkipped;
      setState(binding, 'running', `地区跳过 ${task.regionSkipped} 人 · ${candidate.name || '当前用户'} · ${candidate.location}`);
      return;
    }
    if (task.config.avatarBlock !== false) {
      const avatar = await avatarCheckCandidates(binding,
        candidate.avatars?.length ? candidate.avatars : [candidate.avatar], false, '搜索头像');
      state.avatarDiag = avatarDiagnostic(avatar);
      task.searchAvatar = avatar;
      if (avatar.blocked) {
        task.seen.push(candidate.url);
        delete busy[candidate.url];
        task.avatarSkipped = (task.avatarSkipped || 0) + 1;
        state.avatarSkipped = task.avatarSkipped;
        setState(binding, 'running', `头像屏蔽：成年男性 ${task.avatarSkipped} 人 · ${candidate.name || '当前用户'}`);
        return;
      }
    }
    const { claimed, reason } = await api(binding, 'claim', { url: candidate.url });
    if (!claimed && reason === 'busy') {
      busy[candidate.url] = { candidate, retryAt: time + 8000 };
      return;
    }
    delete busy[candidate.url];
    task.seen.push(candidate.url);
    if (!claimed) {
      state.duplicates = (state.duplicates || 0) + 1;
      return;
    }
    task.claims = [candidate.url];
    task.counted = false;
    task.actualUrl = null;
    task.resultName = candidate.name;
    task.addAttempted = false;
    task.manualBarShown = false;
    task.detailsRetries = 0;
    task.detailsGraceUsed = false;
    task.updateRechecked = false;
    task.genderChecked = false;
    task.profileRechecked = false;
    task.unverifiedGateChecked = false;
    task.retriedOpen = false;
    task.nextRegionReviewAt = 0;
    task.reviewKey = crypto.randomUUID();
    state.current = { ...candidate, updated: '', days: null };
    task.phase = 'profile';
    task.nextAt = now() + task.config.profileWait * 1000;
    task.deadline = task.nextAt + 12000;
    if (Number.isFinite(result.position) && (!task.searchScroll || task.searchScroll.nested !== result.nested)) {
      task.searchScroll = { position: result.position, nested: result.nested };
    }
    // Save the claimed candidate before the next browser navigation.
    await save(binding);
    const open = await execute(binding, searchPage, 'open', candidate.url);
    if (!open?.opened) await chrome.tabs.update(task.tabId, { url: candidate.url });
    setState(binding, 'running', `正在检查第 ${state.checked + 1} 位用户。`);
    return;
  }
  if (task.config.randomSearch) {
    if (result.waiting || Object.keys(busy).length || task.endHeight !== result.height) delete task.endSince;
    task.endHeight = result.height;
    if (result.atEnd && !result.waiting && !Object.keys(busy).length && task.seen.length) {
      task.endSince ??= time;
      if (time - task.endSince >= 10000) {
        task.phase = 'nextGroup';
        state.message = '本组筛选完成，正在分配下一组姓氏和城市。';
        return;
      }
    }
  }
  if (!result.waiting && !result.atEnd && resume && resume.nested === result.nested &&
      Math.min(resume.position, result.height - result.viewport) > result.position + 8) {
    await execute(binding, searchPage, 'restoreScroll', resume.position);
  } else if (!result.atEnd) {
    await execute(binding, searchPage, 'scroll');
  } else if (!result.waiting && time >= (task.nextScrollRetryAt || 0)) {
    await execute(binding, searchPage, 'scrollRetry');
    task.nextScrollRetryAt = time + 10000;
  }
  task.nextAt = time + (result.waiting || result.atEnd ? 2500 : 1100);
  state.message = `等待更多 Facebook 搜索结果，已检查 ${state.checked} / ${task.config.maxCount} 人。待重试占用 ${Object.keys(busy).length} 人。`;
}

async function skipProfileLocation(binding, locations, allowHometown = false) {
  const { task, state } = binding.data;
  if (task.config.regionBlock === false) return false;
  const previous = state.current.profileLocations || {};
  const currentCity = locations?.currentCity || previous.currentCity || '';
  const hometown = locations?.hometown || previous.hometown || '';
  state.current.profileLocations = { currentCity, hometown };
  const location = currentCity || (allowHometown ? hometown : '');
  const blocked = blockedLocation(location, task.config);
  if (location || allowHometown) logRegion(state, state.current.name,
    currentCity ? '主页现居地' : location ? '主页家乡' : '个人主页', location, blocked);
  if (!blocked) return false;
  await release(binding);
  task.regionSkipped = (task.regionSkipped || 0) + 1;
  state.regionSkipped = task.regionSkipped;
  task.phase = 'return';
  task.nextAt = 0;
  setState(binding, 'running', `地区跳过 ${task.regionSkipped} 人 · ${currentCity ? '个人主页现居地' : '个人主页家乡'} · ${location}`);
  return true;
}

// Second avatar check on the opened profile (v1.6.20): the large profile
// picture catches adult males the small search thumbnail missed (full-body
// avatars). Blocked = auto-skip exactly like the region skip: release the
// claim, count it, return to search. Any failure passes to manual review.
const PROFILE_CHECK_BUDGET_MS = 20000;
async function blockByProfileCheck(binding, page, diag, statusText) {
  const { task, state } = binding.data;
  state.avatarDiag = diag;
  await release(binding);
  task.avatarSkipped = (task.avatarSkipped || 0) + 1;
  state.avatarSkipped = task.avatarSkipped;
  task.phase = 'return';
  task.nextAt = 0;
  setState(binding, 'running', statusText);
  return true;
}

// Gender field from the details card/dialog (v1.6.30). The field has no
// age; the searched population is adults, so 男性 blocks outright. When the
// search avatar read clearly female, the field still wins and the
// diagnostic says so. Returns true when the candidate was auto-skipped.
async function skipByGenderField(binding, gender, page) {
  const { task, state } = binding.data;
  if (task.config.avatarBlock === false || !gender) return false;
  if (gender === 'female') {
    state.avatarDiag = avatarDiagnostic({ reason: 'gender-female' });
    return false;
  }
  const searchFace = task.searchAvatar?.face;
  const note = searchFace?.gender === 'female' && searchFace.genderProbability >= 0.85
    ? `头像识别女性 ${Math.round(searchFace.genderProbability * 100)}%，以资料性别为准` : '';
  return blockByProfileCheck(binding, page,
    avatarDiagnostic({ reason: 'gender-male', note }),
    `头像屏蔽：资料性别男性 · ${page?.name || state.current.name || '当前用户'}`);
}

// Profile gate before manual review (v1.6.20 avatar, v1.6.30 gender field
// + multi-image): 1) stated gender decides at once (female passes without
// any image work); 2) ranked avatar candidates + search thumbnail;
// 3) avatar-post/cover/photos vote. Whole gate budget 20s; timeout passes with
// a diagnostic. Blocked = auto-skip exactly like the region skip.
async function skipProfileAvatar(binding, page) {
  const { task, state } = binding.data;
  if (task.config.avatarBlock === false) return false;
  if (page?.gender) {
    task.genderChecked = true;
    if (await skipByGenderField(binding, page.gender, page)) return true;
    return false; // stated female: pass, no image checks needed
  }
  const startedAt = now();
  const deadlineAt = startedAt + PROFILE_CHECK_BUDGET_MS;
  const urls = [...(page?.avatars?.length ? page.avatars : [page?.avatar]),
    state.current.avatar, ...(state.current.avatars || [])];
  const avatar = await avatarCheckCandidates(binding, urls, true, '主页头像', deadlineAt);
  if (avatar.blocked) {
    state.avatarDiag = avatarDiagnostic(avatar);
    return blockByProfileCheck(binding, page, state.avatarDiag,
      `头像屏蔽：成年男性（主页）· ${page?.name || state.current.name || '当前用户'}`);
  }
  // Multi-image pool (v1.6.32): avatar-change post images first (own avatar
  // full-size — the leaked profile had no cover and no photos grid, so the
  // old cover+grid pool was empty and voting never ran), then cover, then
  // photos grid. URLs already tried as avatar candidates are skipped, but
  // their larger variants are not: a small tried URL does not settle the
  // same photo at 720px.
  const tried = new Set(urls.filter(Boolean));
  const extraPool = [...(page?.postPhotos || []), page?.cover, ...(page?.photos || [])]
    .filter(url => typeof url === 'string' && /^https?:\/\//.test(url) && !tried.has(url));
  const extras = [];
  const extraVariants = extraPool.map(url => largerAvatarVariants(url));
  for (let round = 0; round < 3; round += 1) {
    for (const variants of extraVariants) {
      const variant = variants[round];
      if (variant && !tried.has(variant) && !extras.includes(variant)) extras.push(variant);
    }
  }
  const detail = `无性别字段·${avatar.summary || '主页头像0张'}·多图${Math.min(extras.length, 6)}/${extras.length}张`;
  if (!extras.length) {
    // Diagnostic must say every step ran dry (v1.6.32), not just 未检测到脸.
    state.avatarDiag = avatarDiagnostic({ reason: 'gate-pass',
      detail: `${detail}（无封面/照片墙/头像帖可用图）` });
    return false;
  }
  const results = [];
  for (const url of extras.slice(0, 6)) {
    if (now() > deadlineAt) {
      state.avatarDiag = avatarDiagnostic({ reason: 'multi-timeout', detail });
      return false;
    }
    results.push(await avatarCheck(binding, url, true));
    const verdict = decideMultiImage(results);
    if (verdict.blocked) {
      return blockByProfileCheck(binding, page,
        avatarDiagnostic({ ...verdict, detail }),
        `头像屏蔽：成年男性（多图）· ${page?.name || state.current.name || '当前用户'}`);
    }
  }
  state.avatarDiag = avatarDiagnostic({ ...decideMultiImage(results), detail });
  return false;
}

// Update-date gate (v1.6.34): the date decision used to run only when the
// details dialog read succeeded in time. Every other path — dialog slow
// to load, date format unrecognised, profile verification failed, dialog
// entry not found — went to manual review, so profiles updated years ago
// kept appearing despite a 180-day limit. Now every path that can reach
// manual review re-reads the dialog through decideUpdate first: out of
// range auto-skips, in range is a hit, unknown is stated on the card.
function updateDiagnostic(binding, updated, days) {
  const { task, state } = binding.data;
  const max = task.config.maxDays;
  state.updateDiag = updated
    ? `更新时间「${updated}」${Number.isFinite(days) ? `≈${Math.round(days)}天` : '无法识别'} / 设定≤${max}天` +
      (Number.isFinite(days) ? (days <= max ? '，达标' : '，超期已跳过') : '，未判定')
    : `更新时间未读到 / 设定≤${max}天，未判定`;
  return state.updateDiag;
}

async function skipIfOutdated(binding) {
  const { task, state } = binding.data;
  if (!state.current || !task.config) return false;
  const result = await execute(binding, profilePage, 'read', currentOptions(binding)).catch(() => null);
  if (!result?.updated) { updateDiagnostic(binding, '', null); return false; }
  const { days, outcome } = decideUpdate(result.updated, task.config.maxDays);
  state.current.updated = result.updated;
  if (Number.isFinite(days)) state.current.days = days;
  updateDiagnostic(binding, result.updated, days);
  if (outcome !== 'return') return false;
  await release(binding);
  if (!task.counted) { state.checked += 1; task.counted = true; }
  task.phase = 'return';
  task.nextAt = 0;
  setState(binding, 'running',
    `更新时间超期已跳过：${result.updated}（约${Math.round(days)}天，设定≤${task.config.maxDays}天）· ${state.current.name || '当前用户'}`);
  return true;
}

async function identifyProfile(binding) {
  const { data } = binding;
  const { task, state } = data;
  const tab = await tabsFor(binding);
  if (tab.status !== 'complete' && now() < task.deadline) return;
  if (isSearch(tab.url, task) && !task.retriedOpen) {
    task.retriedOpen = true;
    task.nextAt = now() + task.config.profileWait * 1000;
    task.deadline = task.nextAt + 10000;
    await chrome.tabs.update(task.tabId, { url: state.current.url });
    return;
  }
  const key = profileKey(tab.url);
  const page = key ? await execute(binding, profilePage, 'identify') : null;
  const canonical = profileKey(page?.canonical);
  const candidate = profileKey(state.current.url);
  const sameProfile = key && page && (key === candidate || canonical === candidate);
  if (!sameProfile) {
    // Name/URL verification failing must not let an adult male through
    // (v1.6.32): run the gender + image gate on whatever profile is open,
    // once, before waiting/holding. A block auto-skips as usual; a pass
    // changes nothing about the hold that follows.
    if (page && !task.unverifiedGateChecked && task.config.avatarBlock !== false) {
      task.unverifiedGateChecked = true;
      if (await skipProfileAvatar(binding, page)) return;
    }
    if (now() >= task.deadline && !await skipIfOutdated(binding)) onHold(binding, '未能核对已打开的个人主页。请人工查看或跳过。');
    return;
  }
  if (await skipProfileLocation(binding, page)) return;
  if (await skipProfileAvatar(binding, page)) return;
  for (const alias of new Set([key, canonical].filter(Boolean))) {
    if (task.claims.includes(alias)) continue;
    const { claimed, reason } = await api(binding, 'claim', { url: alias });
    if (!claimed) {
      if (reason === 'busy') {
        const originalUrl = state.current.url;
        task.seen = task.seen.filter(url => url !== originalUrl);
        (task.busyUntil ||= {})[originalUrl] = { candidate: state.current, retryAt: now() + 8000 };
      } else {
        state.duplicates = (state.duplicates || 0) + 1;
      }
      await release(binding);
      task.phase = 'return';
      setState(binding, 'running', reason === 'busy' ? '主页由其他窗口检查，稍后重试。' : '已跳过历史检查过的主页。');
      return;
    }
    task.claims.push(alias);
  }
  task.actualUrl = tab.url;
  task.retriedOpen = false;
  state.current.url = canonical || key;
  state.current.name = page.name || state.current.name || 'Facebook 用户';
  const details = await execute(binding, profilePage, 'openDetails', currentOptions(binding));
  if (!details?.opened) {
    if (now() >= task.deadline && !await skipProfileLocation(binding, page, true) &&
        !await skipIfOutdated(binding)) {
      onHold(binding, '未找到资料弹窗入口。请人工查看或跳过。');
    }
    return;
  }
  task.phase = 'readDetails';
  task.deadline = now() + task.config.modalWait * 1000;
  setState(binding, 'running', '正在读取个人主页更新时间。');
}

async function readDetails(binding) {
  const { data } = binding;
  const result = await execute(binding, profilePage, 'read', currentOptions(binding));
  if (result?.changed) {
    onHold(binding, '当前窗口已离开待检查的资料页。');
    return;
  }
  if (result?.gender && !data.task.genderChecked) {
    data.task.genderChecked = true;
    if (await skipByGenderField(binding, result.gender, null)) return;
  }
  const decided = decideUpdate(result?.updated, data.task.config.maxDays);
  const days = decided.days ?? NaN;
  if (result?.updated) updateDiagnostic(binding, result.updated, decided.days);
  const timeout = now() >= data.task.deadline;
  if (!result?.updated && (result?.missingUpdate || (timeout && result?.dialog))) {
    data.task.finishOutcome = 'missingUpdate';
    data.task.phase = 'finish';
    return;
  }
  if (data.task.config.regionBlock !== false && (Number.isFinite(days) || timeout)) {
    const locations = await execute(binding, profilePage, 'locations', currentOptions(binding));
    if (locations?.changed) {
      onHold(binding, '当前窗口已离开待检查的资料页。');
      return;
    }
    if (await skipProfileLocation(binding, locations, true)) return;
  }
  if (result?.updated) data.state.current.updated = result.updated;
  if (Number.isFinite(days)) {
    data.state.current.days = days;
    data.task.finishOutcome = decided.outcome;
    data.task.phase = 'finish';
    return;
  }
  if (timeout && result?.dialog && !result?.updated && !(data.task.detailsGraceUsed)) {
    // Dialog open but its text still loading past modalWait: one grace
    // extension instead of handing an unread (often years-old) profile
    // to manual review.
    data.task.detailsGraceUsed = true;
    data.task.deadline = now() + 15000;
    setState(binding, 'running', '资料弹窗已打开，等待更新时间加载…');
    return;
  }
  if (timeout && !result?.dialog && !result?.updated && (data.task.detailsRetries || 0) < 2) {
    // The name click sometimes does not open the details dialog (real
    // machine: female candidate stuck 14 min at 未检测到资料弹窗）. Retry
    // opening it twice before handing over to manual review.
    data.task.detailsRetries = (data.task.detailsRetries || 0) + 1;
    await execute(binding, profilePage, 'openDetails', currentOptions(binding)).catch(() => {});
    data.task.deadline = now() + data.task.config.modalWait * 1000;
    setState(binding, 'running', `未检测到资料弹窗，正在重试打开（第${data.task.detailsRetries}次）…`);
    return;
  }
  if (timeout) {
    // Final re-read before manual review: the dialog may have finished
    // loading after the deadline; an out-of-range date auto-skips here.
    if (await skipIfOutdated(binding)) return;
    const diag = updateDiagnostic(binding, result?.updated || '', decided.days);
    const message = result?.updated ? `弹窗更新时间无法识别（${diag}）。请人工查看或跳过。`
      : result?.dialog ? `资料弹窗未显示主页更新时间（${diag}）。加入 Facebook 的日期不参与筛选，请人工查看或跳过。`
      : `未检测到资料弹窗（已重试打开，${diag}）。请人工查看或跳过，页面右上角可点跳过。`;
    data.state.readFailed = (data.state.readFailed || 0) + 1;
    onHold(binding, message);
  }
}

async function finishCheck(binding) {
  const { data } = binding;
  const { task, state } = data;
  // Second-chance gate before manual review (v1.6.32): the first identify
  // can run while the profile is still rendering and read one wrong/small
  // image with no gender and no extras — exactly how a clear adult male
  // reached 人工审核 with 未检测到脸. By now the page is fully rendered, so
  // re-identify and re-run the whole gate once; a block auto-skips instead
  // of entering manual review. Runs before the claim is completed so the
  // history outcome stays truthful.
  if (task.finishOutcome === 'hit' && await skipIfOutdated(binding)) {
    if (!task.counted) { state.checked += 1; task.counted = true; }
    return;
  }
  if (task.finishOutcome === 'hit' && !task.profileRechecked &&
      task.config.avatarBlock !== false) {
    task.profileRechecked = true;
    const page = await execute(binding, profilePage, 'identify').catch(() => null);
    if (page && await skipProfileAvatar(binding, page)) {
      if (!task.counted) { state.checked += 1; task.counted = true; }
      return;
    }
  }
  if (task.claims.length) {
    await api(binding, 'complete', {
      url: state.current.url, aliases: task.claims,
      updated: Number.isFinite(state.current.days) ? state.current.updated : '',
      name: state.current.name, searchName: task.config.name, outcome: task.finishOutcome
    });
  }
  task.claims = [];
  if (!task.counted) state.checked += 1;
  const missingUpdate = task.finishOutcome === 'missingUpdate';
  if (missingUpdate && !task.counted) state.missingUpdate = (state.missingUpdate || 0) + 1;
  task.counted = true;
  if (task.finishOutcome === 'hit') {
    state.hits += 1;
    task.phase = 'manualReview';
    task.manualAddClicked = false;
    state.manualReview = true;
    setState(binding, 'review', '符合更新时间条件。请在 Facebook 主页手动添加好友，或跳过。');
    await watchManualRequest(binding);
    await chrome.tabs.update(task.tabId, { active: true }).catch(() => {});
  } else {
    task.phase = 'return';
    task.nextAt = 0;
    setState(binding, 'running', missingUpdate ? '未显示个人主页更新时间，已跳过。' : '正在返回搜索结果。');
  }
}

async function returnToSearch(binding) {
  const { data } = binding;
  const { task } = data;
  const tab = await tabsFor(binding);
  if (!isSearch(tab.url, task) || tab.pendingUrl) {
    task.phase = 'returnWait';
    task.deadline = now() + 12000;
    if (!tab.pendingUrl && tab.status !== 'loading' && !isSearch(tab.url, task)) {
      await chrome.tabs.goBack(tab.id).catch(() => { task.deadline = now(); });
    }
    return;
  }
  data.state.current = null;
  task.actualUrl = null;
  task.phase = 'scan';
  task.nextAt = now() + 350;
}

async function waitAfterReturn(binding) {
  const { task, state } = binding.data;
  const tab = await tabsFor(binding);
  if (isSearch(tab.url, task) && !tab.pendingUrl) {
    await returnToSearch(binding);
  } else if ((tab.status === 'loading' || tab.pendingUrl) && now() < task.deadline) {
    state.message = '正在等待 Facebook 返回并加载原搜索结果。';
    task.nextAt = now() + 1500;
  } else if (now() >= task.deadline) {
    task.phase = 'waitSearch';
    task.searchAttempt = 0;
    task.deadline = now() + 25000;
    state.current = null;
    await chrome.tabs.update(tab.id, { url: task.searchUrl });
  }
}

async function confirmAdd(binding) {
  const { task } = binding.data;
  const phase = task.phase;
  if (phase === 'adding' && !task.addAttempted) {
    // Check details first. An uncertain previous click never triggers a second request.
    const prior = await execute(binding, profilePage, 'add', { ...currentOptions(binding), checkOnly: true });
    if (prior?.sent) return added(binding);
    if (prior?.changed || prior?.error) return onHold(binding, prior?.error || '资料页已变化，好友请求未执行。');
    if (prior?.closedDialog && now() < task.deadline) return;
    if (!prior?.ready) return onHold(binding, '无法确认资料页头部的添加按钮，请人工处理。');
    task.addAttempted = true;
    task.phase = 'verifyAdd';
    await save(binding);
    const result = await execute(binding, profilePage, 'add', currentOptions(binding));
    if (result?.sent) return added(binding);
    if (!result?.clicked && !result?.changed && !result?.error) {
      task.addAttempted = false;
      return onHold(binding, '没有执行好友请求。请人工核对当前资料页。');
    }
    if (result?.changed || result?.error) {
      if (result?.error) task.addAttempted = false;
      return onHold(binding, result?.error || '资料页已变化，好友请求未执行。');
    }
    setState(binding, 'review', '等待 Facebook 确认好友请求。');
    await collapse(binding);
    return;
  }
  const result = await execute(binding, profilePage, 'sent', currentOptions(binding));
  if (result?.sent) return added(binding);
  if (now() >= task.deadline || result?.changed) {
    onHold(binding, 'Facebook 未显示请求已发送。请在原窗口核对，可再次点添加好友验证发送状态，或跳过。');
  }
}

async function watchManualRequest(binding) {
  const { task, state } = binding.data;
  const options = currentOptions(binding);
  if (!task.actualUrl) return;
  try {
    if (!task.updateRechecked) {
      task.updateRechecked = true;
      if (await skipIfOutdated(binding)) {
        state.hits = Math.max(0, state.hits - 1);
        await execute(binding, profilePage, 'clearBar').catch(() => {});
        return;
      }
    }
    if (!task.manualBarShown) {
      task.manualBarShown = await execute(binding, profilePage, 'showBar', options) === true;
      if (!task.manualBarShown) return;
      await execute(binding, profilePage, 'closeDetails', options).catch(() => {});
    }
    const result = await execute(binding, profilePage, 'sent', options);
    if (result?.watchMissing) {
      task.manualBarShown = false;
      return;
    }
    if (result?.manualClicked) task.manualAddClicked = true;
    if (!task.manualAddClicked && !result?.changed && task.config.regionBlock !== false &&
        now() >= (task.nextRegionReviewAt || 0)) {
      task.nextRegionReviewAt = now() + 2500;
      const places = await execute(binding, profilePage, 'locations', options);
      if (places && !places.changed && await skipProfileLocation(binding, places, true)) {
        state.hits = Math.max(0, state.hits - 1);
        await execute(binding, profilePage, 'clearBar').catch(() => {});
        return;
      }
    }
    if (result?.dialog) {
      state.message = task.manualAddClicked ? '请处理 Facebook 弹窗，等待页面确认好友请求。'
        : '请关闭 Facebook 资料弹窗，再手动点击「添加好友」。';
      return;
    }
    if (result?.changed || result?.error) {
      state.message = `当前主页无法核对（${result.error || '页面地址已变化'}）。请回到原主页，或在中控跳过。`;
      return;
    }
    if (result?.manualClicked && result.sent) {
      await added(binding);
    } else if (result?.sent) {
      state.message = '主页已显示好友请求待处理。可点击「跳过 / 下一位」。';
    } else if (task.manualAddClicked) {
      state.message = '已检测到手动点击，等待 Facebook 显示好友请求已发送。';
    } else if (result?.ready) {
      state.message = '符合更新时间条件。请在 Facebook 主页手动添加好友，或跳过。';
    }
  } catch {
    state.message = '暂时无法读取当前主页。请检查搜索标签页，或在中控跳过。';
  }
}

async function added(binding) {
  const { task } = binding.data;
  const seconds = Math.max(10, task.config.reviewSeconds || 0);
  const manual = task.phase === 'manualReview';
  task.phase = manual ? 'manualCooldown' : 'cooldown';
  task.deadline = now() + seconds * 1000;
  setState(binding, 'cooldown', `好友请求已确认。等待 ${seconds} 秒后继续。`);
  await save(binding);
  await showCountdown(binding);
}

async function showCountdown(binding, remaining) {
  await execute(binding, profilePage, 'showBar', {
    ...currentOptions(binding),
    countdown: remaining === undefined ? { deadline: binding.data.task.deadline } : { remaining }
  }).catch(() => {});
}

async function finishCooldown(binding) {
  const { task } = binding.data;
  const restored = await collapse(binding, task.phase === 'manualCooldown');
  task.phase = 'return';
  task.nextAt = 0;
  setState(binding, 'running', '等待结束，正在返回搜索结果。' +
    (restored === false ? '（窗口太小，未恢复排列大小）' : ''));
}

const stages = {
  nextGroup,
  waitSearch: waitForSearch,
  searchPause,
  scan,
  profile: identifyProfile,
  readDetails,
  finish: finishCheck,
  return: returnToSearch,
  returnWait: waitAfterReturn,
  adding: confirmAdd,
  verifyAdd: confirmAdd
};

const postingTools = {
  request: api,
  requestImage: (binding, jobId, mime) => api(binding, 'post-image', { jobId }, mime),
  save
};

async function recoverSearch(binding, error) {
  const { task, state, windowId } = binding.data;
  const missing = /No tab with id/i.test(error.message);
  const timeout = task.phase === 'waitSearch' &&
    /无法打开人员搜索|未能确认搜索结果/.test(error.message) &&
    !/人员搜索落点/.test(error.message);
  if ((!missing && !timeout) || (task.searchRetries || 0) >= 2) return false;
  const profile = ['profile', 'readDetails'].includes(task.phase);
  if (!profile && !['waitSearch', 'scan', 'return', 'returnWait'].includes(task.phase)) return false;
  const url = profile ? state.current?.url : task.searchUrl;
  if (!url || !facebookUrl(url)) return false;
  task.searchRetries = (task.searchRetries || 0) + 1;
  if (missing) {
    const replacement = await reuseOrCreateTab(binding, url, { recordedId: task.tabId });
    task.tabId = replacement.id;
  } else {
    await chrome.tabs.update(task.tabId, { url });
  }
  task.phase = profile ? 'profile' : 'waitSearch';
  task.deadline = now() + 30000;
  task.searchAttempt = 0;
  task.nextAt = now() + 1000;
  setState(binding, 'running', missing ? '搜索标签页已重建，正在恢复当前任务。' : '搜索页加载超时，正在重新打开原搜索。');
  return true;
}

async function drive(binding) {
  const { data } = binding;
  const { task, state } = data;
  if (!task) return;
  if (state.status === 'review' && task.phase === 'manualReview') {
    await watchManualRequest(binding);
    return;
  }
  if (state.status === 'review' && task.phase === 'hold') {
    await ensureReviewBar(binding);
    return;
  }
  if (state.status === 'cooldown') {
    if (now() >= task.deadline) {
      await finishCooldown(binding);
    } else {
      state.message = `好友请求已确认，${Math.ceil((task.deadline - now()) / 1000)} 秒后继续。`;
      if (['manualCooldown', 'cooldown'].includes(task.phase)) await showCountdown(binding);
    }
    return;
  }
  const verifying = state.status === 'review' && ['adding', 'verifyAdd'].includes(task.phase);
  if ((state.status !== 'running' && !verifying) || now() < (task.nextAt || 0)) return;
  try {
    await stages[task.phase]?.(binding);
  } catch (error) {
    if (verifying) {
      onHold(binding, `好友请求状态需人工核对。${error.message}`);
    } else if (await recoverSearch(binding, error).catch(() => false)) {
      return;
    } else if (task.phase === 'finish') {
      setState(binding, 'running', `保存查重记录失败，稍后重试。${error.message}`);
      task.nextAt = now() + 4000;
    } else {
      task.retryUrl = task.claims?.[0];
      data.state.canRetry = ['scan','profile','readDetails','return','returnWait','waitSearch'].includes(task.phase);
      await release(binding);
      setState(binding, 'error', error.message);
    }
  }
}

async function refreshSearchLabels(binding) {
  const task = binding.data.task;
  if (!task || (binding.nextLabelsAt || 0) > now()) return;
  binding.nextLabelsAt = now() + 2500;
  const tab = await tabsFor(binding);
  if (tab.status !== 'complete' || !isSearch(tab.url, task)) return;
  const result = await execute(binding, searchPage, 'list');
  const urls = result?.candidates?.map(candidate => candidate.url);
  if (!urls?.length) return;
  const labels = [];
  for (let i = 0; i < urls.length; i += 50) {
    const response = await api(binding, 'history-labels', { urls: urls.slice(i, i + 50) });
    labels.push(...response.labels);
  }
  await execute(binding, searchPage, 'labels', labels);
}

async function refresh(binding) {
  const { data } = binding;
  let reply;
  try {
    const cooldown = ['manualCooldown','cooldown'].includes(data.task?.phase);
    data.state.cooldownUntil = cooldown && data.state.status === 'cooldown' ? data.task.deadline : 0;
    data.state.cooldownLeft = cooldown && data.state.status === 'paused' ? data.task.remaining : 0;
    reply = await api(binding, 'agent', { ack: data.ack, state: data.state, clientVersion: chrome.runtime.getManifest().version, capabilities:['browseOnly','feedRecovery','sharedRegions','randomSearch','randomFilter','news'],newsResult:data.news?.result });
  } catch (error) {
    binding.online = false;
    if (error.httpStatus === 409) {
      await collapse(binding).catch(() => {});
      await restoreScale(data).catch(() => {});
      bindings.delete(data.windowId);
      await chrome.storage.session.remove(prefix + data.windowId);
      // Server-side unbind / revoked token / slot taken over: forget the
      // stored identity so the popup asks for a fresh pairing. A plain
      // network failure never reaches here, so identity survives outages.
      if (['binding-invalid', 'occupied'].includes(error.code)) await clearIdentity(data.slot);
    }
    return;
  }
  try {
    binding.online = true;
    if (reply.deviceToken && reply.deviceToken !== data.deviceToken) {
      data.deviceToken = reply.deviceToken;
      delete data.password;
      delete data.reclaim;
      await saveIdentity(binding);
      await save(binding);
    } else if (data.deviceToken && (binding.nextIdentityAt || 0) <= now()) {
      binding.nextIdentityAt = now() + 30000;
      await saveIdentity(binding);
    }
    if (data.task && reply.regionConfig) {
      data.task.config = {...data.task.config, ...reply.regionConfig};
      data.task.regionRevision = reply.regionRevision;
    }
    binding.browseOnly = reply.browseOnly === true;
    binding.postingEnabled = reply.postingEnabled;
    binding.openPosts = reply.openPosts === true;
    binding.nextPostDue = reply.nextPostDue;
    binding.continuousBrowse = reply.continuousBrowse === true;
    if (!binding.continuousBrowse || binding.postingEnabled === false) delete data.feedTabId;
    if (reply.onlyPosting === true && !data.onlyPostingSince) {
      data.onlyPostingSince = now();
      await save(binding);
    } else if (reply.onlyPosting === false && data.onlyPostingSince) {
      const elapsed = now() - data.onlyPostingSince;
      if (data.task && data.state.status !== 'paused') {
        if (data.task.deadline > 0) data.task.deadline += elapsed;
        if (data.task.nextAt > 0) data.task.nextAt += elapsed;
      }
      delete data.onlyPostingSince;
      await save(binding);
    }
    const entry = reply.command;
    if (entry && entry.id !== data.ack) {
      try {
        await command(binding, entry);
      } catch (error) {
        data.state.message = error.message;
        if (entry.type === 'start') setState(binding, 'error', error.message);
      }
      data.ack = entry.id;
      await save(binding);
      return;
    }
    if (await driveNews(binding, reply.news, save)) {
      // 搜索＋转发: the news round runs in its own tab while the search
      // task waits untouched. Remember when it started so the search
      // timers can be frozen for exactly that span (below).
      if (!data.newsSince) { data.newsSince = now(); await save(binding); }
      return;
    }
    if (data.newsSince) {
      // Round finished and the news tab was cleaned up: shift every search
      // timer by the round's duration so nothing times out, then put focus
      // back on the search tab the round interrupted.
      const elapsed = now() - data.newsSince;
      delete data.newsSince;
      const task = data.task;
      if (task && data.state.status !== 'paused') {
        for (const field of ['deadline', 'nextAt', 'endSince', 'nextScrollRetryAt', 'nextRegionReviewAt']) {
          if (task[field] > 0) task[field] += elapsed;
        }
        for (const entry of Object.values(task.busyUntil || {})) {
          if (entry.retryAt > 0) entry.retryAt += elapsed;
        }
      }
      if (task?.tabId) await chrome.tabs.update(task.tabId, { active: true }).catch(() => {});
      await save(binding);
    }
    if (data.onlyPostingSince && data.state.status === 'review' && data.task?.phase === 'verifyAdd') {
      await drive(binding);
      await save(binding);
      return;
    }
    if (binding.browseOnly && !data.post) {
      data.browseSince ||= now();
      try { await driveBrowse(binding, save); }
      catch (error) { data.state.message = '仅浏览 v1.6.15 · ' + error.message; }
      await save(binding);
      return;
    }
    if (!binding.continuousBrowse || !binding.postingEnabled || data.post) await restoreScale(data).catch(() => {});
    if (data.browseSince) {
      const elapsed = now() - data.browseSince;
      if (data.task) {
        if (data.task.deadline > 0) data.task.deadline += elapsed;
        if (data.task.nextAt > 0) data.task.nextAt += elapsed;
      }
      delete data.browseSince;
      data.state.message = '仅浏览已暂停。';
      await save(binding);
    }
    if (await restoreFrozenSearch(binding)) {
      await save(binding);
      return;
    }
    const postingBusy = await drivePosting(binding, postingTools);
    if ((postingBusy && !data.post?.dedicatedTab) || data.onlyPostingSince) return;
    await drive(binding);
    await save(binding);
    await refreshSearchLabels(binding).catch(() => {});
  } catch {
    binding.online = false;
  }
}

function identityScore(identity, win) {
  let score = 0;
  const bounds = identity.bounds;
  if (bounds && [bounds.left, bounds.top, bounds.width, bounds.height].every(Number.isFinite)) {
    const diff = Math.abs(bounds.left - win.left) + Math.abs(bounds.top - win.top) +
      Math.abs(bounds.width - win.width) + Math.abs(bounds.height - win.height);
    if (diff <= 8) score += 6;
    else if (diff <= 120) score += 3;
  }
  const urls = new Set((win.tabs || []).map(tab => tab.url || ''));
  for (const url of identity.urls || []) if (urls.has(url)) score += 3;
  return score;
}

let restoring = null;
// Attach stored identities to windows after Chrome restarts / new windows
// open. Unambiguous cases only: best fingerprint match, or a single stored
// identity with a single unbound window (the usual one-profile-one-window
// setup). Anything ambiguous is left for the popup's one-click restore, so
// two accounts can never be swapped by guessing.
function restoreIdentities() {
  restoring ||= (async () => {
    const identities = (await storedIdentities())
      .filter(identity => ![...bindings.values()].some(binding => binding.data.slot === identity.slot));
    if (!identities.length) return;
    const windows = (await chrome.windows.getAll({ populate: true }))
      .filter(win => win.type === 'normal' && !bindings.has(win.id));
    if (!windows.length) return;
    const pairs = [];
    for (const identity of identities) {
      for (const win of windows) pairs.push({ identity, win, score: identityScore(identity, win) });
    }
    pairs.sort((a, b) => b.score - a.score);
    const usedSlots = new Set(), usedWindows = new Set();
    const assign = (identity, win) => {
      usedSlots.add(identity.slot); usedWindows.add(win.id);
      const binding = runtime({
        windowId: win.id, slot: identity.slot, clientId: identity.clientId,
        deviceToken: identity.deviceToken, state: emptyState(), ack: null, task: null, view: null
      });
      bindings.set(win.id, binding);
      save(binding).catch(() => {});
    };
    for (const { identity, win, score } of pairs) {
      if (score < 6 || usedSlots.has(identity.slot) || usedWindows.has(win.id)) continue;
      assign(identity, win);
    }
    const leftIdentities = identities.filter(identity => !usedSlots.has(identity.slot));
    const leftWindows = windows.filter(win => !usedWindows.has(win.id));
    if (leftIdentities.length === 1 && leftWindows.length === 1) {
      assign(leftIdentities[0], leftWindows[0]);
    }
  })().catch(() => {}).finally(() => { restoring = null; });
  return restoring;
}

const initialized = (async () => {
  const all = await chrome.storage.session.get(null);
  for (const [key, data] of Object.entries(all)) {
    if (!key.startsWith(prefix)) continue;
    const win = await chrome.windows.get(data.windowId).catch(() => null);
    if (win) bindings.set(data.windowId, runtime(data));
    else await chrome.storage.session.remove(key);
  }
  await restoreIdentities();
})();

function onPostingNavigation(details, phase) {
  initialized.then(() => {
    const binding = Array.from(bindings.values()).find(entry => entry.data.post?.tabId === details.tabId);
    if (binding) return exclusive(binding, () => capturePostingNavigation(binding, details, phase, save));
  }).catch(() => {});
}

const facebookNavigation = { url: [{ schemes: ['https'], hostSuffix: 'facebook.com' }] };
chrome.webNavigation?.onBeforeNavigate.addListener(details => onPostingNavigation(details, 'before'), facebookNavigation);
chrome.webNavigation?.onCommitted.addListener(details => onPostingNavigation(details, 'committed'), facebookNavigation);

async function poll() {
  await initialized;
  for (const binding of bindings.values()) {
    if (binding.pending) continue;
    binding.pending = true;
    exclusive(binding, () => bindings.has(binding.data.windowId) && refresh(binding))
      .finally(() => { binding.pending = false; }).catch(() => {});
  }
}

async function bind(message) {
  const { windowId, slot, password } = message;
  if (bindings.has(windowId)) throw new Error('当前窗口已绑定。');
  if (!Number.isInteger(slot) || slot < 1 || slot > 12 || !password) throw new Error('请选择编号并填写配对码。');
  if ([...bindings.values()].some(binding => binding.data.slot === slot)) throw new Error('同一浏览器资料中的另一个窗口已使用此编号。');
  const win = await chrome.windows.get(windowId);
  if (win.type !== 'normal') throw new Error('请在普通浏览器窗口中绑定。');
  const key = clientKey(slot);
  const saved = await chrome.storage.local.get(key);
  if (bindings.has(windowId) || [...bindings.values()].some(binding => binding.data.slot === slot)) {
    throw new Error('此窗口或编号已绑定。');
  }
  const clientId = saved[key] || crypto.randomUUID();
  const binding = runtime({ windowId, slot, password, clientId, state: emptyState(), ack: null, task: null, view: null });
  // Reserve locally before awaiting the HTTP request, so two popup clicks cannot share a slot.
  bindings.set(windowId, binding);
  binding.pending = true;
  try {
    const reply = await api(binding, 'agent', { bind: true, state: binding.data.state });
    binding.data.ack = reply.command?.id || null;
    if (reply.deviceToken) {
      binding.data.deviceToken = reply.deviceToken;
      delete binding.data.password;
    }
    await chrome.storage.local.set({ [key]: clientId });
    await saveIdentity(binding);
    await save(binding);
    binding.online = true;
  } catch (error) {
    bindings.delete(windowId);
    throw error;
  } finally {
    binding.pending = false;
  }
}

// One-click restore from the popup: stored token identity, or a legacy
// pre-1.6.18 clientId that the server still has registered (reclaim).
async function restoreBinding(windowId, slot) {
  if (bindings.has(windowId)) throw new Error('当前窗口已绑定。');
  if (!Number.isInteger(slot) || slot < 1 || slot > 12) throw new Error('请选择编号。');
  if ([...bindings.values()].some(binding => binding.data.slot === slot)) {
    throw new Error('同一浏览器资料中的另一个窗口已使用此编号。');
  }
  const win = await chrome.windows.get(windowId);
  if (win.type !== 'normal') throw new Error('请在普通浏览器窗口中绑定。');
  const stored = await chrome.storage.local.get([identityKey(slot), clientKey(slot)]);
  const identity = stored[identityKey(slot)];
  const clientId = identity?.clientId || stored[clientKey(slot)];
  if (!clientId) throw new Error('没有可恢复的绑定，请填写配对码绑定。');
  const binding = runtime({
    windowId, slot, clientId,
    ...(identity?.deviceToken ? { deviceToken: identity.deviceToken } : { reclaim: true }),
    state: emptyState(), ack: null, task: null, view: null
  });
  bindings.set(windowId, binding);
  binding.pending = true;
  try {
    const reply = await api(binding, 'agent', { state: binding.data.state });
    binding.data.ack = reply.command?.id || null;
    if (reply.deviceToken) {
      binding.data.deviceToken = reply.deviceToken;
      delete binding.data.reclaim;
    }
    await saveIdentity(binding);
    await save(binding);
    binding.online = true;
  } catch (error) {
    bindings.delete(windowId);
    if (['binding-invalid', 'occupied'].includes(error.code)) await clearIdentity(slot);
    throw error;
  } finally {
    binding.pending = false;
  }
}

async function unbind(binding) {
  const { windowId } = binding.data;
  binding.data.detached = true;
  await collapse(binding);
  await api(binding, 'unbind').catch(error => {
    if (error.httpStatus !== 409 && error.httpStatus !== 403) throw error;
  });
  bindings.delete(windowId);
  await chrome.storage.session.remove(prefix + windowId);
  await clearIdentity(binding.data.slot);
}

async function handleMessage(message, sender) {
  await initialized;
  if (['manualFriendSent', 'manualCooldownElapsed'].includes(message.type)) {
    const binding = bindings.get(sender.tab?.windowId);
    if (!binding || sender.frameId !== 0 || !facebookUrl(sender.url)) return { ok: false };
    return exclusive(binding, async () => {
      const { task, state } = binding.data;
      if (!task || sender.tab.id !== task.tabId || message.key !== task.reviewKey || !task.actualUrl ||
          profileKey(sender.url) !== profileKey(task.actualUrl)) return { ok: false };
      if (message.type === 'manualFriendSent') {
        if (task.phase === 'manualCooldown' && state.status === 'cooldown') return { ok: true, deadline: task.deadline };
        if (task.phase !== 'manualReview' || state.status !== 'review') return { ok: false };
        task.manualAddClicked = true;
        await added(binding);
        return { ok: true, deadline: task.deadline };
      }
      if (!['manualCooldown', 'cooldown'].includes(task.phase) || state.status !== 'cooldown' || now() < task.deadline) return { ok: false };
      await finishCooldown(binding);
      await returnToSearch(binding).catch(() => { task.phase = 'return'; });
      await save(binding);
      return { ok: true };
    });
  }
  if (message.type === 'quickReview') {
    const binding = bindings.get(sender.tab?.windowId);
    if (!binding || !binding.online || !['skip', 'add'].includes(message.action) ||
        sender.tab.id !== binding.data.task?.tabId || sender.frameId !== 0 ||
        !facebookUrl(sender.url) || !message.key) throw new Error('审核已失效，请在中控台操作。');
    await exclusive(binding, async () => {
      await decide(binding, message.action, null, message.key);
      await save(binding);
    });
    return { ok: true };
  }

  if (sender.url !== chrome.runtime.getURL('popup.html')) throw new Error('无效的扩展请求。');
  const binding = bindings.get(message.windowId);
  if (message.type === 'pairingSlots') {
    const keys = Array.from({ length: 12 }, (_, i) => clientKey(i + 1));
    const local = await chrome.storage.local.get(keys);
    const clients = Object.fromEntries(keys.map((key, i) => [i + 1, local[key]]));
    const response = await fetch(`${base}/api/pairing-slots`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clients }), signal: AbortSignal.timeout(3000)
    });
    if (!response.ok) throw new Error('暂时无法获取编号状态。');
    const data = await response.json();
    const activeSlots = new Set(Array.from(bindings.values(), entry => entry.data.slot));
    return { ok: true, slots: data.slots.map(entry => activeSlots.has(entry.slot)
      ? { ...entry, status: 'online' } : entry) };
  }
  if (message.type === 'bind') await bind(message);
  if (message.type === 'restore') await restoreBinding(message.windowId, message.slot);
  if (message.type === 'unbind' && binding) await exclusive(binding, () => unbind(binding));
  const current = bindings.get(message.windowId);
  const activeSlots = new Set(Array.from(bindings.values(), entry => entry.data.slot));
  const identities = await storedIdentities();
  const stored = identities.filter(identity => !activeSlots.has(identity.slot))
    .map(identity => identity.slot);
  const local = await chrome.storage.local.get(
    Array.from({ length: 12 }, (_, i) => clientKey(i + 1)));
  const legacy = Array.from({ length: 12 }, (_, i) => i + 1)
    .filter(slot => local[clientKey(slot)] && !activeSlots.has(slot) &&
      !identities.some(identity => identity.slot === slot));
  return {
    ok: true,
    binding: current && { slot: current.data.slot, online: current.online },
    stored, legacy
  };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type === 'avatarCheck' || message?.type === 'avatarWarmup') return undefined;
  handleMessage(message, sender).then(respond, error => respond({ ok: false, error: error.message }));
  return true;
});

chrome.windows.onRemoved.addListener(windowId => {
  initialized.then(() => {
    const binding = bindings.get(windowId);
    if (!binding) return;
    binding.data.detached = true;
    // Closing a window no longer unbinds: the stored identity reconnects
    // automatically when a window for this slot appears again. Only the
    // popup's 解除绑定 or a console-side unbind revokes the token.
    return exclusive(binding, async () => {
      await saveIdentity(binding).catch(() => {});
      bindings.delete(windowId);
      await chrome.storage.session.remove(prefix + windowId);
    });
  }).catch(() => {});
});

chrome.windows.onCreated.addListener(() => {
  initialized.then(() => setTimeout(() => restoreIdentities(), 1500)).catch(() => {});
});
chrome.windows.onFocusChanged.addListener(windowId => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) return;
  initialized.then(() => restoreIdentities()).catch(() => {});
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'fb-control-poll') poll().catch(() => {});
});
chrome.alarms.create('fb-control-poll', { periodInMinutes: .5 });
setInterval(() => poll().catch(() => {}), 1100);
poll().catch(() => {});





