'use strict';

function connectTiDB(env) {
  const { TIDB_DATABASE_URL, TIDB_HOST, TIDB_USER, TIDB_PASSWORD, TIDB_DATABASE } = env;
  if (!TIDB_DATABASE_URL && !(TIDB_HOST && TIDB_USER && TIDB_PASSWORD && TIDB_DATABASE)) {
    throw Object.assign(new Error('TiDB connection is not configured'), { status: 503 });
  }
  const { connect } = require('@tidbcloud/serverless');
  return connect({
    ...(TIDB_DATABASE_URL
      ? { url: TIDB_DATABASE_URL }
      : { host: TIDB_HOST, username: TIDB_USER, password: TIDB_PASSWORD, database: TIDB_DATABASE }),
    fullResult: true
  });
}

async function execute(connection, sql, params) {
  const result = await connection.execute(sql, params);
  if (/^\s*SELECT\b/i.test(sql)) return [result.rows];
  return [{ affectedRows: Number(result.rowsAffected), insertId: result.lastInsertId }];
}

module.exports = { connectTiDB, execute };
