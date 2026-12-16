'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { createPosting } = require('./posting');
const { MODES, MODE_NAMES, isMode, inferMode, normalizeTimerMode, browsingFlag, newsMode } = require('./modes');
const { createUpdater } = require('./updater');
const DASHBOARD_VERSION = '1.6.34';
const weather = require('./weather').createWeather();
const tools = require('./tools').createTools();

const port = Number(process.env.FB_CONTROL_PORT || 8765);
const host = '127.0.0.1';
const origin = `http://${host}:${port}`;
const dataDir = process.env.FB_CONTROL_DATA_DIR || path.join(
  process.env.LOCALAPPDATA || os.homedir(), 'FB-Control'
);
const licenseGate = require('./license')(dataDir);
const dataFile = path.join(dataDir, 'state.json');
const defaults = {
  name: '', city: '', cityId: '', url: '', maxDays: 180, maxCount: 50,
  reviewSeconds: 15, profileWait: 4, modalWait: 6
};
const bounds = {
  maxDays: [0, 36500], maxCount: [1, 10000], reviewSeconds: [0, 3600],
  profileWait: [1, 120], modalWait: [1, 120]
};
const liveFor = 40000;
const commandFor = 45000;
const claimFor = 120000;
const statuses = new Set(['idle', 'running', 'paused', 'hit', 'review', 'cooldown', 'done', 'error']);
const commands = new Set(['retry','start', 'pause', 'resume', 'stop', 'view', 'skip', 'add', 'tile']);
const emptyState = {
  status: 'idle', message: '', checked: 0, hits: 0, current: null
};
const staticFiles = {
'/whale.png':['whale.png','image/png'],
'/earth.png':['earth.png','image/png'],
'/river.png':['river.png','image/png'],
'/effects.js':['effects.js','text/javascript'],
'/anchors.js':['anchors.js','text/javascript'],
'/studio.js':['studio.js','text/javascript'],
'/key1.png':['key1.png','image/png'],
'/key2.png':['key2.png','image/png'],
'/key3.png':['key3.png','image/png'],
'/key4.png':['key4.png','image/png'],
'/key5.png':['key5.png','image/png'],
'/key6.png':['key6.png','image/png'],
'/key7.png':['key7.png','image/png'],
'/key8.png':['key8.png','image/png'],
'/key9.png':['key9.png','image/png'],
'/key10.png':['key10.png','image/png'],
'/key11.png':['key11.png','image/png'],
'/key12.png':['key12.png','image/png'],
'/gallery.png':['gallery.png','image/png'],
'/skins.css':['skins.css','text/css'],'/skins.js':['skins.js','text/javascript'],'/tools.js':['tools.js','text/javascript; charset=utf-8'],













  '/': ['index.html', 'text/html; charset=utf-8'],
  '/index.html': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'application/javascript; charset=utf-8'],
  '/cities.json': ['cities.json', 'application/json; charset=utf-8'],
  '/cloudscape.png': ['cloudscape.png', 'image/png'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8']
};
const verifiedCities = new Map(JSON.parse(fs.readFileSync(path.join(__dirname, 'dashboard', 'cities.json'), 'utf8'))
  .map(city => [String(city.id), city]));
const randomPool = require('./random-search')(dataDir, [...verifiedCities.values()]);

class RequestError extends Error {
  constructor(message, status = 400, code = '') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function save(next) {
  const temp = dataFile + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(next) + '\n', { mode: 0o600 });
  fs.renameSync(temp, dataFile);
}

fs.mkdirSync(dataDir, { recursive: true });
const saved = fs.existsSync(dataFile) ? JSON.parse(fs.readFileSync(dataFile, 'utf8')) : {
  pairingCode: crypto.randomBytes(4).toString('hex').toUpperCase(),
  config: defaults, bindings: {}, checked: {}
};
save(saved);

function updateSaved(fields) {
  save({ ...saved, ...fields });
  Object.assign(saved, fields);
}

const sharedRegions = require('./shared-regions').createSharedRegions(saved, updateSaved);

const news=require('./news')(saved,updateSaved,RequestError)
const posting = createPosting({ saved, updateSaved, RequestError, profileKey });
const updater = createUpdater({
  appDir: __dirname, dataDir, currentVersion: DASHBOARD_VERSION,
  getSource: () => saved.updateSource || '',
  setSource: url => updateSaved({ updateSource: url }),
  restart: () => {
    const child = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
      cwd: __dirname, detached: true, stdio: 'ignore',
      env: { ...process.env, FB_CONTROL_RESTART: '1' }
    });
    child.unref();
    process.exit(0);
  }
});
posting.recoverAfterRestart();

// --- Run modes (v1.6.4): 浏览＋发帖 / 浏览＋转发 / 仅浏览 / 关闭, one per window.
function getMode(id) {
  return isMode(saved.modes?.[id]) ? saved.modes[id] : 'off';
}
function setModeRecord(id, mode) {
  updateSaved({
    modes: { ...saved.modes, [id]: mode },
    browsing: { ...saved.browsing, [id]: browsingFlag(mode) }
  });
}
// Migrate pre-v1.6.4 state: infer each window's mode from what was enabled,
// normalize the browsing flag, and rename legacy daily-timer modes.
{
  const modes = { ...saved.modes };
  const browsing = { ...saved.browsing };
  const timers = { ...saved.timers };
  let changed = false;
  for (let id = 1; id <= 12; id++) {
    if (!isMode(modes[id])) {
      const post = posting.view(id);
      modes[id] = inferMode({
        newsEnabled: news.view(id).enabled === true && !news.view(id).once,
        postingEnabled: post.config.enabled === true,
        onlyPosting: post.config.onlyPosting === true,
        browsing: browsing[id] === true
      });
      changed = true;
    }
    if (modes[id] === 'browse-post') posting.ensureBrowsePost(id);
    if (browsing[id] !== browsingFlag(modes[id])) { browsing[id] = browsingFlag(modes[id]); changed = true; }
    if (timers[id] && normalizeTimerMode(timers[id].mode) !== timers[id].mode) {
      timers[id] = { ...timers[id], mode: normalizeTimerMode(timers[id].mode) };
      changed = true;
    }
  }
  if (changed) updateSaved({ modes, browsing, timers });
}

const slots = Array.from({ length: 12 }, (_, i) => ({
  slot: i + 1, lastSeen: 0, state: { ...emptyState }, command: saved.cancelledTasks?.[i + 1]
    ? { id: saved.cancelledTasks[i + 1], type: 'stop', expires: Number.MAX_SAFE_INTEGER } : null
}));
const claims = new Map();

function getSlot(number) {
  if (!Number.isInteger(number) || number < 1 || number > slots.length) {
    throw new RequestError('窗口编号必须在 1–12 之间。');
  }
  return slots[number - 1];
}

function online(slot) {
  return Date.now() - slot.lastSeen < liveFor;
}

function trimText(value, size) {
  return typeof value === 'string' ? value.trim().slice(0, size) : '';
}

