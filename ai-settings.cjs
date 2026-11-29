'use strict';

const { connectTiDB } = require('./tidb.cjs');

async function readPrompt(d1, db, userId) {
  const key = String(userId);
  const query = d1.prepare('SELECT system_prompt FROM ai_settings WHERE user_id = ?').bind(key);
  const existing = await query.first();
  if (existing) return existing.system_prompt;

  const [rows] = await db.execute('SELECT system_prompt FROM ai_user_settings WHERE user_id = ? LIMIT 1', [key]);
  await d1.prepare('INSERT OR IGNORE INTO ai_settings (user_id, system_prompt) VALUES (?, ?)')
    .bind(key, rows[0]?.system_prompt || '').run();
  // A concurrent save may have won while TiDB was being read.
  return (await query.first()).system_prompt;
}

async function savePrompt(d1, userId, prompt) {
  await d1.prepare(`INSERT INTO ai_settings (user_id, system_prompt, revision, backup_pending)
    VALUES (?, ?, 1, 1)
    ON CONFLICT(user_id) DO UPDATE SET system_prompt = excluded.system_prompt,
      revision = ai_settings.revision + 1, backup_pending = 1`)
    .bind(String(userId), prompt).run();
}

async function backupPrompts(d1, env) {
  const { results } = await d1.prepare(`SELECT user_id, system_prompt, revision
    FROM ai_settings WHERE backup_pending = 1 ORDER BY last_attempt, user_id LIMIT 10`).all();
  if (!results.length) return;
  const tidb = connectTiDB(env);
  for (const { user_id, system_prompt, revision } of results) {
    try {
      await d1.prepare('UPDATE ai_settings SET last_attempt = ? WHERE user_id = ? AND revision = ?')
        .bind(Date.now(), user_id, revision).run();
      await tidb.execute(`INSERT INTO ai_user_settings (user_id, system_prompt, updated_at, d1_revision)
        VALUES (?, ?, NOW(), ?)
        ON DUPLICATE KEY UPDATE
          system_prompt = IF(VALUES(d1_revision) > d1_revision, VALUES(system_prompt), system_prompt),
          updated_at = IF(VALUES(d1_revision) > d1_revision, VALUES(updated_at), updated_at),
          d1_revision = GREATEST(d1_revision, VALUES(d1_revision))`,
        [user_id, system_prompt, revision]);
      await d1.prepare('UPDATE ai_settings SET backup_pending = 0 WHERE user_id = ? AND revision = ?')
        .bind(user_id, revision).run();
    } catch (error) {
      console.warn('AI settings backup failed:', error?.name || 'Error');
    }
  }
}

module.exports = { readPrompt, savePrompt, backupPrompts };
