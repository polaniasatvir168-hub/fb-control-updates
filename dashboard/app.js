'use strict';

const $ = selector => document.querySelector(selector);
const form = $('#config');
const dialog = $('#confirm-dialog');
const postDialog = $('#post-dialog');
const postForm = $('#post-form');
const historyPanel = $('#post-history');
const historyList = $('#post-history-list');
const historyMore = $('#post-history-more');
const historyMessage = $('#post-history-message');
const selected = new Set();
const submitting = new Set();
const slots = new Map();
const labels = {
  idle: '在线 · 未开始', running: '检查中', paused: '已暂停', hit: '已命中', review: '审核中',
  cooldown: '等待中', done: '已完成', error: '需处理', offline: '离线', unbound: '未绑定', unresolved: '需核查'
};
const actions = { retry:'继续原搜索',
  start: '开始', pause: '暂停', resume: '恢复', stop: '停止', view: '查看窗口',
  skip: '跳过', add: '添加好友', unbind: '解除绑定', tile: '排列窗口', 'cancel-tasks': '取消任务'
};
const settings = ['randomSearch', 'name', 'city', 'url', 'maxDays', 'maxCount', 'reviewSeconds', 'profileWait', 'modalWait', 'regionBlock', 'avatarBlock'];
const postLabels = {
  off: '已关闭', scheduled: '等待下次发帖', preparing: '正在准备', submitting: '正在确认发布',
  empty: '暂无可发图片', paused: '已暂停', uncertain: '需要核对'
};
const postClock = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
});
let filter = 'all';
let connected = false;
let pairingCode = '';
let uniqueChecked = 0;
let lastConfig = null;
let editingSlot = 1;
let saving = false;
let unbindingAll = false;
let cancellingTasks = false;
let dirty = false;
let polling = false;
let toastTimer;
let postSlot;
let postBusy = false;
let postDirty = false;
let lastPostConfig;
let historySession = 0;
let historyOffset = 0;
let historyCount;
let historyLoading = false;
let cityCatalog = [];
const citiesByText = new Map();
const citiesById = new Map();

function numberLabel(slot) {
  return String(slot).padStart(2, '0');
}

function count(value) {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

function toast(message, error = false) {
  const node = $('#toast');
  node.textContent = message;
  node.classList.toggle('error', error);
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, error ? 8500 : 3500);
}

async function api(path, payload, timeout = 4500) {
  const options = { cache: 'no-store', signal: AbortSignal.timeout(timeout) };
  if (payload !== undefined) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(payload);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('连接中控服务失败，请确认服务正在运行。');
  }
  const data = await response.json();
  if (!response.ok || data.ok === false || data.error) {
    if (response.status === 403 && data.error?.includes('在线授权失效')) location.replace('/license');
    throw new Error(data.error || `请求未完成（${response.status}）。`);
  }
  return data;
}

function setFormStatus(text) {
  $('#form-status').textContent = text;
}

async function loadCityCatalog() {
  const response = await fetch('/cities.json', { cache: 'no-store' });
  if (!response.ok) throw new Error('城市列表暂时无法加载。');
  cityCatalog = await response.json();
  const options = $('#city-options');
  const pinyinCounts = new Map();
  for (const city of cityCatalog) pinyinCounts.set(city.pinyin, (pinyinCounts.get(city.pinyin) || 0) + 1);
  for (const city of cityCatalog) {
    citiesByText.set(city.name.normalize('NFKC').toLowerCase(), city);
    citiesById.set(String(city.id), city);
    const option = document.createElement('option');
    option.value = city.name;
    option.label = `${city.display} · ${city.pinyin}`;
    options.append(option);
    if (pinyinCounts.get(city.pinyin) === 1) {
      citiesByText.set(city.pinyin.toLowerCase(), city);
      const pinyinOption = document.createElement('option');
      pinyinOption.value = city.pinyin;
      pinyinOption.label = `${city.name} · 拼音`;
      options.append(pinyinOption);
    }
  }
}

function formValues() {
  const values = Object.fromEntries(settings.map(key => {
    const field = form.elements.namedItem(key);
    if (field.type === 'checkbox') return [key, field.checked];
    const value = field.value.trim();
    return [key, ['name', 'city', 'url', 'blockedPlaces'].includes(key) ? value : Number(value)];
  }));
  const typedCity = values.city.normalize('NFKC').toLowerCase();
  const city = citiesByText.get(typedCity);
  values.city = city?.name || values.city;
  values.cityId = city?.id || '';
  return values;
}

function isPeopleSearch(value) {
  try {
    const { protocol, hostname, pathname, username, password, port } = new URL(value);
    return protocol === 'https:' && !username && !password && !port &&
      (hostname === 'facebook.com' || hostname.endsWith('.facebook.com')) &&
      /^\/search\/people\/?$/i.test(pathname);
  } catch {
    return false;
  }
}

function validateConfig(requireSearch) {
  const config = formValues();
  form.elements.name.setCustomValidity(requireSearch && !config.url && !config.name ? '请输入姓名或 Facebook 人员搜索链接。' : '');
  form.elements.city.setCustomValidity(config.city && !config.cityId ? '请从城市建议中选择已验证的城市。' : '');
  form.elements.url.setCustomValidity(config.url && !isPeopleSearch(config.url) ? '请使用 Facebook 人员搜索页的 HTTPS 链接。' : '');
  const details = form.querySelector('details');
  if (details.querySelector('input:invalid')) details.open = true;
  return form.reportValidity() ? config : null;
}

function setConfig(config) {
  if (!config) return;
  const signature = JSON.stringify(config);
  if (dirty || saving || signature === lastConfig) return;
  for (const key of settings) {
    const field = form.elements.namedItem(key);
    if (key === 'randomSearch') field.checked = config[key] === true;
    else if (key === 'regionBlock' || key === 'avatarBlock') field.checked = config[key] !== false;
    else if (key === 'reviewSeconds') field.value = Math.max(10, config[key] ?? 15);
    else if (key === 'city') field.value = config.city || citiesById.get(String(config.cityId || ''))?.name || '';
    else field.value = config[key] ?? '';
  }
  lastConfig = signature;
  setFormStatus('');
}

function needsReview(info) {
  return ['hit', 'review'].includes(info.state?.status) && Boolean(info.state.current);
}

const runModeNames={off:'关闭','browse-post':'浏览＋发帖','browse-news':'浏览＋转发','browse-only':'仅浏览','search-news':'搜索＋转发'};
function hasTasks(info) { if(info.timer||info.news?.enabled||(info.mode&&info.mode!=='off')) return true;
  const searchStatus = info.state?.status;
  const searchActive = Boolean(info.pending) || Boolean(searchStatus && !['idle', 'done'].includes(searchStatus));
  const posting = info.posting;
  const postActive = posting?.config?.enabled === true ||
    ['scheduled', 'empty', 'preparing', 'submitting', 'uncertain', 'paused'].includes(posting?.status);
  return searchActive || info.browseOnly === true || postActive;
}

function postTime(value) {
  return Number.isFinite(value) && value > 0 ? postClock.format(value) : '—';
}

function postCountdown(posting) {
  if (!posting?.retryAt || !posting.retryNumber || !posting.config?.enabled) return '';
  const seconds = Math.max(0, Math.ceil((posting.retryAt - Date.now()) / 1000));
  return seconds ? `第 ${posting.retryNumber} 次重试还有 ${seconds} 秒` : `正在核对是否可执行第 ${posting.retryNumber} 次重试`;
}

function postStatus(info) {
  const posting = info?.posting;
  if (posting?.status === 'scheduled' && posting.nextAt && posting.nextAt <= Date.now()) {
    if (!info.online) return '等待窗口上线';
    return '已到发帖时间，等待浏览器响应';
  }
  return postLabels[posting?.status] || '已关闭';
}

function postFeedback(message, error = false) {
  const output = $('#post-form-status');
  output.hidden = !message;
  output.textContent = message;
  output.classList.toggle('error', error);
}