function count(value) {
  return Number.isSafeInteger(value) ? Math.max(0, value) : 0;
}

function facebookUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password &&
        (url.hostname === 'facebook.com' || url.hostname.endsWith('.facebook.com'))) {
      return url;
    }
  } catch {
    return null;
  }
  return null;
}

function profileKey(value) {
  const url = facebookUrl(value);
  if (!url) {
    throw new RequestError('无法识别 Facebook 个人主页网址。');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 1 && parts[0].toLowerCase() === 'profile.php') {
    const id = url.searchParams.get('id') || '';
    if (/^\d+$/.test(id)) return `id:${id}`;
  }
  if (parts.length === 3 && parts[0].toLowerCase() === 'people' && /^\d+$/.test(parts[2])) {
    return `id:${parts[2]}`;
  }
  if (parts.length === 1 && /^[a-z0-9._-]+$/i.test(parts[0]) && !/\.php$/i.test(parts[0])) {
    return `name:${parts[0].toLowerCase()}`;
  }
  throw new RequestError('无法识别 Facebook 个人主页标识。');
}

function configFrom(input, previous = defaults) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RequestError('任务参数格式错误。');
  }
  const config = {
    ...previous,
    name: trimText(input.name ?? previous.name, 150),
    randomSearch: (input.randomSearch ?? previous.randomSearch) === true,
    city: trimText(input.city ?? previous.city, 60),
    cityId: trimText(input.cityId ?? previous.cityId, 20),
    regionBlock: (input.regionBlock ?? previous.regionBlock) !== false,
    avatarBlock: (input.avatarBlock ?? previous.avatarBlock) !== false,
    blockedPlaces: trimText(input.blockedPlaces ?? previous.blockedPlaces, 3000),
    url: trimText(input.url ?? previous.url, 6000)
  };
  if (config.city || config.cityId) {
    const city = verifiedCities.get(config.cityId);
    if (!city || city.name !== config.city) throw new RequestError('请从城市建议中选择一个已验证城市。');
  }
  if (config.url) {
    const url = facebookUrl(config.url);
    if (!url || url.pathname.replace(/\/+$/, '') !== '/search/people') {
      throw new RequestError('请使用 Facebook「用户」搜索结果链接。');
    }
  }
  for (const [field, [min, max]] of Object.entries(bounds)) {
    const value = input[field] ?? previous[field];
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new RequestError(`参数 ${field} 必须是 ${min}–${max} 范围内的整数。`);
    }
    config[field] = value;
  }
  return config;
}

function cleanState(state) {
  if (!state || !statuses.has(state.status)) return null;
  const current = state.current;
  return {
    canRetry: state.canRetry === true, cooldownUntil: count(state.cooldownUntil), cooldownLeft: count(state.cooldownLeft),
    status: state.status, message: trimText(state.message, 1000),
    checked: count(state.checked), hits: count(state.hits),
    attentionAt: count(state.attentionAt), manualReview: state.manualReview === true,
    regionLog: Array.isArray(state.regionLog) ? state.regionLog.slice(0, 12).filter(item => item && typeof item === 'object')
      .map(item => ({ name: trimText(item.name, 100), source: trimText(item.source, 40),
        raw: trimText(item.raw, 300), result: trimText(item.result, 40), at: count(item.at) })) : [],
    regionSkipped: count(state.regionSkipped), avatarSkipped: count(state.avatarSkipped), avatarDiag: trimText(state.avatarDiag, 200), updateDiag: trimText(state.updateDiag, 200), duplicates: count(state.duplicates),
    readFailed: count(state.readFailed), missingUpdate: count(state.missingUpdate),
    current: current && typeof current === 'object' ? {
      name: trimText(current.name, 200),
      url: facebookUrl(current.url)?.href || '',
      updated: trimText(current.updated, 300),
      days: Number.isFinite(current.days) && current.days >= 0 ? current.days : null
    } : null
  };
}

// Binding persistence (v1.6.18): a slot is bound once with the pairing code,
// then the console issues a long-lived device token. The extension stores the
// token in chrome.storage.local and reconnects with it across console /
// Chrome / computer restarts and extension reloads. Only the token's SHA-256
// hash is kept in state.json; unbinding deletes the record and revokes it.
// Legacy records are plain clientId strings (pre-1.6.18): they migrate by
// being issued a token on the next authenticated connection, or via a
// one-time reclaim from the profile that still holds the legacy clientId.
function bindingRecord(slotNumber) {
  const raw = saved.bindings?.[slotNumber];
  if (!raw) return null;
  if (typeof raw === 'string') return { clientId: raw, tokenHash: '', boundAt: 0 };
  if (typeof raw === 'object' && typeof raw.clientId === 'string') {
    return { clientId: raw.clientId, tokenHash: String(raw.tokenHash || ''), boundAt: Number(raw.boundAt) || 0 };
  }
  return null;
}

function issueDeviceToken(body, slotNumber, client, previous) {
  const token = crypto.randomBytes(32).toString('base64url');
  const record = {
    clientId: client,
    tokenHash: crypto.createHash('sha256').update(token).digest('hex'),
    boundAt: previous?.boundAt || Date.now()
  };
  updateSaved({ bindings: { ...saved.bindings, [slotNumber]: record } });
  body._issuedToken = token;
  return record;
}

function authAgent(body, bind = false) {
  const slot = getSlot(body.slot);
  const client = body.clientId;
  if (typeof client !== 'string' || !/^[A-Za-z0-9_-]{12,128}$/.test(client)) {
    throw new RequestError('连接标识无效。');
  }
  const label = String(slot.slot).padStart(2, '0');
  const registered = bindingRecord(slot.slot);
  // Token reconnect: no pairing code needed.
  if (typeof body.deviceToken === 'string' && body.deviceToken) {
    const hash = crypto.createHash('sha256').update(body.deviceToken).digest();
    const expected = registered?.tokenHash ? Buffer.from(registered.tokenHash, 'hex') : null;
    if (registered && registered.clientId === client && expected?.length === hash.length &&
        crypto.timingSafeEqual(hash, expected)) {
      return slot;
    }
    throw new RequestError(`${label} 号绑定已失效，请重新配对。`, 409, 'binding-invalid');
  }
  // One-time legacy reclaim: the profile still holds the pre-1.6.18 clientId
  // and the slot has no token yet. Once a token exists this path is closed.
  if (body.reclaim === true && !body.password) {
    if (registered && registered.clientId === client && !registered.tokenHash) {
      issueDeviceToken(body, slot.slot, client, registered);
      return slot;
    }
    throw new RequestError(registered
      ? `${label} 号已被占用。请选择空闲编号；如果该编号是旧窗口且已离线，可先在中控解绑。`
      : `${label} 号已解绑，请重新配对。`, 409, registered ? 'occupied' : 'binding-invalid');
  }
  if (typeof body.password !== 'string' ||
      body.password.trim().toUpperCase() !== saved.pairingCode) {
    throw new RequestError('配对码不正确，请从中控台复制。', 403);
  }
  if (!registered) {
    if (!bind) {
      throw new RequestError(`${label} 号已解绑，请重新配对。`, 409, 'binding-invalid');
    }
    issueDeviceToken(body, slot.slot, client, null);
  } else if (registered.clientId !== client) {
    throw new RequestError(
      `${label} 号已被占用。请选择空闲编号；如果该编号是旧窗口且已离线，可先在中控解绑。`, 409, 'occupied');
  } else if (bind || !registered.tokenHash) {
    // Fresh bind (rotate) or legacy migration on an authenticated connection.
    issueDeviceToken(body, slot.slot, client, registered);
  }
  return slot;
}

