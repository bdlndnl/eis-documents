(() => {
  'use strict';
  if (globalThis.eisDocumentsFiles) return;

  const fileSuffix = /\.(?:pdf|docx?|xlsx?|pptx?|od[st]|rtf|txt|csv|zip|rar|7z|xml|xsd|html?|sig|p7s|tiff?|jpe?g|png|dwg|ifc|gml|gsfx?|gz|\d{3})$/i;
  const cleanText = value => (value || '').replace(/\s+/g, ' ').trim();

  function linkKey(url) {
    const copy = new URL(url);
    copy.hash = '';
    const path = copy.pathname;
    const uuid = /^[a-f\d]{32}$|^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
    const is223 = path === '/223/purchase/public/download/download.html';
    const is44 = /^\/44fz\/filestore\/public\/[^/]+\/download\/.+\/file\.html$/i.test(path);
    if (is223 || is44) {
      for (const param of [...copy.searchParams.keys()]) {
        if (/^(?:_|utm_(?:source|medium|campaign|term|content))$/i.test(param)) copy.searchParams.delete(param);
      }
      for (const param of ['guid', 'uid']) {
        const values = copy.searchParams.getAll(param);
        if (values.length === 1 && uuid.test(values[0])) copy.searchParams.set(param, values[0].toLowerCase());
      }
    }
    copy.searchParams.sort();
    return copy.href;
  }

  function collect() {
    const files = new Map();
    const reg = new URL(location.href).searchParams;
    const number = [reg.get('regNumber'), reg.get('purchaseNumber'),
      document.querySelector('.cardMainInfo__purchaseLink')?.textContent,
      reg.get('noticeInfoId')].map(v => (v || '').match(/\d{6,25}/)?.[0]).find(Boolean);
    for (const link of document.querySelectorAll('a[href], [data-href], [data-url], [onclick]')) {
      if (link.closest('header, footer, nav, [role="navigation"], .footer')) continue;
      const handler = link.getAttribute('onclick') || (/^javascript:/i.test(link.getAttribute('href')) ? link.getAttribute('href') : '');
      const clickUrl = handler.match(/(?:window\.open|location\.assign)\(\s*['"]([^'"]+)['"]/i)?.[1];
      const candidates = ['href', 'data-href', 'data-url'].map(attr => link.getAttribute(attr)).concat(clickUrl);
      for (const raw of candidates) {
        if (!raw || raw.startsWith('#')) continue;
        let url;
        try { url = new URL(raw, document.baseURI); } catch { continue; }
        if (url.protocol === 'http:' && url.hostname === location.hostname && !url.port) url.protocol = 'https:';
        if (url.origin !== location.origin || url.username || url.password) continue;
        const path = url.pathname;
        const endpoint = /\/(?:download(?:file|document)?|filedownload)(?:\/|\.|$)/i.test(path);
        const direct = fileSuffix.test(path) && !/\.html?$/i.test(path);
        if (!endpoint && !direct && !link.hasAttribute('download')) continue;
        if (url.pathname === location.pathname && url.search === location.search) continue;
        url.hash = '';
        const labels = [link.getAttribute('download'), link.getAttribute('title'),
          link.textContent, link.getAttribute('aria-label'), link.querySelector('img')?.alt]
          .map(cleanText).filter(Boolean);
        const nearby = link.closest('.attachment, .attachment__value, .blockFilesTabDocs__item, td');
        if (nearby && nearby.querySelectorAll('a[href]').length <= 2) {
          labels.push(...Array.from(nearby.querySelectorAll('[title]'), el => cleanText(el.title)));
        }
        let pathName = path.split('/').pop() || '';
        try { pathName = decodeURIComponent(pathName); } catch { /* Use the escaped basename. */ }
        if (direct) labels.push(pathName);
        const name = labels.find(s => fileSuffix.test(s)) || labels.find(s => !/^скачать( файл)?$/i.test(s)) || '';
        const canonical = new URL(url);
        canonical.searchParams.sort();
        const uid = url.searchParams.get('uid');
        const oldKey = uid && /^[0-9a-f-]{16,}$/i.test(uid) ? path + '?uid=' + uid.toLowerCase() : canonical.href;
        const key = linkKey(url);
        const previous = files.get(key);
        const oldKeys = previous?.oldKeys || [];
        if ((!uid || canonical.searchParams.size === 1) && !oldKeys.includes(oldKey)) oldKeys.push(oldKey);
        if (!previous || (!fileSuffix.test(previous.name) && fileSuffix.test(name))) {
          files.set(key, {key, oldKeys, url: url.href, name: name || 'Вложение ' + (files.size + 1)});
        }
        break;
      }
    }
    return {number, items: [...files.values()]};
  }

  function headerName(value) {
    const ext = /(?:^|;)\s*filename\*\s*=\s*"?([^';"]*)'[^']*'([^";]+)/i.exec(value);
    if (ext) {
      try {
        const bytes = Uint8Array.from(ext[2].trim().match(/%[0-9a-f]{2}|[^%]/gi) || [],
          s => s.length === 3 ? parseInt(s.slice(1), 16) : s.charCodeAt(0));
        return new TextDecoder(ext[1] || 'utf-8', {fatal: true}).decode(bytes);
      } catch { /* Try the plain filename parameter. */ }
    }
    const plain = /(?:^|;)\s*filename\s*=\s*(?:"((?:\\.|[^"\\])*)"|([^;]+))/i.exec(value);
    let name = (plain?.[1] || plain?.[2] || '').trim().replace(/\\(["\\])/g, '$1');
    if (/%[0-9a-f]{2}/i.test(name)) {
      try { name = decodeURIComponent(name); } catch { /* Preserve literal percent escapes. */ }
    }
    if (/[\u0080-\u00ff]/.test(name) && [...name].every(c => c.charCodeAt(0) <= 255)) {
      try {
        name = new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(name, c => c.charCodeAt(0)));
      } catch { /* The page label can supply a readable Cyrillic filename. */ }
    }
    return name;
  }

  function safeName(value) {
    let name = cleanText(value).normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_')
      .replace(/^[. ]+|[. ]+$/g, '');
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name;
    if (name.length > 150) name = name.slice(0, 110) + '…' + name.slice(-32);
    return name || 'Вложение';
  }

  async function getAvailableHandle(folder, name) {
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const suffix = dot > 0 ? name.slice(dot) : '';
    for (let i = 0; ; i++) {
      const candidate = i ? base + ' (' + i + ')' + suffix : name;
      try {
        await folder.getFileHandle(candidate);
      } catch (error) {
        if (error.name === 'TypeMismatchError') continue;
        if (error.name !== 'NotFoundError') throw error;
        return folder.getFileHandle(candidate, {create: true});
      }
    }
  }

  function filenameFamily(name) {
    return name.normalize('NFC').toLowerCase();
  }

  function matchesSavedLabel(label, record) {
    if (record.label !== undefined) return label === record.label;
    // Older versions could point a numbered attachment at a sibling's local file.
    const expected = filenameFamily(safeName(label));
    const actual = filenameFamily(record.name);
    const counter = /(?:\s*\(\d+\)|\[\d+\])+(?=\.[^.]+$|$)/g;
    return expected === actual || expected.replace(counter, '') !== actual.replace(counter, '') ||
      actual.replace(/ \([1-9]\d*\)(?=\.[^.]+$|$)/, '') === expected;
  }

  async function sameBytes(left, right) {
    if (left.size !== right.size) return false;
    const block = 1024 * 1024;
    for (let offset = 0; offset < left.size; offset += block) {
      const [a, b] = await Promise.all([left, right].map(file => file.slice(offset, offset + block).arrayBuffer()));
      const other = new Uint8Array(b);
      if (new Uint8Array(a).some((byte, i) => byte !== other[i])) return false;
    }
    return true;
  }

  function retryTime(value) {
    if (!value) return 0;
    if (/^\d+$/.test(value.trim())) return Date.now() + Number(value) * 1000;
    const time = Date.parse(value);
    return Number.isFinite(time) ? time : 0;
  }

  function digest(headers) {
    return /(?:^|,)\s*(sha-256=:[A-Za-z0-9+/]{43}=:)(?=\s*(?:,|$))/i.exec(headers.get('Content-Digest') || '')?.[1] || '';
  }

  async function download(item, folder, progress, signal, known = []) {
    const controller = new AbortController();
    const stop = () => controller.abort(signal.reason);
    if (signal?.aborted) throw signal.reason;
    signal?.addEventListener('abort', stop, {once: true});
    let timer, handle, writer, committed = false;
    function watch() {
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(Object.assign(new Error('ЕИС не передавала данные 120 секунд.'), {retryable:true})), 120000);
    }
    try {
      watch();
      if (known.length) {
        const head = await fetch(item.url, {method:'HEAD', credentials:'same-origin', cache:'no-store', signal:controller.signal}).catch(() => {
          controller.signal.throwIfAborted();
          return null;
        });
        if (head?.status === 429 || head?.status === 503) {
          throw Object.assign(new Error('ЕИС вернула HTTP ' + head.status + '.'), {
            httpStatus: head.status, retryable:true, retryAt:retryTime(head.headers.get('Retry-After'))
          });
        }
        if (head?.status === 200 && new URL(head.url).origin === location.origin && !/html/i.test(head.headers.get('Content-Type') || '')) {
          const hash = digest(head.headers);
          const target = new URL(head.url);
          const identified = ['id','uid','guid'].some(key => /^[\da-f-]+$/i.test(target.searchParams.get(key) || ''));
          const match = known.find(entry => (hash && entry.digest === hash) ||
            (identified && entry.source === linkKey(head.url) && !(hash && entry.digest && hash !== entry.digest)));
          if (match && await stillSaved(folder, match)) return match;
        }
        watch();
      }
      const res = await fetch(item.url, {credentials: 'same-origin', cache: 'no-store', signal: controller.signal});
      if (!res.ok) {
        const error = new Error('ЕИС вернула HTTP ' + res.status + '.');
        error.httpStatus = res.status;
        error.retryable = [408, 425, 429].includes(res.status) || res.status >= 500;
        error.session = res.status === 401;
        error.retryAt = retryTime(res.headers.get('Retry-After'));
        throw error;
      }
      if (res.status === 206) throw Object.assign(new Error('ЕИС прислала только часть файла.'), {retryable:true});
      if (new URL(res.url).origin !== location.origin) throw new Error('ЕИС перенаправила запрос на другой сайт.');
      const disposition = res.headers.get('Content-Disposition') || '';
      const mime = res.headers.get('Content-Type') || '';
      const suggested = headerName(disposition);
      const useLabel = fileSuffix.test(item.name) && (/(?:\(\d+\)|\[\d+\])(?=\.[^.]+$)/.test(item.name) || !fileSuffix.test(suggested) || /^(?:file|download)\.html?$/i.test(suggested) ||
        (/[\u0080-\u00ff\ufffd]/.test(suggested) && /[а-яё]/i.test(item.name)));
      const name = safeName(useLabel ? item.name : suggested || item.name);
      const attachedHtml = /\battachment\b/i.test(disposition) && /\.html?$/i.test(name);
      const htmlMime = /(?:text\/html|application\/xhtml\+xml)/i.test(mime);
      if (!res.body) throw new Error('Сервер прислал пустой ответ.');
      const reader = res.body.getReader();
      const total = res.headers.get('Content-Encoding') ? 0 : Number(res.headers.get('Content-Length')) || 0;
      const prefix = [];
      let received = 0, ended = false;
      const inspectBytes = htmlMime && !attachedHtml ? 8192 : 256;
      while (received < inspectBytes && !ended) {
        watch();
        const part = await reader.read();
        ended = part.done;
        if (!ended) { prefix.push(part.value); received += part.value.byteLength; }
      }
      if (!received) throw new Error('Сервер прислал пустой файл.');
      const sample = new Uint8Array(Math.min(received, inspectBytes));
      let offset = 0;
      for (const chunk of prefix) {
        const segment = chunk.subarray(0, sample.length - offset);
        sample.set(segment, offset);
        offset += segment.length;
      }
      const opening = new TextDecoder().decode(sample);
      if (!attachedHtml && (htmlMime || /^\s*(?:<!doctype\s+html|<html\b|<head\b)/i.test(opening))) {
        const session = /не робот|не являетесь роботом|captcha|anubis|sign in|вход в личный кабинет/i.test(opening);
        throw Object.assign(new Error(session ? 'ЕИС запросила проверку. Откройте ЕИС в соседней вкладке, пройдите проверку и продолжите.' :
          'ЕИС вернула веб-страницу вместо файла.'), {session});
      }
      const identity = {source:linkKey(res.url), digest:digest(res.headers)};
      // A generated collision suffix can also be another attachment's literal name.
      handle = await navigator.locks.request('eis-allocate-file', {signal: controller.signal},
        () => getAvailableHandle(folder, name));
      writer = await handle.createWritable();
      // Limit disk calls on small network chunks and keep memory bounded per active file.
      const blockSize = 512 * 1024;
      let buffer, used = 0;
      async function append(chunk) {
        while (chunk.length) {
          if (!used && chunk.length >= blockSize) { await writer.write(chunk); return; }
          buffer ??= new Uint8Array(blockSize);
          const take = Math.min(chunk.length, blockSize - used);
          buffer.set(chunk.subarray(0, take), used);
          used += take;
          chunk = chunk.subarray(take);
          if (used === blockSize) { await writer.write(buffer); used = 0; }
        }
      }
      for (const chunk of prefix) await append(chunk);
      progress(received, total);
      while (!ended) {
        watch();
        const part = await reader.read();
        ended = part.done;
        if (!ended) {
          await append(part.value);
          received += part.value.byteLength;
          progress(received, total);
        }
      }
      clearTimeout(timer);
      controller.signal.throwIfAborted();
      if (total && total !== received) throw Object.assign(new Error('Размер файла отличается от размера в ответе ЕИС.'), {retryable:true});
      if (used) await writer.write(buffer.subarray(0, used));
      controller.signal.throwIfAborted();
      await writer.close();
      committed = true;
      const file = await handle.getFile();
      for (const entry of known) {
        if (entry.name === handle.name || !await stillSaved(folder, entry)) continue;
        const previous = await (await folder.getFileHandle(entry.name)).getFile();
        if (await sameBytes(file, previous)) {
          // Remove only the new copy created by this request.
          await folder.removeEntry(handle.name);
          return {...identity, name: entry.name, size: previous.size, modified: previous.lastModified};
        }
      }
      return {...identity, name: handle.name, size: file.size, modified: file.lastModified};
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      controller.abort();
      if (writer && !committed) await writer.abort().catch(() => {});
      if (handle && !committed) {
        // Only discard the empty entry this attempt created, after the temporary write was aborted.
        try {
          const current = await folder.getFileHandle(handle.name);
          if (await handle.isSameEntry(current) && (await current.getFile()).size === 0) await folder.removeEntry(handle.name);
        } catch { /* A revoked permission or externally moved file may prevent cleanup. */ }
      }
    }
  }

  async function stillSaved(folder, entry) {
    if (!entry) return false;
    try {
      const file = await (await folder.getFileHandle(entry.name)).getFile();
      return file.size === entry.size && file.lastModified === entry.modified;
    } catch (error) {
      if (['NotFoundError', 'TypeMismatchError'].includes(error.name)) return false;
      throw error;
    }
  }
  globalThis.eisDocumentsFiles = {collect, download, stillSaved, matchesSavedLabel, filenameFamily};
})();
