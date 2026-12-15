export async function boundFacebookTab(binding, tabId, homeOnly = false) {
  const data = binding?.data;
  if (!data || data.detached || !Number.isSafeInteger(data.windowId) ||
      !Number.isInteger(data.slot) || data.slot < 1 || data.slot > 12 ||
      !Number.isSafeInteger(tabId) || tabId < 0) throw new Error('当前任务没有有效的绑定窗口。');
  const tab = await chrome.tabs.get(tabId);
  if (tab.windowId !== data.windowId) throw new Error('标签页已移出绑定窗口，已停止操作。');
  for (const value of [tab.url, tab.pendingUrl].filter(Boolean)) {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !(url.hostname === 'facebook.com' || url.hostname.endsWith('.facebook.com')) ||
        (homeOnly && !['/', '/home.php'].includes(url.pathname))) {
      throw new Error('当前页面不在任务允许的 Facebook 范围内。');
    }
  }
  if (!tab.url) throw new Error('无法核对当前标签页地址。');
  return tab;
}