function unbind(targets) {
  const numbers = new Set(targets.map(target => target.slot));
  const bindings = { ...saved.bindings };
  const cancelledTasks = { ...saved.cancelledTasks };
  for (const number of numbers) {news.stop(number);delete bindings[number]}
  for (const number of numbers) delete cancelledTasks[number];
  const timers={...saved.timers}, browsing={...saved.browsing}, modes={...saved.modes};
  for(const n of numbers){delete timers[n];delete browsing[n];delete modes[n]}
  if (numbers.size) updateSaved({ timers,browsing,modes,bindings, posting: posting.afterDisconnect(numbers), cancelledTasks });
  for (const slot of targets) {
    slot.lastSeen = 0;
    slot.state = { ...emptyState };
    slot.command = null;
  }
  for (const [key, claim] of claims) {
    if (numbers.has(claim.slot)) claims.delete(key);
  }
  return [...numbers];
}

function handleAgent(body) {
  const slot = authAgent(body, body.bind === true);
  const now = Date.now();
  if (typeof body.clientVersion === 'string') slot.clientVersion = body.clientVersion.slice(0,40);
  slot.capabilities = Array.isArray(body.capabilities) ? body.capabilities.filter(value => ['browseOnly','feedRecovery','sharedRegions','randomSearch','randomFilter','news'].includes(value)) : [];
  const state = cleanState(body.state);
  if (state && body.state.randomResult) randomPool.finish(slot.slot, body.state.randomResult);
  if (state) {
    if (!slot.changedAt || state.status !== slot.state.status || state.checked !== slot.state.checked || state.message !== slot.state.message) slot.changedAt = now;
    slot.state = state;
  }
  slot.lastSeen = now;
  for (const [key, claim] of claims) {
    if (claim.until <= now) {
      claims.delete(key);
    } else if (claim.slot === slot.slot) {
      claim.until = now + claimFor;
    }
  }
  const cancelToken = saved.cancelledTasks?.[slot.slot];
  if (cancelToken && body.ack === cancelToken) {
    const cancelledTasks = { ...saved.cancelledTasks };
    delete cancelledTasks[slot.slot];
    updateSaved({ cancelledTasks });
    if (slot.command?.id === cancelToken) slot.command = null;
  } else if (cancelToken) {
    slot.command = { id: cancelToken, type: 'stop', expires: Number.MAX_SAFE_INTEGER };
  }
  if (slot.command && (slot.command.id === body.ack || slot.command.expires <= now)) {
    slot.command = null;
  }
  if (state && !body.bind) runTimer(slot, new Date());
  const pending = slot.command;
  const command = pending ? {
    id: pending.id, type: pending.type, config: pending.config, expectedUrl: pending.expectedUrl
  } : null;
  // In 浏览＋转发 the news job interrupts browsing (the extension drives news
  // before browsing and resumes browsing once the job finishes). A manual
  // trial round may also interrupt browsing. Posting/search still block it.
  // In 搜索＋转发 the round interrupts search instead (the extension freezes
  // the search timers during the round and refocuses the search tab after),
  // except while a screened candidate is waiting on 添加/跳过 (hit/review
  // with a current user): then the round is deferred, never dropped, and
  // runs right after the candidate is handled.
  const mode = getMode(slot.slot);
  const reviewHold = ['hit', 'review'].includes(slot.state.status) && Boolean(slot.state.current);
  const newsReady = !command && !posting.mode(slot.slot).postingEnabled && (mode === 'search-news'
    ? !reviewHold
    : ['idle','done','error'].includes(slot.state.status) &&
      (mode === 'browse-news' || news.view(slot.slot).once === true || !saved.browsing?.[slot.slot]));
  const deferMessage = mode === 'search-news' && reviewHold
    ? '等待处理筛选结果，点添加或跳过后转发' : '';
  return { news:slot.capabilities.includes('news')?news.tick(slot.slot,newsReady,body.newsResult,deferMessage):null, command, ...posting.mode(slot.slot), browseOnly: saved.browsing?.[slot.slot] === true, regionConfig: { regionBlock: slotConfig(slot.slot).regionBlock !== false, blockedPlaces: sharedRegions.view().places.join('\n') }, regionRevision: sharedRegions.view().revision, ...(body._issuedToken ? { deviceToken: body._issuedToken } : {}) };
}

function handleHistory(action, body) {
  const slot = authAgent(body);
  const key = profileKey(body.url);
  const now = Date.now();
  let claim = claims.get(key);
  if (claim && claim.until <= now) {
    claims.delete(key);
    claim = undefined;
  }
  const checked = Object.hasOwn(saved.checked, key);
  if (action === 'claim') {
    if (checked) return { claimed: false, reason: 'checked' };
    if (claim && claim.slot !== slot.slot) return { claimed: false, reason: 'busy' };
    claims.set(key, { slot: slot.slot, until: now + claimFor });
    return { claimed: true };
  }
  if (action === 'release') {
    if (claim?.slot === slot.slot) claims.delete(key);
    return { ok: true };
  }
  const aliases = body.aliases ?? [];
  if (!Array.isArray(aliases) || aliases.length > 10) {
    throw new RequestError('主页地址别名格式错误。');
  }
  const keys = [...new Set([key, ...aliases.map(profileKey)])];
  const histories = new Set();
  for (const alias of keys) {
    const held = claims.get(alias);
    if (held && held.slot !== slot.slot && held.until > now) {
      throw new RequestError('其他窗口正在检查该主页。', 409);
    }
    if (Object.hasOwn(saved.checked, alias)) histories.add(checkedGroup(alias));
  }
  const group = histories.values().next().value || key;
  const updated = trimText(body.updated, 300);
  const profileUpdates = { ...saved.profileUpdates };
  const previousUpdate = profileUpdates[group] || [...histories].map(id => profileUpdates[id]).find(Boolean);
  const outcome = trimText(body.outcome, 40);
  const name = trimText(body.name, 200);
  if (!previousUpdate?.checkedAt && (name || outcome || !histories.size)) {
    profileUpdates[group] = {
      ...previousUpdate, updated: previousUpdate?.updated || updated,
      observedAt: previousUpdate?.observedAt || now, checkedAt: now,
      name, searchName: trimText(body.searchName, 200), slot: slot.slot, outcome
    };
  } else if (previousUpdate && !profileUpdates[group]) profileUpdates[group] = previousUpdate;
  else if (updated && !profileUpdates[group]) profileUpdates[group] = { updated, observedAt: now };
  for (const id of histories) if (id !== group) delete profileUpdates[id];
  if (!keys.every(alias => Object.hasOwn(saved.checked, alias)) || histories.size > 1 ||
      profileUpdates[group] !== saved.profileUpdates?.[group]) {
    const next = { ...saved.checked };
    if (histories.size > 1) {
      for (const alias of Object.keys(next)) {
        if (histories.has(checkedGroup(alias))) next[alias] = group;
      }
    }
    for (const alias of keys) next[alias] = group;
    updateSaved({ checked: next, profileUpdates });
  }
  for (const alias of keys) claims.delete(alias);
  return { ok: true };
}