function loadPostConfig(config) {
  const snapshot = {
    folder: config?.folder || '',
    openPosts: config?.openPosts === true,
    onlyPosting: config?.onlyPosting === true,
    minMinutes: config?.minMinutes ?? config?.minutes ?? 10,
    maxMinutes: config?.maxMinutes ?? config?.minMinutes ?? config?.minutes ?? 10
  };
  const signature = JSON.stringify(snapshot);
  if (postDirty || postBusy || signature === lastPostConfig) return;
  for (const [name, value] of Object.entries(snapshot)) {
    const input = postForm.elements.namedItem(name);
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
  lastPostConfig = signature;
}

async function loadPostHistory(firstPage) {
  if (historyLoading || !connected || !postDialog.open || !historyPanel.open) return;
  const slot = postSlot;
  const session = historySession;
  const offset = firstPage ? 0 : historyOffset;
  const postedCount = slots.get(slot)?.info.posting?.postedCount;
  historyLoading = true;
  historyMore.disabled = true;
  historyMessage.textContent = '载入中…';
  try {
    const { items, total } = await api('/api/post-history', { slot, offset });
    if (session !== historySession) return;
    if (firstPage) historyList.replaceChildren();
    for (const { fileName, publishedAt } of items) {
      const row = document.createElement('li');
      const imageName = document.createElement('span');
      const time = document.createElement('time');
      imageName.textContent = fileName;
      time.textContent = postTime(publishedAt);
      row.append(imageName, time);
      historyList.append(row);
    }
    historyOffset = offset + items.length;
    historyCount = postedCount;
    historyList.hidden = historyOffset === 0;
    historyMore.hidden = historyOffset >= total;
    historyMore.textContent = '加载更多';
    historyMessage.textContent = total ? '' : '这个窗口还没有已发布的图片。';
  } catch (error) {
    if (session !== historySession) return;
    historyCount = postedCount;
    historyMore.hidden = false;
    historyMore.textContent = '重试';
    historyMore.dataset.firstPage = String(firstPage);
    historyMessage.textContent = error.message;
  } finally {
    if (session === historySession) {
      historyLoading = false;
      historyMore.disabled = false;
    }
  }
}

function renderPostDialog() {
  if (!postDialog.open) return;
  const info = slots.get(postSlot)?.info;renderNews(info?.news);
  const posting = info?.posting;
  loadPostConfig(posting?.config);
  const unavailable = !connected || !posting;
  const runMode = info?.mode || 'off';
  for (const button of postDialog.querySelectorAll('[data-mode]')) {
    const active = button.dataset.mode === runMode;
    button.classList.toggle('primary', active);
    button.setAttribute('aria-pressed', String(active));
    button.disabled = unavailable || postBusy || active;
  }
  $('#mode-state').textContent = '当前模式：' + (runModeNames[runMode] || runMode);
  $('#post-status').textContent = posting ? [posting.singleRound && '单轮测试', postStatus(info), postCountdown(posting)].filter(Boolean).join(' · ') : '连接中控…';
  const account = posting?.pendingAccountKey || posting?.accountKey;
  $('#post-account').textContent = account
    ? `${posting.pendingAccountKey ? '待确认账号' : '发帖账号'} · ${account}`
    : '首次启动会识别账号，确认后才会发布。';
  const profile = $('#post-profile');
  const key = posting?.accountKey || '';
  const url = /^https:\/\/www\.facebook\.com\/(?:profile\.php\?id=\d+|[a-z0-9._-]+)$/i.test(key) ? key : '';
  profile.hidden = !url;
  if (url) profile.href = url;
  else profile.removeAttribute('href');
  const allowed = { start: ['off', 'empty', 'scheduled'], pause: ['scheduled', 'empty', 'preparing', 'submitting', 'paused', 'off'], resume: ['paused'], once: ['off', 'paused'] };
  for (const button of postDialog.querySelectorAll('[data-post-control]')) {
    const action = button.dataset.postControl;
    button.disabled = unavailable || postBusy || !allowed[action].includes(posting?.status) ||
      (action === 'pause' ? !posting?.config?.enabled
        : postDirty || !posting?.config?.folder || !info?.online ||
          (action === 'start' && posting?.config?.enabled));
  }
  $('#post-preview').disabled = unavailable || postBusy || postDirty || !posting?.config?.folder;
  $('#post-next').textContent = postTime(posting?.nextAt);
  $('#post-count').textContent = `${count(posting?.postedCount)} 张`;
  $('#post-last').textContent = postTime(posting?.lastPostedAt);
  const file = posting?.current?.fileName;
  $('#post-file').hidden = !file;
  $('#post-file').textContent = file ? `本次图片 · ${file}` : '';
  $('#post-message').hidden = !posting?.message;
  $('#post-message').textContent = posting?.message || '';
  const recoverable = ['preparing', 'submitting'].includes(posting?.status) && Boolean(posting?.current?.id);
  $('#post-recovery').hidden = !recoverable;
  $('#post-recover').disabled = unavailable || postBusy || !recoverable;
  $('#post-recover').textContent = posting?.status === 'submitting' ? '转为待核对' : '取消准备中的发帖';
  $('#post-resolve').hidden = posting?.status !== 'uncertain' || !posting?.current?.id;
  for (const button of postDialog.querySelectorAll('[data-post-outcome]')) {
    button.disabled = unavailable || postBusy;
  }
  postForm.querySelector('fieldset').disabled = unavailable || postBusy;
  $('#post-save').disabled = unavailable || postBusy;
  $('#post-close').disabled = postBusy;
  if (historyPanel.open && historyCount !== posting?.postedCount) void loadPostHistory(true);
}

function openPostDialog(slot) {
  postSlot = slot;loadNews(slots.get(slot).info.news);
  postDirty = false;
  lastPostConfig = undefined;
  historySession += 1;
  historyOffset = 0;
  historyCount = undefined;
  historyLoading = false;
  historyPanel.open = false;
  historyList.replaceChildren();
  historyList.hidden = true;
  historyMore.hidden = true;
  historyMessage.textContent = '';
  postFeedback('');
  postForm.elements.folder.setCustomValidity('');
  const folders = new Set(Array.from(slots.values(), item => item.info.posting?.config?.folder).filter(Boolean));
  $('#post-known-folders').replaceChildren(...Array.from(folders, folder => {
    const option = document.createElement('option');
    option.value = folder;
    return option;
  }));
  $('#post-title').textContent = `${numberLabel(slot)} 号窗口发帖计划`;
  postDialog.showModal();
  renderPostDialog();
}

function isRelevant(info, type) {
  if (info.posting?.config?.enabled && info.posting.config.onlyPosting && ['start', 'pause', 'resume', 'skip', 'add'].includes(type)) return false;
  if (type === 'cancel-tasks') return true;
  if (type === 'settings' || type === 'posting') return true;
  if (type === 'unbind') return Boolean(info.configured);
  if (!info.online) return false;
  const status = info.state?.status;
  switch (type) {
    case 'retry': return status==='error' && info.state.canRetry && !info.browseOnly && info.clientVersion==='1.6.17';
    case 'start': return ['idle', 'done', 'error'].includes(status);
    case 'pause': return ['running', 'cooldown'].includes(status);
    case 'resume': return status === 'paused';
    case 'stop': return Boolean(info.pending) || !['idle', 'done'].includes(status);
    case 'cancel-tasks': return hasTasks(info);
    case 'view': return true;
    case 'tile': return true;
    case 'skip': return needsReview(info);
    case 'add': return status === 'review' && !info.state.manualReview &&
      Boolean(info.state.current?.url) && Number.isFinite(info.state.current?.days);
    default: return false;
  }
}

function canAct(info, type) {
  if (unbindingAll) return false;
  if (type === 'cancel-tasks') return connected && !cancellingTasks && !postBusy &&
    !submitting.has(info.slot) && hasTasks(info);
  if (type === 'settings') return connected && !saving;
  if (type === 'posting') return connected && Boolean(info.posting) && !postBusy;
  if (!connected || submitting.has(info.slot) || !isRelevant(info, type)) return false;
  if (info.pending && (type !== 'stop' || info.pending === 'stop')) return false;
  return true;
}

function searchAction(info) {
  const status = info.state?.status;
  if (status === 'paused') return 'resume';
  if (['running', 'cooldown', 'hit', 'review'].includes(status)) return 'pause';
  return 'start';
}

function postAction(info) {
  const posting = info.posting;
  if (posting?.status === 'uncertain') return 'resolve';
  if (posting?.status === 'submitting' && !posting.config.enabled) return 'settling';
  if (posting?.status === 'paused') return 'resume';
  return posting?.config?.enabled ? 'pause' : 'start';
}

const searchControlLabels = { start: '启动搜索', pause: '暂停搜索', resume: '继续搜索' };
const postControlLabels = { once: '只测一轮', start: '启动发帖', pause: '暂停发帖', resume: '继续发帖',
  resolve: '核对发帖', settling: '发帖暂停中' };

function taskActivity(info) {
  if (!info.online) return ['inactive'];
  const posting = info.posting;
  const search = posting?.config?.enabled && posting.config.onlyPosting ? null : info.state?.status;
  if (needsReview(info) || ['hit', 'review', 'error'].includes(search)) return ['attention'];
  if (['preparing', 'submitting'].includes(posting?.status)) return ['active', '正在发帖'];
  if (search === 'running'||info.news?.job||info.browseOnly) return ['active'];
  if (posting?.status === 'uncertain') return ['attention', '发帖待核对'];
  if (posting?.status === 'paused') return ['attention', '发帖已暂停'];
  if (search === 'cooldown') return ['waiting'];
  if (['scheduled', 'empty'].includes(posting?.status)) return ['waiting', postStatus(info)];
  return ['inactive', posting?.config?.onlyPosting ? '在线 · 发帖未运行' : null];
}

function hasAttention(info) {
  return needsReview(info) || ['uncertain', 'paused'].includes(info.posting?.status);
}

let lastAttention = 0;
$('#next-attention').addEventListener('click', () => {
  const items = [...slots.values()].filter(item => hasAttention(item.info));
  const next = items.find(item => item.info.slot > lastAttention) || items[0];
  if (!next) return;
  lastAttention = next.info.slot;
  if (next.nodes.element.hidden) {
    document.querySelector('[data-filter="hits"]').click();
  }
  next.nodes.element.scrollIntoView({ block: 'center', behavior: 'smooth' });
  next.nodes.element.querySelector(needsReview(next.info) ? '[data-action="view"]' : '[data-action="posting"]').focus();
});

$('#copy-post-intervals').addEventListener('click', async () => {
  const source = postSlot;
  const targets = [...selected].filter(slot => slot !== source);
  if (postBusy || postDirty || !targets.length) {
    postFeedback('请先保存发帖设置，并在窗口列表勾选其他窗口。', true);
    return;
  }
  const fields = postForm.elements;
  postBusy = true;
  render();
  try {
    const accepted = await askConfirmation('复制发帖间隔',
      `${targets.map(slot => {
        const config = slots.get(slot).info.posting?.config;
        return numberLabel(slot) + '号 ' + (config?.minMinutes ?? config?.minutes ?? 10) + '–' +
          (config?.maxMinutes ?? config?.minutes ?? 10) + ' → ' + fields.minMinutes.value + '–' + fields.maxMinutes.value + ' 分钟';
      }).join('\n')}\n下一轮排期使用新间隔。`, '确认复制');
    if (!accepted) return;
    await api('/api/post-copy-intervals', { slot: source, targets });
    postFeedback('已复制发帖间隔。');
  } catch (error) {
    postFeedback(error.message, true);
  } finally {
    postBusy = false;
    render();
    void poll();
  }
});

function updateCard({ info, nodes }, [activity, activityLabel]) {
  const { slot, online, state, configured, pending } = info;
  const onlyPosting = info.posting?.config?.enabled === true && info.posting.config.onlyPosting === true;
  const review = !onlyPosting && needsReview(info);
  const hit = review && Number.isFinite(state.current.days);
  const taskStatus = review && !hit ? 'unresolved' : (state?.status || 'idle');
  const status = online ? taskStatus : configured ? 'offline' : 'unbound';
  const visible = filter === 'all' || (filter === 'online' && online) || (filter === 'hits' && hasAttention(info));
  nodes.element.hidden = !visible;
  nodes.element.dataset.online = String(online);
  nodes.element.dataset.status = status;
  nodes.element.dataset.activity = activity;
  nodes.element.classList.toggle('hit', hit);
  nodes.chip.textContent = activityLabel || labels[status] || status;
  const noteNode = nodes.element.querySelector('.window-note');
  if (noteNode && !nodes.element.classList.contains('note-editing')) {
    noteNode.textContent = info.note || '';
    noteNode.hidden = !info.note;
    noteNode.title = info.note ? '备注名：' + info.note + '（点铅笔改名）' : '';
    const noteInput = nodes.element.querySelector('.window-note-input');
    if (noteInput && document.activeElement !== noteInput) noteInput.value = info.note || '';
  }
  nodes.checked.textContent = count(state?.checked);
  nodes.hits.textContent = count(state?.hits);
  nodes.selection.checked = selected.has(slot);
  nodes.selection.disabled = !online || !connected;

  const current = state?.current;
  nodes.candidate.hidden = !current;
  if (current) {
    nodes.name.textContent = current.name || '当前用户';
    nodes.name.title = current.url || '';
    const updated = current.updated || '';
    const showAge = Number.isFinite(current.days) && (!updated || /\d{4}/.test(updated));
    const age = showAge ? (current.days < 1 ? '不到 1 天前' : `约 ${Math.round(current.days)} 天前`) : '';
    nodes.time.textContent = updated || age ? `主页更新 · ${[updated, age].filter(Boolean).join(' · ')}` : '';
  }

  const queue = pending ? `正在发送「${actions[pending] || pending}」…` : '';
  let message;
  if (online) {
    message = queue || state?.message || '';
  } else {
    message = configured ? '等待对应浏览器重新连接。' : '可在目标窗口绑定此编号。';
  }
  const scanStats = online && state && state.status !== 'idle'
    ? `地区排除 ${count(state.regionSkipped)} · 头像屏蔽 ${count(state.avatarSkipped)}${state.avatarDiag ? ' · ' + state.avatarDiag : ''}${state.updateDiag ? ' · ' + state.updateDiag : ''} · 历史重复 ${count(state.duplicates)} · 无更新时间 ${count(state.missingUpdate)} · 日期读取失败 ${count(state.readFailed)}` : '';
  const reviewAge = review && state.attentionAt
    ? '待审核 ' + Math.max(0, Math.floor((Date.now() - state.attentionAt) / 60000)) + ' 分钟' : '';
  const version = online ? (info.clientVersion ? '扩展 ' + info.clientVersion + (info.clientVersion==='1.6.17'?'':' · ⚠️ 扩展需重载/更新：请先在中控检查更新，再到 chrome://extensions 点重载（目标 1.6.17）') : '⚠️ 扩展版本未知，请到 chrome://extensions 重新加载连接器') : '';
  nodes.message.textContent = [info.news?.enabled&&newsText(info.news),version, info.browseOnly && online && !info.capabilities?.includes('browseOnly') ? '当前扩展未支持仅浏览，请更新并重新加载' : message, scanStats, reviewAge].filter(Boolean).join(' · ');
  const log = nodes.element.querySelector('.region-log');
  const entries = state?.regionLog || [];
  log.hidden = !entries.length;
  const signature = JSON.stringify(entries);
  if (log.dataset.signature !== signature) {
    const rows = entries.map(entry => {
      const row = document.createElement('li');
      row.textContent = [entry.name, entry.source, entry.raw, entry.result].filter(Boolean).join(' · ');
      return row;
    });
    log.querySelector('ul').replaceChildren(...rows);
    log.dataset.signature = signature;
  }
  const posting = info.posting;
  const postingAttention = ['uncertain', 'paused'].includes(posting?.status);
  nodes.posting.hidden = !posting?.config?.onlyPosting && !posting?.config?.enabled && !postingAttention && !posting?.postedCount;
  nodes.posting.dataset.attention = String(postingAttention);
  nodes.posting.textContent = [
    `${info.mode==='browse-post' ? '浏览＋发帖' : posting?.config?.onlyPosting ? '仅发帖' : '发帖'} · ${postStatus(info)}`,
    posting?.nextAt && posting.config.enabled && ('距发帖 ' + Math.ceil(Math.max(0, posting.nextAt - Date.now()) / 1000) + ' 秒'),
    posting?.singleRound && '单轮测试',
    postCountdown(posting),
    posting?.nextAt && `下次 ${postTime(posting.nextAt)}`,
    posting?.postedCount && `已发 ${posting.postedCount} 张`,
    postingAttention && posting?.attentionAt && `等待 ${Math.max(0, Math.floor((Date.now() - posting.attentionAt) / 60000))} 分钟`,

    posting?.status==='uncertain' && posting?.message
  ].filter(Boolean).join(' · ');
  const extra=nodes.element.querySelector('.post-extra');
  const detail=[posting?.pendingAccountKey||posting?.accountKey,posting?.message].filter(Boolean).join(' · ');
  extra.hidden=!detail || nodes.element.querySelector('.card-posting').hidden;
  extra.querySelector('div').textContent=detail;
  for (const button of nodes.buttons) {
    const type = button.dataset.action;
    button.hidden = !isRelevant(info, type);
    button.disabled = !canAct(info, type);
  }
  const search = searchAction(info);
  nodes.searchToggle.textContent = searchControlLabels[search];
  nodes.searchToggle.disabled = !canAct(info, search);
  nodes.searchToggle.title = !info.online ? '请先连接此窗口'
    : ['hit', 'review'].includes(state?.status) ? '当前搜索正在等待审核' : '';

  const browseButton = nodes.element.querySelector('[data-browse-toggle]');
  browseButton.textContent = info.mode === 'browse-only' ? '暂停仅浏览' : '开始仅浏览';
  browseButton.disabled = !connected || (!info.online && info.mode !== 'browse-only');
  if (info.mode && info.mode !== 'off' && online) nodes.chip.textContent = runModeNames[info.mode];
  const post = postAction(info);
  nodes.postToggle.textContent = postControlLabels[post];
  nodes.postToggle.disabled = !canAct(info, 'posting') || post === 'settling' ||
    (['start', 'resume'].includes(post) && !info.online);
  nodes.postToggle.title = !info.online && ['start', 'resume'].includes(post) ? '请先连接此窗口' : '';
  const plan=info.timer, note=nodes.element.querySelector('.plan-note');
  note.hidden=!plan;
  if(plan) note.textContent='每日 '+modeNames[plan.mode]+' '+plan.start+'–'+plan.end+' · '+plan.result;
  const left=status==='paused'?state.cooldownLeft:state.cooldownUntil-Date.now();
  const ticking=online && !onlyPosting && ['paused','cooldown'].includes(status) && left>0;
  const chip=nodes.element.querySelector('.status-chip');
  chip.classList.toggle('ticking',ticking);
  if(ticking){
    const duration=Math.max(Number(chip.dataset.duration)||0,left,Number(info.config?.addDelaySeconds||0)*1000);
    chip.dataset.duration=duration;
    chip.style.setProperty('--progress',(100*left/duration)+'%');
  }else delete chip.dataset.duration;
  if(ticking) nodes.chip.textContent=(status==='paused'?'暂停 ':'添加等待 ')+Math.ceil(left/1000)+'秒';
  else if(online && (!info.mode || info.mode==='off') && (info.browseOnly || status==='running') && /加载|缓冲|正在打开/.test(state.message)) nodes.chip.textContent=Date.now()-info.changedAt>90000?'疑似停滞':'加载中';
  return visible;
}

function batchSlots(type) {
  return Array.from(slots.values(), ({ info }) => info)
    .filter(info => (selected.size === 0 || selected.has(info.slot)) && canAct(info, type))
    .map(info => info.slot);
}

function render() {
  const connection = $('#connection');
  const info = Array.from(slots.values(), item => item.info);
  const onlineCount = info.reduce((total, window) => total + Number(window.online), 0);
  const hits = info.reduce((total, window) => total + count(window.state?.hits), 0);
  const reviews = info.filter(needsReview).length;
  $('#next-attention').disabled = !info.some(hasAttention);
  connection.classList.toggle('online', connected);
  connection.classList.toggle('error', !connected);
  const connectionMessage = connected ? '中控服务在线' : '中控服务离线，正在重连…';
  if (connection.lastChild.nodeValue !== connectionMessage) connection.lastChild.nodeValue = connectionMessage;
  $('#pairing-code').textContent = pairingCode || '—';
  $('#copy-code').disabled = !connected || !pairingCode;
  $('#reload-dashboard').disabled = saving || postBusy || unbindingAll || submitting.size > 0;
  $('#unbind-all').disabled = !connected || unbindingAll || postBusy || submitting.size > 0 ||
    !info.some(slot => slot.configured || slot.online);
  $('#save-config').disabled = !connected || saving;
  $('#online-count').textContent = onlineCount;
  $('#total-hits').textContent = hits;
  $('#review-count').textContent = reviews;
  $('#unique-count').textContent = uniqueChecked;

  let hasCards = false;
  const totals = { active: 0, waiting: 0, attention: 0, inactive: 0 };
  for (const item of slots.values()) {
    const activity = taskActivity(item.info);
    totals[activity[0]]++;
    if (updateCard(item, activity)) hasCards = true;
  }
  for (const [activity, total] of Object.entries(totals)) $('#task-' + activity).textContent = total;
  const empty = $('#empty');
  empty.hidden = hasCards;
  empty.textContent = filter === 'hits' ? '当前没有待处理的窗口。' : '当前没有在线窗口。';
  $('#batch-label').textContent = selected.size ? `已选 ${selected.size} 窗` : '全部在线';
  $('#clear-selection').hidden = !selected.size;
  for (const button of document.querySelectorAll('[data-batch]')) {
    button.disabled = !batchSlots(button.dataset.batch).length;
  }
  $('#cancel-all-tasks').disabled = !connected || cancellingTasks || postBusy || submitting.size > 0 || !info.some(hasTasks);
  $('#tile-windows').disabled = !info.some(slot => canAct(slot, 'tile'));
  renderPostDialog();
}

let graceMode=false,expiry=0,clockOffset=0;
function showLicense(){
 if(!expiry)return;
 const node=$('#license-clock'),left=Math.max(0,Math.ceil((expiry-Date.now()-clockOffset)/1000));
 const fmt=n=>String(Math.floor(n)%60).padStart(2,'0');
 const time=[fmt(left%86400/3600),fmt(left/60),fmt(left)].join(':');
 const label=left?(graceMode?'离线剩余 ':'授权剩余 ')+Math.floor(left/86400)+'天 '+time:'授权到期 · 点击续期';
 if(node.textContent!==label)node.textContent=label;
 node.classList.toggle('urgent',left<=86400);
 node.title='到期时间 '+new Date(expiry).toLocaleString('zh-CN')+' · 点击续期';
}
setInterval(showLicense,500);

// World clocks (v1.6.13, unchanged in v1.6.24): Beijing / Germany / UK / Australia (Sydney) / US (New York).
// Uses the same serverTime-derived clockOffset as the license countdown.
const worldClocks=[...document.querySelectorAll('#world-clocks .world-clock')].map(node=>({
  time:node.querySelector('time'),date:node.querySelector('small'),
  timeFmt:new Intl.DateTimeFormat('zh-CN',{timeZone:node.querySelector('time').dataset.tz,hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'}),
  dateFmt:new Intl.DateTimeFormat('zh-CN',{timeZone:node.querySelector('time').dataset.tz,month:'numeric',day:'numeric',weekday:'short'})
}));
function showWorldClocks(){
 const now=new Date(Date.now()+clockOffset);
 for(const c of worldClocks){
  const t=c.timeFmt.format(now);if(c.time.textContent!==t)c.time.textContent=t;
  const d=c.dateFmt.format(now);if(c.date.textContent!==d)c.date.textContent=d;
 }
}
showWorldClocks();setInterval(showWorldClocks,1000);
// Weather (v1.6.15, unchanged in v1.6.24): Munich beside the Germany clock plus an expandable
// Europe / China-provinces panel below the clock strip. Local /api/weather
// proxy, refreshed every 30 minutes; failures stay silent.
const wxPanel=document.querySelector('#wx-panel'),wxToggle=document.querySelector('#wx-toggle');
function setWxPanel(open){
 wxPanel.hidden=!open;
 wxToggle.setAttribute('aria-expanded',String(open));
 wxToggle.textContent=open?'🌍 欧洲 / 中国省份天气 ▴':'🌍 欧洲 / 中国省份天气 ▾';
 try{localStorage.setItem('fb-wx-panel',open?'1':'0')}catch{}
}
wxToggle.addEventListener('click',()=>setWxPanel(wxPanel.hidden));
try{if(localStorage.getItem('fb-wx-panel')==='1')setWxPanel(true)}catch{}
function wxItem(c){
 const span=document.createElement('span');span.className='wx-item';
 const b=document.createElement('b');b.textContent=c.name;
 span.append(b,document.createTextNode(` ${c.icon} ${c.temp}°C${c.label?' '+c.label:''}`));
 return span;
}
async function showWeather(){
 try{
  const data=await api('/api/weather',undefined,20000);
  if(data.munich){
   const m=document.querySelector('#wx-munich');
   m.textContent=`慕尼黑 ${data.munich.icon} ${data.munich.temp}°C${data.munich.label?' '+data.munich.label:''}`;
  }
  for(const [id,list] of [['#wx-europe',data.europe],['#wx-china',data.china]]){
   if(list&&list.length)document.querySelector(id).replaceChildren(...list.map(wxItem));
  }
 }catch{}
}
showWeather();setInterval(showWeather,30*60*1000);
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const data = await api('/api/status');
    for (const info of data.slots) {
      const item = slots.get(info.slot);
      if (item) item.info = info;
      if (!info.online) selected.delete(info.slot);
    }
    graceMode=data.licenseOffline;expiry=data.licenseExpires;clockOffset=data.serverTime-Date.now();showLicense();
    pairingCode = String(data.pairingCode ?? '');
    uniqueChecked = count(data.stats?.uniqueChecked);
    setConfig(slots.get(editingSlot).info.config);
    connected = true;
  } catch {
    connected = false;
  } finally {
    polling = false;
    render();
  }
}

async function runCommand(type, targets, expectedUrl) {
  for (const slot of targets) submitting.add(slot);
  render();
  try {
    const result = await api('/api/command', { slots: targets, type, expectedUrl, grid:type==='tile'?gridValue():undefined });
    const accepted = result.accepted || [];
    for (const slot of accepted) slots.get(slot).info.pending = type;
    const rejected = (result.rejected || []).map(entry => `${numberLabel(entry.slot)} 号窗 ${entry.reason}`);
    const sent = accepted.length ? `已发送「${actions[type]}」至 ${accepted.map(numberLabel).join('、')} 号窗。` : '';
    toast([sent, ...rejected].filter(Boolean).join(' ') || '没有窗口接收此命令。', rejected.length > 0);
  } catch (error) {
    toast(error.message, true);
  } finally {
    for (const slot of targets) submitting.delete(slot);
    render();
    void poll();
  }
}

function askConfirmation(title, description, action) {
  $('#confirm-title').textContent = title;
  $('#confirm-description').textContent = description;
  $('#confirm-button').textContent = action;
  dialog.returnValue = 'cancel';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true });
    dialog.showModal();
  });
}

