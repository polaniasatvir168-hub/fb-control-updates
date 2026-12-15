import { fitFeed } from './compact-scale.js';
import { facebookUrl, profileKey } from './profile-data.js';
import { postingPage } from './posting-page.js';
import { choosePostingFile } from './posting-chooser.js';
import { recoverFeed } from './feed-recovery.js';
import { feedOperation } from './feed-operation.js';
import { currentWorkTab, facebookHome, isFacebookHome, readAndScrollFeed } from './work-tab.js';


const ownProfile = 'https://www.facebook.com/me';
const profileAliases = new Set(['me', 'home', 'login', 'checkpoint', 'recover', 'logout']);
const allowedMime = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

function accountFromTab(tab) {
  const url = facebookUrl(tab.url);
  if (!url || profileAliases.has(url.pathname.split('/').filter(Boolean)[0]?.toLowerCase())) return null;
  return profileKey(url.href);
}

async function tabFor(binding, post) {
  if (!Number.isSafeInteger(post.tabId) || post.tabId < 0) throw new Error('没有负责此任务的发帖标签页。');
  const tab = await chrome.tabs.get(post.tabId);
  if (tab.windowId !== binding.data.windowId) {
    throw new Error('发帖标签页已离开绑定窗口。');
  }
  return tab;
}

async function withChooserTabActive(binding, post, choose) {
  const tab = await tabFor(binding, post);
  if (tab.active) return choose();
  const [previous] = await chrome.tabs.query({ windowId: tab.windowId, active: true });
  try {
    await chrome.tabs.update(tab.id, { active: true });
    if (!(await tabFor(binding, post)).active) throw new Error('无法切到发帖标签页进行系统选图。');
    return await choose();
  } finally {
    if (previous?.id !== undefined && previous.id !== tab.id) {
      const current = await tabFor(binding, post).catch(() => null);
      const earlier = await chrome.tabs.get(previous.id).catch(() => null);
      if (current?.active && earlier?.windowId === current.windowId) {
        await chrome.tabs.update(previous.id, { active: true }).catch(() => {});
      }
    }
  }
}

function runningSearch(data, tabId) {
  return data.task?.tabId === tabId && ['running', 'paused', 'hit', 'review', 'cooldown'].includes(data.state.status);
}

function preserveFrozenSearch(data, tab) {
  if (!data.onlyPostingSince || !runningSearch(data, tab.id) || data.frozenSearch) return;
  const url = facebookUrl(tab.url);
  if (url) {
    const searchUrl = ['scan', 'waitSearch', 'return', 'returnWait'].includes(data.task.phase) ? data.task.searchUrl : url.href;
    data.frozenSearch = { tabId: tab.id, url: searchUrl, message: data.state.message };
  }
}

function deferSearch(data, tabId) {
  if (!runningSearch(data, tabId)) return;
  data.task.postResumeUrl = data.task.searchUrl;
  data.task.pausedStatus = 'running';
  data.task.remaining = 20000;
  data.state.status = 'paused';
  data.state.message = '发帖草稿保留在当前页。处理后点击恢复，继续搜索。';
}

export async function restoreFrozenSearch(binding) {
  const { data } = binding;
  const checkpoint = data.frozenSearch;
  if (data.onlyPostingSince || data.post || !checkpoint) return false;
  const tab = await chrome.tabs.get(checkpoint.tabId).catch(() => null);
  if (tab?.pendingUrl && tab.pendingUrl !== tab.url && tab.pendingUrl !== checkpoint.url) return true;
  delete data.frozenSearch;
  if (!runningSearch(data, checkpoint.tabId) || tab?.windowId !== data.windowId) return true;
  if (!facebookUrl(tab.url) || !(isFacebookHome(tab.url) || tab.url === checkpoint.url ||
      tab.url === data.lastPostingUrl)) {
    deferSearch(data, checkpoint.tabId);
    return true;
  }
  if (data.task.postResumeUrl) return true;
  data.state.message = checkpoint.message;
  if (tab.url === checkpoint.url) return true;
  if (data.state.status === 'running' && ['profile', 'readDetails'].includes(data.task.phase)) {
    data.task.phase = 'profile';
    data.task.deadline = Date.now() + 20000;
    data.task.nextAt = Date.now() + 750;
  } else if (data.state.status === 'running' && data.task.phase === 'scan') {
    data.task.phase = 'waitSearch';
    data.task.deadline = Date.now() + 20000;
    data.task.nextAt = Date.now() + 450;
  }
  await chrome.tabs.update(tab.id, { url: checkpoint.url }).catch(() => deferSearch(data, tab.id));
  return true;
}

