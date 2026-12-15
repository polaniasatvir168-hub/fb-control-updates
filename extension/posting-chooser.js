import { facebookUrl, profileKey } from './profile-data.js';
import { boundFacebookTab } from './window-scope.js';

const busyTabs = new Set();

function samePage(url, expectedUrl) {
  const actual = facebookUrl(url);
  const expected = facebookUrl(expectedUrl);
  const key = profileKey(expectedUrl);
  return Boolean(key && actual && expected && actual.origin === expected.origin && profileKey(url) === key);
}

function chooserError(message, code) {
  return Object.assign(new Error(message), { code });
}

export function greenPhotoPoint(data, width, height, region) {
  const columns = [];
  for (let x = 0; x < width; x++) {
    const rows = [];
    for (let y = 0; y < height; y++) {
      const i = (y * width + x) * 4;
      if (data[i + 3] > 200 && data[i + 1] > 100 &&
          data[i + 1] > data[i] + 35 && data[i + 1] > data[i + 2] + 24) rows.push(y);
    }
    if (rows.length) columns.push({ x, rows });
  }
  const groups = [];
  for (const column of columns) {
    const last = groups.at(-1);
    if (last && column.x - last.at(-1).x <= 4 * width / region.width) last.push(column);
    else groups.push([column]);
  }
  const icons = groups.flatMap(group => {
    const left = group[0].x;
    const right = group.at(-1).x;
    const top = Math.min(...group.map(column => column.rows[0]));
    const bottom = Math.max(...group.map(column => column.rows.at(-1)));
    const count = group.reduce((total, column) => total + column.rows.length, 0);
    const cssWidth = (right - left + 1) * region.width / width;
    const cssHeight = (bottom - top + 1) * region.height / height;
    if (cssWidth < 7 || cssWidth > 36 || cssHeight < 7 || cssHeight > 36 ||
        count < 25 * width * height / (region.width * region.height)) return [];
    return [{ x: region.left + (left + right + 1) * region.width / (2 * width),
      y: region.top + (top + bottom + 1) * region.height / (2 * height) }];
  });
  return icons.length === 1 ? icons[0] : null;
}

