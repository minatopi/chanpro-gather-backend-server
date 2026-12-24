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
test('only one guest can answer and only the host reads the answer',async()=>{
 const db=database();
 const call=(id,op,room,sdp)=>f.signal(db,{id},{op,room,sdp});
 const {room}=await call(1,'offer',null,'offer');
 assert.equal((await call(2,'join',room)).offer,'offer');
 await call(2,'answer',room,'answer');
 await assert.rejects(call(3,'answer',room,'other'));
 await assert.rejects(call(3,'poll',room));
 assert.equal((await call(1,'poll',room)).answer,'answer');
 await call(1,'close',room);
 await assert.rejects(call(2,'join',room));
});