function historyLabels(body) {
  authAgent(body);
  if (!Array.isArray(body.urls) || body.urls.length > 50) throw new RequestError('主页列表格式错误。');
  return { labels: body.urls.flatMap(url => {
    const key = profileKey(url);
    if (!Object.hasOwn(saved.checked, key)) return [];
    const record = saved.profileUpdates?.[checkedGroup(key)];
    return [{ url, updated: record?.updated || '', observedAt: record?.observedAt || null }];
  }) };
}

function sharedHistory(body) {
  const offset = body.offset ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) throw new RequestError('页码不正确。');
  const query = trimText(body.query, 300).normalize('NFKC').toLowerCase();
  const groups = new Map();
  for (const key of Object.keys(saved.checked)) {
    const group = checkedGroup(key);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(key);
  }
  const rows = [];
  for (const [key, aliases] of groups) {
    const entry = saved.profileUpdates?.[key] || {};
    const profile = aliases.find(alias => alias.startsWith('id:')) || key;
    const url = profile.startsWith('id:') ? 'https://www.facebook.com/profile.php?id=' + profile.slice(3)
      : 'https://www.facebook.com/' + encodeURIComponent(profile.slice(5));
    if (query && ![entry.name, entry.searchName, url, ...aliases].some(value =>
      String(value || '').normalize('NFKC').toLowerCase().includes(query))) continue;
    rows.push({ url, name: entry.name, searchName: entry.searchName, slot: entry.slot,
      outcome: entry.outcome, updated: entry.updated, checkedAt: entry.checkedAt || entry.observedAt || null });
  }
  rows.sort((a, b) => (b.checkedAt || 0) - (a.checkedAt || 0));
  return { total: rows.length, items: rows.slice(offset, offset + 30) };
}

function checkedGroup(key) {
  const entry = saved.checked[key];
  return typeof entry === 'string' ? entry : key;
}

function rejectCommand(slot, type) {
  if (!['off', 'search-news'].includes(getMode(slot.slot)) && ['start','retry'].includes(type)) {
    return `此窗口处于「${MODE_NAMES[getMode(slot.slot)]}」模式，请先关闭该模式再启动搜索。`;
  }
  if (saved.browsing?.[slot.slot] && ['start','resume','skip','add'].includes(type)) return '请先暂停仅浏览。';
  if (posting.onlyPosting(slot.slot) && ['start', 'pause', 'resume', 'skip', 'add'].includes(type)) {
    return '此窗口处于仅发帖模式。';
  }
  if (!online(slot)) return '窗口离线。';
  if (slot.command && slot.command.expires > Date.now() && type !== 'stop') {
    return '上一条命令尚未确认。';
  }
  const { status, current } = slot.state;
  if (['start','retry'].includes(type)&&news.view(slot.slot).enabled&&getMode(slot.slot)!=='search-news')return '请先停止新闻计划。';
  if (type === 'retry' && (status !== 'error' || !slot.state.canRetry || saved.browsing?.[slot.slot] || posting.onlyPosting(slot.slot))) return '没有可恢复的搜索。';
  if (type === 'start' && !['idle', 'done', 'error'].includes(status)) return '请先结束当前任务。';
  if (type === 'pause' && !['running', 'cooldown'].includes(status)) return '当前状态无法暂停。';
  if (type === 'resume' && status !== 'paused') return '窗口当前未暂停。';
  if (type === 'skip' && !['hit', 'review'].includes(status)) return '当前没有待审核用户。';
  if (type === 'add' && (status !== 'review' || !current?.url || !Number.isFinite(current.days))) {
    return '请先打开匹配的主页进行人工审核。';
  }
  return '';
}

function slotConfig(slot) {
  return saved.windowConfigs?.[slot] ?? (slot === 1 ? saved.config || defaults : defaults);
}

function handleCommand(body) {
  if (!commands.has(body.type) || !Array.isArray(body.slots) || !body.slots.length || body.slots.length > 12) {
    throw new RequestError('请选择窗口和有效操作。');
  }
  const targets = [...new Set(body.slots)].map(getSlot);
  if (body.type === 'add' && (targets.length !== 1 || !facebookUrl(body.expectedUrl))) {
    throw new RequestError('请确认当前待添加用户。');
  }
  const accepted = [];
  const rejected = [];
  const {columns = 3, rows = 3} = body.grid || {};
  if (body.type === 'tile' && ![columns,rows].every(n => Number.isInteger(n) && n>=1 && n<=4)) throw new RequestError('排列参数无效。');
  if (body.type === 'tile') targets.sort((a, b) => a.slot - b.slot);
  for (const slot of targets) {
    let config = body.type === 'start' ? slotConfig(slot.slot) :
      body.type === 'tile' ? { index: accepted.length, columns, rows } : undefined;
    const candidateAction = body.type === 'add' || body.type === 'skip';
    const expectedUrl = candidateAction ? slot.state.current?.url : undefined;
    const changed = candidateAction && body.expectedUrl && facebookUrl(body.expectedUrl)?.href !== expectedUrl;
    let reason = changed ? '待审核用户已变化，请重新查看。' : rejectCommand(slot, body.type);
    if (!reason && body.type === 'tile' && accepted.length >= columns * rows) {
      reason = '超出所选排列容量。';
    }
    if (['retry','tile'].includes(body.type) && slot.clientVersion !== '1.6.17' && (body.type === 'retry' || columns !== 3 || rows !== 3)) reason = '请先更新扩展到 1.6.17。';
    if (!reason && body.type === 'start' && config.randomSearch) {
      if (!slot.capabilities?.includes('randomFilter')) reason = '请重新加载新版连接器再启动随机搜索。';
      else {
        const choice = randomPool.reserve(slot.slot);
        if (choice) config = { ...config, ...choice, url: '' };
        else reason = '共享组合已全部使用。';
      }
    }
    if (!reason && body.type === 'start' && !config.name && !config.url) {
      reason = '请先保存此窗口的姓名或搜索链接。';
    }
    if (reason) {
      rejected.push({ slot: slot.slot, reason });
      continue;
    }
    slot.command = {
      id: crypto.randomUUID(), type: body.type, config, expectedUrl, expires: Date.now() + commandFor
    };
    if(['stop','start'].includes(body.type)&&getMode(slot.slot)!=='search-news') manualEnd(slot.slot,'search');
    accepted.push(slot.slot);
  }
  return { ok: true, accepted, rejected };
}

