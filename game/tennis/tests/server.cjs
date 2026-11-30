const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
(async()=>{
const originalNow=Date.now;let now=Date.parse("2026-12-01T00:00:00+09:00");Date.now=()=>now;
const root=path.join(__dirname,'..','ranking-server');
const worker=(await import('data:text/javascript;base64,'+Buffer.from(fs.readFileSync(path.join(root,'worker.js'),'utf8')).toString('base64'))).default;
const sqlite=new DatabaseSync(':memory:');sqlite.exec(fs.readFileSync(path.join(root,'schema.sql'),'utf8'));
const env={RATE_LIMIT_SALT:'local-test-only',DB:{prepare(sql){const statement=sqlite.prepare(sql);let values=[];const q={bind(...args){values=args;return q},async all(){return {results:statement.all(...values)}},async first(){return statement.get(...values)||null},async run(){const r=statement.run(...values);return {meta:{changes:r.changes}}}};return q}}};
const base={id:crypto.randomUUID(),name:'アザラシ太郎',score:615,continues:0,startStage:1,cleared:true};
const post=(data,ip='test-address')=>worker.fetch(new Request('https://test/scores',{method:'POST',headers:{'Content-Type':'application/json','Origin':'https://xxxitsu-crypto.github.io','CF-Connecting-IP':ip},body:JSON.stringify(data)}),env);
assert.equal((await post(base)).status,201);
assert.equal((await post(base)).status,200); // idempotent retry
assert.equal((await post({...base,id:crypto.randomUUID()})).status,429);
assert.equal((await post({...base,id:crypto.randomUUID(),name:'1234567'},'other')).status,400);
assert.equal((await post({...base,id:crypto.randomUUID(),score:999999},'other')).status,400);
const response=await worker.fetch(new Request('https://test/scores?stage=1'),env);const body=await response.json();assert.equal(body.entries.length,5);assert.equal(body.month,"2026-12");assert.equal(body.entries[0].name,base.name);
assert.equal((await (await worker.fetch(new Request('https://test/scores?stage=2'),env)).json()).entries.length,5);
assert.equal((await worker.fetch(new Request('https://test/scores',{headers:{Origin:'https://example.com'}}),env)).status,403);
// Previous-month real winner, JST rollover, year rollover, and fixed monthly seeds.
const get=async(stage=1)=>(await worker.fetch(new Request('https://test/scores?stage='+stage),env)).json();
const add=(name,score,at,stage=1)=>sqlite.prepare('INSERT INTO scores VALUES (?,?,?,?,?,?,?,?)').run(crypto.randomUUID(),name,score,0,stage,1,Date.parse(at),'fixture');
add('先月王者',2000,'2026-11-30T23:59:59.999+09:00');
add('先々月',2500,'2026-10-31T23:59:59.999+09:00');
add('別ステージ',2200,'2026-11-30T23:59:59+09:00',2);
let data=await get();assert.equal(data.previousWinner.name,'先月王者');assert.equal(data.previousMonth,'2026-11');assert(!data.entries.some(e=>e.name==='先月王者'));
assert.equal((await get(2)).previousWinner.name,'別ステージ');
const seeds=(await get(3)).entries;assert.equal(seeds.length,5);
assert(seeds.every(e=>e.seeded&&e.score>=300&&e.score<=550&&['アザラシ','茶色アザラシ','マルチーズ','A.Gala'].includes(e.name)));
assert.equal(new Set(seeds.map(e=>e.name)).size,4);assert.deepEqual(seeds,(await get(3)).entries);
assert(seeds.every((e,i)=>!i||e.score<=seeds[i-1].score));
now=Date.parse('2026-11-30T23:59:59.999+09:00');assert.equal((await get()).month,'2026-11');assert.equal((await get()).entries[0].name,'先月王者');
now=Date.parse('2026-12-01T00:00:00+09:00');assert.equal((await get()).month,'2026-12');assert.equal((await get()).entries[0].name,base.name);
now=Date.parse('2027-01-01T00:00:00+09:00');data=await get();assert.equal(data.month,'2027-01');assert.equal(data.previousWinner.name,base.name);assert(data.entries.every(e=>e.seeded));
assert.equal((await post(base)).status,200);assert((await get()).entries.every(e=>e.seeded),'retry must not move old result into new month');
assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM scores').get().n,4,'historical records retained');
Date.now=originalNow;
console.log('Monthly API: JST/year rollover, real previous champion, stable 5 seeds, stage separation, history preservation passed');
console.log('API: save, duplicate retry, throttling, name/score validation, shared reads, stage separation, origin passed');
})();

