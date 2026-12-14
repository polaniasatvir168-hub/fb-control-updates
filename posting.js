'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const captions = require('./photo-captions.json');
const captionFor = name => Object.hasOwn(captions, name) ? captions[name] : '';

const defaults = { folder: '', enabled: false, minMinutes: 10, maxMinutes: 10, onlyPosting: false, continuousBrowse: false };
const empty = {
  config: defaults, status: 'off', nextAt: null, active: null, accountKey: null,
  history: {}, lastPostedAt: null, message: '', finished: {}
};
const formats = new Map([
  ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.png', 'image/png'],
  ['.webp', 'image/webp']
]);
const maxBytes = 8 * 1024 * 1024;

function hash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function hasImageSignature(bytes, mime) {
  if (mime === 'image/jpeg') return bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
  if (mime === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
}

async function readImage(filePath, mime) {
  const handle = await fs.open(filePath, 'r');
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size < 12 || info.size > maxBytes) return null;
    const bytes = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const content = bytes.subarray(0, offset);
    return offset === info.size && hasImageSignature(content, mime) ? content : null;
  } finally {
    await handle.close();
  }
}

function createPosting({ saved, updateSaved, RequestError, profileKey, now = Date.now, random = crypto.randomInt }) {
  const scans = new Set();

  const record = slot => saved.posting?.[slot] ?? empty;
  const update = (slot, next) => {
    if (['paused', 'uncertain'].includes(next.status)) {
      next = { ...next, attentionAt: record(slot).status === next.status ? record(slot).attentionAt || now() : now() };
    }
    updateSaved({ posting: { ...saved.posting, [slot]: next } });
    return next;
  };
  if (!saved.postingAccounts) {
    const postingAccounts = {};
    for (const entry of Object.values(saved.posting || {})) {
      if (entry.accountKey) postingAccounts[entry.accountKey] = { ...postingAccounts[entry.accountKey], ...entry.history };
    }
    updateSaved({ postingAccounts });
  }
  const accountHistory = key => (key && saved.postingAccounts[key]) || {};

  function schedule(config) {
    const min = config.minMinutes ?? config.minutes ?? defaults.minMinutes;
    const max = config.maxMinutes ?? min;
    const minutes = max > min ? random(min, max + 1) : min;
    return now() + minutes * 60_000;
  }

  function terminalRecord(current, event, changes) {
    const job = current.active;
    const recent = Object.entries(current.finished).slice(-15);
    const finished = Object.fromEntries([...recent, [job.id, { clientId: job.clientId, event }]]);
    if (current.singleRound && ['scheduled', 'empty', 'off', 'paused'].includes(changes.status)) {
      const identityPending = Boolean(changes.pendingAccountKey);
      changes = { ...changes, singleRound: identityPending, status: 'paused', nextAt: null,
        config: { ...(changes.config || current.config), enabled: false },
        message: identityPending ? changes.message : ('单轮测试已结束。' + (changes.message || '').replace('等待下次发帖时间。', '')) };
    }
    return { ...current, active: null, finished, ...changes };
  }

  function terminal(slot, current, event, changes) {
    return update(slot, terminalRecord(current, event, changes));
  }

  function uncertainRecord(current, message) {
    return {
      ...current, config: { ...current.config, enabled: false },
      status: 'uncertain', nextAt: null, message, singleRound: false, resumeUnconfirmed: false
    };
  }

  function continueAfterUnconfirmed(slot, current, event) {
    const { accountKey, digest } = current.active;
    const config = { ...current.config, enabled: true };
    const next = terminalRecord(current, event, {
      config, status: 'scheduled', nextAt: schedule(config),
      message: '上一轮未收到发布确认，已跳过该图片，等待下次发帖。'
    });
    const skipped = saved.postingUnconfirmed || {};
    updateSaved({
      posting: { ...saved.posting, [slot]: next },
      postingUnconfirmed: { ...skipped, [accountKey]: { ...skipped[accountKey], [digest]: true } }
    });
    return next;
  }

  function stopUncertain(slot, current, message) {
    return update(slot, uncertainRecord(current, message));
  }

  function stopPreparing(current, event, status, message) {
    return terminalRecord(current, event, {
      config: { ...current.config, enabled: false }, status, nextAt: null, message
    });
  }

  function expire(slot) {
    const current = record(slot);
    const job = current.active;
    if (!job) return current;
    if (current.status === 'uncertain') {
      return current;
    }
    if (job.expiresAt > now()) return current;
    if (current.status === 'submitting') {
      if (current.config.enabled && current.config.continuousBrowse && job.accountKey && job.digest) {
        return continueAfterUnconfirmed(slot, current, 'uncertain');
      }
      return stopUncertain(slot, current, '未收到发布结果。请先在 Facebook 个人主页核实这张图片是否已发布。');
    }
    return update(slot, stopPreparing(current, 'expired', 'paused', '准备发帖超时。检查浏览器后可重新启用。'));
  }

  function view(slot) {
    const savedSlot = expire(slot);
    const { config, status, nextAt, accountKey, message, active, pendingAccountKey } = savedSlot;
    const history = accountHistory(accountKey);
    const lastPostedAt = Object.values(history).reduce((latest, entry) => Math.max(latest, entry.publishedAt || 0), 0) || null;
    return {
      config, status, nextAt, accountKey, pendingAccountKey, message, lastPostedAt, attentionAt: savedSlot.attentionAt, postedCount: Object.keys(history).length,
      folderConfirmationRequired: savedSlot.folderConfirmationRequired === true,
      singleRound: savedSlot.singleRound === true, retryAt: status === 'submitting' ? active?.retryAt : null,
      retryNumber: active?.retryNumber,
      current: active ? { id: active.id, fileName: active.fileName } : null
    };
  }

  function history(slot, offset = 0) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new RequestError('发帖历史页码不正确。');
    const items = Object.values(accountHistory(record(slot).accountKey)).sort((a, b) => b.publishedAt - a.publishedAt);
    return { items: items.slice(offset, offset + 30), total: items.length };
  }

  function settings(slot, config) {
    if (!config || typeof config !== 'object' || Array.isArray(config)) {
      throw new RequestError('请输入有效的发帖设置。');
    }
    const current = expire(slot);
    const legacy = !Object.hasOwn(config, 'minMinutes') && !Object.hasOwn(config, 'maxMinutes');
    const minMinutes = legacy ? config.minutes : config.minMinutes;
    const maxMinutes = legacy ? config.minutes : config.maxMinutes;
    if (!Number.isInteger(minMinutes) || !Number.isInteger(maxMinutes) ||
        minMinutes < 1 || maxMinutes > 1440 || minMinutes > maxMinutes) {
      throw new RequestError('发帖间隔需为 1–1440 分钟的整数，且最短间隔不能大于最长间隔。');
    }
    const input = typeof config.folder === 'string' ? config.folder.trim() : '';
    const driveQualified = process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(input);
    if (input && (input.length > 1200 || input.includes('\0') || !path.isAbsolute(input) || !driveQualified)) {
      throw new RequestError('请选择本机图片文件夹的完整路径。');
    }
    const folder = input ? path.resolve(input) : '';
    if (current.config.enabled && !folder) throw new RequestError('请先选择图片文件夹。');
    const onlyPosting = config.onlyPosting === true;
    if (['preparing', 'submitting', 'uncertain'].includes(current.status)) throw new RequestError('请先处理本次发帖，再保存设置。', 409);
    const folderChanged = folder !== current.config.folder;
    const confirmFolder = folderChanged && (current.config.enabled || current.status === 'paused');
    const enabled = current.config.enabled && !confirmFolder;
    const nextConfig = { enabled, folder, minMinutes, maxMinutes, onlyPosting, continuousBrowse: onlyPosting, openPosts: (config.openPosts ?? current.config.openPosts) === true };
    const next = { ...current, config: nextConfig };
    if (confirmFolder) {
      next.status = 'paused';
      next.nextAt = null;
      next.remainingMs = null;
      next.folderConfirmationRequired = true;
      next.message = '发帖目录已更改。确认新目录后才能继续。';
    }
    update(slot, next);
    return { ok: true, posting: view(slot) };
  }

  function control(slot, action, confirmedAccountKey, confirmedFolder) {
    const current = expire(slot);
    const { status, pendingAccountKey } = current;
    const permitted = {
      // start also from empty/scheduled when the plan is disabled (mode switch
      // into browse-post); pause from any non-uncertain state while enabled,
      // including paused/off leftovers, so mode switches can always stop the
      // old posting plan. In-progress rounds are refused earlier by applyMode.
      start: ['off', 'empty', 'scheduled'],
      pause: ['scheduled', 'empty', 'preparing', 'submitting', 'paused', 'off'],
      resume: ['paused'], once: ['off', 'paused']
    };
    if (!Object.hasOwn(permitted, action) || !permitted[action].includes(status) ||
        (action === 'pause' && !current.config.enabled) ||
        (action === 'start' && current.config.enabled)) {
      throw new RequestError('当前发帖状态不支持这个操作。', 409);
    }
    if (action === 'pause') {
      const submitting = status === 'submitting';
      const changes = {
        config: { ...current.config, enabled: false }, nextAt: null,
        singleRound: pendingAccountKey ? current.singleRound === true : false,
        remainingMs: current.nextAt == null ? current.remainingMs ?? null
          : Math.max(0, current.nextAt - now()),
        pauseRequested: submitting,
        status: submitting ? 'submitting'
          : ['paused', 'off'].includes(status) ? status : 'paused',
        message: submitting ? '本次已提交，确认结果后暂停。'
          : pendingAccountKey ? current.message : '发帖已暂停。'
      };
      if (status === 'preparing') terminal(slot, current, 'cancelled', changes);
      else update(slot, { ...current, ...changes });
    } else {
      if (!current.config.folder) throw new RequestError('请先保存图片文件夹。');
      if (pendingAccountKey && confirmedAccountKey !== pendingAccountKey) {
        throw new RequestError('请先确认变更后的 Facebook 账号。', 409);
      }
      if ((current.folderConfirmationRequired || confirmedFolder !== undefined) && confirmedFolder !== current.config.folder) {
        throw new RequestError('请核对并确认当前图片目录。', 409);
      }
      const config = { ...current.config, enabled: true };
      const singleRound = action === 'once' || (action === 'resume' && current.singleRound === true);
      const delay = action === 'resume' ? current.remainingMs : null;
      update(slot, {
        ...current, config, status: 'scheduled', accountKey: pendingAccountKey || current.accountKey,
        pendingAccountKey: null, pauseRequested: false, remainingMs: null, folderConfirmationRequired: false,
        singleRound,
        nextAt: singleRound || (!current.accountKey && !pendingAccountKey) ? now() : delay == null ? schedule(config) : now() + delay, message: '等待下次发帖时间。'
      });
    }
    return { posting: view(slot) };
  }

  function copyIntervals(source, targets) {
    const config = record(source).config;
    const plans = { ...saved.posting };
    for (const slot of targets) {
      const current = record(slot);
      plans[slot] = { ...current, config: { ...current.config,
        minMinutes: config.minMinutes ?? config.minutes ?? 10,
        maxMinutes: config.maxMinutes ?? config.minutes ?? 10
      } };
      // A running job may be validating a snapshot of its plan.
      if (current.active) throw new RequestError(`窗口 ${slot} 正在处理发帖，请稍后再复制间隔。`, 409);
    }
    updateSaved({ posting: plans });
    return { ok: true };
  }

  async function* availableImages(current, accountKey, shuffle = false) {
    const folder = await fs.realpath(current.config.folder);
    const entries = await fs.readdir(folder, { withFileTypes: true });
    const candidates = entries.filter(entry => entry.isFile() && formats.has(path.extname(entry.name).toLowerCase()));
    for (let i = candidates.length - 1; i >= 0; i--) {
      const picked = shuffle ? random(0, i + 1) : i;
      const fileName = candidates[picked].name;
      candidates[picked] = candidates[i];
      const mime = formats.get(path.extname(fileName).toLowerCase());
      const filePath = path.join(folder, fileName);
      const bytes = await readImage(filePath, mime).catch(() => null);
      if (!bytes) continue;
      const digest = hash(bytes);
      const held = Object.values(saved.posting || {}).some(entry =>
        entry.active?.accountKey === accountKey && entry.active?.digest === digest);
      const unconfirmed = Object.hasOwn(saved.postingUnconfirmed?.[accountKey] || {}, digest);
      if (!held && !unconfirmed && !Object.hasOwn(accountHistory(accountKey), digest)) yield { fileName, filePath, mime, digest };
    }
  }

  async function pickImage(current, accountKey) {
    for await (const image of availableImages(current, accountKey, true)) return image;
    return null;
  }

  async function preview(slot) {
    const current = record(slot);
    if (!current.config.folder) throw new RequestError('请先保存图片文件夹。');
    const digests = new Set();
    const files = [];
    try {
      for await (const image of availableImages(current, current.pendingAccountKey || current.accountKey)) {
        if (digests.has(image.digest)) continue;
        digests.add(image.digest);
        if (files.length < 5) files.push(image.fileName);
      }
    } catch {
      throw new RequestError('无法读取图片文件夹，请检查路径和读取权限。');
    }
    return { count: digests.size, files, folder: current.config.folder };
  }

  const jobResponse = job => ({ job: job ? { id: job.id, fileName: job.fileName, mime: job.mime, caption: captionFor(job.fileName) } : null });

  async function next(slot, clientId) {
    const current = expire(slot);
    if (!current.config.enabled) return jobResponse(null);
    if (current.active) {
      return jobResponse(current.status === 'preparing' && current.active.clientId === clientId ? current.active : null);
    }
    if (!['scheduled', 'empty'].includes(current.status) || current.nextAt > now()) return jobResponse(null);
    const active = { id: crypto.randomUUID(), clientId, accountKey: null, expiresAt: now() + 10 * 60_000 };
    update(slot, { ...current, active, status: 'preparing', nextAt: null, message: '正在核对当前 Facebook 账号。' });
    return jobResponse(active);
  }

  async function identify(slot, current, job, accountKey) {
    if (job.accountKey && job.accountKey !== accountKey) throw new RequestError('发帖期间当前 Facebook 账号发生了变化。', 409);
    if (!current.accountKey || current.accountKey !== accountKey) {
      terminal(slot, current, 'cancelled', {
        pendingAccountKey: accountKey,
        config: { ...current.config, enabled: false }, status: 'paused', nextAt: null,
        message: '已识别当前 Facebook 账号。请确认账号后继续，确认前不会发布。'
      });
      return jobResponse(null);
    }
    if (job.digest) return jobResponse(job);
    if (scans.has(accountKey)) {
      terminal(slot, current, 'deferred', { accountKey, status: 'scheduled', nextAt: now() + 15000, message: '同一账号正在选图，稍后再试。' });
      return jobResponse(null);
    }
    scans.add(accountKey);
    try {
      const image = await pickImage(current, accountKey);
      if (record(slot) !== current || saved.bindings[slot] !== job.clientId) {
        throw new RequestError('发帖任务已停止。', 409);
      }
      if (!image) {
        terminal(slot, current, 'empty', {
          accountKey, status: 'empty', nextAt: schedule(current.config),
          message: '没有符合格式且此账号未发过的图片。到下一次时间会重新检查。'
        });
        return jobResponse(null);
      }
      const active = { ...job, ...image, accountKey };
      update(slot, { ...current, accountKey, active, message: '已核对当前个人主页，正在准备一张图片。' });
      return jobResponse(active);
    } catch (error) {
      if (error instanceof RequestError) throw error;
      if (record(slot) === current && saved.bindings[slot] === job.clientId) {
        terminal(slot, current, 'failed', {
          accountKey, config: { ...current.config, enabled: false }, status: 'paused', nextAt: null,
          message: '无法读取图片文件夹。请检查路径和读取权限，再重新启用。'
        });
      }
      return jobResponse(null);
    } finally {
      scans.delete(accountKey);
    }
  }

  function liveJob(current, body) {
    const job = current.active;
    if (!job || job.id !== body.jobId || job.clientId !== body.clientId) {
      throw new RequestError('发帖任务已失效或已交由其他窗口。', 409);
    }
    return job;
  }

  async function validatedImage(slot, body) {
    const current = expire(slot);
    const job = liveJob(current, body);
    if (current.status !== 'preparing' || !job.accountKey || current.accountKey !== job.accountKey ||
        !current.config.enabled) {
      throw new RequestError('请先确认发帖账号。', 409);
    }
    const bytes = await readImage(job.filePath, job.mime).catch(() => null);
    if (!bytes || hash(bytes) !== job.digest) throw new RequestError('图片已移动或修改。请检查文件夹后重试。', 409);
    const latest = expire(slot);
    if (latest.status !== 'preparing' || !latest.config.enabled || latest.active?.id !== job.id ||
        latest.active.accountKey !== job.accountKey || latest.accountKey !== job.accountKey ||
        saved.bindings[slot] !== body.clientId) {
      throw new RequestError('发帖任务已停止。', 409);
    }
    return { bytes, job };
  }

  async function image(slot, body) {
    const { bytes, job } = await validatedImage(slot, body);
    return { bytes, mime: job.mime };
  }

  async function fileProof(slot, body) {
    const { job } = await validatedImage(slot, body);
    return { fileName: job.fileName, mime: job.mime, sha256: job.digest };
  }

  function canonical(value) {
    if (typeof value !== 'string') throw new RequestError('未能确认个人主页。');
    const key = profileKey(value);
    const id = key.startsWith('id:') ? key.slice(3) : '';
    const alias = key.startsWith('name:') ? key.slice(5) : '';
    if (id) return `https://www.facebook.com/profile.php?id=${id}`;
    if (alias && !/^(?:me|profile|profiles|login|logout|checkpoint|help|home|settings|friends|notifications|events|search|story|share|watch|groups|marketplace|reels|pages|privacy|policies|support|professional_dashboard|adsmanager|business|photos|photo|messages|saved|bookmarks|memories)$/.test(alias)) {
      return `https://www.facebook.com/${alias}`;
    }
    throw new RequestError('无法确认稳定的 Facebook 个人主页地址。', 409);
  }

  function finishPublished(slot, current, eventName, operatorResolved = false) {
    const timestamp = now();
    const job = current.active;
    const nextAt = !operatorResolved && current.config.enabled ? schedule(current.config) : null;
    const history = { ...accountHistory(job.accountKey), [job.digest]: { publishedAt: timestamp, fileName: job.fileName } };
    const next = terminalRecord(current, eventName, {
      status: nextAt ? 'scheduled' : current.pauseRequested ? 'paused' : 'off', pauseRequested: false, nextAt, lastPostedAt: timestamp,
      message: `已确认发布「${job.fileName}」。`
    });
    return updateSaved({
      posting: { ...saved.posting, [slot]: next },
      postingAccounts: { ...saved.postingAccounts, [job.accountKey]: history }
    });
  }

  function event(slot, body) {
    const current = expire(slot);
    const done = Object.hasOwn(current.finished, body.jobId) ? current.finished[body.jobId] : null;
    if (done?.clientId === body.clientId && done.event === body.event) {
      return { ok: true, resumeCycle: done.event === 'uncertain' && current.config.enabled && current.config.continuousBrowse };
    }
    const job = liveJob(current, body);
    const message = typeof body.message === 'string' ? body.message.trim().slice(0, 500) : '';
    switch (body.event) {
      case 'identity': {
        if (current.status !== 'preparing' || !current.config.enabled) break;
        const accountKey = canonical(body.accountKey);
        return identify(slot, current, job, accountKey);
      }
      case 'progress': {
        if (current.status !== 'preparing' || !current.config.enabled || !job.accountKey) break;
        if (message && message !== current.message) update(slot, { ...current, message });
        return { ok: true };
      }
      case 'waiting': {
        if (current.status !== 'preparing' || !current.config.enabled) break;
        const nextMessage = message || '正在等待 Facebook 页面加载。';
        if (nextMessage !== current.message) update(slot, { ...current, message: nextMessage });
        return { ok: true };
      }
      case 'submitting':
        if (captionFor(job.fileName) && body.caption !== captionFor(job.fileName)) {
          throw new RequestError('此图片需要配文，请更新并重新加载当前窗口的扩展。', 422);
        }
        if (current.status !== 'preparing' || !current.config.enabled || !job.accountKey) break;
        update(slot, {
          ...current, status: 'submitting', message: '正在等待 Facebook 确认已发帖。',
          active: { ...job, expiresAt: now() + 3 * 60_000 }
        });
        return { ok: true };
      case 'retry-status': {
        if (current.status !== 'submitting' || !job.accountKey) break;
        const retryAt = Number.isSafeInteger(body.retryAt) && body.retryAt <= job.expiresAt ? body.retryAt : null;
        const retryNumber = retryAt && [1, 2].includes(body.retryNumber) ? body.retryNumber : null;
        if (retryAt !== job.retryAt || retryNumber !== job.retryNumber) update(slot, {
          ...current, active: { ...job, retryAt, retryNumber }
        });
        return { ok: true };
      }
      case 'published':
        if (!['submitting', 'uncertain'].includes(current.status) || !job.accountKey) break;
        finishPublished(slot, current, 'published');
        return { ok: true };
      case 'failed':
        if (current.status !== 'preparing') break;
        terminal(slot, current, 'failed', {
          config: { ...current.config, enabled: false }, status: 'paused', nextAt: null,
          message: message || '发帖准备失败。请检查个人主页后重新启用。'
        });
        return { ok: true };
      case 'upload-failed':
        if (current.status !== 'preparing' || !current.config.enabled || !current.config.continuousBrowse || !job.accountKey) break;
        terminal(slot, current, 'upload-failed', {
          status: 'scheduled', nextAt: schedule(current.config),
          message: '本轮图片无法上传，已跳过。等待下次发帖时间。'
        });
        return { ok: true };
      case 'uncertain':
        if (current.status === 'uncertain') return { ok: true };
        if (current.status !== 'submitting') break;
        if (current.config.enabled && current.config.continuousBrowse && job.accountKey && job.digest) {
          continueAfterUnconfirmed(slot, current, 'uncertain');
          return { ok: true, resumeCycle: true };
        }
        stopUncertain(slot, current, message || '发帖结果不明确。请先在 Facebook 个人主页核实。');
        return { ok: true };
      default:
        throw new RequestError('未知的发帖事件。');
    }
    throw new RequestError('当前发帖状态无法执行该操作。', 409);
  }

  function resolve(slot, body) {
    const current = expire(slot);
    if (current.status !== 'uncertain' || current.active?.id !== body.jobId) {
      throw new RequestError('待核对的发帖任务已变化，请刷新后重试。', 409);
    }
    if (body.outcome === 'published') {
      finishPublished(slot, current, 'resolved-published', true);
    } else if (body.outcome === 'not-published') {
      terminal(slot, current, 'resolved-not-published', {
        status: 'off', nextAt: null, message: '已确认未发布。重新启用后可以选择这张图片。'
      });
    } else {
      throw new RequestError('请选择实际发帖结果。');
    }
    return { ok: true, posting: view(slot) };
  }

  function recover(slot, body) {
    const current = expire(slot);
    if (!current.active || current.active.id !== body.jobId ||
        !['preparing', 'submitting'].includes(current.status)) {
      throw new RequestError('发帖任务状态已变化，请刷新后重试。', 409);
    }
    if (current.status === 'submitting') {
      stopUncertain(slot, current, '发布请求可能已发出。请先在 Facebook 个人主页核实这张图片是否已发布。');
    } else {
      update(slot, stopPreparing(current, 'cancelled', 'off', '已取消未提交的发帖。可以修改并重新启用计划。'));
    }
    return { ok: true, posting: view(slot) };
  }

  function cancel(slot) {
    const current = expire(slot);
    const config = { ...current.config, enabled: false };
    const common = { config, nextAt: null, singleRound: false, remainingMs: null, pauseRequested: false };
    if (current.status === 'preparing' && current.active) {
      update(slot, { ...stopPreparing(current, 'cancelled', 'off', '已取消窗口任务。'), ...common });
    } else if (current.status === 'submitting') {
      update(slot, { ...current, ...common, message: '已取消后续发帖；当前提交会结束，不再安排下一张。' });
    } else if (current.status === 'uncertain') {
      update(slot, { ...current, ...common, resumeUnconfirmed: false, message: '已取消后续发帖；原待处理记录已保留。' });
    } else {
      update(slot, { ...current, ...common, status: 'off', message: '' });
    }
    return view(slot);
  }

  function disconnectedRecord(current) {
    const message = '浏览器窗口已解绑，发帖计划已暂停。';
    if (current.status === 'submitting' && current.active) {
      return uncertainRecord(current, '提交后窗口已解绑。请在原 Facebook 账号上核实是否发出。');
    }
    if (current.status === 'preparing' && current.active) {
      return stopPreparing(current, 'cancelled', 'off', message);
    }
    return current.config.enabled
      ? { ...current, config: { ...current.config, enabled: false }, status: 'off', nextAt: null, message }
      : current;
  }

  function afterDisconnect(slots) {
    const records = { ...saved.posting };
    for (const slot of slots) {
      const current = records[slot];
      if (current) records[slot] = disconnectedRecord(current);
    }
    return records;
  }

  function recoverAfterRestart() {
    const records = { ...saved.posting };
    let changed = false;
    for (const [slot, current] of Object.entries(records)) {
      if (current.status !== 'preparing' || !current.active) continue;
      records[slot] = stopPreparing(current, 'cancelled', 'paused', '中控重启，已停止未提交的发帖。可以重新保存计划。');
      changed = true;
    }
    if (changed) updateSaved({ posting: records });
  }

  function mode(slot) {
    const {config,nextAt} = expire(slot);
    return {
      onlyPosting: config.enabled === true && config.onlyPosting === true,
      continuousBrowse: config.enabled === true && config.onlyPosting === true && config.continuousBrowse === true,
      nextPostDue: nextAt, openPosts: config.openPosts === true, postingEnabled: config.enabled === true
    };
  }

  // Browse+post mode: browse the feed between rounds (continuousBrowse).
  function ensureBrowsePost(slot) {
    const current = expire(slot);
    if (current.config.onlyPosting && current.config.continuousBrowse) return view(slot);
    update(slot, { ...current, config: { ...current.config, onlyPosting: true, continuousBrowse: true } });
    return view(slot);
  }

  return { view, history, settings, control, preview, copyIntervals, next, image, fileProof, event, recover, cancel, resolve, afterDisconnect, recoverAfterRestart, mode, ensureBrowsePost,
    onlyPosting: slot => mode(slot).onlyPosting };
}

module.exports = { createPosting };