function cancelTasks(body) {
  if (!Array.isArray(body.slots) || !body.slots.length || body.slots.length > 12) {
    throw new RequestError('请选择要取消任务的窗口。');
  }
  const targets = [...new Set(body.slots)].map(getSlot);
  const browsing = { ...saved.browsing };
  const cancelTokens = { ...saved.cancelledTasks };
  const cancelled = [];
  for (const slot of targets) {
    // Keep the stop command queued until the bound connector acknowledges it,
    // including after a temporary disconnect.
    news.stop(slot.slot);const cancelToken = crypto.randomUUID();
    slot.command = { id: cancelToken, type: 'stop', expires: Number.MAX_SAFE_INTEGER };
    cancelTokens[slot.slot] = cancelToken;
    browsing[slot.slot] = false;
    for (const [key, claim] of claims) {
      if (claim.slot === slot.slot) claims.delete(key);
    }
    cancelled.push({ slot: slot.slot, online: online(slot), posting: posting.cancel(slot.slot) });
  }
  const timers={...saved.timers}, modes={...saved.modes};
  for(const item of cancelled) { delete timers[item.slot]; modes[item.slot]='off'; }
  updateSaved({ timers,browsing,modes, cancelledTasks: cancelTokens });
  return { ok: true, cancelled };
}

function manualEnd(id,mode){
  const plan=saved.timers?.[id];
  if(plan?.active && normalizeTimerMode(plan.mode)===normalizeTimerMode(mode)) updateSaved({timers:{...saved.timers,[id]:{...plan,active:false,result:'已手动结束'}}});
}

// Switch one window to a run mode, stopping the previous mode's plan.
// Refuses (409) while a round is mid-flight so nothing posts/shares twice.
function applyMode(slot, mode, options = {}) {
  const id = slot.slot;
  if (!isMode(mode)) throw new RequestError('请选择有效的运行模式。');
  const current = getMode(id);
  const post = posting.view(id);
  const newsView = news.view(id);
  const searchActive = Boolean(slot.command) ||
    ['running', 'paused', 'hit', 'review', 'cooldown'].includes(slot.state.status);
  // 搜索＋转发 adopts a search that is already running (or waiting on a
  // candidate) instead of forcing it to stop first; every other mode switch
  // still refuses while search is active, and leaving 搜索＋转发 for a
  // browse mode requires closing the mode first.
  if (mode !== 'off' && mode !== 'search-news' && searchActive) {
    throw new RequestError('搜索正在进行，请先停止搜索再切换模式。', 409);
  }
  if (mode === 'search-news' && !['off', 'search-news'].includes(current) && searchActive) {
    throw new RequestError('搜索正在进行，请先停止搜索再切换模式。', 409);
  }
  if (mode === 'off' && current === 'search-news' && slot.command) {
    throw new RequestError('上一条命令尚未确认，等确认后再关闭模式。', 409);
  }
  if (!newsMode(mode) && newsView.job) {
    throw new RequestError('新闻正在转发本轮，等本轮结束后再切换模式，避免重复转发。', 409);
  }
  if (mode !== 'browse-post' && ['preparing', 'submitting', 'uncertain'].includes(post.status)) {
    throw new RequestError('发帖正在进行或待核对，处理完本轮后再切换模式，避免重复发帖。', 409);
  }
  if (mode === current && !options.force) return { mode: current };
  if (mode !== 'off' && !online(slot)) throw new RequestError('请先连接目标窗口。', 409);
  if ((mode === 'browse-news' || mode === 'browse-only') && !slot.capabilities?.includes('browseOnly')) {
    throw new RequestError('这个窗口尚未加载浏览功能，请重新加载 1.6.17 扩展。', 409);
  }
  if (newsMode(mode) && !slot.capabilities?.includes('news')) {
    throw new RequestError('请连接窗口并重新加载新版扩展。', 409);
  }
  // Validate prerequisites before stopping anything.
  let newsBody = null;
  if (mode === 'search-news') {
    const config = slotConfig(id);
    if (!config.name && !config.url && !config.randomSearch) {
      throw new RequestError('请先在「设置搜索」里保存此窗口的姓名、搜索链接或随机搜索，再切换到搜索＋转发。', 409);
    }
    configFrom(config, config);
    if (config.randomSearch && !slot.capabilities?.includes('randomFilter')) {
      throw new RequestError('请重新加载新版连接器再启动随机搜索。', 409);
    }
  }
  if (newsMode(mode) && !newsView.enabled) {
    newsBody = options.newsBody || {
      action: 'start', pages: newsView.pages, minutes: newsView.minutes,
      time: newsView.time, automatic: newsView.automatic
    };
    news.validate(newsBody);
  }
  if (mode === 'browse-post') {
    if (!post.config.folder) throw new RequestError('请先在发帖计划里选择图片文件夹并保存，再切换到浏览＋发帖。', 409);
    if (post.pendingAccountKey && options.confirmedAccountKey !== post.pendingAccountKey) {
      throw new RequestError('请先确认变更后的 Facebook 账号。', 409);
    }
    if (post.folderConfirmationRequired && options.confirmedFolder !== post.config.folder) {
      throw new RequestError('请核对并确认当前图片目录。', 409);
    }
    if (!['off', 'paused', 'scheduled', 'empty'].includes(post.status)) {
      throw new RequestError('当前发帖状态不支持切换到浏览＋发帖。', 409);
    }
  }
  // Stop the previous mode's plan.
  if (!newsMode(mode) && newsView.enabled) news.stop(id);
  if (mode !== 'browse-post' && post.config.enabled) posting.control(id, 'pause');
  if (mode === 'browse-post') {
    posting.ensureBrowsePost(id);
    const fresh = posting.view(id);
    if (!fresh.config.enabled) {
      posting.control(id, fresh.status === 'paused' ? 'resume' : 'start',
        options.confirmedAccountKey, options.confirmedFolder);
    }
  }
  if (newsMode(mode) && !news.view(id).enabled) {
    news.configure(id, { ...newsBody, action: 'start' });
  }
  setModeRecord(id, mode);
  if (!options.fromTimer) manualEnd(id, current);
  // 关闭搜索＋转发 also stops the search; entering it starts the search
  // when it is not already running/waiting, so the mode runs both halves.
  let searchError = '';
  if (mode === 'off' && current === 'search-news' && searchActive) {
    slot.command = { id: crypto.randomUUID(), type: 'stop', expires: Date.now() + commandFor };
  } else if (mode === 'search-news' && !searchActive &&
      ['idle', 'done', 'error'].includes(slot.state.status)) {
    const result = handleCommand({ slots: [id], type: 'start' });
    if (!result.accepted.length) searchError = result.rejected[0]?.reason || '搜索未能启动。';
  }
  return { mode, searchError };
}
function saveTimers({targets, mode, start, end}) {
  mode = normalizeTimerMode(mode);
  if (!Array.isArray(targets) || !targets.length || targets.length > 12) throw new RequestError('请选择窗口。');
  const valid = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!['off','search',...MODES.slice(1)].includes(mode) || (mode !== 'off' && (!valid(start) || !valid(end) || start === end))) throw new RequestError('请检查任务类型和起止时间。');
  const timers = {...saved.timers};
  for (const id of targets) {
    getSlot(id);
    if (timers[id]?.active) throw new RequestError('请先手动停止正在执行的定时任务，再修改计划。');
    if (mode === 'off') delete timers[id];
    else {
      if (!saved.bindings[id]) throw new RequestError(id + ' 号窗口未绑定。');
      timers[id] = {mode,start,end,result:'等待开始时间'};
    }
  }
  updateSaved({timers});
  return {ok:true};
}

