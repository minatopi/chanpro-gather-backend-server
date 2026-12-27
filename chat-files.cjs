const LIMIT = 32 * 1024 * 1024;
const fail = (message,status=400)=>{throw Object.assign(new Error(message),{status})};
function nextMonth(now) {
  const date=new Date(now),day=date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth()+1,1);
  const last=new Date(date);
  last.setUTCMonth(last.getUTCMonth()+1,0);
  date.setUTCDate(Math.min(day,last.getUTCDate()));
  return date.getTime();
}
async function readFile(request) {
  if(!request?.body)fail('ファイルがありません');
  const name=(new URL(request.url).searchParams.get('name')||'file').replace(/[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'_').trim();
  if(!name||name.length>180)fail('ファイル名を180文字以内にしてください');
  const type=(request.headers.get('content-type')||'application/octet-stream').split(';')[0].toLowerCase();
  if(type.startsWith('image/')||/\.(png|jpe?g|jfif|gif|webp|svgz?|bmp|tiff?|heic|heif|avif|ico|apng|jxl)$/i.test(name))fail('画像は画像ボタンから送信してください');
  if(Number(request.headers.get('content-length'))>LIMIT)fail('上限は32MBです',413);
  const parts=[];let size=0;
  const reader=request.body.getReader();
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    size+=value.length;
    if(size>LIMIT){await reader.cancel();fail('上限は32MBです',413)}
    parts.push(value);
  }
  if(!size)fail('空のファイルは送信できません');
  return new File(parts,name,{type});
}
async function setup(db){
  await db.prepare('CREATE TABLE IF NOT EXISTS chat_files(id TEXT PRIMARY KEY, file_key TEXT UNIQUE, owner TEXT, room TEXT, name TEXT, size INTEGER, expires INTEGER)').run();
  await db.prepare('CREATE INDEX IF NOT EXISTS chat_files_expiry ON chat_files(expires)').run();
}
async function upload(db,api,request,owner,room){
  const file=await readFile(request);
  await setup(db);
  const poster=request.headers.get('X-Chat-Poster');
  if(poster){
    if(poster.length>32000||!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(poster))fail('Invalid thumbnail');
    await db.prepare('CREATE TABLE IF NOT EXISTS chat_posters(id TEXT PRIMARY KEY REFERENCES chat_files(id) ON DELETE CASCADE, jpeg TEXT NOT NULL)').run();
  }
  const {data,error}=await api.uploadFiles(file,{acl:'public-read',contentDisposition:'attachment'});
  if(error||!data?.key)fail('ファイル保存に失敗しました。UploadThingの公開設定を確認してください。',502);
  const id=crypto.randomUUID(),expires=nextMonth(Date.now());
  try{
    const insert=db.prepare('INSERT INTO chat_files VALUES(?,?,?,?,?,?,?)').bind(id,data.key,String(owner),room,file.name,file.size,expires);
    if(poster)await db.batch([insert,db.prepare('INSERT INTO chat_posters VALUES(?,?)').bind(id,poster)]);
    else await insert.run();
  }catch(e){await api.deleteFiles(data.key);throw e}
  return {id,name:file.name,size:file.size,expires};
}
async function thumbnail(db,id,room){
  if(!await db.prepare("SELECT name FROM sqlite_master WHERE name='chat_posters'").first())return {jpeg:null};
  const row=await db.prepare('SELECT jpeg FROM chat_posters JOIN chat_files USING(id) WHERE id=? AND room=? AND expires>?').bind(id,room,Date.now()).first();
  return {jpeg:row?.jpeg||null};
}
async function open(db,api,id,room){
  if(!/^[a-f0-9-]{36}$/.test(id))fail('添付ファイルが無効です');
  const file=await db.prepare('SELECT * FROM chat_files WHERE id=? AND room=?').bind(id,room).first();
  const ttl=Math.floor(((file?.expires||0)-Date.now())/1000);
  if(ttl<1)fail('有効期限が切れたか、ファイルがありません',410);
  const {ufsUrl}=await api.generateSignedURL(file.file_key,{expiresIn:Math.min(300,ttl)});
  return {url:ufsUrl,name:file.name,size:file.size,expires:file.expires};
}
async function removeAttachment(db,createApi,row){
  const match=/\[file:([a-f0-9-]{36}):\d{13}:\d{1,9}:[^\]\s]{1,1700}\]$/.exec(row.message);
  if(!match)return;
  const owner=String(row.user_id).replace(/^id-/,'');
  // Only trust the author and room returned by the authorized DELETE.
  const file=await db.prepare('UPDATE chat_files SET expires=0 WHERE id=? AND owner=? AND room=? RETURNING file_key')
    .bind(match[1],owner,row.room_name).first();
  if(!file)return;
  // The minute cron retries if UploadThing is unavailable.
  const {success}=await createApi().deleteFiles(file.file_key);
  if(success)await db.prepare('DELETE FROM chat_files WHERE file_key=? AND expires=0').bind(file.file_key).run();
}
async function cleanup(db,createApi){
  if(!await db.prepare("SELECT name FROM sqlite_master WHERE name='chat_files'").first())return;
  const {results}=await db.prepare('SELECT file_key FROM chat_files WHERE expires<=? ORDER BY expires LIMIT 50').bind(Date.now()).all();
  if(!results.length)return;
  const keys=results.map(row=>row.file_key);
  const {success}=await createApi().deleteFiles(keys);
  if(success)await db.prepare('DELETE FROM chat_files WHERE file_key IN ('+keys.map(()=>'?').join(',')+')').bind(...keys).run();
}
module.exports={thumbnail,removeAttachment,upload,open,cleanup,nextMonth,readFile};
