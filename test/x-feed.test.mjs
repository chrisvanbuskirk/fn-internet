import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {InternetService} from '../dist/core/service.js';
import {createXConnector} from '../dist/connectors/x.js';
import {rankXItems,xFeedSettings,xFollowCheck,budgetDay} from '../dist/core/x-feed.js';
import {createWebServer,closeWebServer} from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

async function fixture(t,initial=Date.parse('2026-11-01T18:00:00Z'),following){
 const dir=plainLibrary(mkdtempSync(join(tmpdir(),'li-x-feed-')));let now=initial,homeCalls=0,rows=50,followingCount=3,sequence=1000,gate,fail=false;
 const paths=[];
 const api=async value=>{const url=new URL(value);paths.push(url.pathname);
  if(url.pathname==='/2/users/me')return {data:{id:'123',username:'fixture',name:'Fixture',...(following===undefined?{}:{public_metrics:{following_count:following}})}};
  if(url.pathname.endsWith('/following'))return {data:[{id:'1',username:'avery',name:'Avery'},{id:'2',username:'jordan',name:'Jordan'},{id:'3',username:'robin',name:'Robin'}].slice(0,followingCount)};
  if(url.pathname.endsWith('/reverse_chronological')){homeCalls++;if(gate)await gate;if(fail)throw new Error('Provider returned HTTP 403. private-secret');const count=Math.min(rows,Number(url.searchParams.get('max_results')));return {data:Array.from({length:count},(_,i)=>({id:String(++sequence),author_id:String(i%3+1),text:`A useful original idea ${sequence}`,created_at:new Date(now-i*1000).toISOString()})),meta:{result_count:count}};}
  throw new Error('Unexpected per-author request');
 };
 const options={apiFetcher:api,now:()=>now,tokenFetcher:async()=>({token_type:'bearer',access_token:'fixture-secret-access',refresh_token:'fixture-secret-refresh',expires_in:360000,scope:'tweet.read users.read follows.read offline.access'})};
 const connectors=[createXConnector(api)];const service=new InternetService(dir,connectors,options);
 service.accountConfigure('x',{clientId:'fixture-client',clientSecret:'fixture-client-secret'});
 const auth=service.accountAuthorize('x','http://127.0.0.1:4317/api/v1/accounts/x/callback');await service.accountCallback('x',{state:auth.state,code:'fixture'},'http://127.0.0.1:4317/api/v1/accounts/x/callback');await service.accountImport('x');
 t.after(()=>{service.close();rmSync(dir,{recursive:true,force:true});});
 return {service,dir,connectors,options,paths,calls:()=>homeCalls,advance:value=>now+=value,setFollowingCount:value=>followingCount=value,setRows:value=>rows=value,setFailure:value=>fail=value,setGate:value=>gate=value,start:()=>service.xFeedConfigure({...xFeedSettings.parse({}),enabled:true,activateFollows:true})};
}

test('a follow check states its price, from what X said at sign-in or who is here, whichever is more',async t=>{
 const check=f=>f.service.accountStatus().items.find(item=>item.provider==='x').followCheck;
 const said=await fixture(t,undefined,40);
 assert.deepEqual(check(said),{people:40,perPersonMicros:10000,ownedPerPersonMicros:1000,expectedMicros:400000,mostPeople:240,mostMicros:2400000,stopped:'x_collection_off'});
 const here=await fixture(t);
 assert.equal(check(here).people,here.service.accountStatus().items.find(item=>item.provider==='x').reconciliation.managedSources||null);
 const more=await fixture(t,undefined,1);
 const managed=more.service.accountStatus().items.find(item=>item.provider==='x').reconciliation.managedSources;
 assert.equal(check(more).people,Math.max(1,managed));
 assert.equal(here.service.accountStatus().items.find(item=>item.provider==='youtube').followCheck,undefined,'only X charges for this');
 assert.equal(xFollowCheck(null).expectedMicros,null);
 assert.equal(xFollowCheck(null).mostMicros,50_000_000,'the most it can cost is known before anyone has looked');
 assert.equal(xFollowCheck(6000).expectedMicros,50_000_000,'a check stops at 5,000 people');
});