async function cancelTaskSlots(targets) {
  const affected = targets.filter(slot => hasTasks(slots.get(slot)?.info || {}));
  if (!connected || cancellingTasks || !affected.length) return;
  const title = affected.length === 1 ? `取消 ${numberLabel(affected[0])} 号窗口任务` : '取消所有窗口任务';
  const action = affected.length === 1 ? '取消该窗口任务' : '取消所有任务';
  const confirmed = await askConfirmation(
    title,
    '会清除每日计划并停止搜索、仅浏览、新闻转发和后续发帖。窗口设置、账号绑定及历史记录保留。已提交到 Facebook 的当前帖子可能仍会完成，但不会安排下一轮。',
    action
  );
  if (!confirmed || !connected || cancellingTasks) return;
  cancellingTasks = true;
  for (const slot of affected) submitting.add(slot);
  render();
  try {
    const { cancelled = [] } = await api('/api/cancel-tasks', { slots: affected });
    for (const item of cancelled) {
      const slotInfo = slots.get(item.slot)?.info;
      if (!slotInfo) continue;
      slotInfo.pending = 'stop';
      if (item.posting) slotInfo.posting = item.posting;
      slotInfo.browseOnly = false;
      slotInfo.mode = 'off';
    }
    toast(`已取消 ${cancelled.length} 个窗口的任务；离线窗口会在重新连线后停止。`);
  } catch (error) {
    toast(error.message, true);
  } finally {
    cancellingTasks = false;
    for (const slot of affected) submitting.delete(slot);
    render();
    void poll();
  }
}

