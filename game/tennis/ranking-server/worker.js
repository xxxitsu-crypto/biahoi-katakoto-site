// Cloudflare Worker + D1. The database schema is applied before deployment.
const headers={
  'Access-Control-Allow-Origin':'https://xxxitsu-crypto.github.io',
  'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':'Content-Type',
  'Content-Type':'application/json; charset=utf-8',
  'Cache-Control':'no-store',
  'Vary':'Origin',
};
const json=(value,status=200)=>new Response(JSON.stringify(value),{status,headers});
// Calendar boundaries are JST, independent of the server's local timezone.
function monthAt(now){return new Date(now+9*60*60*1000).toISOString().slice(0,7);}
function monthRange(month){
 const [year,m]=month.split('-').map(Number);
 return {start:Date.UTC(year,m-1,1)-9*60*60*1000,end:Date.UTC(year,m,1)-9*60*60*1000};
}
function initialEntries(month,stage){
 if(month<'2026-12')return [];
 let state=2166136261;
 for(const c of month)state=Math.imul(state^c.charCodeAt(0),16777619)>>>0;
 const names=['アザラシ','茶色アザラシ','マルチーズ','A.Gala','アザラシ'];
 const used=new Set();
 return names.map((name,i)=>{
  let score;do{state=(Math.imul(state,1664525)+1013904223)>>>0;score=300+(state%51)*5;}while(used.has(score));used.add(score);
  return {id:`initial-${month}-${stage}-${i}`,name,score,continues:0,cleared:0,seeded:true,created_at:monthRange(month).end};
 });
}
const compare=(a,b)=>b.score-a.score||a.continues-b.continues||a.created_at-b.created_at||String(a.id).localeCompare(String(b.id));
export default {
  async fetch(request,env) {
    if(request.headers.get('Origin') && request.headers.get('Origin')!=='https://xxxitsu-crypto.github.io')return json({error:'origin'},403);
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers});
    const url=new URL(request.url);
    if(url.pathname!=='/scores')return json({error:'not found'},404);
    try {
      if(request.method==='GET') {
        const stage=Number(url.searchParams.get('stage')||1);
        if(![1,2,3].includes(stage))return json({error:'stage'},400);
        const month=monthAt(Date.now()),{start,end}=monthRange(month);
        const previousMonth=monthAt(start-1),previous=monthRange(previousMonth);
        const {results}=await env.DB.prepare('SELECT id,name,score,continues,cleared,created_at FROM scores WHERE start_stage=? AND created_at>=? AND created_at<? ORDER BY score DESC,continues ASC,created_at ASC,id ASC LIMIT 5').bind(stage,start,end).all();
        const previousWinner=await env.DB.prepare('SELECT id,name,score FROM scores WHERE start_stage=? AND created_at>=? AND created_at<? ORDER BY score DESC,continues ASC,created_at ASC,id ASC LIMIT 1').bind(stage,previous.start,previous.end).first();
        const entries=[...results,...initialEntries(month,stage)].sort(compare).slice(0,5).map(({created_at,...entry})=>entry);
        return json({month,previousMonth,previousWinner:previousWinner||null,entries});
      }
      if(request.method!=='POST')return json({error:'method'},405);
      if(!request.headers.get('Content-Type')?.startsWith('application/json'))return json({error:'content type'},415);
      const raw=await request.text();if(raw.length>2048)return json({error:'too large'},413);
      let data;try{data=JSON.parse(raw);}catch{return json({error:'json'},400);}
      if(typeof data.name!=='string')return json({error:'name'},400);
      const name=data.name.normalize('NFC').trim();
      if(!name || Array.from(name).length>6 || /[\p{Cc}\p{Cf}]/u.test(name))return json({error:'name'},400);
      if(!/^[a-f0-9-]{36}$/i.test(data.id)||!Number.isInteger(data.score)||data.score<0||data.score>3000||data.score%5 || ![1,2,3].includes(data.startStage)||!Number.isInteger(data.continues)||data.continues<0||data.continues>9999||typeof data.cleared!=='boolean')return json({error:'invalid result'},400);
      // Idempotency protects against duplicate entries after a lost response.
      const existing=await env.DB.prepare('SELECT id FROM scores WHERE id=?').bind(data.id).first();
      if(existing)return json({id:existing.id});
      // Persist only a salted hash of the address, never the address itself.
      const address=request.headers.get('CF-Connecting-IP')||'unknown';
      if(!env.RATE_LIMIT_SALT)return json({error:'server configuration'},503);
      const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(env.RATE_LIMIT_SALT+address));
      const client=Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
      const now=Date.now();
      // Conditional insert makes the per-address 10-second throttle atomic.
      const inserted=await env.DB.prepare('INSERT INTO scores (id,name,score,continues,start_stage,cleared,created_at,client) SELECT ?,?,?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM scores WHERE client=? AND created_at>?)').bind(data.id,name,data.score,data.continues,data.startStage,data.cleared?1:0,now,client,client,now-10000).run();
      if(!inserted.meta.changes)return json({error:'wait before retry'},429);
      return json({id:data.id},201);
    }catch {return json({error:'server error'},500);}
  }
};

