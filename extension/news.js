// Executed in the isolated world of the dedicated news tab.
// scanNews is injected with chrome.scripting.executeScript({func: scanNews}),
// so it must stay self-contained: no imports, no closure variables.
export function scanNews(job, phase) {
  const norm = s => String(s || '').trim().replace(/\s+/g, ' ')
  const visible = e => {
    if (!e.getClientRects().length) return false
    const style = getComputedStyle(e)
    return style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'
  }
  const dialogs = () => [...document.querySelectorAll('[role=dialog]')].filter(visible)
  const buttons = e => [...e.querySelectorAll('[role=button],button')].filter(visible)
  const label = e => norm(e.getAttribute('aria-label') || e.innerText)
  const out = (message, key = '') => ({ message, key })
  const pagePath = () => new URL(job.page).pathname.toLowerCase().replace(/\/$/, '')
  const herePath = () => location.pathname.toLowerCase().replace(/\/$/, '')

  if (phase === 'confirm') {
    const result = document.getElementById('fb-local-news')
    if (result?.dataset.done) return out(result.dataset.done, result.dataset.key)
    if (!result) return out('页面已变化，请核对是否已分享', job.key)
    const shared = /已分享|分享成功|成功分享|已发布|post shared|shared (this|the) post|your post has been shared|beitrag (wurde )?geteilt|erfolgreich geteilt|wurde veröffentlicht/i
    const alerts = [...document.querySelectorAll('[role=alert],[role=status]')]
    if (alerts.some(e => visible(e) && shared.test(e.innerText || ''))) return out('Facebook 提示已分享', job.key)
    return null
  }

  if (phase === 'note') {
    const panel = document.getElementById('fb-local-news')
    const labelEl = document.getElementById('fb-local-news-label')
    if (panel && labelEl && job.note) labelEl.textContent = job.note + ' '
    return { stage: 'confirm', step: job.step || 'manual' }
  }

  if (phase === 'submit') {
    const panel = document.getElementById('fb-local-news')
    if (!panel || panel.dataset.job !== job.id || panel.dataset.done || herePath() !== pagePath()) {
      return { stage: 'confirm', step: 'page-changed', key: job.key, date: job.date,
        diag: { ...(job.diag || {}), destination: Boolean(panel?.dataset.destination), submitted: Boolean(panel?.dataset.submitted) } }
    }
    if (panel.dataset.submitted) return { stage: 'confirm', step: 'submitted' }
    if (new Date(job.date).toDateString() !== new Date().toDateString()) return out('已跨日，停止分享')
    // Two-step share flow (real Facebook UI, window 02 screenshot):
    //   1. share menu: [role=menu] with [role=menuitem] entries such as
    //      分享到动态 / 分享到快拍(好友) / 用 Messenger 发送 / 用 WhatsApp 发送 /
    //      分享到好友的个人主页. Only the feed/profile destination may be
    //      clicked; story / Messenger / WhatsApp / friend-profile are
    //      explicitly forbidden.
    //   2. composer dialog with 立即分享 / Share now / Jetzt teilen.
    // Each step clicks at most once (panel.dataset flags) and reports its
    // step so driveNews can time out per step and explain where it stuck.
    // Optional parenthesised suffix / trailing punctuation variants are
    // allowed (e.g. 分享到动态（公开）, 立即分享…); the forbidden check below
    // still excludes 分享到好友的个人主页 / 分享到快拍(好友) etc.
    const suffix = '(?:\\s*[（(][^）)]*[）)])?\\s*[·.。…]?'
    const submitLabel = new RegExp('^(立即分享|现在分享|分享|发布|share now|share|post|jetzt teilen|teilen|veröffentlichen)' + suffix + '$', 'i')
    const destinationLabel = new RegExp('^(分享到(动态消息|动态|个人主页|你的主页|主页)|share to (feed|your timeline|timeline)|in deinem feed teilen|auf deiner chronik teilen|in deiner chronik teilen|in deiner chronik posten)' + suffix + '$', 'i')
    const bareDestination = new RegExp('^(动态消息|动态|个人主页|你的主页|主页|你的动态|feed|news feed|your timeline|timeline|deine chronik|chronik)' + suffix + '$', 'i')
    const forbiddenLabel = /快拍|story|messenger|whatsapp|好友|friend|发送|send|小组|group|公共主页|专页|page|复制链接|copy link|link kopieren/i
    const destinationLine = /^(动态消息|动态|个人主页|你的主页|主页|你的动态|分享到动态消息|分享到动态|分享到个人主页|分享到你的主页|feed|news feed|share to feed|your timeline|timeline|chronik|deine chronik|in deinem feed teilen|auf deiner chronik teilen|in deiner chronik teilen)$/im
    const innermost = list => list.filter(b => !list.some(c => b !== c && b.contains(c)))
    const labelsOf = e => [e.getAttribute('aria-label'), (e.innerText || '').split('\n')[0], e.innerText].map(norm).filter(Boolean)
    const matches = (e, re) => labelsOf(e).some(t => re.test(t))
    const menus = () => [...document.querySelectorAll('[role=menu]')].filter(visible)
    const controlsIn = root => innermost([...root.querySelectorAll('[role=button],button,[role=menuitem],[role=menuitemradio],[role=option],a[href],[tabindex="0"]')]
      .filter(e => visible(e) && e.getAttribute('aria-disabled') !== 'true' && !e.matches(':disabled,[aria-hidden=true]')))
    const diag = { ...(job.diag || {}), menuOptions: 0, submitButtons: 0, reclicks: Number(panel.dataset.reclicks || 0) }
    const wait = step => ({ stage: 'submit', step, progress: false, key: job.key, date: job.date, diag })
    const pageName = new URL(job.page).pathname.split('/')[1].toLowerCase()
    const stepText = {
      'menu-wait': '等待分享菜单', 'menu-no-destination': '分享菜单已打开，未找到分享到动态',
      'menu-ambiguous': '分享菜单选项不唯一', 'composer-wait': '已点分享到动态，等待提交按钮',
      'composer-ambiguous': '提交按钮不唯一', submitted: '已提交，等待 Facebook 确认'
    }
    const showStep = step => {
      const labelEl = document.getElementById('fb-local-news-label')
      if (labelEl) labelEl.textContent = pageName + ' · ' + (stepText[step] || step) +
        ' · 菜单候选' + diag.menuOptions + ' 提交候选' + diag.submitButtons +
        (diag.reclicks ? ' 重点击分享' + diag.reclicks + '/2' : '') + ' '
      panel.dataset.step = step
    }
    // Clickable rows without any role (plain div/span/li menu rows): first
    // visible text line must match, the whole row must not contain a
    // forbidden destination, and the row (or an ancestor up to the root)
    // must look clickable. Clicks land on the nearest clickable ancestor.
    const clickable = (e, root) => {
      for (let n = e; n && n !== root.parentElement; n = n.parentElement) {
        const cursor = getComputedStyle(n).cursor
        if (cursor === 'pointer' || cursor === undefined) return true
        if (n === root) break
      }
      return false
    }
    const rowTargets = (root, re) => {
      const rows = innermost([...root.querySelectorAll('div,span,li')]
        .filter(e => visible(e) && !e.closest('[id="fb-local-news"]') &&
          re.test(norm((e.innerText || '').split('\n')[0])) && !forbiddenLabel.test(e.innerText || '')))
      const targets = []
      for (const row of rows) {
        if (!clickable(row, root)) continue
        let target = row.closest('[role=button],button,[role=menuitem],[role=option],a[href],[tabindex="0"]')
        if (!target) {
          // Click the row container, not just its text node, so the row's
          // own click handler receives it.
          target = row
          while (target.parentElement && target.parentElement !== root &&
                 norm(target.parentElement.innerText) === norm(row.innerText)) target = target.parentElement
        }
        if (root.contains(target) && !targets.includes(target)) targets.push(target)
      }
      return targets
    }

    // Destination options in share menus (and dialog-style share sheets).
    const optionRoots = [...menus(), ...dialogs()]
    let options = [...new Set([
      ...innermost(optionRoots.flatMap(controlsIn))
        .filter(e => matches(e, destinationLabel) && !matches(e, forbiddenLabel)),
      ...optionRoots.flatMap(root => rowTargets(root, destinationLabel))
    ])]
    if (!options.length) {
      // Share sheet without role=menu/dialog: a destination row whose
      // surrounding sheet also lists story/Messenger/WhatsApp/friend
      // options. The sibling check keeps unrelated page text unclickable.
      const sheetHint = /快拍|messenger|whatsapp|复制链接|copy link|好友的个人主页|friend/i
      options = rowTargets(document.body, destinationLabel).filter(row => {
        if (row.closest('[role=article],[role=dialog],[role=menu]')) return false
        for (let n = row.parentElement, depth = 0; n && depth < 8; n = n.parentElement, depth++) {
          if (sheetHint.test(n.innerText || '')) return true
        }
        return false
      })
    }

    // Composer submit buttons: only inside a dialog that looks like the
    // personal-profile composer (destination line, a text editor, or we
    // already clicked the destination in step 1).
    const eligibleSet = new Set()
    for (const d of dialogs()) {
      const btn = controlsIn(d).filter(e => matches(e, submitLabel) && !matches(e, destinationLabel) && !matches(e, forbiddenLabel))
      const looksComposer = destinationLine.test(d.innerText || '') || panel.dataset.destination ||
        d.querySelector('textarea,[contenteditable="true"],[role=textbox]')
      if (btn.length && looksComposer) btn.forEach(b => eligibleSet.add(b))
    }
    for (const d of dialogs()) {
      const btn = rowTargets(d, submitLabel)
      const looksComposer = destinationLine.test(d.innerText || '') || panel.dataset.destination ||
        d.querySelector('textarea,[contenteditable="true"],[role=textbox]')
      if (btn.length && looksComposer) btn.forEach(b => eligibleSet.add(b))
    }
    const eligible = eligibleSet.size ? [[...eligibleSet]] : []
    diag.submitButtons = eligibleSet.size
    // Bare destination rows (动态 / 个人主页) only when nothing else can be
    // clicked, so a composer's audience selector is never preferred over
    // its submit button.
    if (!options.length && !eligibleSet.size && !panel.dataset.destination) {
      options = [...new Set(optionRoots.flatMap(root => rowTargets(root, bareDestination)))]
    }
    diag.menuOptions = options.length

    if (!panel.dataset.destination && options.length > 1) { showStep('menu-ambiguous'); return wait('menu-ambiguous') }
    if (eligible.length === 1 && eligible[0].length === 1 && (panel.dataset.destination || !options.length)) {
      panel.dataset.submitted = '1'
      showStep('submitted')
      eligible[0][0].click()
      return { stage: 'confirm', step: 'submitted', progress: true, key: job.key, date: job.date, diag }
    }
    if (diag.submitButtons > 1) { showStep('composer-ambiguous'); return wait('composer-ambiguous') }
    if (!panel.dataset.destination && options.length === 1) {
      panel.dataset.destination = '1'
      showStep('composer-wait')
      options[0].click()
      return { stage: 'submit', step: 'composer-wait', progress: true, key: job.key, date: job.date, diag }
    }
    // Nothing clickable yet: report which step we are waiting on.
    if (panel.dataset.destination) { showStep('composer-wait'); return wait('composer-wait') }
    if (menus().length || dialogs().length) { showStep('menu-no-destination'); return wait('menu-no-destination') }
    // The share menu never appeared: the first click on the share button
    // may have been swallowed. Re-click the same post's share button at
    // most twice, at least 3.5s apart, instead of waiting out the full
    // 60s step timeout and dropping to manual confirmation.
    const reclicks = Number(panel.dataset.reclicks || 0)
    const lastClick = Number(panel.dataset.lastShareClick || 0)
    if (!lastClick) panel.dataset.lastShareClick = String(Date.now())
    else if (reclicks < 2 && Date.now() - lastClick >= 3500) {
      let target = [...document.querySelectorAll('[data-fb-news-share]')]
        .find(e => e.dataset.fbNewsShare === job.id && visible(e))
      if (!target && job.key) {
        const anchor = [...document.querySelectorAll('a[href]')].find(a => {
          try { return new URL(a.href).pathname.replace(/^\//, '').replace(/\/$/, '') === job.key } catch { return false }
        })
        const article = anchor?.closest('[role=article]') || anchor?.closest('[data-pagelet^=FeedUnit]')
        if (article) {
          const shareRe = /^(分享|转发|share|teilen)(此帖子|此贴文| this post| the post)?$/i
          const cands = innermost(controlsIn(article)
            .filter(e => matches(e, shareRe) && !matches(e, forbiddenLabel)))
          if (cands.length === 1) target = cands[0]
        }
      }
      if (target) {
        panel.dataset.reclicks = String(reclicks + 1)
        panel.dataset.lastShareClick = String(Date.now())
        diag.reclicks = reclicks + 1
        target.click()
      }
    }
    showStep('menu-wait')
    return wait('menu-wait')
  }

  if (!['www.facebook.com', 'facebook.com'].includes(location.hostname) || herePath() !== pagePath()) return null
  const now = Date.now(), today = new Date(now).toDateString()
  function date(s) {
    s = norm(s).replace(/[\u200b-\u200f]/g, '').split('·')[0].trim()
    if (/^(刚刚|just now|gerade eben|jetzt)$/i.test(s)) return now
    if (/^\d+\s*(?:分钟|分鐘|小时|小時|秒|h|m|s)[，,]/i.test(s)) s = s.split(/[，,]/)[0]
    s = s.replace('分鐘', '分钟').replace('小時', '小时')
    const unitMs = u => /^(小时|h|std|stunden)/i.test(u) ? 3600000 : /^(分钟|min|m$)/i.test(u) ? 60000 : 1000
    let m = s.match(/^vor\s+(\d+)\s*(min\.?|std\.?|sek\.?|minuten|stunden|sekunden)$/i)
    if (m) return now - Number(m[1]) * unitMs(m[2])
    m = s.match(/^(\d+)\s*(分钟|小时|秒|minutes?|mins?|min\.?|m|hours?|hrs?|std\.?|h|seconds?|secs?|sek\.?|s)(?:\s*(?:前|ago))?$/i)
    if (m) return now - Number(m[1]) * unitMs(m[2])
    const clock = (h, min, ap) => {
      h = Number(h)
      if (/下午|pm/i.test(ap || '') && h < 12) h += 12
      if (/上午|am/i.test(ap || '') && h === 12) h = 0
      return [h, Number(min)]
    }
    m = s.match(/^(?:今天|today|heute)(?:\s+(?:at|um))?\s*(上午|下午)?\s*(\d{1,2}):(\d\d)\s*(am|pm)?$/i)
    if (m) { const [h, min] = clock(m[2], m[3], m[1] || m[4]); return new Date(now).setHours(h, min, 0, 0) }
    m = s.match(/^(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日\s*(上午|下午)?\s*(\d{1,2}):(\d\d)$/)
    if (m) { const [h, min] = clock(m[5], m[6], m[4]); return +new Date(Number(m[1] || new Date().getFullYear()), m[2] - 1, +m[3], h, min) }
    const months = { januar: 0, january: 0, februar: 1, february: 1, märz: 2, march: 2, april: 3, mai: 4, may: 4, juni: 5, june: 5, juli: 6, july: 6, august: 7, september: 8, oktober: 9, october: 9, november: 10, dezember: 11, december: 11 }
    m = s.match(/^(\d{1,2})\.?\s+([a-zä]+)\s+(\d{4})(?:\s+(?:um|at)\s+(\d{1,2}):(\d\d)(?:\s*(am|pm))?)?$/i)
    if (m && months[m[2].toLowerCase()] !== undefined) { const [h, min] = clock(m[4] || 0, m[5] || 0, m[6]); return +new Date(+m[3], months[m[2].toLowerCase()], +m[1], h, min) }
    m = s.match(/^([a-z]+)\s+(\d{1,2}),\s+(\d{4})(?:\s+at\s+(\d{1,2}):(\d\d)(?:\s*(am|pm))?)?$/i)
    if (m && months[m[1].toLowerCase()] !== undefined) { const [h, min] = clock(m[4] || 0, m[5] || 0, m[6]); return +new Date(+m[3], months[m[1].toLowerCase()], +m[2], h, min) }
    if (/^\d{4}-\d\d-\d\dT/i.test(s)) return Date.parse(s)
    return NaN
  }

  const entries = []
  const name = new URL(job.page).pathname.split('/')[1].toLowerCase()
  for (const a of document.querySelectorAll('a[href]')) {
    let u
    try { u = new URL(a.href) } catch { continue }
    if (u.hostname !== 'www.facebook.com' && u.hostname !== 'facebook.com') continue
    if (u.searchParams.has('comment_id') || u.searchParams.has('reply_comment_id')) continue
    const p = u.pathname.split('/')
    if (p[1].toLowerCase() !== name || !['posts', 'videos'].includes(p[2]) || !p[3]) continue
    const t = a.querySelector('time')
    const dt = [t?.dateTime, a.getAttribute('aria-label'), a.title, a.innerText, a.textContent].map(date).find(Number.isFinite)
    if (!dt || new Date(dt).toDateString() !== today || dt > now + 60000) continue
    const article = a.closest('[role=article]')
    const el = article || a.closest('[aria-posinset]') || a.closest('[data-pagelet^=FeedUnit]')
    if (!el) continue
    // The action bar sometimes sits outside the article element but inside
    // the surrounding FeedUnit; keep that container as a fallback search root.
    const container = el.closest('[data-pagelet^=FeedUnit]') || el.closest('[aria-posinset]') || el
    entries.push({ el, container, article: article || el, dt, key: name + '/' + p[2] + '/' + p[3] })
  }
  if (phase === 'browse') {
    window.scrollBy({ top: Math.max(400, innerHeight * .85), behavior: 'smooth' })
    return { stage: 'scan' }
  }
  const item = entries.sort((a, b) => b.dt - a.dt)[0]
  if (!item) {
    if (phase === 'scan' && job.waitForRow) window.scrollBy(0, Math.max(220, innerHeight * .55))
    return null
  }
  const { el, container, article, key, dt } = item
  if (job.history.includes(key)) return out('当日最新可见帖已处理，本轮跳过（' + key + '）')

  function locate() {
    const selector = 'button,[role=button],a[href],[tabindex="0"]'
    function hints(b) {
      const values = [b.innerText]
      for (const n of [b, ...b.querySelectorAll('[aria-label],[title],[alt],[aria-labelledby],[data-tooltip-content],title')]) {
        for (const a of ['aria-label', 'title', 'alt', 'data-tooltip-content']) values.push(n.getAttribute(a))
        if (n.localName === 'title') values.push(n.textContent)
        for (const id of (n.getAttribute('aria-labelledby') || '').split(/\s+/)) if (id) values.push(document.getElementById(id)?.textContent)
      }
      return values.map(x => norm(x).replace(/[\u200b-\u200f]/g, '')).filter(Boolean)
    }
    const sharePatterns = [
      /^(?:分享|转发|轉發)(?:此帖子|此贴文|此貼文|此帖|此贴|这篇帖子|這篇貼文|这条帖子|帖子|贴文|貼文|视频|影片|照片|相片|reels?)?(?:\s*[·,，]?\s*[\d.,]+\s*[kmb万萬千]?\s*(?:次分享|次轉發)?)?$/i,
      /^分享.{1,90}的(?:帖子|贴文|貼文|视频|影片|照片|相片|reels?)(?:[，,·]\s*[\d.,万萬千]+\s*次分享)?$/i,
      /^share(?:\s+(?:this|the))?(?:\s+(?:post|video|photo|reel))?(?:\s*[·,]?\s*[\d.,]+\s*[kmb]?\s*(?:shares?)?)?$/i,
      /^share\s+.{1,90}['’]s\s+(?:post|video|photo|reel)(?:,\s*[\d.,]+\s*[kmb]?\s*shares?)?$/i,
      /^(?:teilen|beitrag teilen|diesen beitrag teilen|video teilen|foto teilen|reel teilen|jetzt teilen)(?:\s*[·,]?\s*[\d.,]+\s*(?:mal geteilt)?)?$/i,
      /^beitrag von\s+.{1,90}\s+teilen$/i,
      /^.{1,60}\s+beitrag teilen$/i
    ]
    const isShare = b => hints(b).some(t => sharePatterns.some(r => r.test(t)))
    const isLike = b => hints(b).some(t => /^(赞|讚|点赞|點讚|讚好|like|unlike|gefällt mir|reagieren)/i.test(t))
    const isComment = b => hints(b).some(t => /^(评论|評論|留言|comment|kommentieren|kommentar)/i.test(t))
    const innermost = (list, all) => list.filter(b => !all.some(c => b !== c && b.contains(c)))

    function locateIn(root) {
      const controls = [...root.querySelectorAll(selector)].filter(b => {
        if (!visible(b) || b.matches(':disabled,[aria-disabled=true],[aria-hidden=true]')) return false
        if (b.closest('[role=dialog],[role=menu]')) return false
        const owner = b.closest('[role=article]')
        // Allow the main article's controls and action-bar controls outside
        // any article; exclude controls of nested (quoted/shared) articles.
        return !owner || owner === article || owner === el
      })
      const named = innermost(controls.filter(isShare), controls)
      const diag = { controls: controls.length, named: named.length, icon: 0 }
      if (named.length) {
        const scored = named.map(b => {
          let score = 0
          // Canonical action bar: a nearby row that also holds Like+Comment.
          for (let row = b.parentElement, depth = 0; row && row !== root && depth < 6; row = row.parentElement, depth++) {
            const cells = innermost(controls.filter(c => row.contains(c)), controls)
            if (cells.length > 8) break
            if (cells.some(c => c !== b && isLike(c)) && cells.some(c => c !== b && isComment(c))) { score += 50; break }
          }
          if (hints(b).some(t => /^(分享|share|teilen)$/i.test(t))) score += 20
          if (b.matches('button,[role=button]')) score += 10
          const r = b.getBoundingClientRect(), rootRect = root.getBoundingClientRect()
          score += Math.min((r.width * r.height) / 10000, 5)
          if (rootRect.height > 0) score += Math.max(0, Math.min(5, (r.top - rootRect.top) / rootRect.height * 5))
          return { b, score, top: r.top }
        }).sort((x, y) => y.score - x.score || y.top - x.top)
        // Several equivalent share controls on the same post (e.g. header
        // icon + action bar) used to abort the whole round. Pick the best
        // ranked one; if the ranking is ambiguous, still open the share
        // sheet but downgrade to manual confirmation instead of auto-submit.
        const clear = scored.length === 1 || scored[0].score - scored[1].score >= 20
        return { share: scored[0].b, manual: !clear, manualReason: clear ? '' : '分享控件识别含糊', diag }
      }
      // Icon-only action bar: Like / Comment / Share as three cells.
      const strong = new Set(), weak = new Set()
      for (const b of controls) {
        if (!b.matches('button,[role=button],[tabindex="0"]')) continue
        if (!b.querySelector('svg,i,img,[role=img],span[style*="background-image"]')) continue
        if (hints(b).some(t => !/^[\d.,\s万萬kmb]+$/i.test(t))) continue
        for (let row = b.parentElement; row && row !== root; row = row.parentElement) {
          let cells = innermost(controls.filter(c => row.contains(c)), controls)
          // Ignore bare count controls ("12") that sit next to the icons.
          cells = cells.filter(c => c === b || hints(c).some(t => !/^[\d.,\s万萬kmb]+$/i.test(t)) || c.querySelector('svg,i,img,[role=img]'))
          if (cells.length > 3) break
          if (cells.length !== 3 || cells[2] !== b) continue
          const [l, c, r] = cells.map(e => e.getBoundingClientRect())
          const inRow = l.right <= c.left + 2 && c.right <= r.left + 2 && Math.max(l.top, c.top, r.top) < Math.min(l.bottom, c.bottom, r.bottom)
          if (!inRow) break
          if (isLike(cells[0]) && isComment(cells[1])) strong.add(b)
          else if (cells.every(e => e.querySelector('svg,i,img,[role=img]')) &&
                   Math.max(l.width, c.width, r.width) / Math.max(1, Math.min(l.width, c.width, r.width)) < 2.5 &&
                   r.right - l.left > 180) weak.add(b)
          break
        }
      }
      diag.icon = strong.size + weak.size
      if (strong.size) return { share: [...strong].at(-1), manual: true, manualReason: '纯图标分享按钮', diag }
      if (weak.size === 1) return { share: [...weak][0], manual: true, manualReason: '纯图标分享按钮', diag }
      return { share: null, manual: true, diag }
    }

    let result = locateIn(el)
    if (!result.share && container !== el) {
      const expanded = locateIn(container)
      if (expanded.share || expanded.diag.named || expanded.diag.icon) result = expanded
    }
    return result
  }

  const { share, manual, manualReason: locateReason, diag } = locate()
  if (!share && job.waitForRow) { el.scrollIntoView({ block: 'center' }); return null }
  if (!share) return out('最新帖未能唯一识别分享图标，已跳过（' + key + '；控件' + diag.controls + ' 命名候选' + diag.named + ' 图标候选' + diag.icon + '）')
  const manualReason = manual ? (locateReason || '识别含糊') : (job.manualReason || '')
  const automatic = Boolean(job.automatic) && !manual
  if (dialogs().length || [...document.querySelectorAll('[role=menu]')].some(visible)) return null
  el.scrollIntoView({ block: 'center' })
  const panel = document.createElement('div')
  panel.id = 'fb-local-news'; panel.dataset.job = job.id
  panel.dataset.diag = diag.named + '/' + diag.icon
  panel.style.cssText = 'position:fixed;top:6px;right:8px;background:#183044;color:white;z-index:2147483647;padding:10px;border-radius:10px;font:14px sans-serif;max-width:86vw'
  const panelLabel = document.createElement('span')
  panelLabel.id = 'fb-local-news-label'
  panelLabel.textContent = name + ' · ' + new Date(dt).toLocaleTimeString() + ' · 命名候选' + diag.named + ' 图标候选' + diag.icon + ' · ' +
    (automatic ? '自动分享中（分享菜单→分享到动态→提交），请核对结果'
               : '手动确认' + (manualReason ? '（' + manualReason + '）' : '') + '，请在 Facebook 点分享到动态并确认分享') + ' '
  panel.append(panelLabel)
  for (const [text, value] of [['已完成分享', '已手动确认分享'], ['跳过', '已手动跳过']]) {
    const b = document.createElement('button'); b.textContent = text; b.style.cssText = 'margin:4px;padding:5px;cursor:pointer'
    b.onclick = () => { panel.dataset.done = value; panel.dataset.key = text === '跳过' ? '' : key }
    panel.append(b)
  }
  document.body.append(panel)
  share.dataset.fbNewsShare = job.id
  panel.dataset.lastShareClick = String(Date.now())
  panel.dataset.reclicks = '0'
  share.click()
  return { stage: automatic ? 'submit' : 'confirm', step: automatic ? 'menu-wait' : 'manual-menu', progress: true, key, date: dt, diag, manualReason: automatic ? '' : manualReason }
}

export async function driveNews(binding, job, save) {
  const d = binding.data
  let n = d.news
  if (n && n.id !== job?.id) {
    const tab = await chrome.tabs.get(n.tab).catch(() => null)
    if (tab?.windowId === d.windowId && tab.url?.toLowerCase().startsWith(n.page.toLowerCase().replace(/\/$/, ''))) await chrome.tabs.remove(n.tab).catch(() => {})
    delete d.news; await save(binding); n = null
  }
  if (!job) return false
  if (!n) {
    const tab = await chrome.tabs.create({ windowId: d.windowId, url: job.page, active: true })
    // Freshness gate for automatic submit. The server job itself lives up
    // to 600s; the old 10s gate silently downgraded automatic to manual
    // whenever polling/queueing took a little longer (window 02 feedback).
    // 120s still refuses to auto-submit a stale job that only surfaces
    // after a long disconnect, and the downgrade reason is now recorded
    // and shown on the panel/log instead of being silent.
    const age = Date.now() - Number(job.start || 0)
    const fresh = age >= 0 && age <= 120000
    const automatic = Boolean(job.automatic) && fresh
    const manualReason = automatic ? ''
      : job.once ? 'once手动模式'
      : !job.automatic ? '未勾选自动分享'
      : '自动任务排队超过120秒，已降级手动'
    d.news = { ...job, history: undefined, automatic, manualReason, tab: tab.id, phase: 'browse', step: 'browse', since: Date.now() }
    await save(binding); return true
  }
  if (n.result) return true
  if (!n.automatic && !n.manualReason) n.manualReason = job.once ? 'once手动模式' : job.automatic ? '自动已降级为手动（旧版未记录原因）' : '未勾选自动分享'
  const finish = async (message, key = '') => {
    // Diagnostics only: public post key + candidate counts, no page text.
    const counts = n.diag && (n.diag.menuOptions !== undefined || n.diag.submitButtons !== undefined)
      ? ' 菜单候选' + (n.diag.menuOptions ?? '-') + ' 提交候选' + (n.diag.submitButtons ?? '-') + ' 重点击' + (n.diag.reclicks || 0) : ''
    const diag = n.diag ? ' [' + (key || n.key || '') + ' 命名' + n.diag.named + ' 图标' + n.diag.icon + counts + ']' : ''
    let text = diag && !message.includes('命名') ? message + diag : message
    if (n.manualReason && !text.includes(n.manualReason)) text += '（手动原因：' + n.manualReason + '）'
    n.result = { id: n.id, message: text, key }
    await save(binding); return true
  }
  const tab = await chrome.tabs.get(n.tab).catch(() => null)
  if (!tab || tab.windowId !== d.windowId) return finish('新闻标签已关闭或移动，请核对结果', n.key)
  const elapsed = Date.now() - n.since
  // Submit is two steps (share menu -> composer); allow 60s per step.
  // Progress (destination clicked / submitted) resets the timer in the
  // result handling below; plain waiting does not.
  if (n.phase === 'submit' && elapsed > 60000) {
    const stuck = n.step === 'composer-wait' || n.step === 'composer-ambiguous'
      ? '卡在分享编辑框（已点分享到动态，未找到唯一提交按钮）'
      : n.step === 'menu-ambiguous' ? '卡在分享菜单（分享到动态选项不唯一）'
      : '卡在分享菜单（未找到分享到动态）'
    n.phase = 'confirm'; n.since = Date.now(); n.step = 'manual-after-' + (n.step || 'submit')
    n.manualReason = stuck + '，已转手动确认'
    await chrome.scripting.executeScript({
      target: { tabId: n.tab }, func: scanNews,
      args: [{ ...job, key: n.key || '', step: n.step, note: '新闻转发' + stuck + '，请手动完成分享后点已完成分享，或点跳过' }, 'note']
    }).catch(() => [])
    await save(binding); return true
  }
  if (elapsed > (n.phase === 'confirm' ? 480000 : 35000)) {
    // Safety semantics: only a share that reached the composer/submit (or
    // a manual flow where the user may already have shared) keeps its key
    // in history to prevent a duplicate; the message never claims success.
    if (!n.key) return finish('未识别当日原帖或页面未加载，已跳过')
    const where = n.submitted ? '已点击提交但未确认成功'
      : n.destinationClicked ? '已打开分享编辑框但未确认提交'
      : '已打开分享菜单但未确认分享结果'
    return finish('待人工核对，未重复提交（' + where + '，请检查个人主页）', n.key)
  }
  if (tab.status !== 'complete' || elapsed < 2500) return true
  const phase = n.phase
  if (phase === 'submit') { n.phase = 'confirm'; await save(binding) }
  const [r] = await chrome.scripting.executeScript({ target: { tabId: n.tab }, func: scanNews, args: [{ ...job, waitForRow: elapsed < 18000, automatic: n.automatic, manualReason: n.manualReason || '', diag: n.diag || undefined, key: n.key || '', date: n.date || 0 }, phase] }).catch(() => [])
  const x = r?.result
  if (!x) {
    // A failed injection must not strand the job in confirm phase: that
    // used to wait out the confirm timeout and report 核对 even though
    // share was never clicked.
    if (phase === 'submit') { n.phase = 'submit'; await save(binding) }
    return true
  }
  if (x.message) return finish(x.message, x.key)
  if (x.step === 'page-changed' && !n.submitted) {
    if (x.diag) n.diag = { ...n.diag, ...x.diag }
    const where = n.destinationClicked || x.diag?.destination
      ? '已点分享到动态但页面已变化，未确认提交'
      : '页面已变化，未点分享提交'
    return finish('待人工核对，未重复提交（' + where + '，请检查个人主页）', n.key || x.key)
  }
  const progressed = x.progress === true || x.stage !== phase
  Object.assign(n, {
    phase: x.stage,
    step: x.step || n.step,
    key: x.key || n.key,
    date: x.date || n.date,
    diag: x.diag || n.diag,
    manualReason: x.manualReason !== undefined ? x.manualReason : n.manualReason,
    destinationClicked: n.destinationClicked || x.step === 'composer-wait',
    submitted: n.submitted || x.step === 'submitted'
  })
  if (progressed) n.since = Date.now()
  await save(binding); return true
}
