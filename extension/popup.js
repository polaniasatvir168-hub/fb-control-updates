'use strict';

const form = document.querySelector('#bind');
const slot = document.querySelector('#slot');
const password = document.querySelector('#password');
const status = document.querySelector('#status');
const connect = document.querySelector('#connect');
const disconnect = document.querySelector('#disconnect');
const windowId = chrome.windows.getCurrent().then(window => window.id);

for (let number = 1; number <= 12; number += 1) {
  slot.add(new Option(String(number).padStart(2, '0'), number));
}

async function request(type, data = {}) {
  const reply = await chrome.runtime.sendMessage({ type, windowId: await windowId, ...data });
  if (!reply?.ok) throw new Error(reply?.error || '扩展未回应。');
  return reply;
}

async function loadStatus() {
  const { binding } = await request('bindingStatus');
  form.hidden = Boolean(binding);
  disconnect.hidden = !binding;
  status.textContent = binding
    ? `已绑定窗口 ${String(binding.slot).padStart(2, '0')} · ${binding.online ? '已连线' : '等待中控连线'}`
    : '';
  if (!binding) await loadSlots();
}

async function loadSlots() {
  const result = await request('pairingSlots').catch(() => null);
  if (!result) return;
  const labels = { available: '空闲', online: '已占用', reconnect: '可重新连接', offline: '离线 · 需从中控解绑' };
  const preferred = slot.value;
  slot.replaceChildren(...result.slots.map(entry => {
    const option = new Option(`${String(entry.slot).padStart(2, '0')} · ${labels[entry.status]}`, entry.slot);
    option.disabled = ['online', 'offline'].includes(entry.status);
    return option;
  }));
  const options = Array.from(slot.options).filter(option => !option.disabled);
  slot.value = (options.find(option => option.value === preferred) || options[0])?.value || '';
  if (!options.length) status.textContent = '没有空闲编号。请在中控检查已占用或离线的窗口。';
}

async function run(action) {
  connect.disabled = disconnect.disabled = true;
  try {
    await action();
    await loadStatus();
  } catch (error) {
    if (!form.hidden) await loadSlots();
    status.textContent = error.message;
  } finally {
    connect.disabled = !slot.value;
    disconnect.disabled = false;
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    await request('bind', { slot: Number(slot.value), password: password.value.trim() });
    password.value = '';
  });
});

disconnect.addEventListener('click', () => run(() => request('unbind')));
run(loadStatus);