function runTimer(slot, date) {
  const id = slot.slot;
  const plan = saved.timers?.[id];
  if (!plan || slot.command) return;
  const clock = date.toTimeString().slice(0,5);
  const day = date.toDateString();
  const savePlan = changes => updateSaved({timers:{...saved.timers,[id]:{...plan,...changes}}});
  const status = slot.state.status;
  const post = posting.view(id);
  const planMode = normalizeTimerMode(plan.mode);
  const search = planMode === 'search';
  if (plan.active) {
    if(planMode==='browse-post' && !post.config.enabled){ savePlan({active:false,result:'发帖已暂停或结束'});return; }
    if(newsMode(planMode) && !news.view(id).enabled){ savePlan({active:false,result:'新闻计划已停止'});return; }
    if(search && ['done','error'].includes(status)){savePlan({active:false,result:'本轮已结束'});return;}
    if (date.getTime() < plan.until) return;
    if (search && ['running','paused','review','hit','cooldown'].includes(status)) {
      handleCommand({slots:[id],type:'stop'});
    } else if (isMode(planMode) && getMode(id) === planMode) {
      // A round mid-flight finishes on its own; only the plan stops.
      try { applyMode(slot, 'off', { fromTimer: true }); }
      catch {
        if (planMode === 'browse-post' && post.config.enabled &&
            ['scheduled','empty','preparing','submitting'].includes(post.status)) posting.control(id,'pause');
        if (newsMode(planMode)) news.stop(id);
        setModeRecord(id, 'off');
      }
    }
    savePlan({active:false,result:'时段结束'});
    return;
  }
  if (clock !== plan.start || plan.day === day) return;
  try {
    if(slot.clientVersion!=='1.6.17') throw new Error('扩展版本不匹配');
    if (search && (getMode(id) !== 'off' || news.view(id).enabled || saved.browsing?.[id] ||
        post.config.enabled || !['off','paused'].includes(post.status) ||
        !['idle','done'].includes(status))) throw new Error('已有任务或需处理');
    const until = new Date(date);
    const [h,m] = plan.end.split(':').map(Number);
    until.setHours(h,m,0,0);
    if (plan.end < plan.start) until.setDate(until.getDate()+1);
    if (search) {
      const result = handleCommand({slots:[id],type:'start'});
      if (!result.accepted.length) throw new Error(result.rejected[0].reason);
    } else {
      if (planMode === 'browse-post' &&
          (!post.accountKey || post.pendingAccountKey || post.folderConfirmationRequired)) {
        throw new Error('请先核对发帖账号和目录');
      }
      applyMode(slot, planMode, { fromTimer: true, force: true });
    }
    savePlan({day,active:true,until:until.getTime(),result:'已启动'});
  } catch (e) { savePlan({day,active:false,result:'本次跳过 · '+e.message}); }
}

async function health() {
  const library = require('./photo-captions.json');
  const cache = new Map();
  const rows = [];
  for (const slot of getStatus().slots) {
    const issues = [];
    if (!slot.online) issues.push(slot.configured ? '离线' : '未绑定');
    if (slot.online && slot.clientVersion !== '1.6.17') issues.push('请更新扩展并重新加载');
    if (slot.state.status === 'error') issues.push(slot.state.message);
    if (!slot.config.name && !slot.config.url && !slot.config.randomSearch) issues.push('未设搜索条件');
    const folder = slot.posting.config.folder;
    if (folder && !cache.has(folder)) {
      try {
        const entries = await fs.promises.readdir(folder,{withFileTypes:true});
        const files = entries.filter(e=>e.isFile() && /\.(png|jpe?g|webp)$/i.test(e.name));
        const matched = files.filter(e=>library[e.name]).length;
        cache.set(folder,'文件名配文匹配 '+matched+'/'+files.length);
      } catch { cache.set(folder,'图片目录无法读取'); }
    }
    rows.push([String(slot.slot).padStart(2,'0'),slot.online ? slot.clientVersion || '版本未知' : '—',issues.join(' · ') || '在线',cache.get(folder)||'未设图片目录']);
  }
  return {rows};
}

let lastSample,loadPercent=null
function cpuLoad(){
  const now=Date.now()
  if(!lastSample||now-lastSample.at>=950){
    let idle=0,total=0
    for(const {times} of os.cpus()){
      idle+=times.idle
      total+=times.user+times.nice+times.sys+times.idle+times.irq
    }
    if(lastSample&&total>lastSample.total)loadPercent=Math.max(0,Math.min(100,Math.round(100*(1-(idle-lastSample.idle)/(total-lastSample.total)))))
    lastSample={at:now,total,idle}
  }
  return loadPercent
}
function getStatus() {
  return {
    slots: slots.map(slot => ({
      slot: slot.slot,
      lastSeen: slot.lastSeen, changedAt: slot.changedAt, timer: saved.timers?.[slot.slot],
      online: online(slot),
      configured: Boolean(saved.bindings[slot.slot]),
      config: slotConfig(slot.slot),
      state: slot.state,
      clientVersion: slot.clientVersion || null,
      capabilities: slot.capabilities || [],
      news:news.view(slot.slot), posting: posting.view(slot.slot),
      mode: getMode(slot.slot), note: typeof saved.windowNotes?.[slot.slot] === 'string' ? saved.windowNotes[slot.slot] : '',
      browseOnly: saved.browsing?.[slot.slot] === true,
      pending: slot.command?.expires > Date.now() ? slot.command.type : null
    })),
    dashboardVersion: DASHBOARD_VERSION, update: updater.view(), expectedExtensionVersion: '1.6.17',
    sharedRegions: sharedRegions.view(),
    cpuLoad:cpuLoad(),licenseOffline:licenseGate.offline(),licenseExpires:licenseGate.expiry(), serverTime:Date.now(),
    pairingCode: saved.pairingCode,
    stats: { uniqueChecked: new Set(Object.keys(saved.checked).map(checkedGroup)).size }
  };
}