export async function choosePostingFile({
  binding, tabId, expectedUrl, image, fileName, mime, open, validate,
  timeout = 12000
}) {
  if (!Number.isInteger(tabId) || tabId < 0 || !profileKey(expectedUrl) ||
      typeof image !== 'string' || !image.length || image.length > 11184812 || image.length % 4 !== 0 ||
      !/^[a-z0-9+/]+={0,2}$/i.test(image) ||
      typeof fileName !== 'string' || !fileName || /[\\/\x00-\x1f]/.test(fileName) ||
      !['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(mime) ||
      typeof open !== 'function' || typeof validate !== 'function' ||
      !Number.isInteger(timeout) || timeout < 1 || timeout > 45000) {
    throw new Error('选图任务缺少已验证的标签页或本地图片。');
  }
  await boundFacebookTab(binding, tabId);
  const api = chrome.debugger;
  if (!api?.attach) throw chooserError('Chrome 尚未授予扩展自动选图权限，请重新加载扩展。', 'CHOOSER_PERMISSION');
  if (busyTabs.has(tabId)) throw new Error('此发帖标签页已有一个选图任务。');
  busyTabs.add(tabId);

  const target = { tabId };
  let attachRequest;
  let attached = false;
  let interception = false;
  let root;
  let clicked = false;
  let clickCompleted = false;
  let assigning = false;
  let offered;
  let aborted;
  let cancel;
  let accept;
  const stopped = new Promise((_, reject) => { cancel = reject; });
  stopped.catch(() => {});
  const chooser = new Promise(resolve => { accept = resolve; });

  function abort(error) {
    if (aborted) return;
    aborted = error;
    cancel(error);
  }
  function awaitStep(operation) {
    if (aborted) throw aborted;
    return Promise.race([operation(), stopped]);
  }
  const send = (method, args = {}) => awaitStep(async () => {
    await boundFacebookTab(binding, tabId);
    return api.sendCommand(target, method, args);
  });
  const sameTab = source => source.tabId === tabId && !source.sessionId;

  function onEvent(source, method, details) {
    if (!sameTab(source) || !root || assigning) return;
    if (method === 'Page.frameNavigated' && details?.frame?.id === root.id && details.frame.loaderId !== root.loaderId) {
      abort(new Error('选图期间发帖标签页已重新加载。'));
    }
    if (method !== 'Page.fileChooserOpened' || !clicked) return;
    if (details?.frameId !== root.id) {
      abort(chooserError('照片选择器来自发帖页的其他框架，已停止自动选图。', 'CHOOSER_WRONG_FRAME'));
      return;
    }
    if (!['selectSingle', 'selectMultiple'].includes(details.mode) ||
        !Number.isInteger(details.backendNodeId) || details.backendNodeId <= 0) {
      abort(new Error('Chrome 已打开选图窗口，但未关联到可自动填入图片的上传控件。'));
      return;
    }
    if (offered && offered !== details.backendNodeId) {
      abort(new Error('发帖标签页同时打开了多个选图控件。'));
      return;
    }
    offered = details.backendNodeId;
    accept(offered);
  }

  function onDetach(source) {
    if (sameTab(source)) abort(new Error('Chrome 已取消发帖标签页的自动选图连接。'));
  }

  async function frame() {
    const tree = await send('Page.getFrameTree');
    const current = tree?.frameTree?.frame;
    if (!current?.id || !current.loaderId || !samePage(current.url, expectedUrl) ||
        (root && (root.id !== current.id || root.loaderId !== current.loaderId))) {
      throw new Error('发帖页已离开已验证的个人主页，已停止自动选图。');
    }
    return current;
  }

  async function click({ x, y }) {
    if (clicked || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) {
      throw new Error('无法核对照片按钮的位置。');
    }
    await frame();
    clicked = true;
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    clickCompleted = true;
  }

  async function locatePhoto(region) {
    const { left, top, width, height, scrollX, scrollY } = region;
    if (![left, top, width, height, scrollX, scrollY].every(Number.isFinite) ||
        left < 0 || top < 0 || width < 55 || width > 1000 || height < 22 || height > 165) {
      throw new Error('照片工具栏截图范围不符合预期。');
    }
    await frame();
    const { data } = await send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: false,
      clip: { x: left + scrollX, y: top + scrollY, width, height, scale: 1 }
    });
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), ch => ch.charCodeAt(0))], { type: 'image/png' }));
    try {
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const point = greenPhotoPoint(context.getImageData(0, 0, image.width, image.height).data, image.width, image.height, region);
      if (!point) throw new Error('未能在工具栏截图中唯一识别绿色照片图标。');
      return point;
    } finally {
      image.close();
    }
  }

  async function detach() {
    let limit;
    try {
      const cleanup = async () => {
        if (interception) await api.sendCommand(target, 'Page.setInterceptFileChooserDialog', { enabled: false }).catch(() => {});
      };
      await Promise.race([cleanup(), new Promise(resolve => { limit = setTimeout(resolve, 500); })]);
    } finally {
      clearTimeout(limit);
      const release = api.detach(target).catch(() => {}).finally(() => busyTabs.delete(tabId));
      let deadline;
      try {
        await Promise.race([release, new Promise(resolve => { deadline = setTimeout(resolve, 750); })]);
      } finally {
        clearTimeout(deadline);
      }
    }
  }

  const timer = setTimeout(() => {
    // Only this exact result permits callers to try a newly visible inline control.
    if (clickCompleted && !offered) {
      abort(chooserError('已点击照片图标，但 Chrome 未收到可自动填入图片的选图窗口。', 'NO_FILE_CHOOSER'));
    } else {
      abort(chooserError('连接或填写 Chrome 选图控件超时。', 'CHOOSER_TIMEOUT'));
    }
  }, timeout);
  api.onEvent.addListener(onEvent);
  api.onDetach.addListener(onDetach);
  try {
    await boundFacebookTab(binding, tabId);
    attachRequest = api.attach(target, '1.3').then(() => { attached = true; }).catch(() => {
      throw chooserError('无法连接 Chrome 自动选图。请确认扩展权限，并关闭该标签页的开发者工具。', 'CHOOSER_ATTACH_FAILED');
    });
    await awaitStep(() => attachRequest);
    await send('Page.enable');
    root = await frame();
    await send('Page.setInterceptFileChooserDialog', { enabled: true });
    interception = true;
    await awaitStep(() => open({ click, locatePhoto }));
    if (!clicked) throw new Error('没有找到可自动点击的照片图标。');
    const backendNodeId = await awaitStep(() => chooser);
    await frame();
    const world = await send('Page.createIsolatedWorld', { frameId: root.id, worldName: 'FB Control native upload' });
    const executionContextId = world?.executionContextId;
    if (!Number.isInteger(executionContextId)) throw new Error('Chrome 未能建立照片填入环境。');
    const node = await send('DOM.resolveNode', { backendNodeId, executionContextId });
    const objectId = node?.object?.objectId;
    if (!objectId) throw new Error('Chrome 找不到照片上传控件。');
    if (await awaitStep(() => validate()) !== true) throw new Error('发帖任务已停止或图片上传区已变化。');
    await frame();
    assigning = true;
    const filled = await send('Runtime.callFunctionOn', {
      objectId,
      returnByValue: true,
      arguments: [{ value: image }, { value: fileName }, { value: mime }],
      functionDeclaration: String.raw`function (encoded, name, type) {
        if (!(this instanceof HTMLInputElement) || this.type !== 'file' ||
            !this.isConnected || this.ownerDocument !== document || window !== window.top ||
            this.disabled || this.webkitdirectory || this.files?.length !== 0 ||
            (this.accept && !/image\/|\.(?:jpe?g|png|webp|gif|heic|heif|bmp|avif)\b/i.test(this.accept))) {
          return false;
        }
        const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
        const transfer = new DataTransfer();
        transfer.items.add(new File([bytes], name, { type }));
        this.files = transfer.files;
        if (this.files.length !== 1 || this.files[0].name !== name) return false;
        this.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        this.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        return true;
      }`
    });
    if (filled?.result?.value !== true) throw new Error('Chrome 返回的控件不是可用的空照片上传框，或图片填入失败。');
    return { selected: true };
  } finally {
    clearTimeout(timer);
    api.onEvent.removeListener(onEvent);
    api.onDetach.removeListener(onDetach);
    if (attached) await detach();
    else if (attachRequest) void attachRequest.then(detach, () => busyTabs.delete(tabId));
    else busyTabs.delete(tabId);
  }
}
