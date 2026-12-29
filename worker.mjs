import { Buffer } from 'node:buffer';
import { UTApi } from 'uploadthing/server';
import imageRemoval from './image-removal.cjs';
import chatFiles from './chat-files.cjs';
function fileApi(env){
  if(!env.UPLOADTHING_TOKEN)throw Object.assign(new Error('UPLOADTHING_TOKEN is not configured'),{status:503});
  return new UTApi({token:env.UPLOADTHING_TOKEN});
}
import managedStickers from './managed-stickers.cjs';
import features from './features.cjs';
import secure from './secure.cjs';
import ai from './ai.cjs';
import aiSettings from './ai-settings.cjs';
import submissionJobs from './submission-jobs.cjs';
import serviceStatus from './service-status.cjs';
import readCache from './read-cache.cjs';
import { createClient } from '@supabase/supabase-js';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

const adminAiPath = '/api/admin-ai';
const statusFeatures = [...secure.statusFeatures, ...ai.statusFeatures];

function serviceDb(env) {
  return createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });
}

const routes = new Map([
  ['/api/secure', { handler: secure, limit: 4 * 1024 ** 2 }],
  ['/api/ai', { handler: ai, limit: 5 * 1024 ** 2 }],
  [adminAiPath, { handler: ai, limit: 5 * 1024 ** 2 }]
]);

