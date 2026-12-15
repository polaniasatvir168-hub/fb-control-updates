import { feedOperation } from './feed-operation.js';
import { boundFacebookTab } from './window-scope.js';

function nudgeFeed(direction) {
  if (!['/', '/home.php'].includes(location.pathname)) return;
  const documentScroll = document.scrollingElement || document.documentElement;
  let element = document.querySelector('[role="feed"]') || document.querySelector('[role="main"], main');
  let scrolling = documentScroll;
  for (; element && element !== documentScroll; element = element.parentElement) {
    if (element.scrollHeight > element.clientHeight + 8 && /auto|scroll|overlay/.test(getComputedStyle(element).overflowY)) {
      scrolling = element;
      break;
    }
  }
  const distance = Math.max(120, Math.min(300, scrolling.clientHeight * .45));
  scrolling.scrollBy({top: direction === 'up' ? -distance : distance + 120, behavior:'instant'});
}

function wheelPosition() {
  const element = document.querySelector('[role="feed"],[role="main"],main');
  const box = element?.getBoundingClientRect();
  return {x:Math.max(1,Math.min(innerWidth - 2, box ? box.left + box.width / 2 : innerWidth / 2)),
    y:Math.max(1,Math.min(innerHeight - 2, innerHeight / 2)),
    delta:Math.max(90, Math.min(300, innerHeight * .45))};
}

async function wheel(binding, tabId, direction) {
  await boundFacebookTab(binding, tabId, true);
  const target = {tabId};
  let attached = false;
  try {
    const [result] = await feedOperation(() => chrome.scripting.executeScript({target,func:wheelPosition,injectImmediately:true}));
    const attachment = chrome.debugger.attach(target, '1.3');
    try { await feedOperation(() => attachment); }
    catch (error) {
      void attachment.then(() => chrome.debugger.detach(target)).catch(() => {});
      throw error;
    }
    attached = true;
    await boundFacebookTab(binding, tabId, true);
    await feedOperation(() => chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type:'mouseWheel', x:result.result.x, y:result.result.y,
      deltaX:0, deltaY:direction === 'up' ? -(result.result.delta || 180) * .6 : (result.result.delta || 300)
    }));
  } catch {
    await boundFacebookTab(binding, tabId, true);
    await feedOperation(() => chrome.scripting.executeScript({target,func:nudgeFeed,args:[direction],injectImmediately:true})).catch(() => {});
  } finally {
    if (attached) await feedOperation(() => chrome.debugger.detach(target)).catch(() => {});
  }
}

export async function recoverFeed(binding, tab, stalled) {
  await boundFacebookTab(binding, tab.id, true);
  const time = Date.now();
  const recovery = binding.data.feedRecovery ||= {tabId:tab.id};
  if (recovery.tabId !== tab.id) {
    binding.data.feedRecovery = {tabId:tab.id};
    return false;
  }
  if (!stalled) {
    delete recovery.stalledAt;
    recovery.attempts = 0;
    if (!recovery.downAt) return false;
  }
  if (recovery.downAt) {
    if (time < recovery.downAt) return true;
    await wheel(binding, tab.id, 'down');
    delete recovery.downAt;
    recovery.nextAt = time + 7000;
    return true;
  }
  recovery.stalledAt ||= time;
  if (time - recovery.stalledAt > 60000 && (recovery.attempts || 0) >= 3 &&
      time - (recovery.reloadedAt || 0) > 120000 &&
      /^https:\/\/(?:www\.)?facebook\.com\/(?:home\.php)?(?:[?#]|$)/.test(tab.pendingUrl || tab.url || '')) {
    await boundFacebookTab(binding, tab.id, true);
    await feedOperation(() => chrome.tabs.reload(tab.id));
    recovery.reloadedAt = time;
    recovery.stalledAt = time;
    recovery.attempts = 0;
    return true;
  }
  if (time - recovery.stalledAt < 6000 || time < (recovery.nextAt || 0)) return false;
  await wheel(binding, tab.id, 'up');
  recovery.attempts = (recovery.attempts || 0) + 1;
  recovery.downAt = time + 900;
  return true;
}
