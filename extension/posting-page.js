// Runs in the extension's isolated world in the dedicated publishing tab.
export async function postingPage(action, options = {}) {
  const tidy = value => String(value || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  const clickable = 'button, [role="button"], [role="radio"], [role="switch"], [role="option"], [role="menuitem"], [role="menuitemradio"], input[type="checkbox"]';
  const photo = /^(?:(?:(?:添加|新增)\s*)?(?:照片|相片)(?:\s*(?:\/|或|和)\s*(?:视频|視訊|影片))?|(?:Add )?Photo(?:\s*\/\s*video)?|Foto(?:\s*\/\s*Video)?)$/i;
  const mediaCaption = /^(?:添加更多内容|添加更多內容|新增更多內容|新增到貼文|Add to your post|Add to post|Zu deinem Beitrag hinzufügen)$/i;
  const share = /^(?:(?:[^,，\n.!?]{1,85},\s*)?分享(?:你的|您的)?新[鲜鮮]事(?:吧)?[.!?。]*|在想些什么[?？]?|在想些什麼[?？]?|What.s on your mind[?,]?.*|Was machst du gerade\??)$/i;
  const composerName = /^(?:发帖|發帖|發文|發佈貼文|创建帖子|建立貼文|Create (?:a )?post|Beitrag erstellen)$/i;
  const publish = /^(?:发帖|發佈|發布|發文|发布|Post|Publish|Veröffentlichen|Posten)$/i;
  const audienceName = /^(?:受众|帖子受众|贴文受众|貼文分享對象|貼文的分享對象|選擇分享對象|选择分享对象|选择受众|Post audience|Select audience|Zielgruppe des Beitrags|Zielgruppe auswählen)$/i;
  const audienceDone = /^(?:完成|保存|保存更改|储存|儲存|确定|確認|确认|確定|Save|Done|OK|Confirm|Fertig|Speichern|Bestätigen)$/i;
  const publicName = /^(?:公开|公開|Public|Öffentlich)$/i;
  const otherAudience = /^(?:好友|朋友|仅限自己|只限本人|只限自己|Friends|Only me|Freunde|Nur ich)$/i;
  const aiDisclosureTitle = /^(?:标记你的内容|標記你的內容|Label your content|Kennzeichne deine Inhalte)$/i;
  const aiDisclosureDone = /^(?:知道了|我知道了|了解了|Got it|Understood|Verstanden)$/i;
  const done = /^(?:完成|保存|储存|儲存|Save|Done|Fertig|Speichern)$/i;
  const success = /^(?:(?:你的)?(?:帖子|貼文|贴文)(?:已|已成功)(?:发布|發布|發佈|發表)|(?:已|已成功)(?:发布|發布|發佈|發表)(?:帖子|貼文|贴文)|(?:Your )?post (?:has been |was |is now )?(?:published|shared)|(?:Dein )?Beitrag (?:wurde )?veröffentlicht)[.!。！]?(?:\s+(?:查看帖子|查看貼文|View post|Beitrag ansehen))?$/i;
  const alertSelector = '[role="alert"], [role="status"], [aria-live="assertive"], [aria-live="polite"]';

  function visible(element) {
    if (!element?.isConnected || element.closest('[hidden], [aria-hidden="true"]')) return false;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return box.width > 0 && box.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }
  function labels(element) {
    const own = tidy(element.getAttribute('aria-label'));
    const referenced = tidy((element.getAttribute('aria-labelledby') || '').split(/\s+/)
      .map(id => document.getElementById(id)?.innerText || '').join(' '));
    const lines = String(element.innerText || '').split(/\r?\n/).map(tidy).filter(Boolean);
    const nativeLabel = Array.from(element.labels || []).map(label => tidy(label.innerText)).join(' ');
    return [own, referenced, lines.join(' '), lines[0], tidy(element.getAttribute('title')), nativeLabel].filter(Boolean);
  }
  function controls(scope, expression) {
    const matches = Array.from(scope.querySelectorAll(clickable)).filter(element =>
      visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true' &&
      labels(element).some(label => expression.test(label))
    );
    return matches.filter(element => !matches.some(other => other !== element && other.contains(element)));
  }
  function one(scope, expression) {
    const list = controls(scope, expression);
    return list.length === 1 ? list[0] : null;
  }
  function photoInput(scope) {
    const files = [...scope.querySelectorAll('input[type="file"]')].filter(input => !input.disabled);
    const photos = files.filter(input => /image\/|\.(?:jpe?g|png|webp|gif)\b/i.test(input.accept));
    if (photos.length === 1) return photos[0];
    return !photos.length && files.length === 1 && !files[0].accept ? files[0] : null;
  }
  function photoToolbarButton(scope) {
    const selector = 'button, [role="button"], [role="menuitem"], [tabindex], label[for]';
    const captions = [...scope.querySelectorAll('span, div, p, [aria-label]')].filter(node =>
      visible(node) && (mediaCaption.test(tidy(node.getAttribute('aria-label'))) ||
      mediaCaption.test(tidy(node.innerText)))
    );
    function green(icon) {
      const style = getComputedStyle(icon);
      const positive = style.getPropertyValue('--filter-positive').trim();
      return (positive && positive !== 'none' && style.filter === positive) ||
        /var\(--filter-positive\)/i.test(icon.getAttribute('style') || '') ||
        [style.color, style.fill, style.backgroundColor].some(value => {
          const match = /^rgba?\(\s*(\d+),\s*(\d+),\s*(\d+)/.exec(value);
          return match && Number(match[2]) > Number(match[1]) + 35 && Number(match[2]) > Number(match[3]) + 20;
        });
    }
    for (const label of captions) {
      const captionBox = label.getBoundingClientRect();
      for (let row = label, level = 0; row && row !== scope && level < 10; row = row.parentElement, level++) {
        const candidates = [...row.querySelectorAll(selector)].filter(button =>
          !button.contains(label) && visible(button) && !button.disabled && button.getAttribute('aria-disabled') !== 'true'
        );
        const buttons = candidates.filter(button => !candidates.some(other => other !== button && other.contains(button)));
        if (buttons.length < 3) continue;
        const named = buttons.filter(button => labels(button).some(value => photo.test(value)) ||
          [...button.querySelectorAll('[aria-label], [title], svg title, img[alt]')].some(icon =>
            [...labels(icon), tidy(icon.getAttribute('alt')), tidy(icon.textContent)].some(value => photo.test(value))
          ));
        if (named.length === 1) return named[0];
        const icons = buttons.filter(button => !labels(button).length &&
          [button, ...button.querySelectorAll('i, svg, svg *, img, span')].some(green));
        if (icons.length === 1 && icons[0] === buttons[0]) return icons[0];
        if (buttons.length === 6) {
          const ordered = buttons.map(button => ({ button, box: button.getBoundingClientRect() }))
            .sort((a, b) => a.box.left - b.box.left);
          const first = ordered[0];
          if (first.box.left > captionBox.left && !labels(first.button).length &&
              ordered.every(({ button, box }) => button.querySelector('i, svg, img, [style*="background"]') &&
                Math.abs((box.top + box.bottom) - (first.box.top + first.box.bottom)) <= 16)) {
            return first.button;
          }
        }
      }
    }
    return null;
  }
  function photoToolbarRegion(scope) {
    const dialog = scope.getBoundingClientRect();
    for (const text of scope.querySelectorAll('span, strong, div, p')) {
      if (!visible(text) || !mediaCaption.test(tidy(text.innerText))) continue;
      for (let row = text.parentElement; row && row !== scope; row = row.parentElement) {
        let box = row.getBoundingClientRect();
        if (box.width < dialog.width * .68 || box.height < 30 || box.height > 100) continue;
        row.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        box = row.getBoundingClientRect();
        const left = Math.ceil(Math.max(0, box.left + box.width * .34));
        const top = Math.ceil(Math.max(0, box.top + 2));
        const width = Math.floor(Math.min(innerWidth, box.right - 2)) - left;
        const height = Math.floor(Math.min(innerHeight, box.bottom - 2)) - top;
        if (width < 55 || height < 22) continue;
        return { row, left, top, width, height, scrollX, scrollY };
      }
    }
    const [submit, ...other] = publishControls(scope);
    if (!submit || other.length) return null;
    submit.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    const box = scope.getBoundingClientRect();
    const bottom = Math.floor(Math.min(innerHeight, submit.getBoundingClientRect().top - 2));
    const left = Math.ceil(Math.max(0, box.left + box.width * .34));
    const top = Math.ceil(Math.max(0, box.top + box.height * .33, bottom - 165));
    const width = Math.floor(Math.min(innerWidth, box.right - 3)) - left;
    const height = bottom - top;
    return width >= 55 && height >= 22 ? { row: scope, left, top, width, height, scrollX, scrollY } : null;
  }
  function exactTitle(scope, expression) {
    return expression.test(tidy(scope.getAttribute('aria-label'))) ||
      (scope.getAttribute('aria-labelledby') || '').split(/\s+/).some(id => {
        const title = document.getElementById(id);
        return visible(title) && expression.test(tidy(title.innerText));
      }) ||
      Array.from(scope.querySelectorAll('h1,h2,h3,h4,h5,h6,[role="heading"]')).some(element =>
        visible(element) && expression.test(tidy(element.innerText))
      );
  }
  function publishControls(dialog) {
    const matches = [...dialog.querySelectorAll('button, [role="button"]')].filter(element =>
      visible(element) && labels(element).some(label => publish.test(label))
    );
    return matches.filter(element => !matches.some(other => element !== other && other.contains(element)));
  }
  function isComposer(dialog) {
    if (!publishControls(dialog).length) return false;
    if (exactTitle(dialog, composerName)) return true;
    const top = dialog.getBoundingClientRect().top;
    const elements = [...dialog.querySelectorAll('div, span, p')];
    if (elements.some(element =>
      !element.closest(clickable) && visible(element) &&
      element.getBoundingClientRect().top - top < 100 && composerName.test(tidy(element.innerText))
    )) return true;
    return elements.some(element => visible(element) && mediaCaption.test(tidy(element.innerText))) &&
      [...dialog.querySelectorAll('[contenteditable="true"], [role="textbox"]')].some(visible);
  }
  function opener(expressions) {
    const selector = `${clickable}, [tabindex="0"], [role="textbox"]`;
    const excluded = 'article, [role="article"], nav, [role="navigation"], [role="complementary"], aside';
    function inStories(element) {
      for (let node = element; node; node = node.parentElement) {
        if (/^(?:(?:创建|建立)?(?:快拍|限時動態|限时动态)|(?:Create )?Stor(?:y|ies))$/i.test(tidy(node.getAttribute('aria-label')))) {
          return true;
        }
        if (node.matches('main, [role="main"]')) break;
      }
      return false;
    }
    const entries = [...document.querySelectorAll(selector)].filter(element =>
      element.closest('main, [role="main"]') && !element.closest(excluded) && !inStories(element) &&
      visible(element) && !element.disabled && element.getAttribute('aria-disabled') !== 'true'
    );
    for (const expression of expressions) {
      const matches = entries.filter(element => labels(element).some(value => expression.test(value)));
      const unique = matches.filter(element => !matches.some(parent => parent !== element && parent.contains(element)));
      if (unique.length === 1) return { button: unique[0], isShare: expression === share };
    }
    return null;
  }
  function controlState(button) {
    return button.getAttribute('aria-checked') ?? button.getAttribute('aria-pressed') ??
      button.getAttribute('aria-selected') ?? (button.type === 'checkbox' ? String(button.checked) : null);
  }
  function previews(dialog) {
    const sources = new Set();
    for (const image of dialog.querySelectorAll('img')) {
      if (visible(image) && image.complete && image.naturalWidth > 0 && /^(?:blob:|data:image\/)/i.test(image.src)) {
        sources.add(image.src);
      }
    }
    for (const element of dialog.querySelectorAll('[style*="blob:"], [style*="data:image/"]')) {
      const source = getComputedStyle(element).backgroundImage.match(/^url\(["']?((?:blob:|data:image\/)[^"']+)["']?\)$/i);
      if (source && visible(element)) sources.add(source[1]);
    }
    return [...sources];
  }
  function alertTexts() {
    return Array.from(document.querySelectorAll(alertSelector)).filter(visible).flatMap(element =>
      String(element.innerText || '').split(/\r?\n/).map(tidy).filter(Boolean)
    );
  }
  function onSamePage(expected) {
    if (!expected) return false;
    const target = new URL(expected);
    const actual = new URL(location.href);
    const path = url => url.pathname.replace(/\/+$/, '').toLowerCase();
    return actual.origin === target.origin && path(actual) === path(target) &&
      (path(actual) !== '/profile.php' || actual.searchParams.get('id') === target.searchParams.get('id'));
  }

  function hasAttachment(dialog) {
    return previews(dialog).length > 0 ||
      [...dialog.querySelectorAll('input[type="file"]')].some(input => input.files?.length);
  }

  if (!onSamePage(options.profileUrl)) return { invalid: '发布标签页已离开已验证的个人主页。' };
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).filter(visible);
  const completeDialogs = dialogs.filter(isComposer);
  const composers = completeDialogs.filter(dialog =>
    !completeDialogs.some(child => child !== dialog && dialog.contains(child))
  );
  const composer = composers.length === 1 ? composers[0] : null;
  const markerKey = '__fbControlScheduledPost';
  const marker = globalThis[markerKey];
  const matching = marker?.jobId === options.jobId;
  const auxiliary = dialogs.filter(dialog => dialog !== composer && !dialog.contains(composer) &&
    !(composer?.contains(dialog) && exactTitle(dialog, composerName) && !publishControls(dialog).length));

  function clearNativeCapture() {
    if (marker.nativeCapture) {
      document.removeEventListener('input', marker.nativeCapture, true);
      document.removeEventListener('change', marker.nativeCapture, true);
      delete marker.nativeCapture;
    }
    delete marker.nativeFiles;
    delete marker.nativeInitiated;
    delete marker.visualRow;
  }

  function captureNativeFiles() {
    marker.nativeCapture = event => {
      if (!(event.target instanceof HTMLInputElement) || event.target.type !== 'file') return;
      const files = [...(event.target.files || [])];
      if (files.length) marker.nativeFiles = files;
    };
    document.addEventListener('input', marker.nativeCapture, true);
    document.addEventListener('change', marker.nativeCapture, true);
  }

  function clickSetting(option, scope, save = one(scope, done)) {
    if (controlState(option) === 'true' && save && !marker.savedSetting) {
      marker.savedSetting = true;
      save.click();
    } else if (controlState(option) !== 'true' && !marker.selectedSetting) {
      marker.selectedSetting = true;
      option.click();
    }
  }

  function hasDialogTitle(dialog, pattern) {
    if (exactTitle(dialog, pattern)) return true;
    const top = dialog.getBoundingClientRect().top;
    return [...dialog.querySelectorAll('div, span, p')].some(element =>
      visible(element) && element.getBoundingClientRect().top - top < 85 &&
      pattern.test(tidy(element.innerText))
    );
  }

  function configureSetting() {
    if (marker.settingsDialog === 'audience') {
      const scopes = auxiliary.filter(dialog => hasDialogTitle(dialog, audienceName)).flatMap(scope => {
        const option = one(scope, publicName);
        return option ? [{ scope, option, confirm: one(scope, audienceDone) }] : [];
      });
      const options = new Set(scopes.map(item => item.option));
      const confirms = new Set(scopes.map(item => item.confirm).filter(Boolean));
      if (options.size > 1 || confirms.size > 1) return { wait: true, reason: '出现多个不同的公开受众选项。' };
      const selection = scopes.find(item => item.confirm) || scopes[0];
      if (selection) clickSetting(selection.option, selection.scope, selection.confirm);
      else if (composer && !auxiliary.length && marker.selectedSetting && one(composer, publicName)) {
        marker.settingsDialog = null;
        marker.selectedSetting = marker.savedSetting = false;
      }
    }
    return { wait: true, reason: '正在等待公开受众设置完成。' };
  }

  if (action === 'verify') {
    if (!matching || !marker.clicked) return { wait: true };
    for (const message of alertTexts()) {
      if (success.test(message) && !marker.oldMessages.includes(message)) marker.confirmed = true;
    }
    if (marker.confirmed || !composer) {
      marker.submissionProgressed = true;
      return { published: Boolean(marker.confirmed) && composers.length === 0 };
    }
    const button = one(composer, publish);
    const busy = composer.closest('[aria-busy="true"]') ||
      [...composer.querySelectorAll('[role="progressbar"], [aria-busy="true"]')].some(visible);
    if (composer !== marker.submittedComposer || !button || busy || auxiliary.length) {
      marker.submissionProgressed = true;
    }
    const retries = marker.retryCount || 0;
    const delay = retries ? 60000 : 20000;
    if (!options.allowRetry || retries >= 2 || marker.submissionProgressed ||
        !Number.isFinite(marker.clickedAt) || Date.now() - marker.clickedAt < delay) {
      return { published: false, ...(!marker.submissionProgressed && options.allowRetry && retries < 2 &&
        Number.isFinite(marker.clickedAt) ? { retryAt: marker.clickedAt + delay, retryNumber: retries + 1 } : {}) };
    }
    const currentPreview = previews(composer);
    const audience = one(composer, publicName);
    if (currentPreview.length !== 1 || currentPreview[0] !== marker.preview ||
        !audience || labels(audience).some(label => otherAudience.test(label)) ||
        composer.querySelector('[contenteditable="true"]')?.innerText !== marker.submittedText) {
      return { published: false };
    }
    marker.retryCount = retries + 1;
    marker.clickedAt = Date.now();
    button.click();
    return { retried: true, ...(marker.retryCount === 1 ? { retryAt: marker.clickedAt + 60000, retryNumber: 2 } : {}) };
  }

  if (action === 'open') {
    if (matching && composer) return { ready: true };
    if (matching && !dialogs.length && marker.tryPhotoAt && Date.now() >= marker.tryPhotoAt) {
      marker.tryPhotoAt = null;
      const alternate = opener([photo]);
      if (alternate && alternate.button !== marker.openedBy) {
        alternate.button.click();
        return { clicked: true, reason: '正在尝试「照片/视频」入口。' };
      }
    }
    if (matching) return { wait: true, reason: dialogs.length
      ? '入口已点击，但未识别到发帖弹窗标题。'
      : '入口已点击，尚未检测到发帖弹窗。' };
    if (composers.length || dialogs.length) return { invalid: '发布标签页已有弹窗。' };
    const entry = opener([share, photo]);
    if (!entry) return { wait: true, reason: '个人主页上未找到唯一的「分享新鲜事」或「照片/视频」入口。' };
    globalThis[markerKey] = {
      jobId: options.jobId, added: false, openedBy: entry.button,
      tryPhotoAt: entry.isShare ? Date.now() + 4000 : null
    };
    entry.button.click();
    return { clicked: true, reason: '入口已点击，正在等待发帖弹窗。' };
  }

  if (!matching) return { invalid: '无法核对发帖窗口的当前操作。' };
  if (action === 'native-cleanup') {
    clearNativeCapture();
    return { ready: true };
  }
  if (action === 'native-check') {
    if (!marker.nativeCapture) return { reason: '选图监听已失效，请重新启用计划。' };
    if (marker.nativeFiles || marker.added || (composer && hasAttachment(composer))) {
      return { reason: '发帖弹窗已有附件，已暂停填图。' };
    }
    if (!marker.nativeInitiated) return { reason: '未能核对照片图标的自动点击目标。' };
    return { ready: true };
  }
  if (action === 'configure') {
    const disclosures = dialogs.filter(dialog => hasDialogTitle(dialog, aiDisclosureTitle));
    if (disclosures.length) {
      const buttons = new Set(disclosures.map(dialog => one(dialog, aiDisclosureDone)).filter(Boolean));
      if (buttons.size !== 1) return { wait: true, reason: '无法唯一确认「标记你的内容」弹窗中的「知道了」。' };
      const [confirm] = buttons;
      if (marker.disclosureConfirm !== confirm) {
        marker.disclosureConfirm = confirm;
        confirm.click();
      }
      return { wait: true, reason: '正在关闭「标记你的内容」弹窗。' };
    }
    marker.disclosureConfirm = null;
    if (marker.settingsDialog) return configureSetting();
  }
  if (!composer) return { wait: true, reason: composers.length > 1
    ? '发现多个完整发帖弹窗，无法确认本次选图目标。'
    : '发帖弹窗没有保留可确认的「发帖」按钮及编辑区。' };

  if (action === 'configure' && !marker.clicked && [...composer.querySelectorAll('div, span, p, [role="alert"]')]
    .some(node => visible(node) && !node.closest('[contenteditable="true"]') &&
      /^(?:(?:你的|您的)?文件(?:无法|無法)上传|(?:你的|您的)?檔案無法上傳|(?:Your file|This file) (?:couldn.t|could not|can.t) be uploaded)(?:\s*[:：。.!]|$)/i.test(tidy(node.innerText)))) {
    return { uploadFailed: true, reason: 'Facebook 提示文件无法上传。' };
  }

  if (action === 'open-media') {
    if (hasAttachment(composer)) return { invalid: '发帖弹窗已有附件，请重新开始。' };
    if (photoInput(composer)) return { ready: true };
    return { chooser: true };
  }

  if (action === 'media-target') {
    if (hasAttachment(composer) || marker.added || marker.nativeCapture) {
      return { invalid: '发帖弹窗已有附件或选图操作。' };
    }
    const button = one(composer, photo) || photoToolbarButton(composer);
    if (!button) {
      const region = photoToolbarRegion(composer);
      if (!region) return { invalid: '已找到发帖弹窗，但「发帖」按钮上方没有可截取的照片工具栏区域。' };
      const { row, ...screen } = region;
      marker.visualRow = row;
      return { region: screen };
    }
    button.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    const box = button.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !button.contains(hit)) return { invalid: '照片图标被页面上的其他控件遮挡。' };
    captureNativeFiles();
    marker.nativeInitiated = true;
    return { x, y };
  }

  if (action === 'media-visual-target') {
    const { x, y } = options;
    const hit = document.elementFromPoint(x, y);
    if (!hit || !marker.visualRow?.contains(hit) || !composer.contains(hit) ||
        hasAttachment(composer) || marker.added || marker.nativeCapture) {
      return { invalid: '截图中的照片图标位置已变化。' };
    }
    const labeled = hit.closest('button, [role="button"], [aria-label], [title]');
    if (labeled && labels(labeled).some(value => /标记|打卡|位置|心情|活动|贴图|GIF|location|tag|feeling/i.test(value))) {
      return { invalid: '截图定位到的是其他工具栏按钮。' };
    }
    captureNativeFiles();
    marker.nativeInitiated = true;
    return { x, y };
  }

  if (action === 'native-inline') {
    if (marker.nativeFiles || marker.added || hasAttachment(composer)) {
      return { invalid: '检测到其他附件，已暂停这次发帖。' };
    }
    clearNativeCapture();
    return { ready: Boolean(photoInput(composer)) };
  }

  if (action === 'native-uploaded') {
    const captured = marker.nativeFiles || [...(photoInput(composer)?.files || [])];
    if (!captured.length) return { wait: true };
    if (!marker.nativeCapture || captured.length !== 1 || captured[0].name !== options.fileName) {
      return { invalid: '实际选中的照片与中控任务不一致。' };
    }
    const bytes = await captured[0].arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const hex = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
    if (hex !== options.sha256 || (marker.nativeFiles && marker.nativeFiles !== captured)) {
      return { invalid: '所选照片内容已变化，已暂停本次发帖。' };
    }
    clearNativeCapture();
    marker.added = true;
    return { ready: true };
  }

  if (action === 'upload') {
    if (marker.added) return { ready: true };
    const input = photoInput(composer);
    if (!input || previews(composer).length || input.files?.length) {
      return { invalid: '发帖弹窗已有附件，或照片上传控件已变化。' };
    }
    const bytes = Uint8Array.from(atob(options.image), value => value.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], options.fileName, { type: options.mime }));
    input.files = transfer.files;
    marker.added = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    return { ready: true };
  }

  if (!marker.added) return { invalid: '无法确认已加载本次选中的照片。' };
  const preview = previews(composer);
  if (!preview.length && !marker.preview) {
    const loading = composer.getAttribute('aria-busy') === 'true' ||
      [...composer.querySelectorAll('[role="progressbar"], [aria-busy="true"]')].some(visible);
    return { wait: true, loading, reason: '正在等待 Facebook 生成单张图片预览。' };
  }
  if (preview.length !== 1 || (marker.preview && preview[0] !== marker.preview)) {
    return { invalid: '照片预览已变化，或检测到多张照片。' };
  }
  marker.preview = preview[0];
  const publicButton = one(composer, publicName);
  const publicSelected = publicButton && !labels(publicButton).some(label => otherAudience.test(label));
  const safeToPost = publicSelected && !auxiliary.length && !marker.settingsDialog;

  if (action === 'configure') {
    if (safeToPost && one(composer, publish)) return { ready: true };
    if (auxiliary.length) return { wait: true, reason: '发帖上方还有一个未识别的弹窗。' };
    if (!publicSelected) {
      const audience = one(composer, otherAudience);
      if (!audience) return { wait: true, reason: '无法读取当前公开受众设置。' };
      marker.settingsDialog = 'audience';
      audience.click();
    }
    return { wait: true, reason: publicSelected ? '已确认公开受众，正在等待发帖按钮可用。' : '正在设置公开受众。' };
  }

  const post = safeToPost && one(composer, publish);
  if (!post) return { invalid: '发帖前未能再次确认公开受众和发帖按钮。' };
  if (options.caption) {
    const editors = [...composer.querySelectorAll('[contenteditable="true"]')].filter(visible);
    if (editors.length !== 1) return { invalid: '无法确定配文输入框。' };
    const editor = editors[0];
    if (editor.innerText.trim() !== options.caption) {
      if (action !== 'ready' || editor.innerText.trim()) return { invalid: '输入框文字与照片配文不一致。' };
      editor.focus();
      document.execCommand('insertText', false, options.caption);
      await new Promise(resolve => setTimeout(resolve, 100));
      if (editor.innerText.trim() !== options.caption) return { invalid: '照片配文写入失败。' };
    }
  }
  if (action === 'ready') return { ready: true };
  if (action !== 'submit' || marker.clicked) return { invalid: '发帖操作已经执行或状态发生变化。' };

  marker.oldMessages = alertTexts();
  const observe = new MutationObserver(() => {
    if (alertTexts().some(message => success.test(message) && !marker.oldMessages.includes(message))) {
      marker.confirmed = true;
      observe.disconnect();
    }
  });
  observe.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['role', 'aria-live', 'hidden', 'aria-hidden'] });
  setTimeout(() => observe.disconnect(), 170000);
  marker.clicked = true;
  marker.clickedAt = Date.now();
  marker.submittedComposer = composer;
  marker.submittedText = composer.querySelector('[contenteditable="true"]')?.innerText;
  post.click();
  return { clicked: true };
}

