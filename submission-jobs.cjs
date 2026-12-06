'use strict';

const { moderateSubmission, moderatedBroadcast } = require('./submit-moderation.cjs');
const table = 'chanpro_moderation_jobs';
const targets = {
  post: ['posts', 'user_id'], reply: ['replies', 'user_id'],
  chat: ['room_chat_history', 'user_id'], dm: ['messages', 'sender_id']
};

async function enqueue(db, ctx, { kind, targetId, contextId, texts, attachment }) {
  if (!targetId || (!texts?.length && !attachment)) return null;
  const job = {
    owner_id: String(ctx.user.id), kind, target_id: String(targetId), context_id: contextId || null,
    texts, attachment: attachment || null, next_attempt: new Date(Date.now() + 15000).toISOString()
  };
  let data, error;
  try {
    ({ data, error } = await db.from(table).insert(job).select('id,next_attempt').single());
  } catch (cause) {
    error = cause;
  }
  if (error) {
    console.error('Moderation queue write failed:', error.code);
    ctx.later.push(review(db, job).catch(logFailure));
    return null;
  }
  ctx.later.push(processJob(db, { ...job, ...data }).catch(logFailure));
  return data.id;
}

function logFailure(error) {
  console.warn('Post-send moderation job failed:', error?.code || error?.status || error?.name);
}

async function notifyRemoval(db, job) {
  if (job.kind !== 'chat' && job.kind !== 'dm') return;
  if (job.kind === 'dm') {
    const users = new Set([job.owner_id, job.context_id].filter(Boolean));
    await Promise.all(Array.from(users, userId => sendRemoval(
      db, 'gather-dm-user-' + userId, 'dm-removed', { message_id: job.target_id }
    ).catch(logFailure)));
    return;
  }
  const room = job.context_id;
  if (room) await sendRemoval(db, 'gather-chanpro-chat-' + encodeURIComponent(room), 'gather', {
    topic: `chanpro-chat/${room}/msg`,
    message: moderatedBroadcast(room, { msgId: job.target_id, removed: true })
  });
}

async function sendRemoval(db, topic, event, payload) {
  const channel = db.channel(topic);
  try {
    const result = await channel.httpSend(event, payload);
    if (result?.error || result?.status === 'error') {
      throw result.error || new Error('Moderation removal broadcast failed');
    }
  } finally {
    await db.removeChannel(channel);
  }
}

async function review(db, job) {
  try {
    await moderateSubmission(job.texts, job.attachment);
    return 'approved';
  } catch (error) {
    if (error.status === 400) return 'unreviewable';
    if (error.status !== 422) throw error;
  }
  if (job.kind === 'profile') {
    const field = job.context_id;
    if (!['icon_url', 'cover_url'].includes(field)) throw new Error('Invalid profile moderation field');
    const { error } = await db.from('users').update({ [field]: '' })
      .eq('id', job.owner_id).eq(field, job.attachment);
    if (error) throw error;
    return 'removed';
  }
  const [relation, ownerColumn] = targets[job.kind];
  const owner = job.kind === 'chat' ? 'id-' + job.owner_id : job.owner_id;
  let statement = db.from(relation).delete()
    .eq(job.kind === 'chat' ? 'msg_id' : 'id', job.target_id).eq(ownerColumn, owner);
  if (job.kind === 'chat') statement = statement.eq('room_name', job.context_id);
  const { error } = await statement;
  if (error) throw error;
  if (job.kind === 'dm' || job.kind === 'post') {
    const { error: cleanupError } = await db.from('notifications').delete()
      .eq(job.kind === 'dm' ? 'message_id' : 'post_id', job.target_id);
    if (cleanupError) logFailure(cleanupError);
  }
  await notifyRemoval(db, job).catch(logFailure);
  return 'removed';
}

async function processJob(db, job) {
  const { data: claim, error: claimError } = await db.from(table).update({
    next_attempt: new Date(Date.now() + 60000).toISOString()
  }).eq('id', job.id).eq('status', 'pending').eq('next_attempt', job.next_attempt).select('id').maybeSingle();
  if (claimError) throw claimError;
  if (!claim) return;
  const status = await review(db, job);
  const { error } = await db.from(table).update({
    status, texts: [], attachment: null, finished_at: new Date().toISOString()
  }).eq('id', job.id);
  if (error) throw error;
}

async function retryJobs(db) {
  const { data, error } = await db.from(table).select('*').eq('status', 'pending')
    .lte('next_attempt', new Date().toISOString()).order('next_attempt').limit(10);
  if (error) throw error;
  for (const job of data) await processJob(db, job).catch(logFailure);
  const { error: cleanupError } = await db.from(table).delete()
    .lt('finished_at', new Date(Date.now() - 86400000).toISOString());
  if (cleanupError) throw cleanupError;
}

async function readStatuses(db, ownerId, ids) {
  const { data, error } = await db.from(table).select('id,kind,target_id,context_id,status')
    .eq('owner_id', String(ownerId)).in('id', ids);
  if (error) throw error;
  return data;
}

module.exports = { enqueue, retryJobs, readStatuses };
