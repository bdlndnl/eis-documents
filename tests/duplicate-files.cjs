const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

test('concurrent aliases reuse identical files and retain same-size revisions', async () => {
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
  const download = (name, id) => ctx.eisDocumentsFiles.download({name,url:'https://example.test/'+id},folder,()=>{});
  const first = await download('Том.part1.rar','1');
  const results = await Promise.all(['Том.part1.rar','Том.part1 (1).rar','Том.part1[1].rar'].map((name,i)=>download(name,i+2)));
  assert(results.every(row=>row.name===first.name));
  const changed = await download('Том.part1.rar','revision');
  assert.equal(changed.name,'Том.part1 (1).rar');
  assert.equal((await download('Том.part1.rar','revision')).name,changed.name);
  assert.equal(handles.size,2);
  assert.deepEqual(Buffer.from(await (await handles.get(first.name).getFile()).arrayBuffer()),original);
  assert.deepEqual(Buffer.from(await (await handles.get(changed.name).getFile()).arrayBuffer()),revision);
});