function continuousMode(binding) {
  return Boolean(binding.data.onlyPostingSince && binding.continuousBrowse && binding.postingEnabled);
}

function visibleFeedMedia(previous) {
  for (const article of document.querySelectorAll('article, [role="article"], [data-pagelet^="FeedUnit"]')) {
    for (const link of article.querySelectorAll('a[href]')) {
      const url = new URL(link.href, location.href);
      if (url.origin !== location.origin || url.href === previous) continue;
      const parts = url.pathname.split('/').filter(Boolean);
      const photo = (['photo','photo.php'].includes(parts[0]) && url.searchParams.has('fbid')) || parts.includes('photos');
      const video = parts.includes('videos') || parts[0] === 'reel' || (parts[0] === 'watch' && url.searchParams.has('v'));
      const rect = link.getBoundingClientRect();
      if ((!photo && !video) || rect.bottom < 48 || rect.top >= innerHeight || rect.width < 60 || rect.height < 60) continue;
      const title = (link.getAttribute('aria-label') || link.querySelector('img')?.alt || '').trim().slice(0,64);
      return {url:url.href, kind:photo ? '照片' : '视频', title};
    }
  }
  return null;
}

async function driveFeed(binding, save) {
  const { data } = binding;
  let tab;
  try {
    tab = await currentWorkTab(data.windowId);
  } catch (error) {
    data.state.message = error.message;
    return false;
  }
  await fitFeed(data, tab).catch(() => {});
  const view = data.mediaView;
  const target = tab.pendingUrl || tab.url;
  const path = facebookUrl(target)?.pathname || '';
  const mediaPage = /(?:^|\/)(?:photos?|photo\.php|videos?|watch|reels?)(?:\/|$)/i.test(path);
  if (view && view.tabId === tab.id) {
    if (binding.openPosts && Date.now() < view.until && (mediaPage || target === view.url || tab.status === 'loading')) {
      data.state.message = '正在查看首页' + view.kind + (view.title ? ' · ' + view.title : '');
      return true;
    }
    if (!isFacebookHome(target)) {
      data.state.message = '查看结束，正在返回 Facebook 首页。';
      if (!view.returnAt || Date.now() - view.returnAt > 8000) {
        view.returnAt = Date.now();
        await save(binding);
        await chrome.tabs.update(tab.id, { url: facebookHome });
      }
      return false;
    }
    if (tab.pendingUrl || tab.status === 'loading') {
      await recoverFeed(binding, tab, true).catch(() => false);
      data.state.message = '正在等待首页返回完成，已启用加载恢复。';
      return false;
    }
    delete data.mediaView;
    binding.nextMediaAt = Date.now() + 20000;
    binding.nextFeedAt = 0;
    await save(binding);
  }
  if (tab.status === 'loading') {
    const retry = isFacebookHome(tab.pendingUrl || tab.url)
      ? await recoverFeed(binding,tab,true).catch(() => false) : false;
    data.state.message = retry ? '首页正在加载，已触发鼠标上下滚动重试。' : '正在等待 Facebook 首页加载。';
    return false;
  }
  if (!isFacebookHome(tab.url)) {
    if (data.feedTabId !== tab.id || mediaPage) {
      preserveFrozenSearch(data, tab);
      data.feedTabId = tab.id;
      data.state.message = '正在打开当前标签页的 Facebook 首页。';
      await save(binding);
      await chrome.tabs.update(tab.id, { url: facebookHome });
    } else {
      data.state.message = '当前页不是 Facebook 首页，连续浏览已等待。';
    }
    return false;
  }
  if (data.feedTabId !== tab.id) {
    preserveFrozenSearch(data, tab);
    data.feedTabId = tab.id;
    await save(binding);
  }
  const time = Date.now();
  const scroll = (binding.nextFeedAt || 0) <= time;
  const [entry] = await feedOperation(() => chrome.scripting.executeScript({
    target: { tabId: tab.id }, func: readAndScrollFeed, args: [scroll], injectImmediately:true
  })).catch(() => [{result:'loading'}]);
  if (await recoverFeed(binding, tab, entry?.result === 'loading')) {
    data.state.message = '首页内容加载停滞，正在上下滚动重试。';
    return false;
  }
  if (entry?.result !== 'ready' && entry?.result !== 'scrolled') {
    data.state.message = '正在等待 Facebook 首页内容加载。';
    return false;
  }
  if (binding.openPosts && scroll && time >= (binding.nextMediaAt || 0) && binding.nextPostDue > time + 12000) {
    binding.nextMediaAt = time + 25000;
    const [found] = await feedOperation(() => chrome.scripting.executeScript({target:{tabId:tab.id}, func:visibleFeedMedia, args:[data.lastMediaUrl || ''], injectImmediately:true})).catch(() => []);
    if (found?.result) {
      const media = found.result;
      data.mediaView = {...media, tabId:tab.id, until:time + 10000};
      data.lastMediaUrl = media.url;
      await save(binding);
      await chrome.tabs.update(tab.id, {url:media.url});
      data.state.message = '正在打开首页' + media.kind;
      return true;
    }
  }
  if (scroll) binding.nextFeedAt = time + 6000;
  data.state.message = entry.result === 'scrolled' ? '已向下滚动 Facebook 首页。' : '正在浏览 Facebook 首页，等待下一次发帖时间。';
  return true;
}