async function slotAction(slot, type) {
  const item = slots.get(slot);
  if (!canAct(item.info, type)) return;
  if (type === 'cancel-tasks') {
    await cancelTaskSlots([slot]);
    return;
  }
  if (type === 'posting') {
    openPostDialog(slot);
    return;
  }
  if (type === 'settings') {
    if (editingSlot !== slot) {
      if (dirty && !window.confirm('当前窗口有未保存的修改。放弃修改并切换窗口？')) return;
      editingSlot = slot;
      dirty = false;
      lastConfig = null;
      $('#config-title').textContent = `${numberLabel(slot)} 号窗口设置`;
      setConfig(item.info.config);
    }
    form.scrollIntoView({ block: 'nearest' });
    form.elements.name.focus({ preventScroll: true });
    return;
  }
  if (type === 'start' && editingSlot === slot && dirty) {
    toast('请先保存这个窗口的修改，再点开始。', true);
    return;
  }
  if (type === 'add') {
    const current = item.info.state.current;
    const person = current.name || current.url;
    const confirmed = await askConfirmation('发送好友请求', `使用 ${numberLabel(slot)} 号窗口当前登录的 Facebook 账号，向「${person}」发送好友请求。`, '确认添加');
    if (!confirmed) return;
    if (!canAct(item.info, type) || item.info.state.current.url !== current.url) {
      toast('窗口当前用户已改变，请重新查看再确认。', true);
      return;
    }
    await runCommand(type, [slot], current.url);
    return;
  }
  if (type === 'unbind') {
    const confirmed = await askConfirmation('解除窗口绑定', `解除 ${numberLabel(slot)} 号窗口的绑定并释放该编号。该窗口的运行模式、新闻转发、每日定时和浏览将停止，发帖计划将暂停；之后需重新配对才能再用。`, '解除绑定');
    if (!confirmed || !canAct(item.info, type)) return;
    submitting.add(slot);
    render();
    try {
      await api('/api/unbind', { slot });
      toast(`已解除 ${numberLabel(slot)} 号窗口的绑定。`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      submitting.delete(slot);
      await poll();
    }
    return;
  }
  await runCommand(type, [slot], type === 'skip' ? item.info.state.current?.url : undefined);
}

function createCards() {
  const template = $('#card-template');
  const list = $('#cards');
  for (let slot = 1; slot <= 12; slot += 1) {
    const element = template.content.firstElementChild.cloneNode(true);
    const selection = element.querySelector('.slot-select');
    const buttons = element.querySelectorAll('[data-action]');
    const title = `窗口 ${numberLabel(slot)}`;
    const heading = element.querySelector('h3');
    heading.id = `window-heading-${slot}`;
    heading.textContent = '窗口';
    element.querySelector('.window-number').textContent = numberLabel(slot);
    element.setAttribute('aria-label', title);
    element.dataset.slot = String(slot);
    selection.setAttribute('aria-label', `选择${title}`);
    selection.addEventListener('change', () => {
      if (selection.checked) selected.add(slot);
      else selected.delete(slot);
      render();
    });
    for (const button of buttons) {
      button.addEventListener('click', () => { void slotAction(slot, button.dataset.action); });
    }
    // Window note (v1.6.28: moved out of MY onto the card): pencil or the
    // note label opens an inline input; Enter/blur saves to the server
    // (empty clears back to default), Esc cancels.
    const noteLabel = element.querySelector('.window-note');
    const noteEdit = element.querySelector('.window-note-edit');
    const noteInput = element.querySelector('.window-note-input');
    const startNoteEdit = () => {
      noteInput.value = slots.get(slot).info.note || '';
      element.classList.add('note-editing');
      noteLabel.hidden = true;
      noteEdit.hidden = true;
      noteInput.hidden = false;
      noteInput.focus();
      noteInput.select();
    };
    const endNoteEdit = () => {
      element.classList.remove('note-editing');
      noteInput.hidden = true;
      noteEdit.hidden = false;
      const note = slots.get(slot).info.note || '';
      noteLabel.textContent = note;
      noteLabel.hidden = !note;
    };
    let noteSaving = false;
    const saveNote = async () => {
      if (noteSaving || noteInput.hidden) return;
      noteSaving = true;
      const note = noteInput.value.trim().slice(0, 30);
      try {
        const saved = await api('/api/window-note', { slot, note });
        slots.get(slot).info.note = saved.note;
        endNoteEdit();
        toast(note ? `${numberLabel(slot)} 号窗口备注名已保存：${note}` : `${numberLabel(slot)} 号窗口备注名已清空。`);
      } catch (error) {
        endNoteEdit();
        alert(error.message);
      } finally { noteSaving = false; void poll(); }
    };
    noteEdit.addEventListener('click', startNoteEdit);
    noteLabel.addEventListener('click', startNoteEdit);
    noteInput.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); void saveNote(); }
      else if (event.key === 'Escape') { event.preventDefault(); endNoteEdit(); }
    });
    noteInput.addEventListener('blur', () => { void saveNote(); });
    const searchToggle = element.querySelector('[data-search-toggle]');
    const postToggle = element.querySelector('[data-post-toggle]');
    searchToggle.addEventListener('click', () => { void slotAction(slot, searchAction(slots.get(slot).info)); });
    postToggle.addEventListener('click', () => {
      const info = slots.get(slot).info;
      const action = postAction(info);
      if (action === 'resolve' || (!info.posting?.config?.folder && action !== 'pause')) {
        openPostDialog(slot);
        if (action !== 'resolve') postFeedback('请先选择图片文件夹并保存计划。');
        return;
      }
      void runPostControl(slot, action);
    });
    const browseButton = document.createElement('button');
    browseButton.type = 'button';
    browseButton.className = 'button compact';
    browseButton.dataset.browseToggle = '';
    postToggle.parentElement.append(browseButton);
    browseButton.addEventListener('click', async () => {
      browseButton.disabled = true;
      try { await api('/api/browse-control', {slot, enabled: slots.get(slot).info.mode !== 'browse-only'}); }
      catch (error) { alert(error.message); }
      finally { void poll(); }
    });
    const nodes = {
      element, selection, buttons, searchToggle, postToggle, chip: element.querySelector('.status-chip span'),
      checked: element.querySelector('.checked'), hits: element.querySelector('.hits'),
      candidate: element.querySelector('.candidate'), name: element.querySelector('.candidate-name'),
      time: element.querySelector('.candidate-time'), message: element.querySelector('.card-message'),
      posting: element.querySelector('.card-posting')
    };
    slots.set(slot, { info: { slot, online: false, state: null, configured: false, pending: null }, nodes });
    list.append(element);
  }
}

