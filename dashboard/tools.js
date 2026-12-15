'use strict';

// MY small tools (v1.6.27): password-gated panel with window notes, font
// size, FX, crypto/metals/fuel, lunar calendar + holidays + huangli, news
// ticker, Munich sunrise/sunset + air, typing test, jokes, riddles and
// today key/click counts. Market data comes from the local /api/tools proxy.

(function () {
  const $ = s => document.querySelector(s);
  // Alex's simple MY password, checked in the frontend only (not displayed).
  const MY_CODE = [49, 50, 51].map(c => String.fromCharCode(c)).join('');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtTime = at => at ? new Date(at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';

  // ---------- Font size (whole console, persisted) ----------
  const fontControl = $('#my-font');
  const fontValue = $('#my-font-value');
  function clampFont(v) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.min(130, Math.max(90, n)) : 100;
  }
  function applyFont(v) {
    const f = clampFont(v);
    document.documentElement.style.setProperty('--dashboard-font-scale', String(f / 100));
    document.documentElement.dataset.fontScale = String(f);
    if (fontControl) fontControl.value = String(f);
    if (fontValue) fontValue.textContent = f + '%';
    try { localStorage.setItem('dashboardFontScale', String(f)); } catch {}
    return f;
  }
  try { applyFont(localStorage.getItem('dashboardFontScale')); } catch { applyFont(100); }
  if (fontControl) fontControl.addEventListener('input', () => applyFont(fontControl.value));
  if (fontValue) fontValue.addEventListener('dblclick', () => applyFont(100));

  // ---------- Today key / click counts (this page only, daily reset) ----------
  const COUNT_KEY = 'fb-my-counts';
  function todayKey() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }
  function loadCounts() {
    try {
      const raw = JSON.parse(localStorage.getItem(COUNT_KEY) || 'null');
      if (raw && raw.date === todayKey()) return { date: raw.date, keys: raw.keys | 0, clicks: raw.clicks | 0 };
    } catch {}
    return { date: todayKey(), keys: 0, clicks: 0 };
  }
  let counts = loadCounts();
  function saveCounts() { try { localStorage.setItem(COUNT_KEY, JSON.stringify(counts)); } catch {} }
  function renderCounts() {
    const node = $('#my-counts');
    if (node) node.innerHTML = `今天敲键 <b>${counts.keys}</b> 次 · 点击鼠标 <b>${counts.clicks}</b> 次`;
  }
  document.addEventListener('keydown', () => {
    if (counts.date !== todayKey()) counts = loadCounts();
    counts.keys += 1; saveCounts(); renderCounts();
  }, true);
  document.addEventListener('click', () => {
    if (counts.date !== todayKey()) counts = loadCounts();
    counts.clicks += 1; saveCounts(); renderCounts();
  }, true);
  renderCounts();

  // ---------- Jokes / facts and riddles (shuffle bag: no repeat until used up) ----------
  const JOKES = [
    '为什么电脑去看医生？因为它中了病毒。', '冷知识：章鱼有三颗心脏。', '为什么数学书总是很忧郁？因为它有太多问题。',
    '冷知识：蜂蜜是唯一不会变质的食物，考古学家在古墓里找到的蜂蜜还能吃。', '我昨天把闹钟扔了，因为它总是吵我睡觉。',
    '冷知识：香蕉和人类的 DNA 相似度约 60%。', '为什么鱼不玩电脑？因为它们怕网。', '冷知识：闪电的温度比太阳表面还高。',
    '老师：小明，你为什么迟到？小明：路上牌子写着“前方学校，减速慢行”。', '冷知识：考拉的指纹和人类几乎一模一样。',
    '为什么骷髅不打架？因为它没有胆子。', '冷知识：北极熊的皮肤其实是黑色的。', '我家的狗会算术，它最喜欢数骨头。',
    '冷知识：人的鼻子能记住五万种气味。', '为什么自行车站不稳？因为它太累了（two-tired）。', '冷知识：月亮每年离地球远约 3.8 厘米。',
    '顾客：这鱼新鲜吗？老板：它刚才还在跟我聊天。', '冷知识：打喷嚏时心脏会短暂停跳一下。', '为什么书总是去医院？因为它被“翻”坏了。',
    '冷知识：海獭睡觉时会手拉手，免得漂走。', '我减肥的秘诀：把零食放在高处，懒得拿。', '冷知识：乌龟能用屁股呼吸。',
    '为什么钢琴家总是很冷静？因为他们习惯了“键”多识广。', '冷知识：长颈鹿的舌头是蓝紫色的。', '医生说我缺钙，我决定多看看钙片的广告。',
    '冷知识：蜗牛能睡三年。', '为什么鸡蛋不敢跟石头打架？因为它一碰就碎。', '冷知识：人的骨头比混凝土还结实。',
    '我问电风扇为什么摇头，它说它也不知道。', '冷知识：鲨鱼比树木出现得还早。', '为什么冰箱总是很安静？因为它在“冷”静思考。',
    '冷知识：企鹅求婚时会送一颗鹅卵石。', '手机没电的时候，人最有耐心。', '冷知识：大象是唯一不会跳的哺乳动物。',
    '为什么钟表店老板总是很准时？因为他“表”里如一。', '冷知识：人的眼睛能分辨约一千万种颜色。', '我跑步跑不过影子，它总在我前面。',
    '冷知识：水母没有大脑、心脏和骨头。', '为什么云朵总是很忙？因为它要赶着下雨。', '冷知识：树懒一周只下树一次上厕所。',
    '顾客：来碗面，多放牛肉。老板：牛肉面只有面，牛肉在名字里。', '冷知识：火烈鸟是倒着吃东西的。', '为什么铅笔总是很谦虚？因为它知道自己会变短。',
    '冷知识：人的味蕾每两周更新一次。', '我昨天梦见自己在吃棉花糖，醒来枕头不见了。', '冷知识：猫的耳朵有 32 块肌肉。',
    '为什么门总是被敲？因为它不会自己开。', '冷知识：地球上蚂蚁的总重量和人类差不多。', '老师：用“一边…一边…”造句。小明：一边吃饭一边饿。',
    '冷知识：人的头发能承受约 100 克重量。', '为什么太阳总是迟到？因为它要等地球转过来。', '冷知识：海马是雄性怀孕生宝宝。',
    '我家的闹钟比我还懒，总是慢五分钟。', '冷知识：人的大脑约 60% 是脂肪。', '为什么雨伞总是很低调？因为它习惯了被撑起来。',
    '冷知识：鸵鸟的眼睛比它的大脑还大。'
  ];
  const RIDDLES = [
    ['什么东西越洗越脏？', '水'], ['什么门永远关不上？', '球门'], ['什么东西有头没尾？', '砖头'],
    ['什么人一年只工作一天？', '圣诞老人'], ['什么东西越热越爱出来？', '汗'], ['什么车寸步难行？', '风车'],
    ['什么东西打碎了人人叫好？', '世界纪录'], ['什么布剪不断？', '瀑布'], ['什么蛋打不烂？', '脸蛋'],
    ['什么东西有眼睛却看不见？', '针眼'], ['什么山上没有石头？', '冰山'], ['什么水不能喝？', '薪水'],
    ['什么东西越分越多？', '钱（分）'], ['什么人怕太阳？', '雪人'], ['什么东西有嘴却不会说话？', '茶壶'],
    ['什么花不能摘？', '火花'], ['什么东西冬天最怕？', '冷（雪人怕热，答案：雪人）'], ['什么书越读越薄？', '说明书（读完就扔）'],
    ['什么东西有脚却不会走？', '桌子'], ['什么桥不能走人？', '鼻梁'], ['什么东西越长越短？', '蜡烛'],
    ['什么人没当爸爸就先当公公？', '太监'], ['什么东西有头有尾却没有身体？', '硬币'], ['什么伞下雨天不能打？', '降落伞'],
    ['什么东西能装下整个世界？', '眼睛'], ['什么鸡没有翅膀？', '田鸡'], ['什么东西早上四条腿，中午两条腿，晚上三条腿？', '人'],
    ['什么字人人都会念错？', '“错”字'], ['什么东西有脖子却没有头？', '瓶子'], ['什么河里没有水？', '银河'],
    ['什么东西越用越有钱？', '存钱罐（越存越多）'], ['什么动物天天熬夜？', '熊猫（黑眼圈）'], ['什么东西看不见摸不着却能听见？', '声音']
  ];
  function shuffleBag(items) {
    let bag = [];
    return function next() {
      if (!bag.length) {
        bag = items.map((_, i) => i);
        for (let i = bag.length - 1; i > 0; i -= 1) {
          const j = Math.floor(Math.random() * (i + 1));
          [bag[i], bag[j]] = [bag[j], bag[i]];
        }
      }
      return items[bag.pop()];
    };
  }
  const nextJoke = shuffleBag(JOKES);
  const nextRiddle = shuffleBag(RIDDLES);
  function showJoke() { const n = $('#my-joke'); if (n) n.textContent = nextJoke(); }
  function showRiddle() {
    const [q, a] = nextRiddle();
    const qn = $('#my-riddle'), an = $('#my-riddle-answer');
    if (qn) qn.textContent = q;
    if (an) { an.textContent = '答案：' + a; an.hidden = true; }
  }
  const jokeBtn = $('#my-joke-next'); if (jokeBtn) jokeBtn.addEventListener('click', showJoke);
  const riddleShow = $('#my-riddle-show');
  if (riddleShow) riddleShow.addEventListener('click', () => { const an = $('#my-riddle-answer'); if (an) an.hidden = false; });
  const riddleNext = $('#my-riddle-next'); if (riddleNext) riddleNext.addEventListener('click', showRiddle);
  showJoke(); showRiddle();

  // ---------- Typing speed test (60 seconds) ----------
  const TYPING_TEXTS = [
    '清晨的阳光洒在慕尼黑的街道上，人们骑着自行车去上班，面包房里飘出刚出炉的香气，新的一天就这样开始了。',
    '学习一门语言需要耐心和坚持，每天进步一点点，时间长了就会有很大的收获，不要害怕犯错，勇敢开口说话。',
    '春天的花园里开满了五颜六色的花，蜜蜂在花丛中忙碌，蝴蝶翩翩起舞，孩子们在草地上快乐地奔跑玩耍。',
    '做事情要认真仔细，先想清楚再动手，遇到困难不要轻易放弃，想办法解决它，坚持到底就是胜利。'
  ];
  const typingText = $('#my-typing-text'), typingInput = $('#my-typing-input'),
    typingStart = $('#my-typing-start'), typingStatus = $('#my-typing-status');
  let typingTimer = null, typingDeadline = 0, typingTarget = '';
  function typingResult(input, target, seconds) {
    let correct = 0;
    const n = Math.min(input.length, target.length);
    for (let i = 0; i < n; i += 1) if (input[i] === target[i]) correct += 1;
    const accuracy = input.length ? Math.round(correct / input.length * 100) : 0;
    const perMinute = seconds > 0 ? Math.round(correct / seconds * 60) : 0;
    return { correct, typed: input.length, accuracy, perMinute };
  }
  function stopTyping(finished) {
    if (typingTimer) clearInterval(typingTimer);
    typingTimer = null;
    if (typingInput) typingInput.disabled = true;
    if (typingStart) typingStart.textContent = '再测一次';
    if (finished && typingStatus) {
      const r = typingResult(typingInput.value, typingTarget, 60);
      typingStatus.textContent = `完成：${r.perMinute} 字/分钟 · 正确率 ${r.accuracy}%（打对 ${r.correct} 字，共打 ${r.typed} 字）`;
    }
  }
  if (typingStart) typingStart.addEventListener('click', () => {
    typingTarget = TYPING_TEXTS[Math.floor(Math.random() * TYPING_TEXTS.length)];
    typingText.textContent = typingTarget;
    typingInput.value = '';
    typingInput.disabled = false;
    typingInput.focus();
    typingStart.textContent = '重新开始';
    typingDeadline = Date.now() + 60000;
    if (typingTimer) clearInterval(typingTimer);
    const tick = () => {
      const left = Math.max(0, Math.ceil((typingDeadline - Date.now()) / 1000));
      const r = typingResult(typingInput.value, typingTarget, Math.max(1, 60 - left));
      typingStatus.textContent = `剩余 ${left} 秒 · 已打对 ${r.correct} 字 · 正确率 ${r.accuracy}%`;
      if (left <= 0) stopTyping(true);
    };
    tick();
    typingTimer = setInterval(tick, 250);
  });
  if (typingText) typingText.textContent = TYPING_TEXTS[0];

  // ---------- Window notes (stored on the server) ----------
  async function apiJson(path, payload) {
    const options = { cache: 'no-store', signal: AbortSignal.timeout(15000) };
    if (payload !== undefined) {
      options.method = 'POST';
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(payload);
    }
    const res = await fetch(path, options);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || ('请求失败 ' + res.status));
    return data;
  }
  async function renderNotes() {
    const box = $('#my-notes');
    if (!box) return;
    try {
      const status = await apiJson('/api/status');
      box.innerHTML = '';
      const grid = document.createElement('div');
      grid.className = 'my-notes-grid';
      for (const slot of status.slots) {
        const label = document.createElement('label');
        label.className = 'my-note-item';
        const num = String(slot.slot).padStart(2, '0');
        label.innerHTML = `<span>${num}</span>`;
        const input = document.createElement('input');
        input.maxLength = 30;
        input.placeholder = '备注名';
        input.value = slot.note || '';
        input.setAttribute('aria-label', num + ' 号窗口备注名');
        input.addEventListener('change', async () => {
          input.disabled = true;
          try { await apiJson('/api/window-note', { slot: slot.slot, note: input.value }); }
          catch (e) { alert(e.message); }
          finally { input.disabled = false; }
        });
        label.append(input);
        grid.append(label);
      }
      box.append(grid);
    } catch { box.textContent = '备注加载失败，关掉重开试试。'; }
  }

  // ---------- Market / calendar rendering ----------
  function renderCalendar(cal) {
    const node = $('#my-calendar');
    if (!node || !cal) return;
    const holidays = (cal.holidays || []).map(h =>
      `<span class="my-chip">${esc(h.name)} <b>${h.inDays === 0 ? '就是今天' : '还有 ' + h.inDays + ' 天'}</b> <small>${esc(h.date)} · ${esc(h.region)}</small></span>`).join('');
    node.innerHTML =
      `<p class="my-big">农历 ${esc(cal.lunar)} <small>（${esc(cal.date)}）</small></p>` +
      `<p>黄历 ${esc(cal.huangli.ganzhi)} · <span class="my-yi">宜 ${esc(cal.huangli.yi.join('、'))}</span> · <span class="my-ji">忌 ${esc(cal.huangli.ji.join('、'))}</span> <small>（娱乐参考）</small></p>` +
      `<p class="my-chips">${holidays}</p>`;
  }
  function renderSunAir(data) {
    const node = $('#my-sunair');
    if (!node) return;
    if (!data) { node.textContent = '暂无数据源'; return; }
    node.innerHTML = `<p class="my-big">🌅 天亮 ${esc(data.sunrise)} · 🌇 天黑 ${esc(data.sunset)}</p>` +
      `<p>空气质量指数 ${data.aqi ?? '—'}（${esc(data.aqiLabel)}）${data.pm25 != null ? ' · PM2.5 ' + data.pm25 + ' μg/m³' : ''}</p>` +
      `<p class="my-hint">${esc(data.source)} · ${fmtTime(data.updatedAt)} 更新</p>`;
  }
  function renderFx(fx) {
    const node = $('#my-fx'), meta = $('#my-fx-meta');
    if (!node) return;
    if (!fx) { node.textContent = '暂无数据源'; return; }
    if (meta) meta.textContent = `（${fx.source} · ${fx.date}）`;
    node.innerHTML = '<div class="my-fx-grid">' + fx.list.map(c =>
      `<span class="my-fx-item"><b>${esc(c.code)}</b> ${esc(c.name)}<br>1 ${esc(c.code)} = ${c.cny >= 1 ? c.cny.toFixed(4) : c.cny.toFixed(6)} 元</span>`).join('') + '</div>';
  }
  function changeHtml(v) {
    if (typeof v !== 'number') return '';
    const up = v >= 0;
    return `<span class="${up ? 'my-up' : 'my-down'}">${up ? '▲' : '▼'} ${Math.abs(v).toFixed(2)}%</span>`;
  }
  function renderMarket(data) {
    const node = $('#my-market'), meta = $('#my-market-meta');
    if (!node) return;
    const usdCny = data.fx?.list?.find(c => c.code === 'USD')?.cny;
    const perGram = usdOz => usdCny ? (usdOz * usdCny / 31.1035).toFixed(2) + ' 元/克' : '';
    let html = '';
    if (data.crypto) {
      html += '<div class="my-crypto-grid">' + data.crypto.list.map(c =>
        `<span class="my-crypto-item"><b>${esc(c.symbol)}</b> ${esc(c.name)}<br>$${c.priceUsd >= 1 ? c.priceUsd.toLocaleString('en-US', { maximumFractionDigits: 2 }) : c.priceUsd.toFixed(4)} ${changeHtml(c.change24h)}</span>`).join('') + '</div>';
    } else html += '<p>加密货币：暂无数据源</p>';
    if (data.metals) {
      html += `<p class="my-big">🥇 金价 $${data.metals.gold.usdPerOz.toFixed(2)}/盎司 ${perGram(data.metals.gold.usdPerOz) ? '· 约 ' + perGram(data.metals.gold.usdPerOz) : ''}` +
        `　🥈 白银 $${data.metals.silver.usdPerOz.toFixed(2)}/盎司 ${perGram(data.metals.silver.usdPerOz) ? '· 约 ' + perGram(data.metals.silver.usdPerOz) : ''}</p>`;
    } else html += '<p>金价/白银：暂无数据源</p>';
    if (data.fuel) {
      const f = (label, v) => v ? `${label} <b>${v.price.toFixed(3)} €/升</b> <small>${esc(v.station)}${v.dist != null ? ' · ' + v.dist + 'km' : ''}</small>` : `${label} —`;
      html += `<p class="my-big">⛽ 慕尼黑油价 ${f('汽油 E5', data.fuel.e5)}　${f('E10', data.fuel.e10)}　${f('柴油', data.fuel.diesel)}</p>`;
    } else html += '<p>慕尼黑油价：暂无数据源</p>';
    node.innerHTML = html;
    if (meta) {
      const parts = [];
      if (data.crypto) parts.push('加密 ' + fmtTime(data.crypto.updatedAt));
      if (data.metals) parts.push('金银 ' + fmtTime(data.metals.updatedAt));
      if (data.fuel) parts.push('油价 ' + fmtTime(data.fuel.updatedAt));
      meta.textContent = parts.length ? '（' + parts.join(' · ') + ' 更新）' : '';
    }
  }
  function renderTicker(news) {
    const track = $('#my-ticker-track');
    if (!track) return;
    if (!news || !news.list.length) { track.textContent = '新闻头条暂无数据源'; return; }
    const items = news.list.map(n =>
      `<a href="${esc(n.link)}" target="_blank" rel="noopener noreferrer">📰 [${esc(n.source)}] ${esc(n.title)}</a>`).join('<span class="my-ticker-sep">·</span>');
    track.innerHTML = items + '<span class="my-ticker-sep">·</span>' + items;
  }
  let toolsTimer = null;
  async function loadTools() {
    try {
      const data = await apiJson('/api/tools');
      renderCalendar(data.calendar);
      renderSunAir(data.sunAir);
      renderFx(data.fx);
      renderMarket(data);
      renderTicker(data.news);
      const note = $('#my-source-note');
      if (note) note.textContent = '数据来源：汇率 Frankfurter/欧洲央行 · 加密货币 CoinGecko · 金银 Gold API · 油价 Tankerkönig/MTS-K · 新闻 BBC/CNBC · 日出空气 Open-Meteo。抓不到时显示「暂无数据源」，不编数字。';
    } catch {
      const note = $('#my-source-note');
      if (note) note.textContent = '数据加载失败，检查网络后关掉重开。';
    }
  }

  // ---------- MY password gate ----------
  const myDialog = $('#my-dialog'), pwDialog = $('#my-password-dialog'),
    pwForm = $('#my-password-form'), pwInput = $('#my-password-input'), pwError = $('#my-password-error');
  function unlocked() { try { return sessionStorage.getItem('my-unlocked') === '1'; } catch { return false; } }
  function openMy() {
    if (!myDialog) return;
    if (!myDialog.open) myDialog.showModal();
    renderCounts();
    void renderNotes();
    void loadTools();
    if (toolsTimer) clearInterval(toolsTimer);
    toolsTimer = setInterval(() => { if (myDialog.open) void loadTools(); }, 5 * 60 * 1000);
  }
  const openBtn = $('#my-open');
  if (openBtn) openBtn.addEventListener('click', () => {
    if (unlocked()) { openMy(); return; }
    if (pwError) pwError.hidden = true;
    if (pwInput) pwInput.value = '';
    if (pwDialog && !pwDialog.open) pwDialog.showModal();
    if (pwInput) pwInput.focus();
  });
  if (pwForm) pwForm.addEventListener('submit', event => {
    event.preventDefault();
    if (pwInput && pwInput.value === MY_CODE) {
      try { sessionStorage.setItem('my-unlocked', '1'); } catch {}
      pwInput.value = '';
      if (pwDialog && pwDialog.open) pwDialog.close();
      openMy();
    } else if (pwError) {
      pwError.hidden = false;
      if (pwInput) { pwInput.value = ''; pwInput.focus(); }
    }
  });
  const pwCancel = $('#my-password-cancel');
  if (pwCancel) pwCancel.addEventListener('click', () => { if (pwDialog && pwDialog.open) pwDialog.close(); });
  const lockBtn = $('#my-lock');
  if (lockBtn) lockBtn.addEventListener('click', () => {
    try { sessionStorage.removeItem('my-unlocked'); } catch {}
    if (myDialog && myDialog.open) myDialog.close();
  });
  if (myDialog) myDialog.addEventListener('close', () => {
    if (toolsTimer) { clearInterval(toolsTimer); toolsTimer = null; }
    stopTyping(false);
  });

  // Exposed for tests.
  window.__myTools = { clampFont, typingResult, JOKES, RIDDLES, shuffleBag, loadCounts };
})();
