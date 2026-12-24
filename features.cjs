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
async function signal(d1,user,{op,room,sdp}) {
  const uid=String(user.id), now=Date.now();
  if(op==="offer"){
    if(typeof sdp!=="string" || !sdp || sdp.length>50000) invalid("Invalid offer");
    await d1.prepare("CREATE TABLE IF NOT EXISTS rtc_rooms(room TEXT PRIMARY KEY, host TEXT, guest TEXT, offer TEXT, answer TEXT, expires INTEGER)").run();
    room=crypto.randomUUID();
    await d1.prepare("INSERT OR REPLACE INTO rtc_rooms(room,host,offer,expires) VALUES(?,?,?,?)").bind(room,uid,sdp,now+300000).run();
    return {room};
  }
  if(!/^[a-f0-9-]{36}$/.test(room)) invalid("招待コードを確認してください");
  let row;
  if(op==="join") row=await d1.prepare("SELECT offer FROM rtc_rooms WHERE room=? AND expires>? AND guest IS NULL AND host<>?").bind(room,now,uid).first();
  if(op==="answer" && typeof sdp==="string" && sdp && sdp.length<=50000)
    row=await d1.prepare("UPDATE rtc_rooms SET guest=?,answer=?,offer=NULL WHERE room=? AND expires>? AND guest IS NULL AND host<>? RETURNING room").bind(uid,sdp,room,now,uid).first();
  if(op==="poll") row=await d1.prepare("SELECT answer FROM rtc_rooms WHERE room=? AND host=? AND expires>?").bind(room,uid,now).first();
  if(op==="close") {
    await d1.prepare("DELETE FROM rtc_rooms WHERE room=? AND host=?").bind(room,uid).run();
    return {ok:true};
  }
  return row || invalid("招待が無効、使用済み、または期限切れです");
}
async function cleanup(d1){
  if(await d1.prepare("SELECT name FROM sqlite_master WHERE name='rtc_rooms'").first())
    await d1.prepare("DELETE FROM rtc_rooms WHERE expires<=?").bind(Date.now()).run();
}
module.exports={schedule,run,signal,cleanup};