async function runPostControl(slot, action) {
  if (postBusy || !connected) return;
  const info = slots.get(slot).info;
  const { accountKey, pendingAccountKey: account, config, folderConfirmationRequired } = info.posting;
  const feedback = (message, error = false) => {
    if (postDialog.open && postSlot === slot) postFeedback(message, error);
    else toast(`${numberLabel(slot)} 号窗口 · ${message}`, error);
  };
  postBusy = true;
  render();
  try {
    if (!action) {
      const { count: total, files, folder } = await api('/api/post-preview', { slot }, 30000);
      feedback(`公开动态 · ${folder} · 可用 ${total} 张${files.length ? ' · ' + files.join('、') : ''}`);
      return;
    }
    let confirmedFolder;
    if (action === 'start' || action === 'once' || (action === 'resume' && (account || folderConfirmationRequired))) {
      const preview = await api('/api/post-preview', { slot }, 30000);
      if (preview.folder !== config.folder) throw new Error('图片目录已变更，请重新核对后再继续。');
      const accepted = await askConfirmation(`${numberLabel(slot)} 号窗口 · ${postControlLabels[action]}`,
        `Facebook 账号 · ${account || accountKey || '启动后识别'}\n图片目录 · ${config.folder}\n可用图片 · ${preview.count} 张\n发布受众 · 公开`,
        action === 'resume' ? '确认并继续发帖' : action === 'once' ? '确认公开发帖测试一轮' : '确认启动（切换为浏览＋发帖）');
      if (!accepted) return;
      confirmedFolder = preview.folder;
    }
    const { posting } = await api('/api/post-control', { slot, action, confirmedAccountKey: account, confirmedFolder });
    slots.get(slot).info.posting = posting;
    feedback(posting.message);
  } catch (error) {
    feedback(error.message, true);
  } finally {
    postBusy = false;
    render();
    void poll();
  }
}

