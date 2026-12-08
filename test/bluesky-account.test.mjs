import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import http from 'node:http';
import {InternetService} from '../dist/core/service.js';
import {createBlueskyConnector} from '../dist/connectors/bluesky.js';
import {createWebServer,closeWebServer} from '../dist/adapters/web.js';
const did=letter=>'did:plc:'+letter.repeat(24);
const person=(letter,handle=letter+'.example.com')=>({did:did(letter),handle,displayName:'Person '+letter});

function fixture(t){
 const dir=mkdtempSync(join(tmpdir(),'li-public-bluesky-'));let now=Date.parse('2026-11-01T18:00:00Z');
 const state={people:[person('c'),person('d'),person('e')],calls:[],actors:[],bad:null,gate:null};
 const api=async(value,options)=>{const url=new URL(value);state.calls.push(url.pathname);assert.equal(options.bearerToken,undefined);assert.equal(options.apiKey,undefined);assert.equal(url.origin,'https://public.api.bsky.app');
  if(url.pathname.endsWith('getProfile'))state.actors.push(url.searchParams.get('actor'));
  if(url.pathname.endsWith('getProfile'))return person(url.searchParams.get('actor')==='other.example.com'||url.searchParams.get('actor')===did('b')?'b':'a');
  if(url.pathname.endsWith('getFollows')){
   if(state.gate)await state.gate;
   if(state.bad==='failure')throw new Error('Provider private-secret');
   const cursor=url.searchParams.get('cursor');const owner=person(state.bad==='owner'?'b':url.searchParams.get('actor')===did('b')?'b':'a');
   if(state.bad==='cursor')return {subject:owner,follows:[],cursor:'repeated'};
   return {subject:owner,follows:cursor?state.people.slice(2):state.people.slice(0,2),...(!cursor&&state.people.length>2?{cursor:'next'}:{})};
  }
  if(url.pathname.endsWith('getAuthorFeed')){const actor=url.searchParams.get('actor');return {feed:[{post:{uri:`at://${actor}/app.bsky.feed.post/post1`,author:{did:actor,handle:'person.example.com'},record:{text:'A useful public post from '+actor,createdAt:new Date(now).toISOString()},embed:{$type:'app.bsky.embed.images#view',images:[{thumb:'https://cdn.bsky.app/public.jpg'}]}}}]};}
  throw new Error('An unrelated provider was requested');
 };
 const connectors=[createBlueskyConnector(api)],options={apiFetcher:api,now:()=>now};
 const service=new InternetService(dir,connectors,options);
 t.after(()=>{service.close();rmSync(dir,{recursive:true,force:true});});
 return {dir,service,state,options,connectors,advance:value=>now+=value,sources:()=>service.sourceList({limit:100}).items};
}

test('a handle can be typed the way people type it, and a bad one says what is wrong',async t=>{
 const f=fixture(t);
 for(const [typed,asked] of [['name','name.bsky.social'],['@name','name.bsky.social'],[' name ','name.bsky.social'],['@a.example.com','a.example.com'],['https://bsky.app/profile/a.example.com','a.example.com'],['https://bsky.app/profile/name/post/abc','name.bsky.social'],[did('a'),did('a')]]){
  f.state.actors.length=0;await f.service.blueskyConnect(typed);assert.deepEqual(f.state.actors,[asked],typed);
 }
 const before=f.state.calls.length;
 for(const typed of ['','has space','a..b','-name','https://example.com/profile/a.example.com'])await assert.rejects(f.service.blueskyConnect(typed),/Use a Bluesky handle, such as name\.bsky\.social/,typed);
 assert.equal(f.state.calls.length,before,'nothing is asked of Bluesky');
});

test('public Bluesky connects without secrets, fully imports stable follows, and collects only public author posts',async t=>{
 const f=fixture(t);assert.equal(f.service.blueskyStatus().connected,false);const account=await f.service.blueskyConnect('a.example.com');assert.equal(account.mode,'public');assert.equal(account.account.id,did('a'));
 const result=await f.service.blueskyReconcile();assert.equal(result.status,'ok');assert.equal(result.added,3);assert.equal(f.service.blueskyStatus().followingCount,3);assert.ok(f.sources().every(source=>source.enabled&&source.config.actor.startsWith('did:')));
 const posts=await f.service.blueskyRefresh();assert.equal(posts.inserted,3);assert.equal(posts.failedSources,0);assert.equal(posts.account.reason,'not_due');assert.equal(f.service.itemList({connectorId:'bluesky'}).items.filter(item=>item.imageUrl).length,3);
 assert.ok(f.service.credentialStatus().items.every(value=>!value.configured));assert.equal(readdirSync(join(f.dir,'credentials')).length,0);
 const other=new InternetService(f.dir,f.connectors,f.options);try{assert.equal(other.blueskyStatus().connected,true);assert.equal(other.blueskyStatus().followingCount,3);}finally{other.close();}
});

