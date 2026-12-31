import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';
import {InternetService} from '../dist/core/service.js';
import {Agent} from '../dist/core/agent.js';
import {ScriptedRuntime} from './fixtures/scripted-runtime.mjs';
import {createXConnector} from '../dist/connectors/x.js';
import {ProviderRefusedError} from '../dist/connectors/api-http.js';
import {rankXItems,xFeedSettings,xFeedSettingsRevision,xFollowCheck,budgetDay} from '../dist/core/x-feed.js';
import {TOOLS} from '../dist/core/tools.js';
import {createWebServer,closeWebServer} from '../dist/adapters/web.js';
import { plainLibrary } from './fixtures/plain-library.mjs';

async function fixture(t,initial=Date.parse('2026-11-01T18:00:00Z'),following){
 const dir=plainLibrary(mkdtempSync(join(tmpdir(),'li-x-feed-')));let now=initial,homeCalls=0,rows=50,followingCount=3,sequence=1000,gate,fail=false,pictures=0;
 const paths=[];
 const api=async value=>{const url=new URL(value);paths.push(url.pathname);
  if(url.pathname==='/2/users/me')return {data:{id:'123',username:'fixture',name:'Fixture',...(following===undefined?{}:{public_metrics:{following_count:following}})}};
  if(url.pathname.endsWith('/following'))return {data:[{id:'1',username:'avery',name:'Avery'},{id:'2',username:'jordan',name:'Jordan'},{id:'3',username:'robin',name:'Robin'}].slice(0,followingCount)};
  if(url.pathname.endsWith('/reverse_chronological')){homeCalls++;if(gate)await gate;if(fail==='refused')throw new ProviderRefusedError('Provider returned HTTP 429.',429);if(fail)throw new Error('Provider returned HTTP 403. private-secret');const count=Math.min(rows,Number(url.searchParams.get('max_results')));const data=Array.from({length:count},(_,i)=>({id:String(++sequence),author_id:String(i%3+1),text:`A useful original idea ${sequence}`,created_at:new Date(now-i*1000).toISOString(),...(pictures?{attachments:{media_keys:Array.from({length:pictures},(_,n)=>`3_${sequence}_${n}`)}}:{})}));return {data,...(pictures?{includes:{media:data.flatMap(row=>row.attachments.media_keys.map(media_key=>({media_key,type:'photo',url:`https://pbs.twimg.com/media/${media_key}.jpg`})))}}:{}),meta:{result_count:count}};}
  throw new Error('Unexpected per-author request');
 };
 const options={apiFetcher:api,now:()=>now,tokenFetcher:async()=>({token_type:'bearer',access_token:'fixture-secret-access',refresh_token:'fixture-secret-refresh',expires_in:360000,scope:'tweet.read users.read follows.read offline.access'})};
 const connectors=[createXConnector(api)];const service=new InternetService(dir,connectors,options);
 service.accountConfigure('x',{clientId:'fixture-client',clientSecret:'fixture-client-secret'});
 const auth=service.accountAuthorize('x','http://127.0.0.1:4317/api/v1/accounts/x/callback');await service.accountCallback('x',{state:auth.state,code:'fixture'},'http://127.0.0.1:4317/api/v1/accounts/x/callback');await service.accountImport('x');
 t.after(()=>{service.close();rmSync(dir,{recursive:true,force:true});});
 return {service,dir,connectors,options,paths,calls:()=>homeCalls,advance:value=>now+=value,setFollowingCount:value=>followingCount=value,setRows:value=>rows=value,setPictures:value=>pictures=value,setFailure:value=>fail=value,setGate:value=>gate=value,start:()=>service.xFeedConfigure({...xFeedSettings.parse({}),enabled:true,activateFollows:true})};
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
 f.start();const results=await f.service.sync();assert.equal(f.calls(),1);assert.equal(results.length,1);assert.equal(results[0].sourceId,'x-home');assert.equal(results[0].inserted,40,'a dollar a day has room for 40 posts with four pictures each');assert.ok(!f.paths.some(path=>path.endsWith('/tweets')));
 assert.equal(f.service.xFeed().total,40);const item=f.service.xFeed().items[0];f.service.itemUpdate(item.id,{read:true,saved:true});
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
 assert.equal(own.total,39,'one post holds the hidden word');
 const people=f.service.peoplePosts({limit:100});
 assert.equal(people.total,39);
 assert.deepEqual(ids(people),ids(own));
 const person=own.people[0];
 f.service.personFavorite(person.id,true);
 const favorites=f.service.xFeed({mode:'latest',limit:100,favorite:true});
 assert.ok(favorites.total>0&&favorites.total<39);
 assert.ok(favorites.items.every(item=>item.sourceId===person.id));
 assert.deepEqual(ids(f.service.peoplePosts({network:'x',favorite:true,limit:100})),ids(favorites));
 assert.equal(f.service.xFeed({mode:'latest',limit:100,favorite:false}).total,39-favorites.total);
 assert.equal(f.service.peoplePostsMarkRead({network:'x',favorite:true}).marked,favorites.total);
 assert.equal(f.service.peoplePostsMarkRead().marked,39-favorites.total);
 assert.equal(f.service.itemList({connectorId:'x',unread:true}).total,1,'the post a hidden word hides was never shown, so it is not marked');
 const calls=f.calls();
 f.service.sourceUpdate(person.id,{enabled:false});
 assert.deepEqual(ids(f.service.peoplePosts({network:'x',limit:100})),ids(f.service.xFeed({mode:'latest',limit:100})),'quieting someone takes their posts out of both');
 assert.equal(f.service.peoplePosts({network:'x',favorite:true}).total,0);
 assert.equal(f.calls(),calls,'reading these lists asks X for nothing');
});