for (const button of postDialog.querySelectorAll('[data-post-control], #post-preview')) {
  button.addEventListener('click', () => { void runPostControl(postSlot, button.dataset.postControl); });
}

postForm.addEventListener('input', () => {
  postDirty = true;
  postForm.elements.folder.setCustomValidity('');
  postFeedback('有未保存修改');
  renderPostDialog();
});

postForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (postBusy || !connected) return;
  const fields = postForm.elements;
  const config = {
    folder: fields.folder.value.trim(),
    openPosts: fields.openPosts.checked,
    onlyPosting: fields.onlyPosting.checked,
    minMinutes: fields.minMinutes.valueAsNumber,
    maxMinutes: fields.maxMinutes.valueAsNumber
  };
  if (!postForm.reportValidity()) return;
  const slot = postSlot;
  postBusy = true;
  postFeedback('正在保存…');
  render();
  try {
    const { posting } = await api('/api/post-settings', { slot, config });
    slots.get(slot).info.posting = posting;
    postDirty = false;
    postFeedback(posting.folderConfirmationRequired ? '目录已保存，确认新目录后继续发帖。' : '计划已保存');
  } catch (error) {
    postFeedback(error.message, true);
  } finally {
    postBusy = false;
    render();
    void poll();
  }
});

async function choosePostFolder(desktop = false) {
  if (postBusy || !connected) return;
  postBusy = true;
  postFeedback(desktop ? '正在查找桌面「抽象图」…' : '请在 Windows 文件夹窗口中选择。');
  render();
  try {
    const { folder } = await api('/api/post-folder', desktop ? { desktop: true } : {}, desktop ? 12000 : 125000);
    if (desktop && !folder) throw new Error('桌面上没有找到「抽象图」。请选择其他文件夹或直接填写路径。');
    if (folder) {
      postForm.elements.folder.value = folder;
      postForm.elements.folder.setCustomValidity('');
      postDirty = true;
    }
    postFeedback(postDirty ? '有未保存修改' : '');
  } catch (error) {
    postFeedback(error.message, true);
  } finally {
    postBusy = false;
    render();
  }
}

$('#post-folder').addEventListener('click', () => { void choosePostFolder(); });
$('#post-desktop').addEventListener('click', () => { void choosePostFolder(true); });

function closePostDialog() {
  if (!postBusy && (!postDirty || window.confirm('放弃未保存的发帖计划修改？'))) postDialog.close();
}

$('#post-close').addEventListener('click', closePostDialog);
historyPanel.addEventListener('toggle', () => {
  if (historyPanel.open) void loadPostHistory(true);
});
historyMore.addEventListener('click', () => {
  const firstPage = historyMore.textContent === '重试' && historyMore.dataset.firstPage === 'true';
  void loadPostHistory(firstPage);
});
postDialog.addEventListener('cancel', event => {
  event.preventDefault();
  closePostDialog();
});

$('#post-recover').addEventListener('click', async () => {
  const slot = postSlot;
  const posting = slots.get(slot)?.info.posting;
  const jobId = posting?.current?.id;
  const status = posting?.status;
  if (!connected || postBusy || !jobId || !['preparing', 'submitting'].includes(status)) return;
  const submittingPost = status === 'submitting';
  const action = submittingPost ? '转为待核对' : '取消准备中的发帖';
  const description = submittingPost
    ? '这条帖子可能已发送。先暂停计划，再到 Facebook 个人主页核对是否发布。'
    : '停止当前准备中的发帖，释放图片和发帖任务，之后可以修改计划。';
  if (!await askConfirmation(action, description, action)) return;
  const current = slots.get(slot)?.info.posting;
  if (current?.status !== status || current.current?.id !== jobId) {
    postFeedback('发帖状态已变化，请查看当前状态后再操作。', true);
    return;
  }
  postBusy = true;
  render();
  try {
    const { posting: result } = await api('/api/post-recover', { slot, jobId });
    slots.get(slot).info.posting = result;
    postFeedback(result.status === 'uncertain'
      ? '已转为待核对。请在 Facebook 个人主页核对发布结果。'
      : '准备任务已取消，可以修改并保存计划。');
  } catch (error) {
    postFeedback(error.message, true);
  } finally {
    postBusy = false;
    render();
    void poll();
  }
});

for (const button of postDialog.querySelectorAll('[data-post-outcome]')) {
  button.addEventListener('click', async () => {
    const slot = postSlot;
    const posting = slots.get(slot)?.info.posting;
    if (postBusy || posting?.status !== 'uncertain' || !posting.current?.id) return;
    const jobId = posting.current.id;
    const outcome = button.dataset.postOutcome;
    const published = outcome === 'published';
    const action = published ? '确认已发布' : '确认未发布';
    const description = published
      ? '请先在 Facebook 个人主页确认这张图片已发布。确认后，该窗口会把图片记为已发。'
      : '请先在 Facebook 个人主页确认没有出现这条帖子。确认后，这张图片才会重新进入可选列表。';
    if (!await askConfirmation(action, description, action)) return;
    if (slots.get(slot)?.info.posting?.current?.id !== jobId) return;
    postBusy = true;
    render();
    try {
      const { posting: result } = await api('/api/post-resolve', { slot, jobId, outcome });
      slots.get(slot).info.posting = result;
      postDirty = false;
      postFeedback('结果已记录。需要继续时，可重新开启计划。');
    } catch (error) {
      postFeedback(error.message, true);
    } finally {
      postBusy = false;
      render();
      void poll();
    }
  });
}

$('#copy-search-config').addEventListener('click', async () => {
  const source = editingSlot;
  const targets = [...selected].filter(slot => slot !== source);
  if (!connected || saving || dirty || !targets.length) {
    toast('请先保存当前搜索设置，并勾选其他目标窗口。', true);
    return;
  }
  const fields = formValues();
  const summary = config => (config?.url || config?.name || '未指定') + ' / ' +
    (config?.maxDays ?? '—') + ' 天 / ' + (config?.maxCount ?? '—') + ' 人';
  const change = targets.map(slot => numberLabel(slot) + '号 ' +
    summary(slots.get(slot).info.config) + ' → ' + summary(fields)).join('\n');
  if (!await askConfirmation('复制搜索设置',
    `从 ${numberLabel(source)} 号窗口复制到 ${targets.map(numberLabel).join('、')} 号窗口。\n${change}\n目标窗口下次启动搜索时使用新设置。`, '确认复制')) return;
  try {
    await api('/api/config-copy', { slot: source, targets });
    toast('已复制搜索设置。');
    void poll();
  } catch (error) {
    toast(error.message, true);
  }
});

form.noValidate = true;
form.addEventListener('input', () => {
  dirty = true;
  form.elements.name.setCustomValidity('');
  form.elements.city.setCustomValidity('');
  form.elements.url.setCustomValidity('');
  setFormStatus('有未保存修改');
});
form.elements.city.addEventListener('change', () => {
  const typedCity = form.elements.city.value.trim().normalize('NFKC').toLowerCase();
  const city = citiesByText.get(typedCity);
  if (city) form.elements.city.value = city.name;
});
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (saving || !connected) return;
  const config = validateConfig(false);
  if (!config) return;
  const signature = JSON.stringify(config);
  saving = true;
  setFormStatus('正在保存…');
  render();
  try {
    await api('/api/config', { slot: editingSlot, config });
    slots.get(editingSlot).info.config = config;
    dirty = JSON.stringify(formValues()) !== signature;
    lastConfig = signature;
    setFormStatus(dirty ? '有未保存修改' : '已保存');
  } catch (error) {
    setFormStatus('保存失败');
    toast(error.message, true);
  } finally {
    saving = false;
    render();
  }
});

$('#copy-code').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(pairingCode);
    toast('已复制配对码。');
  } catch {
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents($('#pairing-code'));
    selection.removeAllRanges();
    selection.addRange(range);
    toast('已选中配对码，请按 Ctrl+C 复制。');
  }
});

$('#reload-dashboard').addEventListener('click', () => {
  if ((dirty || (postDialog.open && postDirty)) && !window.confirm('刷新会放弃未保存的修改。继续刷新中控页面？')) return;
  window.location.reload();
});