test('connected X is a populated people dashboard before posts exist, and collection uses one following request',async t=>{
 const f=await fixture(t);const before=f.service.xFeed();assert.equal(before.account.connected,true);assert.equal(before.people.length,3);assert.equal(before.items.length,0);assert.ok(before.people.every(p=>!p.enabled));assert.equal(f.calls(),0);
 f.start();const results=await f.service.sync();assert.equal(f.calls(),1);assert.equal(results.length,1);assert.equal(results[0].sourceId,'x-home');assert.equal(results[0].inserted,50);assert.ok(!f.paths.some(path=>path.endsWith('/tweets')));
 assert.equal(f.service.xFeed().total,50);const item=f.service.xFeed().items[0];f.service.itemUpdate(item.id,{read:true,saved:true});
 const page=f.service.xFeed({limit:100});assert.ok(page.items.find(p=>p.id===item.id).saved);assert.ok(page.items.some(p=>p.reasons.some(reason=>reason.includes('saved posts'))));
 assert.equal((await f.service.xFeedRefresh()).reason,'cooldown');
 f.service.xFeedConfigure({...page.settings,enabled:false});assert.equal((await f.service.sync())[0].status,'skipped');assert.equal(f.calls(),1);
});

test("People's list shows the X posts that X's own list shows: no hidden words, no one quieted, and favorites agree",async t=>{
 const f=await fixture(t);f.start();await f.service.sync();
 const ids=page=>page.items.map(item=>item.id);
 assert.deepEqual(ids(f.service.peoplePosts({network:'x',limit:100})),ids(f.service.xFeed({mode:'latest',limit:100})));
 f.service.xFeedConfigure({...f.service.xFeed().settings,mutedWords:['1003']});
 const own=f.service.xFeed({mode:'latest',limit:100});
 assert.equal(own.total,49,'one post holds the hidden word');
 const people=f.service.peoplePosts({limit:100});
 assert.equal(people.total,49);
 assert.deepEqual(ids(people),ids(own));
 const person=own.people[0];
 f.service.personFavorite(person.id,true);
 const favorites=f.service.xFeed({mode:'latest',limit:100,favorite:true});
 assert.ok(favorites.total>0&&favorites.total<49);
 assert.ok(favorites.items.every(item=>item.sourceId===person.id));
 assert.deepEqual(ids(f.service.peoplePosts({network:'x',favorite:true,limit:100})),ids(favorites));
 assert.equal(f.service.xFeed({mode:'latest',limit:100,favorite:false}).total,49-favorites.total);
 assert.equal(f.service.peoplePostsMarkRead({network:'x',favorite:true}).marked,favorites.total);
 assert.equal(f.service.peoplePostsMarkRead().marked,49-favorites.total);
 assert.equal(f.service.itemList({connectorId:'x',unread:true}).total,1,'the post a hidden word hides was never shown, so it is not marked');
 const calls=f.calls();
 f.service.sourceUpdate(person.id,{enabled:false});
 assert.deepEqual(ids(f.service.peoplePosts({network:'x',limit:100})),ids(f.service.xFeed({mode:'latest',limit:100})),'quieting someone takes their posts out of both');
 assert.equal(f.service.peoplePosts({network:'x',favorite:true}).total,0);
 assert.equal(f.calls(),calls,'reading these lists asks X for nothing');
});

test('persisted post allowance caps forced, scheduled and concurrent calls; short responses release unused reservations',async t=>{
 const f=await fixture(t);f.start();
 for(let i=0;i<4;i++)assert.equal((await f.service.xFeedRefresh({force:true})).status,'ok');
 assert.equal(f.service.xFeed().budget.usedOrReservedCents,100);assert.equal((await f.service.xFeedRefresh({force:true})).reason,'budget_exhausted');assert.equal(f.calls(),4);
 const other=new InternetService(f.dir,f.connectors,f.options);try{assert.equal((await other.xFeedRefresh({force:true})).reason,'budget_exhausted');}finally{other.close();}
 f.advance(86400000);f.setRows(7);assert.equal((await f.service.xFeedRefresh({force:true})).fetched,7);assert.equal(f.service.xFeed().budget.usedOrReservedCents,3.5);
 let release;f.setGate(new Promise(resolve=>release=resolve));const pending=f.service.xFeedRefresh({force:true});
 const concurrent=new InternetService(f.dir,f.connectors,f.options);try{assert.equal((await concurrent.xFeedRefresh({force:true})).reason,'busy');}finally{concurrent.close();}
 release();await pending;
});

test('failures retain allowance without secrets, including a conservative reservation across Denver midnight',async t=>{
 const f=await fixture(t,Date.parse('2026-11-02T06:59:30Z'));f.start();f.setFailure(true);
 const result=await f.service.xFeedRefresh({force:true});assert.equal(result.status,'error');assert.ok(result.error.includes('HTTP 403'));assert.ok(!JSON.stringify(result).includes('private-secret'));assert.equal(f.service.xFeed().budget.usedOrReservedCents,25);
 f.advance(60000);assert.equal(budgetDay(Date.parse('2026-11-02T07:00:30Z')),'2026-11-02');assert.equal(f.service.xFeed().budget.usedOrReservedCents,25);
 f.setFailure(false);for(let i=0;i<3;i++)await f.service.xFeedRefresh({force:true});assert.equal((await f.service.xFeedRefresh({force:true})).reason,'budget_exhausted');assert.equal(f.service.xFeed().total,150);
});

