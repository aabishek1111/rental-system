const { run } = require('../db');

async function logAudit(db, userId, action, meta = {}) {
  try {
    await run(db, 'INSERT INTO audit_logs (user_id, action, meta_json) VALUES (?, ?, ?)', [userId || null, action, JSON.stringify(meta)]);
  } catch (err) {
    // best-effort: do not block on audit failures
    console.error('audit log error', err.message || err);
  }
}

module.exports = { logAudit };