$('#unbind-all').addEventListener('click', async () => {
  if (!connected || unbindingAll) return;
  const confirmed = await askConfirmation(
    '解除所有绑定',
    '所有绑定窗口都会断开，搜索和发帖计划会暂停。之后需要逐个窗口重新配对。',
    '解除所有绑定'
  );
  if (!confirmed || !connected || unbindingAll) return;
  unbindingAll = true;
  render();
  try {
    const { unbound } = await api('/api/unbind-all', {});
    selected.clear();
    toast(`已解除 ${Array.isArray(unbound) ? unbound.length : 0} 个窗口的绑定。`);
  } catch (error) {
    toast(error.message, true);
  } finally {
    unbindingAll = false;
    render();
    void poll();
  }
});

$('#clear-selection').addEventListener('click', () => {
  selected.clear();
  render();
});

const filters = document.querySelectorAll('[data-filter]');
for (const button of filters) {
  button.addEventListener('click', () => {
    filter = button.dataset.filter;
    for (const item of filters) {
      const active = item === button;
      item.classList.toggle('active', active);
      item.setAttribute('aria-pressed', String(active));
    }
    render();
  });
}

for (const button of document.querySelectorAll('[data-batch]')) {
  button.addEventListener('click', () => {
    const type = button.dataset.batch;
    const targets = batchSlots(type);
    if (targets.length) void runCommand(type, targets);
  });
}

const modeNames={search:'搜索','browse-post':'浏览＋发帖','browse-news':'浏览＋转发','browse-only':'仅浏览','search-news':'搜索＋转发'};
for(let c=1;c<=4;c++)for(let h=1;h<=4;h++) $('#grid').add(new Option(c+'列 × '+h+'行',c+'x'+h));
$('#grid').value=localStorage.grid||'3x3';
$('#grid').onchange=()=>localStorage.grid=$('#grid').value;
function gridValue(){const [columns,rows]=$('#grid').value.split('x').map(Number);return {columns,rows}}
$('#health').onclick=async()=>{
 const body=$('#diagnosis tbody');body.replaceChildren();body.insertRow().insertCell().textContent='检查中…';$('#diagnosis').showModal();
 try{const {rows}=await api('/api/health',{},15000);body.replaceChildren();for(const row of rows){const tr=body.insertRow();for(const cell of row)tr.insertCell().textContent=cell}}
 catch(e){body.replaceChildren();body.insertRow().insertCell().textContent=e.message}
};
const target=$('#target');
target.onchange=()=>{
 const plan=slots.get(Number(target.value))?.info.timer;
 $('#mode').value=plan?.mode||'off';$('#from-time').value=plan?.start||'09:00';$('#to-time').value=plan?.end||'10:00';
 $('#plan-result').textContent=plan?.result||(target.value==='batch'?'将覆盖所选窗口的原计划':'尚未设置');
};
$('#plans').onclick=()=>{
 target.replaceChildren();
 if(selected.size)target.add(new Option('已勾选的 '+selected.size+' 个窗口','batch'));
 for(const [id,{info}] of slots)if(info.configured)target.add(new Option(numberLabel(id)+' 号窗口',id));
 target.onchange();if(!target.value)$('#plan-result').textContent='请先绑定窗口';$('#schedule').showModal();
};
$('#save-plan').onclick=async()=>{
 const targets=target.value==='batch'?[...selected]:[Number(target.value)],mode=$('#mode').value;
 if(!target.value || !confirm('确认给 '+targets.join('、')+' 号窗口设置'+(modeNames[mode]?'每日'+modeNames[mode]:'关闭计划')+'？'))return;
 try{await api('/api/timers',{targets,mode,start:$('#from-time').value,end:$('#to-time').value});await poll();$('#schedule').close()}catch(e){$('#plan-result').textContent=e.message}
};

// --- Auto update (v1.6.5; reminder v1.6.25) ---
let updateState=null;
let updateBannerDismissedFor=null;
function renderUpdate(view){
 updateState=view||updateState;
 if(!updateState)return;
 $('#update-current').textContent=updateState.currentVersion||'';
 if(document.activeElement!==$('#update-source'))$('#update-source').value=updateState.source||'';
 const status=$('#update-status');
 if(updateState.updateAvailable){
   status.textContent='发现新版本 '+updateState.version+'（'+updateState.fileCount+' 个文件）'+(updateState.notes?'：'+updateState.notes:'')+(updateState.extensionFileCount?' 本次含扩展文件，更新后请在每个窗口 chrome://extensions 点重载。':'');
   $('#update-apply').hidden=false;
 }else if(updateState.version){
   status.textContent='已是最新版本（最新 '+updateState.version+'）。';
   $('#update-apply').hidden=true;
 }else{
   status.textContent=updateState.configured?'点「检查更新」查看有没有新版。':'还没有设置更新源地址，请填入 manifest.json 的 raw 链接并保存。';
   $('#update-apply').hidden=true;
 }
 // Reminder: red badge on the button + banner under the header. Closing the
 // banner hides it for this version only; the badge stays until updated.
 const available=Boolean(updateState.updateAvailable);
 $('#update-badge').hidden=!available;
 const banner=$('#update-banner');
 if(available&&updateBannerDismissedFor!==updateState.version){
   $('#update-banner-text').textContent='有新版本 v'+updateState.version+(updateState.notes?'：'+updateState.notes:'');
   banner.hidden=false;
 }else banner.hidden=true;
}
async function updateAction(action,extra={}){
 const status=$('#update-status');
 try{
   status.textContent=action==='apply'?'正在下载并校验更新文件…':'正在处理…';
   const view=await api('/api/update',{action,...extra},120000);
   renderUpdate(view);
   if(action==='apply'&&view.updated){
     status.textContent=view.message+' 页面稍后自动刷新。';
     toast(view.message);
     setTimeout(()=>location.reload(),5000);
   }else if(action==='save-source'){status.textContent='更新源地址已保存。点「检查更新」查看有没有新版。';}
   return view;
 }catch(e){status.textContent=e.message;toast(e.message,true);}
}
async function openUpdateDialog(){
 $('#update-dialog').showModal();
 try{const data=await api('/api/status');renderUpdate(data.update);}catch(e){$('#update-status').textContent=e.message;}
 if(updateState?.configured)updateAction('check');
}
$('#check-update').onclick=openUpdateDialog;
$('#update-banner-open').onclick=openUpdateDialog;
$('#update-banner-close').onclick=()=>{
 updateBannerDismissedFor=updateState?.version||null;
 $('#update-banner').hidden=true;
};
// Auto-check on open + every 30 min so recipients see new versions without
// clicking. Check only - never installs. Failures are silent.
async function autoCheckUpdate(){
 try{renderUpdate(await api('/api/update',{action:'check'},30000));}catch(e){}
}
autoCheckUpdate();
setInterval(autoCheckUpdate,30*60*1000);
$('#update-save-source').onclick=()=>updateAction('save-source',{url:$('#update-source').value.trim()});
$('#update-check').onclick=()=>updateAction('check');
$('#update-apply').onclick=()=>{
 if(confirm('确认更新到 '+(updateState?.version||'新版本')+'？更新前会自动备份旧文件，完成后中控自动重启。'))updateAction('apply');
};

$('#tile-windows').addEventListener('click', () => {
  const targets=batchSlots('tile');
  if (targets.length) void runCommand('tile', targets);
});

$('#cancel-all-tasks').addEventListener('click', () => {
  const targets = Array.from(slots.values(), item => item.info).filter(hasTasks).map(info => info.slot);
  void cancelTaskSlots(targets);
});

let sharedRegionSignature = '';
async function updateSharedRegions(action, value) {
  try {
    await api('/api/shared-regions', {action, value});
    $('#shared-region-status').textContent = '已保存，12 个窗口将在下一次连线时同步。';
    if (action === 'add') $('#shared-region-input').value = '';
    void poll();
  } catch (error) { $('#shared-region-status').textContent = error.message; }
}
$('#shared-region-add').addEventListener('click', () => {
  if ($('#shared-region-input').value.trim()) void updateSharedRegions('add', $('#shared-region-input').value);
});
$('#shared-region-remove').addEventListener('click', () => {
  const values = [...$('#shared-region-list').selectedOptions].map(option => option.value);
  if (values.length) void updateSharedRegions('remove', values.join('\n'));
});
setInterval(async () => {
  try {
    const response = await fetch('/api/status');
    if (!response.ok) return;
    const data = await response.json();
    const places = data.sharedRegions?.places || [];
    const signature = JSON.stringify(places);
    if (signature === sharedRegionSignature) return;
    sharedRegionSignature = signature;
    $('#shared-region-list').replaceChildren(...places.map(place => new Option(place, place)));
  } catch {}
}, 2000);
createCards();
void loadCityCatalog().then(() => poll()).catch(error => {
  toast(error.message, true);
  void poll();
});
setInterval(() => { void poll(); }, 1000);


const sharedHistoryDialog = $('#shared-history');
const sharedHistoryForm = $('#shared-history-search');
const sharedHistoryItems = $('#shared-history-items');
const sharedHistoryMessage = $('#shared-history-message');
const sharedHistoryMore = $('#shared-history-more');
let sharedHistoryQuery = '';
let sharedHistoryRequest = 0;