test('paused people are respected and an account switch during a read cannot commit posts',async t=>{
 const f=await fixture(t);f.start();const first=f.service.xFeed().people[0];f.service.sourceUpdate(first.id,{enabled:false});await f.service.xFeedRefresh({force:true});assert.ok(!f.service.xFeed().items.some(item=>item.sourceId===first.id));
 for(const person of f.service.xFeed().people)f.service.sourceUpdate(person.id,{enabled:false});const calls=f.calls();assert.equal((await f.service.xFeedRefresh({force:true})).reason,'no_people');assert.equal(f.calls(),calls);
 f.start();let release;f.setGate(new Promise(resolve=>release=resolve));const pending=f.service.xFeedRefresh({force:true});await new Promise(resolve=>setImmediate(resolve));
 f.service.accountConfigure('x',{clientId:'another-client',clientSecret:'another-secret'});release();assert.equal((await pending).status,'error');assert.equal(f.service.xFeed().account.connected,false);
 const before=f.paths.length;const afterSwitch=await f.service.sync();assert.equal(afterSwitch[0].status,'skipped');assert.equal(f.paths.length,before,'account changes cannot fall back to unbudgeted per-author collection');
});

test('ranking is transparent, favors chosen people/topics, balances voices and uses literal muted terms',()=>{
 const now=Date.parse('2026-11-01T18:00:00Z');
 const make=(id,sourceId,title,age=0)=>({weight:1,item:{id,sourceId,sourceName:sourceId,connectorId:'x',externalId:id,url:`https://x.com/i/status/${id}`,title,summary:title,kind:'post',fetchedAt:new Date(now-age*3600000).toISOString(),read:false,saved:false}});
 const items=[make('1','a','Fresh chatter'),make('2','b','AI and design',6),make('3','b','Another useful original idea',7),make('4','c','A muted C++ discussion'),make('5','d','A chair design note')];
 const settings=xFeedSettings.parse({favorites:['b'],interests:['AI'],mutedWords:['C++']});const ranked=rankXItems(items,settings,new Set(),now);
 assert.equal(ranked[0].id,'2');assert.ok(ranked[0].reasons.includes('Favorite person'));assert.ok(ranked[0].reasons.some(reason=>reason.includes('AI')));assert.ok(!ranked.some(item=>item.id==='4'));assert.ok(ranked.find(item=>item.id==='5').reasons.every(reason=>!reason.includes('Matches')));
 assert.equal(rankXItems(items,settings,new Set(),now,true)[0].id,'1');assert.ok(ranked.find(item=>item.id==='3').reasons.includes('Balanced with other voices'));
});

test('X feed HTTP reads stay local and paid/configuration operations require protected JSON mutations',async t=>{
 const f=await fixture(t);const server=createWebServer(f.service);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>closeWebServer(server));
 const call=(path,method='GET',body,headers={})=>new Promise((resolve,reject)=>{const req=http.request({hostname:'127.0.0.1',port:server.address().port,path,method,headers:{...(body?{'content-type':'application/json','x-fn-internet':'1'}:{}),...headers}},res=>{const chunks=[];res.on('data',chunk=>chunks.push(chunk));res.on('end',()=>resolve({status:res.statusCode,data:JSON.parse(Buffer.concat(chunks).toString())}));});req.on('error',reject);req.end(body?JSON.stringify(body):undefined);});
 assert.equal((await call('/api/v1/x/feed')).data.account.connected,true);assert.equal(f.calls(),0);
 assert.equal((await call('/api/v1/x/feed/refresh','GET')).status,405);assert.equal((await call('/api/v1/x/feed/refresh','POST',{}, {'sec-fetch-site':'cross-site'})).status,403);
 assert.equal((await call('/api/v1/x/feed/settings','PUT',{enabled:true,dailyBudgetCents:10001})).status,400);
 assert.equal((await call('/api/v1/x/feed/settings','PUT',{enabled:true,dailyBudgetCents:100,activateFollows:true})).status,200);
 assert.equal((await call('/api/v1/x/feed/refresh','POST',{})).data.inserted,50);assert.equal(f.calls(),1);
});


