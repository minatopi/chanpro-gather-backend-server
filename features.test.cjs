const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict');
const test=require('node:test');
const f=require('./features.cjs');
function database(){
 const db=new DatabaseSync(':memory:');
 return {prepare(sql){
   const stmt=db.prepare(sql);
   let args=[];
   return {bind(...v){args=v;return this},first:()=>stmt.get(...args),all:()=>({results:stmt.all(...args)}),run:()=>({meta:stmt.run(...args)})};
 }};
}
test('scheduled posts are claimed once and never early',async()=>{
 const db=database();
 await assert.rejects(f.schedule(db,1,{scheduledAt:0}));
 await f.schedule(db,1,{scheduledAt:Date.now()+60000,content:'test'});
 const posts=[];
 const run=()=>f.run(db,async(id,p)=>posts.push([id,p.content]));
 await run();assert.equal(posts.length,0);
 db.prepare('UPDATE scheduled_posts SET due=0').run();
 await Promise.all([run(),run()]);
 assert.deepEqual(posts,[['1','test']]);
});
test('six participants, private signaling and departure',async()=>{
 const db=database();
 const call=(id,op,args={})=>f.signal(db,{id},{op,...args});
 const host=await call(1,'create');
 const {room}=host;
 const b=await call(2,'join',{room});
 const c=await call(3,'join',{room});
 await call(1,'send',{...host,to:b.peer,sdp:'offer'});
 assert.equal((await call(2,'poll',b)).members.find(m=>m.peer===host.peer).sdp,'offer');
 assert.ok((await call(3,'poll',c)).members.every(m=>!m.sdp));
 await assert.rejects(call(3,'poll',b));
 for(let i=4;i<=6;i++)await call(i,'join',{room});
 await assert.rejects(call(7,'join',{room}));
 await call(2,'leave',b);
 await call(7,'join',{room});
 assert.equal((await call(1,'poll',host)).members.length,5);
});
test('cron loads settings and publishes a due post through the atomic RPC',async()=>{
 const d1=database(),calls=[],mod={exports:{}};
 const mocks={
  './features.cjs':f,
  './feature-controls.cjs':require('./feature-controls.cjs'),
  './read-cache.cjs':{readAppSettings:async cache=>{calls.push(cache===d1?'settings':'wrong cache');return []}},
  './submit-moderation.cjs':{reservePost:async()=>calls.push('reserve')},
  './submission-jobs.cjs':{enqueue:async()=>calls.push('moderate')}
 };
 const db={
  from:()=>({select:()=>({eq:()=>({single:async()=>({data:{id:'1',role:'user'}})})})}),
  rpc:async(name,args)=>{calls.push([name,args.p_content]);return {data:{post:{id:123}}}}
 };
 const code=require('node:fs').readFileSync(require.resolve('./secure.cjs'),'utf8');
 new Function('module','require',code)(mod,name=>name.startsWith('node:')?require(name):mocks[name]||{});
 await f.schedule(d1,1,{scheduledAt:Date.now()+60000,content:'scheduled'});
 d1.prepare('UPDATE scheduled_posts SET due=0').run();
 await mod.exports.runScheduled(db,d1);
 assert.deepEqual(calls,['settings','reserve',['chanpro_create_post_atomic','scheduled'],'moderate']);
});
test('scheduled list only returns the current owner in due order',async()=>{
 const db=database();
 assert.deepEqual((await f.listScheduled(db,1)).posts,[]);
 for(const [owner,ms] of [[1,80000],[2,40000],[1,20000]])
  await f.schedule(db,owner,{scheduledAt:Date.now()+ms,content:String(ms)});
 assert.deepEqual((await f.listScheduled(db,1)).posts.map(p=>p.content),['20000','80000']);
});
test('explicit coding requests bypass image classification',async()=>{
 const {routeAiTurn}=require('./ai-routing.cjs');
 assert.equal(await routeAiTurn('Write Python code to draw a logo',true,true),'chat');
});
