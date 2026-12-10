const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const origin = 'https://zakupki.gov.ru';
const base = origin + '/223/purchase/public/download/download.html';
const script = fs.readFileSync(path.join(__dirname, '../extension/files.js'), 'utf8');
function load(extra) {
  const ctx = {URL, AbortController, setTimeout, clearTimeout, TextDecoder, location:{origin,href:origin+'/'}, ...extra};
  vm.runInNewContext(script,ctx);
  return ctx.eisDocumentsFiles;
}
test('223 aliases collapse before requests while other IDs and revisions survive', () => {
  const urls = ['?id=29402627','?_=9&id=29402627#icon','?id=29402627&version=2','?id=29402628'];
  const links = urls.map(q=>({textContent:'Том.rar',closest:()=>null,querySelector:()=>null,hasAttribute:()=>false,getAttribute:k=>k==='href'?base+q:null}));
  const api = load({document:{baseURI:origin,querySelector:()=>null,querySelectorAll:()=>links}});
  assert.equal(api.collect().items.length,3);
});
test('a known final file ID needs just HEAD; equal name/size alone still causes GET', async () => {
  const methods=[];
  let final=base+'?id=1', headerStatus=200;
  const api=load({fetch:async(url,options)=>{
    methods.push(options.method||'GET');
    if (!options.method) throw Error('GET reached');
    return {status:headerStatus,url:final,headers:new Headers({'Content-Type':'application/pdf'})};
  }});
  const folder={getFileHandle:async()=>({getFile:async()=>({size:42,lastModified:10})})};
  const known=[{name:'Том.pdf',size:42,modified:10,source:final}];
  const download=()=>api.download({name:'Том.pdf',url:base+'?id=9'},folder,()=>{},undefined,known);
  assert.equal(await download(),known[0]);
  assert.deepEqual(methods,['HEAD']);
  final=base+'?id=2';
  await assert.rejects(download,/GET reached/);
  headerStatus=405;
  await assert.rejects(download,/GET reached/);
  assert.deepEqual(methods,['HEAD','HEAD','GET','HEAD','GET']);
});
