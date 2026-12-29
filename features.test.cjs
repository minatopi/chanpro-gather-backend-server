const {DatabaseSync}=require('node:sqlite');
const assert=require('node:assert/strict');
const test=require('node:test');
const f=require('./features.cjs');
function database(){
 const db=new DatabaseSync(':memory:');
 return {batch:async items=>items.map(stmt=>stmt.run()),prepare(sql){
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
const files=require('./chat-files.cjs');
test('chat files use calendar months including short months',()=>{
 for(const [from,to] of [['2028-01-31','2028-02-29'],['2026-12-27','2027-01-27'],['2026-03-31','2026-04-30']])
  assert.equal(files.nextMonth(Date.parse(from)),Date.parse(to));
});
test('public uploads retain room and expiry checks in the chat API',async()=>{
 const db=database(),deleted=[];
 const api={
  uploadFiles:async(file,opts)=>{
   assert.equal(opts.acl,'public-read');
   assert.equal(file.name,'demo.mp4');
   return {data:{key:'key1'}};
  },
  generateSignedURL:async(key,{expiresIn})=>{assert.equal(expiresIn,300);return {ufsUrl:'signed'}},
  deleteFiles:async keys=>{deleted.push(...keys);return {success:true}}
 };
 const req=(name,type)=>new Request('https://example.org/api/chat-file?name='+name,{method:'POST',headers:{'Content-Type':type},body:'test'});
 await assert.rejects(files.readFile(req('a.png','application/octet-stream')));
 await assert.rejects(files.readFile(req('a','image/jpeg')));
 const item=await files.upload(db,api,req('demo.mp4','video/mp4'),'user','room');
 assert.equal((await files.open(db,api,item.id,'room')).url,'signed');
 await assert.rejects(files.open(db,api,item.id,'elsewhere'));
 await files.cleanup(db,()=>api);
 assert.deepEqual(deleted,[]);
 db.prepare('UPDATE chat_files SET expires=0').run();
 await assert.rejects(files.open(db,api,item.id,'room'));
 await files.cleanup(db,()=>api);
 assert.deepEqual(deleted,['key1']);
 assert.equal(db.prepare('SELECT count(*) AS n FROM chat_files').first().n,0);
});
test('message deletion checks attachment owner and room, with retry on storage failure',async()=>{
 const db=database(),keys=[];
 const api={uploadFiles:async()=>({data:{key:'video'}}),deleteFiles:async key=>{keys.push(key);return {success:true}}};
 const upload=()=>files.upload(db,api,new Request('https://example.org/?name=a.mp4',{method:'POST',body:'abc'}),'5','room');
 const row=f=>({user_id:'id-5',room_name:'room',message:'caption\n[file:'+f.id+':'+f.expires+':3:a.mp4]'});
 const item=row(await upload());
 for(const other of [{user_id:'id-4'},{room_name:'other'},{message:'text'}])await files.removeAttachment(db,()=>api,{...item,...other});
 assert.deepEqual(keys,[]);
 await files.removeAttachment(db,()=>api,item);
 assert.deepEqual(keys,['video']);
 await assert.rejects(files.removeAttachment(db,()=>{throw Error('offline')},row(await upload())));
 assert.equal(db.prepare('SELECT expires FROM chat_files').first().expires,0);
 await files.cleanup(db,()=>api);
 assert.equal(db.prepare('SELECT count(*) AS n FROM chat_files').first().n,0);
});
const removal=require('./image-removal.cjs');
test('ImgBB cleanup preserves shared URLs, retries failures, clears confirmed uploads',async()=>{
 const cache=database(),url='https://i.ibb.co/a/test.jpg';
 cache.prepare(require('node:fs').readFileSync(__dirname+'/migrations/0005_image_uploads.sql','utf8')).run();
 cache.prepare("INSERT INTO image_uploads VALUES('hash','lease',0,?,?,?)").bind(url,url,'https://ibb.co/id/secret').run();
 let shared=true,requests=0;
 const db={from:()=>({select(){return this},like(){return this},eq(){return this},limit(){return {data:[]}},delete(){return this},in(){return {}}})};
 const opts={query:async()=>[shared?[{id:1}]:[]],request:async(endpoint,init)=>{
  assert.equal(endpoint,'https://ibb.co/json');
  assert.equal(init.body.get('deleting[id]'),'id');
  requests++;
  return Response.json(requests===1?{error:true}:{success:{message:'deleted'},status_code:200});
 }};
 const run=async()=>{await removal.queue(cache,[url,url]);await removal.cleanup(cache,db,{},opts)};
 await run();assert.equal(requests,0);
 shared=false;await run();assert.equal(requests,1);
 assert.ok(cache.prepare('SELECT hash FROM image_uploads').first());
 await run();assert.equal(requests,2);
 assert.equal(cache.prepare('SELECT hash FROM image_uploads').first(),undefined);
 assert.equal(cache.prepare('SELECT hash FROM image_removals').first(),undefined);
 await assert.rejects(removal.removeRemote('https://example.com/id/hash',opts.request));
});
test('video posters can be read separately and disappear with the attachment',async()=>{
 const db=database(),jpeg='data:image/jpeg;base64,/9j/AA==';
 const api={uploadFiles:async()=>({data:{key:'clip'}}),deleteFiles:async()=>({success:true})};
 const req=new Request('https://example.org/?name=clip.mp4',{method:'POST',headers:{'X-Chat-Poster':jpeg},body:'abc'});
 const item=await files.upload(db,api,req,'5','room');
 assert.equal((await files.thumbnail(db,item.id,'room')).jpeg,jpeg);
 assert.equal((await files.thumbnail(db,item.id,'other')).jpeg,null);
 await files.removeAttachment(db,()=>api,{user_id:'id-5',room_name:'room',message:'[file:'+item.id+':'+item.expires+':3:clip.mp4]'});
 assert.equal(db.prepare('SELECT count(*) AS n FROM chat_posters').first().n,0);
});
test('admin sees all schedules but cancellation is restricted to unclaimed own rows',async()=>{
 const db=database();
 const first=await f.schedule(db,1,{scheduledAt:Date.now()+50000,content:'A'});
 const second=await f.schedule(db,2,{scheduledAt:Date.now()+70000,content:'B'});
 assert.deepEqual((await f.adminScheduled(db,0)).posts.map(p=>p.content),['A','B']);
 await assert.rejects(f.cancelScheduled(db,2,first.id));
 await f.cancelScheduled(db,1,first.id);
 assert.equal((await f.listScheduled(db,1)).posts.length,0);
 db.prepare("UPDATE scheduled_posts SET state='sending'").run();
 await assert.rejects(f.cancelScheduled(db,2,second.id));
});
test('ImgBB requires passing moderation before upload and managed stamps join the catalog',async t=>{
 const db=database(),originalFetch=global.fetch,key=process.env.OPENAI_API_KEY;
 t.after(()=>{global.fetch=originalFetch;if(key==null)delete process.env.OPENAI_API_KEY;else process.env.OPENAI_API_KEY=key});
 process.env.OPENAI_API_KEY='mock';
 db.prepare(require('node:fs').readFileSync(__dirname+'/migrations/0005_image_uploads.sql','utf8')).run();
 const calls=[],stickers=require('./managed-stickers.cjs');
 const body={name:'sample',price:10,imageBase64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4//8/AwAI/AL+Av7mAAAAAElFTkSuQmCC'};
 let result={results:[{flagged:true}]};
 global.fetch=async(url,options)=>{
  const host=new URL(url).hostname;calls.push(host);
  if(host==='api.openai.com'){
   const input=JSON.parse(options.body).input;
   assert.equal(input[0].image_url.url,'data:image/png;base64,'+body.imageBase64);
   return Response.json(result);
  }
  return Response.json({success:true,data:{url:'https://i.ibb.co/mock/test.png'}});
 };
 await assert.rejects(stickers.add(db,'mock',body),{status:422});
 result={};await assert.rejects(stickers.add(db,'mock',body),{status:503});
 assert.deepEqual(calls,['api.openai.com','api.openai.com']);
 result={results:[{flagged:false}]};
 const item=await stickers.add(db,'mock',body);
 assert.deepEqual(calls.slice(-2),['api.openai.com','api.imgbb.com']);
 assert.equal((await stickers.list(db))[0].id,item.id);
 await assert.rejects(stickers.add(db,'mock',body),{status:409});
});