async function loadSharedHistory(reset) {
  const request = ++sharedHistoryRequest;
  if (reset) {
    sharedHistoryQuery = sharedHistoryForm.elements.query.value.trim();
    sharedHistoryItems.replaceChildren();
  }
  sharedHistoryMore.disabled = true;
  sharedHistoryMessage.textContent = '正在读取…';
  try {
    const { items, total } = await api('/api/shared-history', {
      query: sharedHistoryQuery, offset: sharedHistoryItems.children.length
    });
    if (request !== sharedHistoryRequest) return;
    for (const item of items) {
      const row = document.createElement('li');
      const link = document.createElement('a');
      link.href = item.url;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = item.name || item.url;
      const outcome = { hit: '符合当时的标准', missingUpdate: '未显示更新时间' }[item.outcome] || '已检查';
      const meta = document.createElement('p');
      meta.textContent = [outcome, item.slot && (numberLabel(item.slot) + ' 号窗口'),
        item.searchName && ('搜索：' + item.searchName), item.updated && ('主页更新：' + item.updated),
        item.checkedAt && postTime(item.checkedAt)].filter(Boolean).join(' · ');
      row.append(link, meta);
      sharedHistoryItems.append(row);
    }
    sharedHistoryMessage.textContent = '共 ' + total + ' 位，已显示 ' + sharedHistoryItems.children.length + ' 位';
    sharedHistoryMore.disabled = sharedHistoryItems.children.length >= total;
  } catch (error) {
    if (request === sharedHistoryRequest) sharedHistoryMessage.textContent = error.message;
  }
}

$('#open-shared-history').addEventListener('click', () => {
  sharedHistoryDialog.showModal();
  void loadSharedHistory(true);
});
sharedHistoryForm.addEventListener('submit', event => {
  event.preventDefault();
  void loadSharedHistory(true);
});
sharedHistoryMore.addEventListener('click', () => { void loadSharedHistory(false); });

const paletteControl = $('#palette');
const paletteNames=['white','deepblue','ink','forest','sakura','cream','violet','tealgray','brick','slate'];
const legacyPalettes={iris:'violet',mint:'tealgray',rose:'brick',ocean:'deepblue',amber:'ink',forest:'forest',sakura:'sakura',slate:'slate'};
let savedPalette='white';
try{savedPalette=localStorage.getItem('dashboardPalette')||'white'}catch{}
if(!paletteNames.includes(savedPalette))savedPalette=legacyPalettes[savedPalette]||'white';
paletteControl.value=savedPalette;
paletteControl.onchange=()=>{
 document.documentElement.dataset.palette=paletteControl.value;
 try{localStorage.setItem('dashboardPalette',paletteControl.value)}catch{}
};
paletteControl.onchange();
// Brightness (v1.6.26): 40-100%, dim overlay (pointer-events:none) + dialog
// filter, persisted; double-click the percentage to restore 100%.
const brightnessControl = $('#brightness');
const brightnessValue = $('#brightness-value');
function clampBrightness(v){ v=parseInt(v,10); if(!Number.isFinite(v)) v=100; return Math.min(100,Math.max(40,v)); }
function applyBrightness(v, save=true){
  const b=clampBrightness(v);
  document.documentElement.style.setProperty('--dashboard-brightness',String(b/100));
  document.documentElement.style.setProperty('--dashboard-dim',String((100-b)/100));
  document.documentElement.dataset.brightness=String(b);
  brightnessControl.value=String(b);
  brightnessValue.textContent=b+'%';
  if(save){ try{localStorage.setItem('dashboardBrightness',String(b))}catch{} }
  return b;
}
let savedBrightness=100;
try{savedBrightness=clampBrightness(localStorage.getItem('dashboardBrightness'))}catch{}
applyBrightness(savedBrightness,false);
brightnessControl.addEventListener('input',()=>applyBrightness(brightnessControl.value));
brightnessValue.addEventListener('dblclick',()=>applyBrightness(100));
// Font size (v1.6.27 in MY; moved to the top bar in v1.6.28): 90-130%,
// whole-console zoom, persisted (same localStorage key as before);
// double-click the percentage to restore 100%.
const fontControl = $('#font-size');
const fontValue = $('#font-size-value');
function clampFont(v){ v=parseInt(v,10); if(!Number.isFinite(v)) v=100; return Math.min(130,Math.max(90,v)); }
function applyFont(v, save=true){
  const f=clampFont(v);
  document.documentElement.style.setProperty('--dashboard-font-scale',String(f/100));
  document.documentElement.dataset.fontScale=String(f);
  fontControl.value=String(f);
  fontValue.textContent=f+'%';
  if(save){ try{localStorage.setItem('dashboardFontScale',String(f))}catch{} }
  return f;
}
let savedFont=100;
try{savedFont=clampFont(localStorage.getItem('dashboardFontScale'))}catch{}
applyFont(savedFont,false);
fontControl.addEventListener('input',()=>applyFont(fontControl.value));
fontValue.addEventListener('dblclick',()=>applyFont(100));
function paintTime(){
 $('#local-time').textContent=new Date().toLocaleString('zh-CN',{month:'long',day:'numeric',weekday:'long',hour:'2-digit',minute:'2-digit',hour12:false});
}
paintTime();setInterval(paintTime,10000);
$('.workspace-heading').append($('#open-shared-history'));



function newsText(c){
 return '新闻 · '+(c.message||'未启动')+(c.enabled&&!c.job&&!c.deferred?' · 下次 '+new Date(c.nextAt).toLocaleString():'')
}
function newsMode(){
 const daily=$('#news-mode').value==='daily'
 $('#news-at').hidden=!daily
 $('#news-int').hidden=daily
}
function loadNews(c){
 if(!c)return
 $('#news-pages').value=c.pages.join('\n')
 $('#news-min').value=c.minutes
 $('#news-time').value=c.time||'09:00'
 $('#news-mode').value=c.time?'daily':'interval'
 $('#news-auto').checked=c.automatic
 $('#news-panel').open=c.enabled
 $('#news-error').textContent=''
 newsMode()
}
function renderNews(c){
 if(!c)return
 $('#news-state').textContent=newsText(c)
 for(const el of document.querySelectorAll('#news-panel input,#news-panel select,#news-panel textarea'))el.disabled=c.enabled
 for(const b of document.querySelectorAll('[data-news]'))b.disabled=b.dataset.news==='stop'?!c.enabled:c.enabled
}
for(const b of postDialog.querySelectorAll('[data-mode]'))b.onclick=async()=>{
 const mode=b.dataset.mode,slot=postSlot,info=slots.get(slot)?.info;
 $('#mode-error').textContent='';
 try{
  if(mode==='browse-post'&&!info?.posting?.config?.enabled){
   if(!info?.posting?.config?.folder){postFeedback('请先选择图片文件夹并保存计划，再切换到浏览＋发帖。',true);return}
   await runPostControl(slot, info.posting.status==='paused'?'resume':'start');
  }else{
   if((mode==='browse-news'||mode==='search-news')&&info?.news?.automatic&&
      !await askConfirmation(numberLabel(slot)+' 号窗口 · '+runModeNames[mode],
        '将切换为「'+runModeNames[mode]+'」，定时自动分享新闻到个人动态。','确认切换'))return;
   const r=await api('/api/mode',{slot,mode});
   if(r.searchError)toast(numberLabel(slot)+' 号窗口 · 搜索未能启动：'+r.searchError,true);
   if(info){info.mode=r.mode;info.news=r.news;info.posting=r.posting}
  }
 }catch(e){$('#mode-error').textContent='模式切换失败：'+e.message;toast(numberLabel(slot)+' 号窗口 · 模式切换失败：'+e.message,true)}
 void poll();
}
$('#news-mode').onchange=newsMode
for(const b of document.querySelectorAll('[data-news]'))b.onclick=async()=>{
 const action=b.dataset.news,slot=postSlot,automatic=$('#news-auto').checked
 const startMode=slots.get(slot)?.info?.mode==='search-news'?'搜索＋转发':'浏览＋转发';
 if(action==='start'&&!await askConfirmation(numberLabel(slot)+' 号窗口 · '+startMode,
   '将切换为「'+startMode+'」'+(automatic?'，定时自动分享新闻到个人动态，沿用 Facebook 默认受众':'，到点需手动确认分享')+'。','确认启动'))return
 $('#news-error').textContent=''
 b.disabled=true
 try{
 const c=await api('/api/news',{slot,action,automatic,pages:$('#news-pages').value.split(/\r?\n/).map(s=>s.trim()).filter(Boolean),minutes:Number($('#news-min').value)||($('#news-mode').value==='daily'?60:0),time:$('#news-mode').value==='daily'?$('#news-time').value:''})
 slots.get(slot).info.news=c
 if(postSlot===slot){renderNews(c);$('#news-pages').value=c.pages.join('\n')} void poll()
 }catch(e){$('#news-error').textContent='新闻操作失败：'+e.message;toast(numberLabel(slot)+' 号窗口 · 新闻操作失败：'+e.message,true);b.disabled=false}
}