test('persisted post allowance caps forced, scheduled and concurrent calls; short responses release unused reservations',async t=>{
 const f=await fixture(t);f.start();
 // Each check asks for as many posts as what's left could pay for with four pictures each, then gives back what X didn't charge.
 const asked=[];
 for(let i=0;i<20;i++){const result=await f.service.xFeedRefresh({force:true});if(result.reason==='budget_exhausted')break;assert.equal(result.status,'ok');asked.push(result.fetched);}
 assert.deepEqual(asked.slice(0,4),[40,32,25,20]);
 const used=f.service.xFeed().budget.usedOrReservedCents;
 assert.ok(used<=100&&used>100-12.5,'it stops with less left than five posts with pictures would need, never past the allowance');
 assert.equal(f.calls(),asked.length);assert.equal(asked.reduce((sum,posts)=>sum+posts,0)*0.5,used);
 assert.equal((await f.service.xFeedRefresh({force:true})).reason,'budget_exhausted');assert.equal(f.calls(),asked.length);
 const other=new InternetService(f.dir,f.connectors,f.options);try{assert.equal((await other.xFeedRefresh({force:true})).reason,'budget_exhausted');}finally{other.close();}
 f.advance(86400000);f.setRows(7);assert.equal((await f.service.xFeedRefresh({force:true})).fetched,7);assert.equal(f.service.xFeed().budget.usedOrReservedCents,3.5);
 let release;f.setGate(new Promise(resolve=>release=resolve));const pending=f.service.xFeedRefresh({force:true});
 const concurrent=new InternetService(f.dir,f.connectors,f.options);try{assert.equal((await concurrent.xFeedRefresh({force:true})).reason,'busy');}finally{concurrent.close();}
 release();await pending;
});