async function readBody(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw new RequestError('请求须使用 JSON。', 415);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 16384) throw new RequestError('请求过大。', 413);
    chunks.push(chunk);
  }
  let parsed;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError('JSON 请求格式错误。');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RequestError('请求格式错误。');
  }
  return parsed;
}

function reply(res, payload, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

async function route(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  // script-src hash = the dashboard head pre-paint inline script (palette/
  // brightness/font), so it is not blocked by CSP and first paint is correct.
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'sha256-h4xZniUs9YD779H9ZY9iQlCbTSdy7MdvBNkUDSEzjyU='; frame-ancestors 'none'; base-uri 'none'");
  if (req.headers.host !== `${host}:${port}`) {
    throw new RequestError('通过 127.0.0.1 访问中控台。', 403);
  }
  const pathname = (req.url || '').split('?')[0];
  const extensionOrigin = /^chrome-extension:\/\/[a-p]{32}$/.test(req.headers.origin || '');
  const agentRoute = [
    '/api/agent', '/api/claim', '/api/complete', '/api/release', '/api/pairing-slots', '/api/history-labels',
    '/api/random-next', '/api/post-next', '/api/post-image', '/api/post-file-proof', '/api/post-event', '/api/review-focus'
  ].includes(pathname) ||
    (pathname === '/api/unbind' && extensionOrigin);
  if (req.headers.origin && req.headers.origin !== origin && !(agentRoute && extensionOrigin)) {
    throw new RequestError('拒绝外部网页访问本地中控。', 403);
  }
  if (pathname.startsWith('/api/') && !agentRoute && req.headers['sec-fetch-site'] === 'cross-site') {
    throw new RequestError('拒绝外部网页访问本地中控。', 403);
  }
  if (agentRoute && extensionOrigin) {
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Vary', 'Origin');
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
      });
      res.end();
      return;
    }
  }
  if (await licenseGate(req,res,pathname)) return;
  if (req.method === 'GET' && Object.hasOwn(staticFiles, pathname)) {
    const [file, mime] = staticFiles[pathname];
    res.setHeader('Content-Type', mime);
    res.end(fs.readFileSync(path.join(__dirname, 'dashboard', file)));
    return;
  }
  if (req.method === 'GET' && pathname === '/api/status') {
    reply(res, getStatus());
    return;
  }
  if (req.method === 'GET' && pathname === '/api/weather') {
    reply(res, await weather.get());
    return;
  }
  if (req.method === 'GET' && pathname === '/api/tools') {
    reply(res, await tools.get());
    return;
  }
  if (req.method !== 'POST') throw new RequestError('找不到请求的功能。', 404);
  const body = await readBody(req);
  if (pathname === '/api/window-note') {
    const slot = getSlot(body.slot);
    if (typeof body.note !== 'string') throw new RequestError('备注名须是文字。');
    const note = body.note.trim().slice(0, 30);
    const windowNotes = { ...saved.windowNotes };
    if (note) windowNotes[slot.slot] = note; else delete windowNotes[slot.slot];
    updateSaved({ windowNotes });
    reply(res, { ok: true, slot: slot.slot, note });
  } else if (pathname === '/api/pairing-slots') {
    reply(res, { slots: slots.map(slot => {
      const client = bindingRecord(slot.slot)?.clientId;
      return { slot: slot.slot, status: !client ? 'available' : online(slot) ? 'online' :
        body.clients?.[slot.slot] === client ? 'reconnect' : 'offline' };
    }) });
  } else if (pathname === '/api/history-labels') {
    reply(res, historyLabels(body));
  } else if (pathname === '/api/review-focus') {
    authAgent(body);
    const { raiseWindow } = require('./window-focus');
    reply(res, { raised: await raiseWindow(body.marker) });
  } else if(pathname==='/api/mode'){
    const slot=getSlot(body.slot);
    const result=applyMode(slot, body.mode, {
      confirmedAccountKey: body.confirmedAccountKey, confirmedFolder: body.confirmedFolder,
      newsBody: body.newsBody, force: true
    });
    reply(res,{ ok:true, mode:result.mode, searchError:result.searchError || '', news:news.view(slot.slot), posting:posting.view(slot.slot) });
  } else if(pathname==='/api/news'){
    const slot=getSlot(body.slot),id=slot.slot
    if(body.action==='start'){
      // 启动计划 = switch to 浏览＋转发 (or stay in 搜索＋转发) with the
      // submitted settings.
      applyMode(slot, getMode(id)==='search-news' ? 'search-news' : 'browse-news',
        { newsBody:body, force:true });
    } else if(body.action==='once'){
      if(!online(slot)||!slot.capabilities?.includes('news'))throw new RequestError('请连接窗口并重新加载新版扩展')
      if(slot.command||posting.mode(id).postingEnabled||!['off','paused'].includes(posting.view(id).status)||!['idle','done','error'].includes(slot.state.status))throw new RequestError('请先结束其他任务')
      if(news.view(id).enabled)throw new RequestError('请先停止当前新闻计划')
      news.configure(id,body);
    } else if(body.action==='stop'){
      if(newsMode(getMode(id))){
        // Stopping the news plan exits the mode; in 搜索＋转发 that also
        // stops the search (applyMode refuses while a round is mid-flight).
        applyMode(slot,'off',{ force:true });
      } else news.configure(id,body);
    } else {
      news.configure(id,body);
    }
    reply(res,news.view(id))
  } else if (pathname === '/api/post-settings') {
    const slot=getSlot(body.slot);
    const config = getMode(slot.slot)==='browse-post' && body.config && typeof body.config==='object'
      ? { ...body.config, onlyPosting:true } : body.config;
    reply(res, posting.settings(slot.slot, config));
  } else if (pathname === '/api/post-control') {
    const slot = getSlot(body.slot);
    if (['start','resume'].includes(body.action)) {
      // 启动/继续发帖 = switch to 浏览＋发帖 (stops news/browse-only).
      applyMode(slot,'browse-post',{
        confirmedAccountKey: body.confirmedAccountKey,
        confirmedFolder: body.confirmedFolder, force:true
      });
      reply(res,{ posting: posting.view(slot.slot) });
    } else if (body.action==='once') {
      if (getMode(slot.slot)!=='off' || news.view(slot.slot).enabled || saved.browsing?.[slot.slot]) {
        throw new RequestError('只测一轮前请先关闭当前模式（浏览＋发帖/浏览＋转发/仅浏览/搜索＋转发）。', 409);
      }
      if (!online(slot)) throw new RequestError('请先连接目标窗口。', 409);
      reply(res, posting.control(slot.slot,'once',body.confirmedAccountKey,body.confirmedFolder));
    } else {
      const result=posting.control(slot.slot, body.action, body.confirmedAccountKey, body.confirmedFolder);
      if(body.action==='pause'){
        if(getMode(slot.slot)==='browse-post') setModeRecord(slot.slot,'off');
        manualEnd(slot.slot,'browse-post');
      }
      reply(res,result);
    }
  } else if (pathname === '/api/post-copy-intervals') {
    const { slot: source } = getSlot(body.slot);
    if (!Array.isArray(body.targets) || !body.targets.length || body.targets.length > slots.length) {
      throw new RequestError('请选择要复制到的窗口。');
    }
    const targets = body.targets.map(value => getSlot(value).slot).filter(value => value !== source);
    reply(res, posting.copyIntervals(source, targets));
  } else if (pathname === '/api/post-preview') {
    reply(res, await posting.preview(getSlot(body.slot).slot));
  } else if (pathname === '/api/post-recover') {
    reply(res, posting.recover(getSlot(body.slot).slot, body));
  } else if (pathname === '/api/post-resolve') {
    reply(res, posting.resolve(getSlot(body.slot).slot, body));
  } else if (pathname === '/api/shared-history') {
    reply(res, sharedHistory(body));
  } else if (pathname === '/api/post-history') {
    reply(res, posting.history(getSlot(body.slot).slot, body.offset));
  } else if (pathname === '/api/post-folder') {
    const { pickFolder } = require('./folder-picker');
    const folder = await pickFolder(body.desktop === true).catch(error => { throw new RequestError(error.message, 503); });
    reply(res, { folder });
  } else if (pathname === '/api/random-next') {
    const slot = authAgent(body);
    if (!['有结果','无结果'].includes(body.result?.outcome)) throw new RequestError('搜索结果无效。');
    reply(res, { choice: randomPool.next(slot.slot, body.result) });
  } else if (pathname === '/api/post-next') {
    reply(res, await posting.next(authAgent(body).slot, body.clientId));
  } else if (pathname === '/api/post-event') {
    reply(res, await posting.event(authAgent(body).slot, body));
  } else if (pathname === '/api/post-image') {
    const { bytes, mime } = await posting.image(authAgent(body).slot, body);
    res.writeHead(200, { 'Content-Type': mime, 'Content-Length': bytes.length });
    res.end(bytes);
  } else if (pathname === '/api/post-file-proof') {
    reply(res, await posting.fileProof(authAgent(body).slot, body));
  } else if (pathname === '/api/agent') {
    reply(res, handleAgent(body));
  } else if (['/api/claim', '/api/complete', '/api/release'].includes(pathname)) {
    reply(res, handleHistory(pathname.slice(5), body));
  } else if (pathname === '/api/browse-control') {
    const slot = getSlot(body.slot);
    if (typeof body.enabled !== 'boolean') throw new RequestError('请选择浏览状态。');
    // 开始仅浏览 = switch to 仅浏览; 暂停 = 关闭模式.
    applyMode(slot, body.enabled ? 'browse-only' : 'off', { force: true });
    reply(res, { ok: true, mode: getMode(slot.slot) });
  } else if (pathname === '/api/shared-regions') {
    try { reply(res, sharedRegions.change(body.action, body.value)); }
    catch (error) { throw new RequestError(error.message); }
  } else if (pathname === '/api/timers') {
    reply(res, saveTimers(body));
  } else if (pathname === '/api/update') {
    try {
      if (body.action === 'save-source') reply(res, updater.saveSource(body.url));
      else if (body.action === 'check') reply(res, await updater.check());
      else if (body.action === 'apply') reply(res, await updater.apply());
      else throw new RequestError('请选择更新操作。');
    } catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError(error.message || '更新失败。', 502);
    }
  } else if (pathname === '/api/health') {
    reply(res, await health());
  } else if (pathname === '/api/config') {
    const { slot } = getSlot(body.slot);
    const config = configFrom(body.config, slotConfig(slot));
    updateSaved({ windowConfigs: { ...saved.windowConfigs, [slot]: config } });
    reply(res, { ok: true });
  } else if (pathname === '/api/config-copy') {
    const { slot: source } = getSlot(body.slot);
    if (!Array.isArray(body.targets) || !body.targets.length || body.targets.length > slots.length) {
      throw new RequestError('请选择要复制到的窗口。');
    }
    const windowConfigs = { ...saved.windowConfigs };
    for (const target of body.targets) {
      const { slot } = getSlot(target);
      if (slot !== source) windowConfigs[slot] = { ...slotConfig(source) };
    }
    updateSaved({ windowConfigs });
    reply(res, { ok: true });
  } else if (pathname === '/api/command') {
    reply(res, handleCommand(body));
  } else if (pathname === '/api/cancel-tasks') {
    reply(res, cancelTasks(body));
  } else if (pathname === '/api/unbind-all') {
    reply(res, { ok: true, unbound: unbind(slots.filter(slot => saved.bindings[slot.slot])) });
  } else if (pathname === '/api/unbind') {
    const authenticated = Object.hasOwn(body, 'password') || Object.hasOwn(body, 'deviceToken') || extensionOrigin;
    const slot = authenticated ? authAgent(body) : getSlot(body.slot);
    if (!authenticated) {
      if (!saved.bindings[slot.slot]) throw new RequestError('该窗口尚未绑定，无需解绑。', 409);
      if (['submitting', 'uncertain'].includes(posting.view(slot.slot).status)) {
        throw new RequestError('发帖正在提交或待核对，处理完本轮后再解绑，避免重复发帖。', 409);
      }
      if (news.view(slot.slot).job) {
        throw new RequestError('新闻正在转发本轮，等本轮结束后再解绑，避免重复转发。', 409);
      }
    }
    unbind([slot]);
    reply(res, { ok: true });
  } else {
    throw new RequestError('找不到请求的功能。', 404);
  }
}

const server = http.createServer((req, res) => {
  route(req, res).catch(error => {
    if (error instanceof RequestError) {
      reply(res, { error: error.message, ...(error.code ? { code: error.code } : {}) }, error.status);
    } else {
      console.error(error);
      reply(res, { error: '中控服务发生错误，请查看运行窗口。' }, 500);
    }
  });
});
let restartRetries = 0;
server.on('error', error => {
  if (error.code === 'EADDRINUSE' && process.env.FB_CONTROL_RESTART === '1' && restartRetries < 20) {
    restartRetries += 1;
    setTimeout(() => server.listen(port, host), 400);
    return;
  }
  if (error.code === 'EADDRINUSE') {
    console.error(`端口 ${port} 已被占用。如果中控已启动，请直接打开 ${origin}/`);
  } else {
    console.error(error);
  }
  process.exitCode = 1;
});
server.listen(port, host, () => {
  console.log(`FB 窗口中控已启动：${origin}/`);
  if (process.platform === 'win32' && process.argv.includes('--open')) {
    const browser = spawn('explorer.exe', [`${origin}/`], { detached: true, stdio: 'ignore' });
    browser.on('error', () => console.log(`请手动打开 ${origin}/`));
    browser.unref();
  }
});


