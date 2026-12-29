const {uploadImage}=require('./image-uploads.cjs');
async function list(db){
  if(!await db.prepare("SELECT name FROM sqlite_master WHERE name='managed_stickers'").first())return [];
  const {results}=await db.prepare('SELECT id,name,url,price FROM managed_stickers ORDER BY created_at DESC').all();
  return results.map(row=>({...row,legacyIds:[],legacyUrls:[row.url]}));
}
async function add(db,apiKey,body){
  const name=String(body.name||'').trim(),price=body.price;
  if(!name||name.length>60||!Number.isSafeInteger(price)||price<0||price>1000000)
    throw Object.assign(Error('スタンプ名とポイントを確認してください'),{status:400});
  await db.prepare('CREATE TABLE IF NOT EXISTS managed_stickers(id TEXT PRIMARY KEY,name TEXT NOT NULL,url TEXT UNIQUE,price INTEGER,created_at INTEGER)').run();
  const {url}=await uploadImage({cache:db,apiKey,base64:body.imageBase64,filename:'chat-sticker',maxBytes:1258291});
  const id=crypto.randomUUID();
  const result=await db.prepare('INSERT OR IGNORE INTO managed_stickers VALUES(?,?,?,?,?)').bind(id,name,url,price,Date.now()).run();
  if(!result.meta.changes)throw Object.assign(Error('登録済みの画像です'),{status:409});
  return {id,name,url,price};
}
module.exports={list,add};
