const express = require('express');
const { requireAuth, requireRole } = require('../middleware/auth');
const { get, all, run } = require('../db');
const { logAudit } = require('../utils/audit');

const router = express.Router();

router.use(requireAuth);

router.get('/agents/verified', async (req, res) => {
  const db = req.app.get('db');
  const { search } = req.query;
  
  try {
    let query = `
      SELECT u.id, u.name, u.email, u.agent_verified_at,
        (SELECT COUNT(*) FROM properties p WHERE p.owner_id = u.id) as listings_count
      FROM users u
      WHERE u.role = 'agent' AND u.agent_status = 'verified'
    `;
    const params = [];
    
    if (search) {
      query += ` AND (LOWER(u.name) LIKE ? OR LOWER(u.email) LIKE ?)`;
      const searchParam = `%${search.toLowerCase()}%`;
      params.push(searchParam, searchParam);
    }
    
    query += ` ORDER BY u.agent_verified_at DESC`;
    
    const agents = await all(db, query, params);
    return res.json({ agents });
  } catch (err) {
    console.error('Error fetching verified agents:', err);
    return res.status(500).json({ message: 'Failed to fetch agents' });
  }
});

router.get('/agent/verification', requireRole(['agent']), async (req, res) => {
  const db = req.app.get('db');
  try {
    const user = await get(db, 'SELECT id, agent_status, agent_national_id, agent_document_url, agent_note, agent_verified_at, agent_submitted_at FROM users WHERE id = ?', [req.user.id]);
    return res.json({ verification: user });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to load verification status' });
  }
});

router.post('/agent/verification', requireRole(['agent']), async (req, res) => {
  const db = req.app.get('db');
  const { national_id, document_url, note } = req.body;
  if (!national_id) return res.status(400).json({ message: 'national_id is required' });
  try {
    await run(db, `UPDATE users SET agent_status = 'pending', agent_national_id = ?, agent_document_url = ?, agent_note = ?, agent_submitted_at = CURRENT_TIMESTAMP WHERE id = ?`, [national_id, document_url || '', note || '', req.user.id]);
    logAudit(db, req.user.id, 'agent_verification_submitted', {});
    return res.json({ message: 'Verification submitted', status: 'pending' });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to submit verification' });
  }
});

router.get('/admin/agents/pending', requireRole(['admin']), async (req, res) => {
  const db = req.app.get('db');
  try {
    const pending = await all(db, `SELECT id, name, email, agent_status, agent_national_id, agent_document_url, agent_note, agent_submitted_at FROM users WHERE role = 'agent' AND agent_status = 'pending' ORDER BY agent_submitted_at DESC`);
    return res.json({ agents: pending });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to fetch pending agents' });
  }
});

router.post('/admin/agents/:id/approve', requireRole(['admin']), async (req, res) => {
  const db = req.app.get('db');
  try {
    const { changes } = await run(db, `UPDATE users SET agent_status = 'verified', agent_verified_at = CURRENT_TIMESTAMP WHERE id = ? AND role = 'agent'`, [req.params.id]);
    if (!changes) return res.status(404).json({ message: 'Agent not found' });
    logAudit(db, req.user.id, 'agent_verified', { agent_id: req.params.id });
    return res.json({ message: 'Agent verified', status: 'verified' });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to verify agent' });
  }
});

router.post('/admin/agents/:id/reject', requireRole(['admin']), async (req, res) => {
  const db = req.app.get('db');
  const { note } = req.body;
  try {
    const { changes } = await run(db, `UPDATE users SET agent_status = 'rejected', agent_note = ?, agent_verified_at = NULL WHERE id = ? AND role = 'agent'`, [note || '', req.params.id]);
    if (!changes) return res.status(404).json({ message: 'Agent not found' });
    logAudit(db, req.user.id, 'agent_rejected', { agent_id: req.params.id });
    return res.json({ message: 'Agent rejected', status: 'rejected' });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to reject agent' });
  }
});

module.exports = router;
