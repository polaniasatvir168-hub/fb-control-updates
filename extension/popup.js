'use strict';

const form = document.querySelector('#bind');
const slot = document.querySelector('#slot');
const password = document.querySelector('#password');
const status = document.querySelector('#status');
const connect = document.querySelector('#connect');
const disconnect = document.querySelector('#disconnect');
const restore = document.querySelector('#restore');
const windowId = chrome.windows.getCurrent().then(window => window.id);
const pad = number => String(number).padStart(2, '0');

for (let number = 1; number <= 12; number += 1) {
  slot.add(new Option(pad(number), number));
}

async function request(type, data = {}) {
  const reply = await chrome.runtime.sendMessage({ type, windowId: await windowId, ...data });
  if (!reply?.ok) throw new Error(reply?.error || '扩展未回应。');
  return reply;
}

async function loadStatus() {
  const { binding, stored = [], legacy = [] } = await request('bindingStatus');
  form.hidden = Boolean(binding);
  disconnect.hidden = !binding;
  restore.hidden = true;
  restore.replaceChildren();
  if (binding) {
    status.textContent = `已绑定 编号 ${pad(binding.slot)} · ${binding.online ? '已连接' : '自动连接中'}`;
    return;
  }
  status.textContent = '';
  // Stored identities that could not be auto-assigned to a window, plus
  // legacy pre-1.6.18 bindings, restore here with one click — no code.
  const restorable = [...new Set([...stored, ...legacy])].sort((a, b) => a - b);
  if (restorable.length) {
    restore.hidden = false;
    for (const number of restorable) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = `恢复绑定 编号 ${pad(number)}（免配对码）`;
      button.addEventListener('click', () => run(() => request('restore', { slot: number })));
      restore.append(button);
    }
  }
  await loadSlots();
}

async function loadSlots() {
  const result = await request('pairingSlots').catch(() => null);
  if (!result) return;
  const labels = { available: '空闲', online: '已占用', reconnect: '可重新连接', offline: '离线 · 需从中控解绑' };
  const preferred = slot.value;
  slot.replaceChildren(...result.slots.map(entry => {
    const option = new Option(`${pad(entry.slot)} · ${labels[entry.status]}`, entry.slot);
    option.disabled = ['online', 'offline'].includes(entry.status);
    return option;
  }));
  const options = Array.from(slot.options).filter(option => !option.disabled);
  slot.value = (options.find(option => option.value === preferred) || options[0])?.value || '';
  if (!options.length) status.textContent = '没有空闲编号。请在中控检查已占用或离线的窗口。';
}

async function run(action) {
  connect.disabled = disconnect.disabled = true;
  for (const button of restore.querySelectorAll('button')) button.disabled = true;
  try {
    await action();
    await loadStatus();
  } catch (error) {
    if (!form.hidden) await loadSlots().catch(() => {});
    status.textContent = error.message;
  } finally {
    connect.disabled = !slot.value;
    disconnect.disabled = false;
    for (const button of restore.querySelectorAll('button')) button.disabled = false;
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