async function inPage(binding, post, action, extra = {}) {
  const tab = await tabFor(binding, post);
  if (accountFromTab(tab) !== post.accountKey) throw new Error('已离开经过验证的个人主页。');
  const [response] = await chrome.scripting.executeScript({
    target: { tabId: tab.id, documentIds: [post.profileDocumentId] }, func: postingPage,
    args: [action, { profileUrl: post.profileUrl, jobId: post.id, ...extra }]
  });
  const result = response?.result;
  if (result?.invalid) throw new Error(result.invalid);
  return result;
}

export async function capturePostingNavigation(binding, details, phase, save) {
  const post = binding.data.post;
  if (details.frameId !== 0 || post?.phase !== 'identity' || post.tabId !== details.tabId) return;
  if (phase === 'before' && details.url === ownProfile && !post.navigation) {
    post.navigation = 'requested';
    await save(binding);
    return;
  }
  if (phase !== 'committed' || !post.navigation || post.profileDocumentId) return;
  if (details.url === ownProfile && post.navigation === 'requested') {
    post.navigation = 'alias-loaded';
  } else {
    const qualifiers = details.transitionQualifiers || [];
    const verified = post.navigation === 'requested' && qualifiers.includes('server_redirect') ||
      post.navigation === 'alias-loaded' && qualifiers.includes('client_redirect');
    const key = verified && accountFromTab({ url: details.url });
    if (!key || !details.documentId) {
      post.navigation = 'unverified';
    } else {
      post.profileDocumentId = details.documentId;
      post.redirectUrl = details.url;
    }
  }
  await save(binding);
}

function finish(post, event, message) {
  post.phase = 'report';
  post.report = { jobId: post.id, event, message };
}

async function waitForNavigation(binding, post, request, time, message = '正在等待 Facebook 页面加载。') {
  if (post.waitingMessage === message && (post.nextWaitingAt || 0) > time) return;
  await request(binding, 'post-event', { jobId: post.id, event: 'waiting', message });
  post.waitingMessage = message;
  post.nextWaitingAt = time + 25000;
}

async function report(binding, post, request, save) {
  await save(binding);
  let acknowledged = false;
  let resumedCycle = false;
  try {
    const result = await request(binding, 'post-event', post.report);
    resumedCycle = result?.resumeCycle === true;
    acknowledged = true;
  } catch (error) {
    if (error.httpStatus !== 409 && error.httpStatus !== 410) return;
    if (post.report.event === 'published') {
      // A rejected positive acknowledgement needs human reconciliation and the tab remains available.
      post.report.event = 'uncertain';
      post.report.message = '看到发布成功提示，但中控无法确认记录。请核对个人主页。';
      return;
    }
  }
  if (post.dedicatedTab) {
    const tab = Number.isInteger(post.tabId) && await tabFor(binding, post).catch(() => null);
    if (tab && !tab.active && (post.cancelled || (acknowledged && post.report.event === 'published'))) {
      await chrome.tabs.remove(tab.id).catch(() => {});
    }
  } else if (Number.isInteger(post.tabId)) {
    const tab = await tabFor(binding, post).catch(() => null);
    const skippedUpload = post.report.event === 'upload-failed' && acknowledged;
    if ((post.report.event === 'published' || skippedUpload || resumedCycle) && tab && accountFromTab(tab) === post.accountKey) {
      const { data } = binding;
      const continuous = continuousMode(binding);
      const search = runningSearch(data, tab.id) && !data.onlyPostingSince;
      const target = continuous ? facebookHome : search ? data.task.searchUrl : post.returnUrl;
      if (continuous) {
        data.feedTabId = tab.id;
        data.state.message = skippedUpload ? '图片未上传，已跳过本轮，正在返回 Facebook 首页。' : resumedCycle ? '本轮未收到发布确认，正在返回 Facebook 首页。' : '已发布，正在返回 Facebook 首页。';
      } else if (search) {
        data.task.phase = 'waitSearch';
        data.task.deadline = Date.now() + 20000;
        data.task.nextAt = Date.now() + 450;
      }
      if (tab.pendingUrl && tab.pendingUrl !== tab.url && tab.pendingUrl !== target) {
        deferSearch(data, tab.id);
      } else if (target && tab.url !== target && tab.pendingUrl !== target) {
        await chrome.tabs.update(tab.id, { url: target }).catch(() => deferSearch(data, tab.id));
      }
    } else if (post.usingTab) {
      deferSearch(binding.data, post.tabId);
    }
  }
  // On failure, preserve the current draft for inspection instead of navigating away from it.
  delete binding.data.post;
  await save(binding);
}