test('complete public follow reconciliation preserves names, pauses, reading state, removals and restoration',async t=>{
 const f=fixture(t);await f.service.blueskyConnect('a.example.com');await f.service.blueskyRefresh();const source=f.sources().find(source=>source.config.actor===did('c'));
 f.service.sourceUpdate(source.id,{name:'My chosen name',weight:7});const item=f.service.itemList({sourceId:source.id}).items[0];f.service.itemUpdate(item.id,{read:true,saved:true});
 f.state.people=[person('d'),person('e')];assert.equal((await f.service.blueskyReconcile({force:true})).removed,1);assert.equal(f.sources().find(s=>s.id===source.id).enabled,false);
 f.state.people=[person('c','renamed.example.com'),person('d'),person('e')];assert.equal((await f.service.blueskyReconcile({force:true})).restored,1);const restored=f.sources().find(s=>s.id===source.id);assert.equal(restored.enabled,true);assert.equal(restored.weight,7);assert.equal(restored.name,'My chosen name');assert.equal(restored.config.actor,did('c'));assert.ok(f.service.itemList({sourceId:source.id}).items[0].saved);
 f.service.sourceUpdate(source.id,{enabled:false});f.state.people=[person('d')];await f.service.blueskyReconcile({force:true});f.state.people=[person('c'),person('d')];await f.service.blueskyReconcile({force:true});assert.equal(f.sources().find(s=>s.id===source.id).enabled,false);
});

test('public follows use complete pagination, daily due checks and sanitized failure backoff',async t=>{
 const f=fixture(t);await f.service.blueskyConnect('a.example.com');await f.service.blueskyReconcile();const before=f.state.calls.length;assert.equal((await f.service.blueskyReconcile()).reason,'not_due');assert.equal(f.state.calls.length,before);
 for(const bad of ['cursor','owner','failure']){f.state.bad=bad;const result=await f.service.blueskyReconcile({force:true});assert.equal(result.status,'error');assert.equal(f.sources().length,3);assert.ok(!JSON.stringify(result).includes('private-secret'));}
 const calls=f.state.calls.length;assert.equal((await f.service.blueskyReconcile()).reason,'not_due');assert.equal(f.state.calls.length,calls);
 f.state.bad=null;f.advance(24*3600000);const due=await f.service.accountReconcileDue();assert.equal(due.find(item=>item.provider==='bluesky').status,'ok');
});

test('public account switches cannot apply stale lists, and concurrent callers respect the shared lease',async t=>{
 const f=fixture(t);await f.service.blueskyConnect('a.example.com');await f.service.blueskyRefresh();let release;f.state.gate=new Promise(resolve=>release=resolve);
 const pending=f.service.blueskyReconcile({force:true});await new Promise(resolve=>setImmediate(resolve));
 const other=new InternetService(f.dir,f.connectors,f.options);try{const before=f.state.calls.length;assert.equal((await other.blueskyReconcile({force:true})).reason,'in_progress');assert.equal(f.state.calls.length,before);await other.blueskyConnect('other.example.com');}finally{other.close();}
 release();assert.equal((await pending).status,'error');assert.equal(f.service.blueskyStatus().account.id,did('b'));assert.equal(f.service.blueskyStatus().followingCount,0);assert.ok(f.sources().every(source=>!source.enabled));assert.equal(f.service.itemList().total,3);
 f.state.gate=null;await f.service.blueskyConnect('a.example.com');const resumed=await f.service.blueskyRefresh();assert.equal(resumed.account.status,'ok');assert.equal(resumed.account.restored,3);assert.ok(f.sources().every(source=>source.enabled));assert.equal(f.service.itemList().total,3);
});

test('manual Bluesky sources remain manual',async t=>{
 const f=fixture(t);const manual=f.service.sourceAdd({connectorId:'bluesky',name:'Manual author',config:{actor:did('c')}});f.service.sourceUpdate(manual.id,{enabled:false});await f.service.blueskyConnect('a.example.com');const result=await f.service.blueskyReconcile();assert.equal(result.added,2);assert.equal(result.existing,1);assert.equal(f.service.blueskyStatus().followingCount,2);assert.equal(f.sources().find(source=>source.id===manual.id).enabled,false);
 await f.service.blueskyRefresh();const item=f.service.itemList().items[0];f.service.itemUpdate(item.id,{read:true,saved:true});
 const db=new DatabaseSync(join(f.dir,'fn-internet.sqlite'));try{assert.equal(db.prepare('SELECT count(*) AS n FROM account_sources WHERE source_id=?').get(manual.id).n,0);}finally{db.close();}
 const kept=f.service.itemList().items.find(row=>row.id===item.id);assert.ok(kept.read&&kept.saved);assert.equal(f.service.sourceList().total,3);
});

test('public connection HTTP reads are local, mutations are protected and refresh never requests X',async t=>{
 const f=fixture(t),server=createWebServer(f.service);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>closeWebServer(server));
 const call=(path,method='GET',body,extra={})=>new Promise((resolve,reject)=>{const request=http.request({hostname:'127.0.0.1',port:server.address().port,path,method,headers:{...(body?{'content-type':'application/json','x-fn-internet':'1'}:{}),...extra}},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks))}));});request.on('error',reject);request.end(body?JSON.stringify(body):undefined);});
 assert.equal((await call('/api/v1/bluesky/connection')).data.connected,false);assert.equal(f.state.calls.length,0);
 assert.equal((await call('/api/v1/bluesky/connection','PUT',{actor:'a.example.com'},{'sec-fetch-site':'cross-site'})).status,403);
 assert.equal((await call('/api/v1/bluesky/connection','PUT',{actor:'a.example.com',password:'never-needed'})).status,400);
 assert.match((await call('/api/v1/bluesky/connection','PUT',{actor:'has space'})).data.error,/Use a Bluesky handle/);
 assert.equal((await call('/api/v1/bluesky/connection','PUT',{actor:'a.example.com'})).data.connected,true);
 assert.equal((await call('/api/v1/bluesky/refresh','POST',{})).data.inserted,3);assert.ok(!f.state.calls.some(path=>path.includes('/2/')));
 assert.equal((await call('/api/v1/bluesky/reconcile','POST',{})).data.status,'ok');
});
