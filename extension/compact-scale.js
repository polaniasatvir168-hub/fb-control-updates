import { facebookUrl } from './profile-data.js';

export async function restoreScale(data) {
  const prior = data.compactScale;
  if (!prior) return;
  const tab = await chrome.tabs.get(prior.id).catch(() => null);
  if (tab && tab.windowId === data.windowId && facebookUrl(tab.url)) {
    const settings = await chrome.tabs.getZoomSettings(tab.id);
    if (settings.scope === 'per-tab' && Math.abs(await chrome.tabs.getZoom(tab.id) - prior.applied) < .005) {
      await chrome.tabs.setZoom(tab.id, prior.original);
      if (prior.scope === 'per-origin') {
        await chrome.tabs.setZoomSettings(tab.id, { mode: 'automatic', scope: prior.scope });
      }
    }
  }
  delete data.compactScale;
}

export async function fitFeed(data, tab) {
  const url = facebookUrl(tab.url);
  if (data.compactScale && data.compactScale.id !== tab.id) await restoreScale(data);
  if (tab.windowId !== data.windowId || !url || tab.pendingUrl || !tab.height) return;
  if (!/^\/(?:home\.php|reels?|watch|videos?)?(?:\/|$)/i.test(url.pathname) || tab.height >= 420) {
    await restoreScale(data);
    return;
  }
  const settings = await chrome.tabs.getZoomSettings(tab.id);
  if (settings.mode !== 'automatic') return;
  const zoom = await chrome.tabs.getZoom(tab.id);
  if (data.compactScale && settings.scope === 'per-tab') return;
  delete data.compactScale;
  if (tab.height / zoom >= 360) return;
  const applied = Math.max(.5, Math.floor(tab.height / 380 * 20) / 20);
  if (zoom <= applied) return;
  await chrome.tabs.setZoomSettings(tab.id, { mode: 'automatic', scope: 'per-tab' });
  try {
    await chrome.tabs.setZoom(tab.id, applied);
    data.compactScale = { id: tab.id, original: zoom, scope: settings.scope, applied };
  } catch (error) {
    await chrome.tabs.setZoomSettings(tab.id, { mode: 'automatic', scope: settings.scope });
    throw error;
  }
}