export async function drivePosting(binding, { request, requestImage, save, chooseFile = choosePostingFile }) {
  const { data } = binding;
  const time = Date.now();
  let post = data.post;
  if (!post) {
    if (binding.postingEnabled === false) return false;
    if (continuousMode(binding) && !(binding.nextPostDue && time >= binding.nextPostDue)) {
      const ready = await driveFeed(binding, save).catch(() => {
        data.state.message = '尚未读取到当前标签页的 Facebook 首页内容。';
        return false;
      });
      if (!ready) return false;
    }
    if ((binding.nextPostAt || 0) > time) return false;
    binding.nextPostAt = time + 8000;
    const available = await request(binding, 'post-next').catch(() => null);
    if (!available?.job) return false;
    delete data.mediaView;
      post = { ...available.job, phase: 'launch', deadline: time + 20000 };
    data.post = post;
    await save(binding);
  }
  if (post.phase === 'report') {
    await report(binding, post, request, save);
    return false;
  }
  if (binding.postingEnabled === false && post.phase !== 'verifying') {
    if (post.phase === 'nativeVerify') await inPage(binding, post, 'native-cleanup').catch(() => {});
    post.cancelled = true;
    finish(post, 'failed', '发帖计划已暂停。');
    await report(binding, post, request, save);
    return false;
  }
  try {
    switch (post.phase) {
      case 'launch': {
        const reuseTab = continuousMode(binding);
        const tab = reuseTab
          ? await currentWorkTab(data.windowId)
          : await chrome.tabs.create({ windowId: data.windowId, active: false, url: 'about:blank' });
        if (reuseTab && tab.status === 'loading') {
          await waitForNavigation(binding, post, request, time);
          break;
        }
        post.dedicatedTab = !reuseTab;
        if (reuseTab) {
          preserveFrozenSearch(data, tab);
          post.returnUrl = tab.url;
        }
        post.tabId = tab.id;
        post.usingTab = true;
        post.phase = 'identity';
        post.deadline = Date.now() + 45000;
        await save(binding);
        await chrome.tabs.update(tab.id, { url: ownProfile });
        break;
      }
      case 'identity': {
        const tab = await tabFor(binding, post);
        if (post.navigation === 'unverified') throw new Error('无法验证从「我的个人主页」发生的跳转。');
        if (tab.status === 'loading') {
          await waitForNavigation(binding, post, request, time);
          break;
        }
        const accountKey = tab.status === 'complete' && post.profileDocumentId && accountFromTab(tab);
        if (!accountKey) break;
        if (accountKey !== accountFromTab({ url: post.redirectUrl })) {
          throw new Error('当前个人主页与已验证的跳转结果不一致。');
        }
        const profileUrl = tab.url;
        const { job } = await request(binding, 'post-event', { jobId: post.id, event: 'identity', accountKey });
        if (!job && post.dedicatedTab) {
          if (!tab.active) await chrome.tabs.remove(tab.id).catch(() => {});
          delete data.post;
          await save(binding);
          return false;
        }
        if (!job) {
          const search = runningSearch(data, tab.id) && !data.onlyPostingSince;
          const target = continuousMode(binding) ? facebookHome : search ? data.task.searchUrl : post.returnUrl;
          if (search) {
            data.task.phase = 'waitSearch';
            data.task.deadline = Date.now() + 20000;
            data.task.nextAt = Date.now() + 450;
          }
          if (target && tab.url !== target) {
            await chrome.tabs.update(tab.id, { url: target }).catch(() => deferSearch(data, tab.id));
          }
          delete data.post;
          await save(binding);
          return true;
        }
        if (job.id !== post.id || !job.fileName || !allowedMime.has(job.mime)) {
          throw new Error('当前选中的图片格式无法确认。');
        }
        if (typeof job.caption !== 'string') throw new Error('请更新中控的配文组件并重新启动中控。');
        Object.assign(post, { fileName: job.fileName, mime: job.mime, caption: job.caption });
        post.accountKey = accountKey;
        post.profileUrl = profileUrl;
        data.lastPostingUrl = profileUrl;
        post.phase = 'open';
        post.deadline = time + 25000;
        break;
      }
      case 'open': {
        const result = await inPage(binding, post, 'open');
        if (!result?.ready) {
          if (result?.reason && post.openReason !== result.reason) {
            post.openReason = result.reason;
            await request(binding, 'post-event', { jobId: post.id, event: 'progress', message: result.reason }).catch(() => {});
          }
          break;
        }
        post.phase = 'media';
        post.deadline = time + 20000;
        await request(binding, 'post-event', { jobId: post.id, event: 'progress', message: '已打开弹窗，正在载入一张图片。' }).catch(() => {});
        break;
      }
      case 'media': {
        const result = await inPage(binding, post, 'open-media');
        if (result?.chooser) {
          const tab = await tabFor(binding, post);
          if (!tab.active && ['hit', 'review'].includes(data.state.status)) {
            post.foregroundDeadline ??= time + 120000;
            post.deadline = post.foregroundDeadline;
            post.mediaReason = '系统选图等待人工审核结束。也可手动切到发帖标签页。';
            await waitForNavigation(binding, post, request, time, post.mediaReason);
            break;
          }
          const selected = await request(binding, 'post-file-proof', { jobId: post.id });
          if (selected?.fileName !== post.fileName || selected?.mime !== post.mime ||
              !/^[0-9a-f]{64}$/.test(selected?.sha256 || '')) {
            throw new Error('中控返回的文件与这次选图任务不一致。');
          }
          const image = await requestImage(binding, post.id, post.mime);
          post.sha256 = selected.sha256;
          post.phase = 'nativeVerify';
          post.deadline = Date.now() + 20000;
          await save(binding);
          await request(binding, 'post-event', {
            jobId: post.id, event: 'progress', message: '正在定位照片按钮并加载一张图片。'
          }).catch(() => {});
          try {
            await withChooserTabActive(binding, post, () => chooseFile({
              binding, tabId: post.tabId, expectedUrl: post.profileUrl, image, fileName: post.fileName, mime: post.mime,
              open: async ({ click, locatePhoto }) => {
                let point = await inPage(binding, post, 'media-target');
                if (point?.region) {
                  const detected = await locatePhoto(point.region);
                  point = await inPage(binding, post, 'media-visual-target', detected);
                }
                if (!Number.isFinite(point?.x) || !Number.isFinite(point?.y)) {
                  throw new Error('未能核对发帖弹窗内的照片图标。');
                }
                await click({ x: point.x, y: point.y });
              },
              validate: async () => {
                const currentTab = await tabFor(binding, post);
                if (!currentTab.active) throw new Error('发帖标签页已切到后台。');
                const check = await inPage(binding, post, 'native-check');
                if (!check?.ready) throw new Error(check?.reason || '未能核对当前发帖弹窗。');
                const current = await request(binding, 'post-file-proof', { jobId: post.id });
                if (current?.fileName !== selected.fileName || current?.mime !== selected.mime ||
                    current?.sha256 !== selected.sha256) throw new Error('当前发帖任务或选中的图片已变化。');
                return true;
              }
            }));
            post.deadline = Date.now() + 13000;
            break;
          } catch (error) {
            if (error.code !== 'NO_FILE_CHOOSER' || !(await inPage(binding, post, 'native-inline'))?.ready) throw error;
          }
        } else if (!result?.ready) {
          if (result?.reason && post.mediaReason !== result.reason) {
            post.mediaReason = result.reason;
            await request(binding, 'post-event', { jobId: post.id, event: 'progress', message: result.reason }).catch(() => {});
          }
          break;
        }
        const image = await requestImage(binding, post.id, post.mime);
        const uploaded = await inPage(binding, post, 'upload', { image, fileName: post.fileName, mime: post.mime });
        if (!uploaded?.ready) throw new Error('未能装入选中的图片。');
        post.phase = 'configure';
        post.deadline = time + 60000;
        await request(binding, 'post-event', { jobId: post.id, event: 'progress', message: '已载入图片，正在核对公开受众。' }).catch(() => {});
        break;
      }
      case 'nativeVerify': {
        const result = await inPage(binding, post, 'native-uploaded', { fileName: post.fileName, sha256: post.sha256 });
        if (!result?.ready) break;
        post.phase = 'configure';
        post.deadline = Date.now() + 60000;
        await request(binding, 'post-event', { jobId: post.id, event: 'progress', message: '已核对随机选中的照片，正在设置公开受众。' }).catch(() => {});
        break;
      }
      case 'configure': {
        const result = await inPage(binding, post, 'configure');
        if (result?.uploadFailed) {
          finish(post, continuousMode(binding) ? 'upload-failed' : 'failed', result.reason);
          break;
        }
        if (!result?.ready) {
          if (result?.loading) {
            await waitForNavigation(binding, post, request, time,
              result.reason || '等待 Facebook 加载图片预览。');
          } else if (result?.reason && post.configureReason !== result.reason) {
            post.configureReason = result.reason;
            await request(binding, 'post-event', {
              jobId: post.id, event: 'progress', message: result.reason
            }).catch(() => {});
          }
          break;
        }
        const caption = post.caption || '';
        const prepared = await inPage(binding, post, 'ready', { caption });
        if (!prepared?.ready) break;

        // Persist this phase before asking the server. After restart this job can only be verified or reconciled.
        post.phase = 'verifying';
        post.deadline = time + 165000;
        await save(binding);
        try {
          await request(binding, 'post-event', { jobId: post.id, event: 'submitting', accountKey: post.accountKey, caption });
        } catch (error) {
          if (error.httpStatus === 403 || error.httpStatus === 422) {
            finish(post, 'failed', error.message);
          } else {
            finish(post, 'uncertain', '中控没有确认发布许可，请检查任务记录。');
          }
          break;
        }
        const submission = await inPage(binding, post, 'submit', { caption });
        if (!submission?.clicked) throw new Error('未收到发帖按钮的点击回执。');
        break;
      }
      case 'verifying': {
        const result = await inPage(binding, post, 'verify', {
          allowRetry: binding.postingEnabled === true && Date.now() < post.deadline - 15000
        });
        if (result?.published) finish(post, 'published', 'Facebook 已确认帖子发布。');
        else if ((result?.retryAt ?? null) !== (post.retryAt ?? null)) {
          const retryAt = result?.retryAt ?? null;
          await request(binding, 'post-event', { jobId: post.id, event: 'retry-status',
            retryAt, retryNumber: result?.retryNumber }).then(() => { post.retryAt = retryAt; }).catch(() => {});
        }
        break;
      }
      default:
        throw new Error('无法恢复发帖任务的操作阶段。');
    }

    if (post.phase !== 'report' && Date.now() >= post.deadline) {
      const hint = {
        identity: '未能打开并核对当前登录账号的个人主页。',
        open: post.openReason || '未能识别个人主页上的发帖入口。',
        media: post.mediaReason || '发帖弹窗已打开，但等待照片入口超时。',
        nativeVerify: 'Chrome 已开始选择照片，但未能核对弹窗收到的文件。',
        configure: post.configureReason ? `核对超时。 ${post.configureReason}` : '未能确认单张图片预览、公开受众和可用的发帖按钮。',
        verifying: '未看到 Facebook 明确的发布成功提示，请核对个人主页。'
      };
      if (post.phase === 'nativeVerify') await inPage(binding, post, 'native-cleanup').catch(() => {});
      finish(post, post.phase === 'verifying' ? 'uncertain' : 'failed', hint[post.phase] || '发帖准备超时。');
    }
  } catch (error) {
    if (post.phase === 'nativeVerify') await inPage(binding, post, 'native-cleanup').catch(() => {});
    finish(post, post.phase === 'verifying' ? 'uncertain' : 'failed', error.message);
  }
  await save(binding);
  if (post.phase === 'report') {
    await report(binding, post, request, save);
    return false;
  }
  return true;
}