test('failures retain allowance without secrets, including a conservative reservation across Denver midnight',async t=>{
 const f=await fixture(t,Date.parse('2026-11-02T06:59:30Z'));f.start();f.setFailure(true);
 const result=await f.service.xFeedRefresh({force:true});assert.equal(result.status,'error');assert.ok(result.error.includes('HTTP 403'));assert.ok(!JSON.stringify(result).includes('private-secret'));
 // X may have charged for 40 posts and four pictures each, so all of that stays counted.
 assert.equal(f.service.xFeed().budget.usedOrReservedCents,100);
 f.advance(60000);assert.equal(budgetDay(Date.parse('2026-11-02T07:00:30Z')),'2026-11-02');assert.equal(f.service.xFeed().budget.usedOrReservedCents,100);
 f.setFailure(false);const calls=f.calls();assert.equal((await f.service.xFeedRefresh({force:true})).reason,'budget_exhausted');assert.equal(f.calls(),calls);assert.equal(f.service.xFeed().total,0);
});

test('the pictures X bills are counted, and a refusal gives the whole reservation back',async t=>{
 const f=await fixture(t);f.start();f.setRows(10);f.setPictures(2);
 assert.equal((await f.service.xFeedRefresh({force:true})).fetched,10);
 assert.equal(f.service.xFeed().budget.usedOrReservedCents,15,'10 posts and 20 pictures, half a cent each');
 // More pictures than the four a post can carry would be past the reservation. X charged them, so they count.
 f.setRows(5);f.setPictures(5);await f.service.xFeedRefresh({force:true});
 assert.equal(f.service.xFeed().budget.usedOrReservedCents,30);
 f.setFailure('refused');const refused=await f.service.xFeedRefresh({force:true});
 assert.equal(refused.status,'error');assert.match(refused.error,/nothing was charged, and the allowance is back/);
 assert.equal(f.service.xFeed().budget.usedOrReservedCents,30);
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
 assert.equal((await call('/api/v1/x/feed/refresh','POST',{})).data.inserted,40);assert.equal(f.calls(),1);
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
 for(let i=0;i<20&&(await f.service.xFeedRefresh({force:true})).reason!=='budget_exhausted';i++);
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

test('PATCH /api/v1/x/feed/settings updates ranking or a single favorite atomically without restoring stale budget or collection state', async t => {
  const f = await fixture(t);
  f.service.xFeedConfigure({ ...xFeedSettings.parse({}), enabled: true, dailyBudgetCents: 1000, activateFollows: true });
  const people = f.service.xFeed().people;
  // Another client stops collection and lowers the daily allowance to $0.50.
  f.service.xFeedPatch({ enabled: false, dailyBudgetCents: 50 });

  const server = createWebServer(f.service);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => closeWebServer(server));
  const patch = async body => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/x/feed/settings`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-fn-internet': '1' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  // Editing topics sends only { interests } and must keep collection stopped and budget at $0.50.
  const topics = await patch({ interests: ['systems'] });
  assert.equal(topics.status, 200);
  assert.equal(topics.body.settings.enabled, false);
  assert.equal(topics.body.settings.dailyBudgetCents, 50);
  assert.deepEqual(topics.body.settings.interests, ['systems']);

  // Two single-person favorite toggles preserve each other and existing topics.
  assert.equal((await patch({ favorite: { id: people[0].id, value: true } })).status, 200);
  const both = await patch({ favorite: { id: people[1].id, value: true } });
  assert.equal(both.status, 200);
  assert.deepEqual(both.body.settings.favorites.sort(), [people[0].id, people[1].id].sort());
  assert.deepEqual(both.body.settings.interests, ['systems']);

  // Removing one favorite leaves the other intact.
  const removed = await patch({ favorite: { id: people[0].id, value: false } });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.body.settings.favorites, [people[1].id]);

  // Empty patch, activateFollows alone, and simultaneous favorite/favorites are rejected with 400.
  assert.equal((await patch({})).status, 400);
  assert.equal((await patch({ activateFollows: true })).status, 400);
  assert.equal((await patch({ favorite: { id: people[0].id, value: true }, favorites: [people[0].id] })).status, 400);

  // Full PUT honors expectedRevision to prevent stale overwrite of newer allowance or favorites.
  const rev = f.service.xFeed().settingsRevision;
  assert.equal(typeof rev, 'string');
  f.service.xFeedPatch({ dailyBudgetCents: 25 });
  const put = async body => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/x/feed/settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-fn-internet': '1' },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const stalePut = await put({ ...f.service.xFeed().settings, dailyBudgetCents: 1000, expectedRevision: rev });
  assert.equal(stalePut.status, 409);
  assert.equal(stalePut.body.code, 'stale');
  assert.equal(f.service.xFeed().settings.dailyBudgetCents, 25);

  const freshPut = await put({ ...f.service.xFeed().settings, interests: ['security'], expectedRevision: f.service.xFeed().settingsRevision });
  assert.equal(freshPut.status, 200);
  assert.deepEqual(freshPut.body.settings.interests, ['security']);

  // Non-host authorization check runs inside the write transaction.
  assert.throws(
    () => f.service.xFeedPatch({ dailyBudgetCents: 500 }, { onThisComputer: false }),
    error => error.name === 'ThisComputerOnlyError',
  );
  assert.equal(f.service.xFeed().settings.dailyBudgetCents, 25);

  // Account-bound revisions differ across accounts even when settings are identical.
  assert.notEqual(
    xFeedSettingsRevision('acct-a', f.service.xFeed().settings),
    xFeedSettingsRevision('acct-b', f.service.xFeed().settings),
  );

  // Agent x_feed_settings tool uses scoped xFeedPatch so ranking edits never resurrect stopped collection or old budgets.
  const tool = TOOLS.find(entry => entry.name === 'x_feed_settings');
  const toolResult = tool.run({ service: f.service, onThisComputer: true }, { interests: ['databases'] });
  assert.equal(toolResult.settings.enabled, false);
  assert.equal(toolResult.settings.dailyBudgetCents, 25);
  assert.deepEqual(toolResult.settings.interests, ['databases']);

  // xWords Undo applies an inverse diff atomically so undoing an earlier edit preserves subsequent and concurrent additions.
  f.service.xFeedPatch({ interests: [] });
  const first = f.service.xWords({ list: 'topics', add: ['One'] });
  f.service.xWords({ list: 'topics', add: ['Two'] });
  assert.deepEqual(f.service.xFeed().settings.interests, ['One', 'Two']);
  let atomicDepth = 0;
  const origAtomically = f.service.store.atomically.bind(f.service.store);
  f.service.store.atomically = fn => {
    atomicDepth += 1;
    try { return origAtomically(fn); }
    finally { atomicDepth -= 1; }
  };
  const origXConfigure = f.service.store.xConfigure.bind(f.service.store);
  let sawAtomicUndo = false;
  f.service.store.xConfigure = (...args) => {
    if (atomicDepth > 0) sawAtomicUndo = true;
    return origXConfigure(...args);
  };
  f.service.undo(first.undo);
  f.service.store.atomically = origAtomically;
  f.service.store.xConfigure = origXConfigure;
  assert.equal(sawAtomicUndo, true, 'xWords Undo must compute and write inside a single store.atomically transaction');
  assert.deepEqual(f.service.xFeed().settings.interests, ['Two'], 'undoing One must preserve Two');

  // H-06 desktop stale Start: PATCH with expectedRevision rejects when allowance changed concurrently.
  f.service.xFeedPatch({ enabled: false, dailyBudgetCents: 1000 });
  const startRev = f.service.xFeed().settingsRevision;
  f.service.xFeedPatch({ dailyBudgetCents: 25 });
  const staleStart = await patch({ enabled: true, dailyBudgetCents: 1000, activateFollows: false, expectedRevision: startRev });
  assert.equal(staleStart.status, 409);
  assert.equal(staleStart.body.code, 'stale');
  assert.equal(f.service.xFeed().settings.enabled, false);
  assert.equal(f.service.xFeed().settings.dailyBudgetCents, 25);
});

test('agent x_feed_settings cost card binds reviewed account and revision so switching X accounts refuses the old card (H-06)', async t => {
  let activeAccount = { id: '1001', username: 'alice', name: 'Alice' };
  const dir = plainLibrary(mkdtempSync(join(tmpdir(), 'li-x-acct-switch-')));
  const api = async value => {
    const url = new URL(value);
    if (url.pathname === '/2/users/me') return { data: activeAccount };
    if (url.pathname.endsWith('/following')) return { data: [{ id: '1', username: 'avery', name: 'Avery' }] };
    return { data: [], meta: { result_count: 0 } };
  };
  const service = new InternetService(dir, [createXConnector(api)], {
    apiFetcher: api,
    tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'tok-secret', refresh_token: 'ref-secret', expires_in: 360000, scope: 'tweet.read users.read follows.read offline.access' }),
  });
  t.after(() => { service.close(); rmSync(dir, { recursive: true, force: true }); });
  service.accountConfigure('x', { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' });
  const connectCurrent = async () => {
    const auth = service.accountAuthorize('x', 'http://127.0.0.1:4317/api/v1/accounts/x/callback');
    await service.accountCallback('x', { state: auth.state, code: 'code' }, 'http://127.0.0.1:4317/api/v1/accounts/x/callback');
  };
  await connectCurrent();
  service.xFeedPatch({ enabled: false, dailyBudgetCents: 50 });

  // Prepare an x_feed_settings cost card on Account A (@alice) to enable collection at $10/day.
  const runtime = new ScriptedRuntime([[{ call: { name: 'x_feed_settings', args: { enabled: true, dailyBudgetCents: 1000 } } }]]);
  const agent = new Agent(service, { runtimes: [runtime] });
  const run = await agent.begin({ question: 'Turn on X collection with a $10 daily allowance' });
  const proposals = [];
  for await (const event of run(AbortSignal.timeout(5000))) {
    if (event.type === 'proposal') proposals.push(event.proposal);
  }
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].level, 'cost');
  assert.ok(proposals[0].changes.some(line => line.includes('@alice')), 'card must name the reviewed account');

  // Switch connected X account to Account B (@bob) with identical disabled/$0.50 initial settings.
  activeAccount = { id: '2002', username: 'bob', name: 'Bob' };
  await connectCurrent();
  service.xFeedPatch({ enabled: false, dailyBudgetCents: 50 });

  // Approving Account A's card on the host must be refused, leaving Account B disabled at $0.50.
  const outcome = await agent.decide(proposals[0].id, { digest: proposals[0].digest, decision: 'apply' }, 'person');
  assert.equal(outcome.status, 'failed');
  assert.equal(service.xFeed().settings.enabled, false);
  assert.equal(service.xFeed().settings.dailyBudgetCents, 50);

  // Legacy unexpired X spending proposals saved without expectedRevision must ALSO be refused (H-06).
  const legacyRuntime = new ScriptedRuntime([[{ call: { name: 'x_feed_settings', args: { enabled: true, dailyBudgetCents: 1000 } } }]]);
  const legacyAgent = new Agent(service, { runtimes: [legacyRuntime] });
  const legacyRun = await legacyAgent.begin({ question: 'Enable X collection at $10' });
  const legacyCards = [];
  for await (const event of legacyRun(AbortSignal.timeout(5000))) {
    if (event.type === 'proposal') legacyCards.push(event.proposal);
  }
  assert.equal(legacyCards.length, 1);
  // Rewrite the stored action & digest to simulate a pre-Round-4 legacy proposal lacking expectedRevision.
  const { createHash } = await import('node:crypto');
  const legacyArgs = { enabled: true, dailyBudgetCents: 1000 };
  const legacyDigest = createHash('sha256').update(JSON.stringify(['x_feed_settings', legacyArgs])).digest('hex');
  service.store.db.prepare('UPDATE agent_proposals SET input = ?, digest = ? WHERE id = ?')
    .run(JSON.stringify(legacyArgs), legacyDigest, legacyCards[0].id);
  const legacyOutcome = await legacyAgent.decide(legacyCards[0].id, { digest: legacyDigest, decision: 'apply' }, 'person');
  assert.equal(legacyOutcome.status, 'failed', 'legacy unbound X spending card must be refused');
  assert.equal(service.xFeed().settings.enabled, false);

  // Deduplication: two identical X spending tool calls in one turn produce ONE open proposal, and activateFollows alone (true OR false) is refused.
  const dedupRuntime = new ScriptedRuntime([[
    { call: { name: 'x_feed_settings', args: { enabled: true, dailyBudgetCents: 1000 } } },
    { call: { name: 'x_feed_settings', args: { enabled: true, dailyBudgetCents: 1000 } } },
    { call: { name: 'x_feed_settings', args: { activateFollows: true } } },
    { call: { name: 'x_feed_settings', args: { activateFollows: false } } },
  ]]);
  const dedupAgent = new Agent(service, { runtimes: [dedupRuntime] });
  const dedupRun = await dedupAgent.begin({ question: 'Turn on X collection at $10' });
  const dedupCards = [];
  for await (const event of dedupRun(AbortSignal.timeout(5000))) {
    if (event.type === 'proposal') dedupCards.push(event.proposal);
  }
  assert.equal(dedupCards.length, 1, 'identical X spending calls must deduplicate to a single proposal');
  assert.equal(dedupRuntime.results[2].status, 'refused', 'activateFollows: true alone must be refused before offering a card');
  assert.equal(dedupRuntime.results[3].status, 'refused', 'activateFollows: false alone must be refused before offering a card');

  // Paid x_feed_refresh cards bind the reviewed X account and revision; switching accounts or replaying a legacy unbound card refuses with 0 spend (H-06).
  // Also verify accountReconcile('x') reports newly created paused X sources in addedSourceIds (M-05).
  let homeCalls = 0;
  const xApi = async value => {
    const url = new URL(value);
    if (url.pathname === '/2/users/me') return { data: activeAccount };
    if (url.pathname.endsWith('/following')) {
      return { data: activeAccount.id === '1001' ? [{ id: '1', username: 'avery', name: 'Avery' }] : [{ id: '2', username: 'blair', name: 'Blair' }] };
    }
    if (url.pathname.includes('/timelines/reverse_chronological')) {
      homeCalls += 1;
      const authorId = activeAccount.id === '1001' ? '1' : '2';
      return { data: [{ id: '900', author_id: authorId, text: 'Synthetic post', created_at: new Date().toISOString() }], meta: { result_count: 1, newest_id: '900' } };
    }
    return { data: [], meta: { result_count: 0 } };
  };
  const dir2 = plainLibrary(mkdtempSync(join(tmpdir(), 'li-x-refresh-bind-')));
  const svc2 = new InternetService(dir2, [createXConnector(xApi)], {
    apiFetcher: xApi,
    tokenFetcher: async () => ({ token_type: 'bearer', access_token: 'tok-secret', refresh_token: 'ref-secret', expires_in: 360000, scope: 'tweet.read users.read follows.read offline.access' }),
  });
  t.after(() => { svc2.close(); rmSync(dir2, { recursive: true, force: true }); });
  svc2.accountConfigure('x', { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' });
  const connect2 = async () => {
    const auth = svc2.accountAuthorize('x', 'http://127.0.0.1:4317/api/v1/accounts/x/callback');
    await svc2.accountCallback('x', { state: auth.state, code: 'code' }, 'http://127.0.0.1:4317/api/v1/accounts/x/callback');
  };
  activeAccount = { id: '1001', username: 'alice', name: 'Alice' };
  await connect2();
  const reconciledA = await svc2.accountReconcile('x', { force: true });
  assert.equal(reconciledA.added, 1);
  assert.equal(reconciledA.addedSourceIds.length, 1, 'paused newly created X follows must still appear in addedSourceIds');
  svc2.xFeedPatch({ enabled: true, dailyBudgetCents: 50, activateFollows: true });

  // Generate paid x_feed_refresh card on Account A (@alice).
  const refreshRuntime = new ScriptedRuntime([[{ call: { name: 'x_feed_refresh', args: {} } }]]);
  const refreshAgent = new Agent(svc2, { runtimes: [refreshRuntime] });
  const refreshRun = await refreshAgent.begin({ question: 'Collect my X posts now' });
  const refreshCards = [];
  for await (const event of refreshRun(AbortSignal.timeout(5000))) {
    if (event.type === 'proposal') refreshCards.push(event.proposal);
  }
  assert.equal(refreshCards.length, 1);
  assert.equal(refreshCards[0].level, 'cost');
  assert.ok(refreshCards[0].changes.some(line => line.includes('@alice')), 'refresh card must name the reviewed X account');

  // Switch connected X account to Account B (@bob) with equivalent enabled/$0.50 settings and an enabled follow.
  activeAccount = { id: '2002', username: 'bob', name: 'Bob' };
  await connect2();
  await svc2.accountReconcile('x', { force: true });
  svc2.xFeedPatch({ enabled: true, dailyBudgetCents: 50, activateFollows: true });
  const bobRev = svc2.xFeed().settingsRevision;

  // Approving Account A's refresh card must fail with 0 timeline calls and 0 spend on Account B.
  const crossAcctRefresh = await refreshAgent.decide(refreshCards[0].id, { digest: refreshCards[0].digest, decision: 'apply' }, 'person');
  assert.equal(crossAcctRefresh.status, 'failed', 'refresh card from Account A must fail after switching to Account B');
  assert.equal(homeCalls, 0, 'switched account must not be queried');
  assert.equal(svc2.xFeed().budget.usedOrReservedCents, 0, 'switched account must incur 0 spend');

  // Direct service.xFeedRefresh with a stale expectedRevision must throw StaleStateError with 0 spend.
  await assert.rejects(
    () => svc2.xFeedRefresh({ force: true, expectedRevision: '0'.repeat(64) }),
    error => error.name === 'StaleStateError',
  );
  assert.equal(homeCalls, 0);
  assert.equal(svc2.xFeed().budget.usedOrReservedCents, 0);

  // Legacy unbound x_feed_refresh card ({}) saved without expectedRevision must ALSO be refused with 0 spend.
  const legacyRefreshRuntime = new ScriptedRuntime([[{ call: { name: 'x_feed_refresh', args: {} } }]]);
  const legacyRefreshAgent = new Agent(svc2, { runtimes: [legacyRefreshRuntime] });
  const legacyRefreshRun = await legacyRefreshAgent.begin({ question: 'Collect X posts now' });
  const legacyRefreshCards = [];
  for await (const event of legacyRefreshRun(AbortSignal.timeout(5000))) {
    if (event.type === 'proposal') legacyRefreshCards.push(event.proposal);
  }
  assert.equal(legacyRefreshCards.length, 1);
  const legacyRefreshDigest = createHash('sha256').update(JSON.stringify(['x_feed_refresh', {}])).digest('hex');
  svc2.store.db.prepare('UPDATE agent_proposals SET input = ?, digest = ? WHERE id = ?')
    .run(JSON.stringify({}), legacyRefreshDigest, legacyRefreshCards[0].id);
  const legacyRefreshOutcome = await legacyRefreshAgent.decide(legacyRefreshCards[0].id, { digest: legacyRefreshDigest, decision: 'apply' }, 'person');
  assert.equal(legacyRefreshOutcome.status, 'failed', 'legacy unbound x_feed_refresh card must be refused');
  assert.equal(homeCalls, 0);
  assert.equal(svc2.xFeed().budget.usedOrReservedCents, 0);

  // Positive control: fresh matching expectedRevision succeeds on Account B.
  const freshRefresh = await svc2.xFeedRefresh({ force: true, expectedRevision: bobRev });
  assert.equal(freshRefresh.status, 'ok');
  assert.equal(homeCalls, 1);
});
