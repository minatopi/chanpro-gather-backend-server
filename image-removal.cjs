'use strict';
const {connectTiDB,execute}=require('./tidb.cjs');
async function queue(cache,urls){
  const unique=[...new Set(urls.filter(v=>typeof v==='string').map(v=>v.split('#')[0]).filter(v=>/^https:\/\/i\.ibb\.co\//i.test(v)))];
  if(!unique.length)return;
  await cache.prepare('CREATE TABLE IF NOT EXISTS image_removals(hash TEXT PRIMARY KEY, due INTEGER, attempts INTEGER DEFAULT 0)').run();
  for(let i=0;i<unique.length;i+=40){
    const group=unique.slice(i,i+40),marks=group.map(()=>'?').join(',');
    await cache.prepare(`INSERT INTO image_removals(hash,due)
      SELECT hash,? FROM image_uploads WHERE url IN (${marks}) OR display_url IN (${marks}) ON CONFLICT(hash) DO UPDATE SET due=excluded.due`)
      .bind(Date.now(),...group,...group).run();
  }
}
async function removeRemote(deleteUrl,request=fetch){
  const match=/^https:\/\/ibb\.co\/([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+)\/?$/.exec(deleteUrl);
  if(!match)throw Error('Missing ImgBB deletion credentials');
  const [,id,hash]=match,form=new FormData();
  for(const [key,value] of Object.entries({action:'delete',delete:'image',from:'resource',pathname:'/'+id+'/'+hash,'deleting[id]':id,'deleting[hash]':hash}))form.set(key,value);
  const response=await request('https://ibb.co/json',{method:'POST',body:form,redirect:'error',signal:AbortSignal.timeout(12000)});
  const data=await response.json();
  if(!response.ok||data.error||Number(data.status_code)!==200||!data.success)throw Error('ImgBB deletion unconfirmed');
}
async function referenced(cache,db,query,urls){
  const found=async q=>{
    const {data,error}=await q.limit(1);
    if(error)throw error;
    return data.length>0;
  };
  const scheduled=await cache.prepare("SELECT name FROM sqlite_master WHERE name='scheduled_posts'").first();
  const stickers=await cache.prepare("SELECT name FROM sqlite_master WHERE name='managed_stickers'").first();
  for(const url of urls){
    if(stickers&&await cache.prepare('SELECT id FROM managed_stickers WHERE url=?').bind(url).first())return true;
    const literal=url.replace(/[\\%_]/g,'\\$&');
    if(scheduled&&await cache.prepare("SELECT id FROM scheduled_posts WHERE instr(payload,?)>0 LIMIT 1").bind(url).first())return true;
    if(await found(db.from('posts').select('id').like('image_url',literal+'%'))||
       await found(db.from('room_chat_history').select('id').like('message','%'+literal+'%'))||
       await found(db.from('users').select('id').eq('icon_url',url))||
       await found(db.from('users').select('id').eq('cover_url',url)))return true;
    const [rows]=await query('SELECT id FROM ai_messages WHERE image_url=? OR JSON_CONTAINS(image_urls,JSON_QUOTE(?)) LIMIT 1',[url,url]);
    if(rows.length)return true;
  }
  return false;
}
async function cleanup(cache,db,env,options={}){
  if(!await cache.prepare("SELECT name FROM sqlite_master WHERE name='image_removals'").first())return;
  const {results}=await cache.prepare('SELECT u.*,r.attempts FROM image_removals r JOIN image_uploads u ON u.hash=r.hash WHERE r.due<=? ORDER BY r.due LIMIT 3').bind(Date.now()).all();
  if(!results.length)return;
  const query=options.query||((sql,args)=>execute(connectTiDB(env),sql,args));
  for(const row of results){
    const urls=[...new Set([row.url,row.display_url].filter(Boolean))];
    try{
      if(await referenced(cache,db,query,urls)){
        await cache.prepare('UPDATE image_removals SET due=? WHERE hash=?').bind(Date.now()+86400000,row.hash).run();
        continue;
      }
      if(row.attempts!==-1){
        await removeRemote(row.delete_url,options.request);
        await cache.prepare('UPDATE image_removals SET attempts=-1 WHERE hash=?').bind(row.hash).run();
      }
      const {error}=await db.from('chat_image_assets').delete().in('image_url',urls);
      if(error)throw error;
      await cache.batch(['image_uploads','image_removals'].map(table=>cache.prepare('DELETE FROM '+table+' WHERE hash=?').bind(row.hash)));
    }catch{
      await cache.prepare('UPDATE image_removals SET due=?,attempts=CASE WHEN attempts=-1 THEN -1 ELSE attempts+1 END WHERE hash=?').bind(Date.now()+900000,row.hash).run();
      console.warn('Image deletion pending');
    }
  }
}
module.exports={queue,cleanup,removeRemote,referenced};
