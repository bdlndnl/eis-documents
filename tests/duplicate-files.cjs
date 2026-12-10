const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('only compare revisions of the same source name and preserve numbered attachments', async () => {
  const handles = new Map(), locks = new Map();
  const original = Buffer.alloc(1048599, 4), revision = Buffer.from(original);
  revision[revision.length - 1] = 5;
  const folder = {
    values() { return handles.values(); },
    async removeEntry(name) { handles.delete(name); },
    async getFileHandle(name, options) {
      if (!handles.has(name)) {
        if (!options?.create) throw new DOMException('missing', 'NotFoundError');
        let file = new Blob();
        handles.set(name, {name, kind:'file', getFile: async () => file,
          async createWritable() {
            const chunks = [];
            return {write: async bytes => chunks.push(Buffer.from(bytes)), close: async () => {file = new Blob(chunks);}};
          }
        });
      }
      return handles.get(name);
    }
  };
  const ctx = {URL, Uint8Array, TextDecoder, AbortController, setTimeout, clearTimeout,
    location:{origin:'https://example.test'},
    navigator:{locks:{request(key, options, fn) {
      const result = (locks.get(key) || Promise.resolve()).then(fn);
      locks.set(key, result.catch(()=>{}));
      return result;
    }}},
    fetch: async url => {
      const response = new Response(url.endsWith('/revision') ? revision : original);
      Object.defineProperty(response, 'url', {value:url});
      return response;
    }};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../extension/files.js'),'utf8'),ctx);
  const download = (name, id, known) => ctx.eisDocumentsFiles.download({name,url:'https://example.test/'+id},folder,()=>{},undefined,known);
  const first = await download('Том.part1.rar','1');
  assert.equal((await download('Том.part1.rar','2',[first])).name,first.name);
  const changed = await download('Том.part1.rar','revision',[first]);
  assert.equal(changed.name,'Том.part1 (1).rar');
  assert.equal((await download('Том.part1.rar','revision',[first,changed])).name,changed.name);
  assert.equal(handles.size,2);
  assert.deepEqual(Buffer.from(await (await handles.get(first.name).getFile()).arrayBuffer()),original);
  assert.deepEqual(Buffer.from(await (await handles.get(changed.name).getFile()).arrayBuffer()),revision);
  const names = ['Этап 2, Этап 3(15).zip','Этап 2, Этап 3(16).zip','Этап 2, Этап 3 [1].zip'];
  const api = ctx.eisDocumentsFiles;
  assert.equal(new Set(names.map(api.filenameFamily)).size,names.length);
  const results = await Promise.all(names.map((name,i)=>download(name,'stage-'+i)));
  assert.deepEqual(results.map(record=>record.name),names);
  assert.equal(handles.size,2+names.length);
  assert.equal(api.matchesSavedLabel(names[0],{name:names[1]}),false);
  assert.equal(api.matchesSavedLabel(names[0],{name:names[0]}),true);
});