test('unfollowing a favorite preserves the choice without blocking later preference edits',async t=>{
 const f=await fixture(t);f.start();const page=f.service.xFeed();const favorite=page.people.find(person=>person.username==='robin');
 f.service.xFeedConfigure({...page.settings,favorites:[favorite.id]});f.setFollowingCount(2);
 assert.equal((await f.service.accountReconcile('x',{force:true})).removed,1);
 const current=f.service.xFeed();assert.equal(current.people.length,2);assert.ok(current.settings.favorites.includes(favorite.id));
 const updated=f.service.xFeedConfigure({...current.settings,interests:['design']});assert.deepEqual(updated.settings.interests,['design']);assert.ok(updated.settings.favorites.includes(favorite.id));
 assert.throws(()=>f.service.xFeedConfigure({...updated.settings,favorites:['unrelated-source']}),/Choose favorites/);
});

test('a refresh that leaves X out though it is on says why in its list, and when X can be read again', async t => {
 const f=await fixture(t);f.start();
 await f.service.collectNow({},'app');
 assert.equal(f.calls(),1);
 const first=f.service.lastRefreshProgress();
 assert.ok(first.recent.some(step=>step.section==='x'&&step.status==='ok'&&!step.waiting),'when it runs, it is a source like any other');
 const tried=f.service.xFeed().lastAttemptAt;

 f.advance(10*60000);
 await f.service.collectNow({},'app');
 assert.equal(f.calls(),1,'ten minutes on, the refresh does not pay X again');
 const waited=f.service.lastRefreshProgress().recent.find(step=>step.section==='x');
 assert.deepEqual(waited,{sourceId:null,name:'X following feed',section:'x',status:'waited',inserted:0,waiting:{reason:'cooldown',until:new Date(Date.parse(tried)+30*60000).toISOString()}});
 assert.equal(f.service.lastRefreshProgress().sections.x,undefined,'it still comes off the count');

 f.advance(21*60000);
 await f.service.collectNow({},'app');
 assert.equal(f.calls(),2);
 assert.ok(!f.service.lastRefreshProgress().recent.some(step=>step.waiting));

 // Off is the person's choice, not something to explain in every refresh.
 f.service.xFeedConfigure({...f.service.xFeed().settings,enabled:false});
 await f.service.collectNow({},'app');
 assert.ok(!(f.service.lastRefreshProgress()?.recent??[]).some(step=>step.section==='x'));
});

test('a refresh says when the allowance is why X was left out',async t=>{
 const f=await fixture(t);f.start();
 for(let i=0;i<4;i++)await f.service.xFeedRefresh({force:true});
 f.advance(31*60000);
 await f.service.collectNow({},'app');
 const waited=f.service.lastRefreshProgress().recent.find(step=>step.section==='x');
 assert.deepEqual(waited.waiting,{reason:'budget_exhausted'});
});

test('a shared X request records each person it covered, even if the batch held no post for them', async t => {
  const f = await fixture(t);
  f.start();
  f.setRows(1);
  const { run } = await f.service.collectNow({}, 'app');
  const events = f.service.collectionLog({ runId: run.id }).items;
  assert.equal(events.length, 4);
  assert.equal(events.find(event => event.sourceId === null).inserted, 1);
  const author = events.find(event => event.sourceId && event.reason === 'checked');
  assert.deepEqual([author.found, author.inserted], [1, 1]);
  assert.equal(events.filter(event => event.reason === 'shared_empty' && event.found === 0).length, 2);
  f.advance(1000);
  await f.service.sync(author.sourceId, 'agent');
  const last = f.service.collectionLog({ sourceId: author.sourceId }).items[0];
  assert.deepEqual([last.reason, last.scope, last.startedBy], ['cooldown', 'source', 'agent']);
  assert.equal(f.calls(), 1);
});

test('a person enabled during a shared X request gets an outcome for the post that committed', async t => {
  const f = await fixture(t);
  f.start();
  f.setRows(3);
  const person = f.service.xFeed().people.at(-1);
  f.service.sourceUpdate(person.id, { enabled: false });
  let release;
  f.setGate(new Promise(resolve => { release = resolve; }));
  const pending = f.service.xFeedRefresh({ force: true });
  while (!f.calls()) await new Promise(resolve => setImmediate(resolve));
  f.service.sourceUpdate(person.id, { enabled: true });
  release();
  assert.equal((await pending).inserted, 3);
  const [event] = f.service.collectionLog({ sourceId: person.id }).items;
  assert.deepEqual([event.reason, event.found, event.inserted], ['checked', 1, 1]);
});
