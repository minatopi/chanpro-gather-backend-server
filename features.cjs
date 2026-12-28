const invalid = (message) => { throw Object.assign(new Error(message), {status:400}); };
async function schedule(d1, owner, payload) {
  const due = Number(payload.scheduledAt);
  if (!Number.isSafeInteger(due) || due <= Date.now() || due > Date.now()+90*86400000)
    invalid("90日以内の未来の日時を指定してください");
  await d1.prepare("CREATE TABLE IF NOT EXISTS scheduled_posts(id TEXT PRIMARY KEY, owner TEXT, due INTEGER, payload TEXT, state TEXT DEFAULT 'waiting')").run();
  const id = crypto.randomUUID();
  const {meta} = await d1.prepare("INSERT INTO scheduled_posts(id,owner,due,payload) SELECT ?,?,?,? WHERE (SELECT count(*) FROM scheduled_posts WHERE owner=? AND state='waiting')<20")
    .bind(id,String(owner),due,JSON.stringify(payload),String(owner)).run();
  if (!meta.changes) invalid("予約は20件までです");
  return {ok:true, scheduledAt:due,id};
}
async function listScheduled(d1,owner){
  if(!await d1.prepare("SELECT name FROM sqlite_master WHERE name='scheduled_posts'").first()) return {posts:[]};
  const {results}=await d1.prepare("SELECT id,due,state,substr(json_extract(payload,'$.content'),1,500) AS content,json_extract(payload,'$.poll.question') AS question,json_extract(payload,'$.is_limited') AS limited FROM scheduled_posts WHERE owner=? ORDER BY due,id").bind(String(owner)).all();
  return {posts:results};
}
async function cancelScheduled(d1,owner,id){
  if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))invalid('予約IDが不正です');
  const row=await d1.prepare("DELETE FROM scheduled_posts WHERE id=? AND owner=? AND state IN ('waiting','failed') RETURNING id").bind(id,String(owner)).first();
  if(!row)throw Object.assign(new Error('予約が見つからないか、すでに投稿処理が始まっています'),{status:409});
  return {ok:true};
}
async function adminScheduled(d1,offset){
  if(!await d1.prepare("SELECT name FROM sqlite_master WHERE name='scheduled_posts'").first())return {posts:[],more:false};
  const {results}=await d1.prepare('SELECT id,owner,due,state,payload FROM scheduled_posts ORDER BY due,id LIMIT 21 OFFSET ?').bind(offset).all();
  return {more:results.length>20,posts:results.slice(0,20).map(({payload,...row})=>{
    const {content,image_url,is_limited,quote_post_id,poll}=JSON.parse(payload);
    return {...row,content,image_url,is_limited,quote_post_id,poll};
  })};
}
async function run(d1,publish) {
  if (!await d1.prepare("SELECT name FROM sqlite_master WHERE name='scheduled_posts'").first()) return;
  const {results} = await d1.prepare("SELECT id FROM (SELECT id,due,row_number() OVER (PARTITION BY owner ORDER BY due,id) AS seq FROM scheduled_posts WHERE state='waiting' AND due<=?) WHERE seq=1 ORDER BY due LIMIT 10").bind(Date.now()).all();
  for(const {id} of results) {
    const job = await d1.prepare("UPDATE scheduled_posts SET state='sending' WHERE id=? AND state='waiting' RETURNING *").bind(id).first();
    if(!job) continue;
    try {
      await publish(job.owner,JSON.parse(job.payload));
      await d1.prepare("DELETE FROM scheduled_posts WHERE id=?").bind(id).run();
    } catch {
      await d1.prepare("UPDATE scheduled_posts SET state='failed' WHERE id=?").bind(id).run();
    }
  }
  await d1.prepare("DELETE FROM scheduled_posts WHERE state!='waiting' AND due<?").bind(Date.now()-86400000).run();
}
async function signal(db,user,{op,room,peer,to,sdp}) {
  const uid=String(user.id), now=Date.now(), until=now+90000;
  const sql=(q,...args)=>db.prepare(q).bind(...args);
  if(op==='create'){
    await db.prepare('CREATE TABLE IF NOT EXISTS call_members(room TEXT,peer TEXT PRIMARY KEY,uid TEXT,expires INTEGER,invite INTEGER,UNIQUE(room,uid))').run();
    await db.prepare('CREATE TABLE IF NOT EXISTS call_sdp(sender TEXT,recipient TEXT,sdp TEXT,expires INTEGER,PRIMARY KEY(sender,recipient))').run();
    room=crypto.randomUUID();
    peer=crypto.randomUUID();
    await sql('INSERT INTO call_members VALUES(?,?,?,?,?)',room,peer,uid,until,now+300000).run();
    return {room,peer};
  }
  if(typeof room!=='string'||!/^[a-f0-9-]{36}$/.test(room)) invalid('招待コードを確認してください');
  if(op==='join'){
    peer=crypto.randomUUID();
    const row=await sql(`INSERT OR IGNORE INTO call_members
      SELECT ?,?,?,?,max(invite) FROM call_members WHERE room=? AND expires>?
      HAVING count(*) BETWEEN 1 AND 5 AND max(invite)>? RETURNING peer`,room,peer,uid,until,room,now,now).first();
    if(!row)invalid('期限切れ、満員、または参加済みです');
    return {room,peer};
  }
  if(typeof peer!=='string')invalid('Invalid peer');
  if(op==='leave'){
    const row=await sql('DELETE FROM call_members WHERE room=? AND peer=? AND uid=? RETURNING peer',room,peer,uid).first();
    if(row)await sql('DELETE FROM call_sdp WHERE sender=? OR recipient=?',peer,peer).run();
    return {ok:true};
  }
  if(op==='send'&&typeof to==='string'&&to!==peer&&typeof sdp==='string'&&sdp.length&&sdp.length<=50000){
    const row=await sql(`INSERT OR IGNORE INTO call_sdp SELECT ?,?,?,?
      WHERE EXISTS(SELECT 1 FROM call_members WHERE room=? AND uid=? AND peer=? AND expires>?)
      AND EXISTS(SELECT 1 FROM call_members WHERE room=? AND peer=? AND expires>?) RETURNING sender`,
      peer,to,sdp,now+90000,room,uid,peer,now,room,to,now).first();
    if(!row)invalid('接続相手を確認できません');
    return {ok:true};
  }
  if(op==='poll'){
    const self=await sql('UPDATE call_members SET expires=? WHERE room=? AND uid=? AND peer=? AND expires>? RETURNING peer',until,room,uid,peer,now).first();
    if(!self)invalid('通話が終了しました');
    const {results}=await sql(`SELECT m.peer,s.sdp FROM call_members m LEFT JOIN call_sdp s
      ON s.sender=m.peer AND s.recipient=? AND s.expires>? WHERE m.room=? AND m.expires>? AND m.peer<>?`,peer,now,room,now,peer).all();
    return {members:results};
  }
  invalid('Invalid operation');
}
async function cleanup(db){
  for(const name of ['rtc_rooms','call_sdp','call_members']){
    if(await db.prepare('SELECT name FROM sqlite_master WHERE name=?').bind(name).first())
      await db.prepare('DELETE FROM '+name+' WHERE expires<=?').bind(Date.now()).run();
  }
}
module.exports={adminScheduled,cancelScheduled,listScheduled,schedule,run,signal,cleanup};