async function readBody(request, limit) {
  if (Number(request.headers.get('content-length')) > limit) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

export default {
  scheduled(event, env, ctx) {
    if (event.cron === '* * * * *') {
      ctx.waitUntil(aiSettings.backupPrompts(env.READ_CACHE, env));
      const db = serviceDb(env);
      ctx.waitUntil(submissionJobs.retryJobs(db));
      ctx.waitUntil(imageRemoval.cleanup(env.READ_CACHE,db,env));
      ctx.waitUntil(secure.runScheduled(db,env.READ_CACHE));
      ctx.waitUntil(features.cleanup(env.READ_CACHE));
      ctx.waitUntil(chatFiles.cleanup(env.READ_CACHE,()=>fileApi(env)));
    } else {
      ctx.waitUntil(env.READ_CACHE.prepare('DELETE FROM read_cache WHERE expires_at <= ?')
        .bind(Date.now()).run());
    }
  },

  async fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname;
    if (pathname === '/api/admin-stickers') {
      const time=request.headers.get('X-Stamp-Time'),signature=request.headers.get('X-Stamp-Signature')||'';
      if(request.method!=='POST'||!env.SUPABASE_SERVICE_ROLE_KEY||!/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>60000||!/^[a-f0-9]{64}$/.test(signature))
        return new Response(null,{status:403});
      const raw=await readBody(request,2*1024*1024);
      if(!raw)return new Response(null,{status:413});
      const expected=createHmac('sha256',env.SUPABASE_SERVICE_ROLE_KEY).update('admin-stickers:'+time+':'+raw).digest();
      if(!timingSafeEqual(expected,Buffer.from(signature,'hex')))return new Response(null,{status:403});
      try{
        const sticker=await managedStickers.add(env.READ_CACHE,env.IMGBB_API_KEY,JSON.parse(raw));
        return Response.json({sticker});
      }catch(e){
        return Response.json({error:e.status?e.message:'スタンプを追加できませんでした'},{status:e.status||500});
      }
    }
    if (pathname === '/api/admin-scheduled') {
      const offset=Number(new URL(request.url).searchParams.get('offset'));
      const time=request.headers.get('X-Schedule-Time');
      const signature=request.headers.get('X-Schedule-Signature')||'';
      if(request.method!=='GET'||!env.SUPABASE_SERVICE_ROLE_KEY||!Number.isSafeInteger(offset)||offset<0||
         !/^\d{13}$/.test(time)||Math.abs(Date.now()-Number(time))>60000||!/^[a-f0-9]{64}$/.test(signature))
        return new Response(null,{status:403});
      const expected=createHmac('sha256',env.SUPABASE_SERVICE_ROLE_KEY).update('admin-scheduled:'+offset+':'+time).digest();
      if(!timingSafeEqual(expected,Buffer.from(signature,'hex')))return new Response(null,{status:403});
      return Response.json(await features.adminScheduled(env.READ_CACHE,offset),{headers:{'Cache-Control':'no-store'}});
    }
    if (pathname === '/api/status') {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
      if (request.method !== 'GET') {
        return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { ...headers, Allow: 'GET' } });
      }
      try {
        const hours = new URL(request.url).searchParams.get('hours') === '24' ? 24 : 168;
        const rows = await readCache.readAppSettings(env.READ_CACHE, serviceDb(env));
        const settings = new Map(rows.map(({ key, value }) => [key, value]));
        return Response.json(await serviceStatus.report(env, statusFeatures, hours, settings), { headers });
      } catch {
        return Response.json({ error: 'Service unavailable' }, { status: 503, headers });
      }
    }
    if (request.method === 'GET' && pathname === '/api/stickers') {
      const headers = { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' };
      try {
        const settings = await readCache.readAppSettings(env.READ_CACHE, serviceDb(env));
        if (settings.some(row => ['server_enabled', 'feature_stamp_catalog'].includes(row.key) && row.value === false)) {
          return Response.json({ error: 'スタンプ一覧は現在停止しています' }, { status: 503, headers });
        }
        return Response.json(await secure.stickerCatalog(env.READ_CACHE), { headers });
      } catch (error) {
        console.error('Public API request failed:', error.message);
        return Response.json({ error: 'Service unavailable' }, { status: 503, headers });
      }
    }
    const fileUpload = pathname === '/api/chat-file';
    const route = routes.get(fileUpload ? '/api/secure' : pathname);
    if (!route) return new Response('Not found', { status: 404 });

    const headers = new Headers({
      'Access-Control-Allow-Origin': '*',
      'Cache-Control': 'no-store'
    });
    let output = null;
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      setHeader(name, value) { headers.set(name, value); return this; },
      end(body = null) { output = body; }
    };
    const reject = (error, status) => Response.json({ error }, { status, headers });

    try {
      let adminUser;
      if (pathname === adminAiPath && request.method === 'POST') {
        if (!env.ADMIN_AI_PASSWORD || !env.ADMIN_AI_USER_ID) {
          return reject('Admin AI is not configured', 503);
        }
        const authorization = request.headers.get('authorization') || '';
        const digest = value => createHash('sha256').update(value).digest();
        if (!timingSafeEqual(digest(authorization), digest('Bearer ' + env.ADMIN_AI_PASSWORD))) {
          return reject('Invalid password', 401);
        }
        adminUser = { id: env.ADMIN_AI_USER_ID, username: 'Admin AI', role: 'admin' };
      }
      const raw = !fileUpload && request.method === 'POST' ? await readBody(request, route.limit) : '';
      if (raw === null) return reject('Request body too large', 413);
      let body;
      try {
        body = fileUpload ? {action:'chat-file-upload',payload:{roomName:new URL(request.url).searchParams.get('room')}} : raw ? JSON.parse(raw) : {};
      } catch {
        return reject('Invalid JSON', 400);
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return reject('Expected a JSON object', 400);
      }
      await route.handler({
        method: request.method,
        headers: Object.fromEntries(request.headers),
        body,
        cf: request.cf,
        readCache: env.READ_CACHE,
        tidbEnv: env,
        fileRequest: fileUpload ? request : null,
        fileApi: ()=>fileApi(env),
        waitUntil: promise => ctx.waitUntil(promise)
      }, res, adminUser);
      return new Response(output, { status: res.statusCode, headers });
    } catch (error) {
      console.error('Worker request failed', error);
      return reject('Internal server error', 500);
    }
  }
};
