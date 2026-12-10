'use strict';
const el = id => document.getElementById(id);
const source = new URLSearchParams(location.search).get('source');
if (source) document.body.classList.add('side');
const size = new Intl.NumberFormat('ru', {maximumFractionDigits: 1});
const mib = bytes => size.format(bytes / 1048576);
const rows = new Map();
let port, target, state;
function fail(message) {
  el('initial').textContent = message;
  el('initial').hidden = false;
  el('controls').hidden = true;
}
function showProgress() {
  el('status').textContent = state.status;
  el('status').dataset.error = String(state.error);
  const t = state.transfer;
  el('meter').hidden = !t;
  if (!t) return;
  if (t.total) { el('progress').max = t.total; el('progress').value = t.bytes; }
  else el('progress').removeAttribute('value');
  el('speed').textContent = mib(t.bytes) + (t.total ? ' / ' + mib(t.total) : '') + ' МиБ' +
    (t.speed ? ' · ' + mib(t.speed) + ' МиБ/с' : '');
}
function render() {
  el('one-per-name').hidden = !state.repeatedNames || state.busy;
  el('initial').hidden = true;
  el('controls').hidden = false;
  el('hint').textContent = state.folder ? 'Оставьте вкладку ЕИС открытой до конца загрузки.' : 'Для сохранения выберите отдельную папку, например «Загрузки → Закупки».';
  el('number').textContent = state.number ? 'ЕИС  /  № ' + state.number : 'ЕИС';
  const selected = state.items.filter(item => item.checked);
  const remaining = selected.filter(item => !item.done);
  el('summary').textContent = 'Выбрано ' + selected.length + ' из ' + state.items.length;
  el('all').checked = !!selected.length && selected.length === state.items.length;
  el('all').indeterminate = !!selected.length && selected.length !== state.items.length;
  for (const id of ['all','rescan','mode','delay']) el(id).disabled = state.busy;
  el('mode').value = state.parallel ? 'parallel' : 'serial';
  el('delay-label').textContent = state.parallel ? 'Между стартами, мс' : 'После файла, мс';
  if (document.activeElement !== el('delay')) el('delay').value = state.delayMs;
  el('start').hidden = state.busy;
  el('start').disabled = !remaining.length;
  el('start').textContent = !state.folder ? 'Скачать в папку…' : !remaining.length ? 'Готово' :
    remaining.every(item => item.phase === 'error') ? 'Повторить ошибки' : 'Продолжить';
  el('pause').hidden = !state.busy;
  el('pause').disabled = state.pausing;
  const keys = new Set(state.items.map(item => item.key));
  for (const [key, row] of rows) if (!keys.has(key)) { row.li.remove(); rows.delete(key); }
  for (const item of state.items) {
    let row = rows.get(item.key);
    if (!row) {
      const li = document.createElement('li'), label = document.createElement('label');
      const box = document.createElement('input'), name = document.createElement('span'), detail = document.createElement('small');
      box.type = 'checkbox';
      name.append(document.createTextNode(item.name), detail);
      label.append(box, name);
      li.append(label);
      el('list').append(li);
      box.onchange = () => port.postMessage({type:'check', key:item.key, checked:box.checked});
      row = {li, box, name, detail};
      rows.set(item.key, row);
    }
    row.name.firstChild.nodeValue = item.name;
    row.li.dataset.phase = item.phase;
    row.box.checked = item.checked;
    row.box.disabled = state.busy;
    row.detail.textContent = item.done ? 'Сохранено' : item.detail || (item.phase === 'loading' ? 'Загрузка…' : '');
  }
  showProgress();
}
el('all').onchange = () => port.postMessage({type:'check', key:null, checked:el('all').checked});
el('rescan').onclick = () => port.postMessage({type:'scan'});
el('one-per-name').onclick = () => port.postMessage({type:'onePerName'});
el('pause').onclick = () => port.postMessage({type:'pause'});
el('mode').onchange = () => {
  el('delay-label').textContent = el('mode').value === 'parallel' ? 'Между стартами, мс' : 'После файла, мс';
  port.postMessage({type:'mode', parallel:el('mode').value === 'parallel'});
};
el('delay').onchange = () => {
  if (el('delay').validity.valid) port.postMessage({type:'delay', value:el('delay').valueAsNumber});
};
el('start').onclick = () => {
  const parallel = el('mode').value === 'parallel';
  if (!el('delay').reportValidity()) return;
  const selected = [...rows].filter(([,row]) => row.box.checked).map(([key]) => key);
  chrome.scripting.executeScript({target, func:(delay, parallel, keys) => {
    void globalThis.eisQueue.start(delay, parallel, keys);
  }, args:[el('delay').valueAsNumber, parallel, selected]}).catch(e => fail(e.message));
};
el('side').onclick = () => {
  chrome.sidePanel.open({tabId:target.tabId}).then(() => window.close()).catch(e => {
    el('status').textContent = e.message;
  });
};
(async () => {
  const tab = source ? await chrome.tabs.get(Number(source)) : (await chrome.tabs.query({active:true, currentWindow:true}))[0];
  const url = new URL(tab?.url || 'about:blank');
  if (url.protocol !== 'https:' || !/(^|\.)zakupki\.gov\.ru$/i.test(url.hostname) || !/\/documents\.html$/i.test(url.pathname))
    throw new Error('Откройте вкладку «Документы» в карточке ЕИС и нажмите значок расширения.');
  const [frame] = await chrome.scripting.executeScript({target:{tabId:tab.id},files:['files.js','queue.js']});
  target = {tabId:tab.id, documentIds:[frame.documentId]};
  port = chrome.tabs.connect(tab.id,{name:'eis-documents-ui',documentId:frame.documentId});
  port.onMessage.addListener(message => {
    if (message.type === 'state') { state = message.state; render(); }
    else if (state && message.type === 'progress') {
      state.transfer = message.transfer; state.status = message.status; showProgress();
    }
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    fail('Карточка закрыта или обновлена. Откройте её и нажмите значок расширения ещё раз.');
  });
  if (!source) {
    await chrome.sidePanel.setOptions({tabId:tab.id, path:'popup.html?source=' + tab.id, enabled:true});
    el('side').hidden = false;
  }
})().catch(error => fail(error.message));
