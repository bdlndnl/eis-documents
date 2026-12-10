(() => {
  'use strict';
  if (globalThis.eisQueue) return;
  const api = globalThis.eisDocumentsFiles;
  const clients = new Set();
  const state = {number: '', items: [], busy: false, pausing: false, folder: '', delayMs: 500,
    status: '', error: false, transfer: null, parallel: true};
  let folder, lastFinish = 0, lastStart = 0, batchController;
  const timers = new Set();
  function wakeTimers() { for (const wake of timers) wake(); }
  const validDelay = n => Number.isInteger(n) && n >= 1 && n <= 600000;
  const prefs = chrome.storage.local.get(['eisDelayMs', 'eisDelay']).then(values => {
    if (validDelay(values.eisDelayMs)) state.delayMs = values.eisDelayMs;
    else if (values.eisDelay !== 3 && validDelay(values.eisDelay * 1000)) state.delayMs = values.eisDelay * 1000;
  });
  function send(port, message) {
    try { port.postMessage(message); } catch { clients.delete(port); }
  }
  function publish() {
    for (const port of clients) send(port, {type: 'state', state});
  }
  function report(message, error = false) {
    state.status = message;
    state.error = error;
    publish();
  }
  function scan() {
    const old = new Map(state.items.map(item => [item.key, item]));
    const batch = api.collect();
    const seenNames = new Set();
    state.repeatedNames = batch.items.some(item => {
      if (!/\.[a-z0-9]{1,8}$/i.test(item.name)) return false;
      const family = api.filenameFamily(item.name);
      if (seenNames.has(family)) return true;
      seenNames.add(family);
      return false;
    });
    state.number = batch.number || '';
    state.items = batch.items.map(item => ({...item, checked: old.get(item.key)?.checked ?? true,
      done: old.get(item.key)?.done ?? false, phase: old.get(item.key)?.phase || '', detail: old.get(item.key)?.detail || ''}));
    state.transfer = null;
    if (state.items.length) report('');
    else report(/не робот|just a moment|captcha/i.test(document.title)
      ? 'Дождитесь окончания проверки ЕИС и обновите список.'
      : 'Прямых ссылок на файлы пока нет. Раскройте нужный раздел карточки и обновите список.');
  }
  function setDelay(value) {
    if (!validDelay(value)) throw new Error('Укажите целое число от 1 до 600 000 мс.');
    state.delayMs = value;
    return chrome.storage.local.set({eisDelayMs: value});
  }
  function sleepUntil(time) {
    const remaining = time - Date.now();
    if (remaining <= 0 || state.pausing) return Promise.resolve();
    return new Promise(resolve => {
      const timer = setTimeout(finish, Math.min(remaining, 2147483647));
      function finish() { clearTimeout(timer); timers.delete(finish); resolve(); }
      timers.add(finish);
    });
  }
  const warnOnExit = event => { event.preventDefault(); event.returnValue = ''; };
  async function run(delay, parallel) {
    const selected = state.items.filter(item => item.checked);
    const prefix = 'eis:' + (state.number || location.pathname + location.search) + ':';
    const limitKey = 'eis:retry:' + location.hostname;
    const saved = await chrome.storage.local.get([...selected.flatMap(item => [item.key, ...(item.oldKeys || [])].map(key => prefix + key)), limitKey]);
    const knownByName = new Map();
    const familyOf = item => api.filenameFamily(item.name);
    function remember(item, record) {
      const family = familyOf(item);
      if (!knownByName.has(family)) knownByName.set(family, []);
      knownByName.get(family).push(record);
    }
    for (const item of selected) {
      item.done = false;
      for (const key of [item.key, ...(item.oldKeys || [])]) {
        const record = saved[prefix + key];
        if (record && await api.stillSaved(folder, record)) {
          item.done = true;
          remember(item, record);
          break;
        }
      }
      item.phase = item.done ? 'saved' : '';
      item.detail = '';
    }
    const pending = selected.filter(item => !item.done);
    publish();
    let retryAt = saved[limitKey] || 0, throttled = retryAt > Date.now(), blocker;
    const active = new Map();
    let launchQueue = Promise.resolve();
    const group = new AbortController();
    batchController = group;
    let lastUpdate = 0, finishedBytes = 0, startedAt;
    function progress(force = false) {
      const now = performance.now();
      if (!force && now - lastUpdate < 250) return;
      lastUpdate = now;
      const records = [...active.values()];
      const bytes = records.reduce((n, item) => n + item.bytes, parallel ? finishedBytes : 0);
      const total = records.length && records.every(item => item.total)
        ? records.reduce((n, item) => n + item.total, parallel ? finishedBytes : 0) : 0;
      const elapsed = now - startedAt;
      state.transfer = records.length ? {bytes, total, speed: elapsed >= 250 ? bytes * 1000 / elapsed : 0} : null;
      if (!state.pausing && !blocker && records.length) {
        state.status = parallel ? 'Одновременная загрузка · в работе ' + records.length
          : (bytes ? 'Скачиваем · ' : 'Ожидание ответа ЕИС · ') + records[0].name;
      }
      for (const port of clients) send(port, {type:'progress', status:state.status, transfer:state.transfer});
    }
    async function waitBefore(item, earliest) {
      while (!state.pausing && !group.signal.aborted) {
        const until = Math.max(earliest, retryAt, (parallel ? lastStart : lastFinish) + delay);
        if (until <= Date.now()) return;
        if (!active.size) {
          if (retryAt > Date.now()) report('ЕИС просит подождать до ' + new Date(retryAt).toLocaleTimeString('ru') + '.');
          else if (item.phase === 'retry') report('Ожидание повтора · ' + item.name);
          else report('Пауза между файлами · ' + delay + ' мс');
        }
        await sleepUntil(until);
      }
    }
    async function attempt(item, number) {
      if (!parallel || startedAt === undefined) startedAt = performance.now();
      const entry = {name:item.name, bytes:0, total:0};
      active.set(item.key, entry);
      item.phase = 'loading';
      item.detail = number > 1 ? 'Попытка ' + number + ' из 3' : '';
      progress(!parallel || active.size === 1);
      publish();
      try {
        lastStart = Date.now();
        const record = await api.download(item, folder, (bytes, total) => {
          entry.bytes = bytes;
          entry.total = total;
          progress();
        }, group.signal, knownByName.get(familyOf(item)));
        remember(item, record);
        item.done = true;
        item.phase = 'saved';
        item.detail = '';
        finishedBytes += record.size;
        await chrome.storage.local.set({[prefix + item.key]:record});
      } finally {
        lastFinish = Date.now();
        active.delete(item.key);
        progress(true);
      }
    }
    async function processFile(item) {
      let earliest = 0;
      for (let number = 1; number <= 3; number++) {
        let running;
        const launch = async () => {
          await waitBefore(item, earliest);
          if (state.pausing || group.signal.aborted) return;
          running = attempt(item, number);
          if (throttled) await running;
        };
        try {
          if (parallel) {
            const turn = launchQueue.then(launch);
            launchQueue = turn.catch(() => {});
            await turn;
          } else await launch();
          await running;
          break;
        } catch (error) {
          if (group.signal.aborted) break;
          const network = error instanceof TypeError && /fetch|network|load|connection|body stream/i.test(error.message);
          item.detail = network ? 'Ошибка соединения с ЕИС.' : error.message;
          if (error.session || item.done || ['NotAllowedError','QuotaExceededError','SecurityError','NotReadableError'].includes(error.name)) {
            blocker = item.name + '. ' + item.detail;
            group.abort();
            wakeTimers();
            break;
          }
          if (error.httpStatus === 429 || error.retryAt > Date.now()) {
            throttled = true;
            const requested = error.retryAt > Date.now() ? error.retryAt : Date.now() + 3000 * number;
            retryAt = Math.max(retryAt, requested);
            await navigator.locks.request('eis-store-limit-' + location.hostname, async () => {
              const previous = await chrome.storage.local.get(limitKey);
              retryAt = Math.max(retryAt, previous[limitKey] || 0);
              await chrome.storage.local.set({[limitKey]:retryAt});
            });
          }
          if ((!error.retryable && !network) || number === 3) { item.phase = 'error'; break; }
          earliest = Date.now() + number * 1000;
          item.phase = 'retry';
          item.detail += ' Повтор ' + number + ' из 2.';
          publish();
        }
      }
      if (!item.done && item.phase !== 'error') item.phase = '';
      publish();
    }
    if (parallel) {
      const groups = new Map();
      for (const item of pending) {
        const family = familyOf(item);
        if (!groups.has(family)) groups.set(family, []);
        groups.get(family).push(item);
      }
      const results = await Promise.allSettled([...groups.values()].map(async items => {
        for (const item of items) {
          if (state.pausing || blocker) break;
          await processFile(item);
        }
      }));
      const unexpected = results.find(result => result.status === 'rejected');
      if (unexpected) throw unexpected.reason;
    } else {
      for (const item of pending) {
        if (state.pausing || blocker) break;
        await processFile(item);
      }
    }
    const done = selected.filter(item => item.done).length;
    const errors = selected.filter(item => item.phase === 'error').length;
    const count = 'Сохранено ' + done + ' из ' + selected.length + ' в «' + folder.name + '».';
    if (blocker) throw new Error(blocker + ' ' + count);
    report((state.pausing ? 'Очередь на паузе. ' : errors ? 'Очередь завершена с ошибками. ' : 'Готово. ') +
      count + (errors ? ' Не удалось скачать: ' + errors + '.' : ''), !!errors);
  }

  // This method is invoked directly from the toolbar/panel click via executeScript.
  // Request the directory before the first await to preserve Chrome's user activation.
  async function start(delay, parallel, selection) {
    if (state.busy) return;
    state.busy = true;
    state.transfer = null;
    report('Подготавливаем список загрузок…');
    try {
      if (!validDelay(delay)) throw new Error('Укажите целое число от 1 до 600 000 мс.');
      state.parallel = parallel === true;
      const selectedKeys = new Set(selection);
      for (const item of state.items) item.checked = selectedKeys.has(item.key);
      if (!state.items.some(item => item.checked)) throw new Error('Выберите файлы для скачивания.');
      if (!folder) {
        report('Выберите папку для документов.');
        const parent = await window.showDirectoryPicker({id: 'eis-documents', mode: 'readwrite', startIn: 'downloads'});
        folder = await parent.getDirectoryHandle(state.number ? 'ЕИС-' + state.number : 'Документы ЕИС', {create: true});
        state.folder = folder.name;
      }
      await setDelay(delay);
      await navigator.locks.request('eis-documents-' + (state.number || location.href), {ifAvailable:true}, async lock => {
        if (!lock) throw new Error('Эта закупка уже скачивается в другой вкладке.');
        window.addEventListener('beforeunload', warnOnExit);
        await run(delay, state.parallel);
      });
    } catch (error) {
      if (error.name === 'AbortError' && !folder) report('Выбор папки отменён.');
      else report('Загрузка остановлена. ' + error.message, true);
    } finally {
      window.removeEventListener('beforeunload', warnOnExit);
      state.busy = false;
      batchController = undefined;
      state.pausing = false;
      publish();
    }
  }
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'eis-documents-ui') return;
    clients.add(port);
    port.onDisconnect.addListener(() => clients.delete(port));
    prefs.then(() => send(port, {type:'state', state}));
    port.onMessage.addListener(message => {
      if (message.type === 'pause' && state.busy) {
        state.pausing = true;
        if (state.parallel) batchController?.abort();
        wakeTimers();
        report(state.parallel ? 'Ставим на паузу…' : 'Очередь останавливается после текущего файла.');
      }
      if (state.busy) return;
      if (message.type === 'scan') scan();
      if (message.type === 'onePerName') {
        const seen = new Set();
        let removed = 0;
        for (const item of state.items) {
          if (!item.checked || !/\.[a-z0-9]{1,8}$/i.test(item.name)) continue;
          const family = api.filenameFamily(item.name);
          if (seen.has(family)) { item.checked = false; removed++; }
          seen.add(family);
        }
        report('Снято отметок: ' + removed + '. Проверьте версии перед загрузкой.');
      }
      if (message.type === 'mode') { state.parallel = message.parallel === true; publish(); }
      if (message.type === 'delay' && validDelay(message.value)) {
        setDelay(message.value).then(publish).catch(error => report(error.message, true));
      }
      if (message.type === 'check') {
        for (const item of state.items) {
          if (message.key === null || message.key === item.key) item.checked = !!message.checked;
        }
        publish();
      }
    });
  });
  scan();
  globalThis.eisQueue = {start};
})();
