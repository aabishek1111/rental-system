const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { get, all, run } = require('../db');

const router = express.Router();

router.use(requireAuth);

async function verifyParticipant(db, user, agentId, tenantId) {
  const agent = await get(db, 'SELECT id, role, agent_status FROM users WHERE id = ?', [agentId]);
  if (!agent || agent.role !== 'agent' || agent.agent_status !== 'verified') {
    return { ok: false, status: 400, message: 'Agent must be verified' };
  }
  const tenant = await get(db, 'SELECT id, role FROM users WHERE id = ?', [tenantId]);
  if (!tenant || tenant.role !== 'tenant') {
    return { ok: false, status: 400, message: 'Tenant must exist' };
  }
  // Ensure caller belongs to the conversation.
  if (user.role === 'tenant' && user.id !== tenantId) return { ok: false, status: 403, message: 'Forbidden' };
  if (user.role === 'agent' && user.id !== agentId) return { ok: false, status: 403, message: 'Forbidden' };
  return { ok: true, agent, tenant };
}

router.post('/messages/conversations', async (req, res) => {
  const db = req.app.get('db');
  const { agent_id, tenant_id, subject } = req.body;

  const isTenant = req.user.role === 'tenant';
  const isAgent = req.user.role === 'agent';
  if (!isTenant && !isAgent) return res.status(403).json({ message: 'Only tenants or agents can start conversations' });

  const aId = isTenant ? agent_id : agent_id || req.user.id;
  const tId = isAgent ? tenant_id : tenant_id || req.user.id;
  if (!aId || !tId) return res.status(400).json({ message: 'agent_id and tenant_id required' });

  const check = await verifyParticipant(db, req.user, Number(aId), Number(tId));
  if (!check.ok) return res.status(check.status).json({ message: check.message });

  // Reuse existing conversation if present.
  const existing = await get(db, 'SELECT id FROM conversations WHERE agent_id = ? AND tenant_id = ?', [aId, tId]);
  if (existing) return res.json({ conversation_id: existing.id, reused: true });

  const { id } = await run(db, 'INSERT INTO conversations (agent_id, tenant_id, subject) VALUES (?, ?, ?)', [aId, tId, subject || null]);
  return res.status(201).json({ conversation_id: id, reused: false });
});

router.get('/messages/conversations', async (req, res) => {
  const db = req.app.get('db');
  try {
    let rows = [];
    if (req.user.role === 'tenant') {
      rows = await all(db, `SELECT c.*, a.name as agent_name, t.name as tenant_name FROM conversations c
        JOIN users a ON c.agent_id = a.id
        JOIN users t ON c.tenant_id = t.id
        WHERE c.tenant_id = ?
        ORDER BY c.last_message_at DESC`, [req.user.id]);
    } else if (req.user.role === 'agent') {
      rows = await all(db, `SELECT c.*, a.name as agent_name, t.name as tenant_name FROM conversations c
        JOIN users a ON c.agent_id = a.id
        JOIN users t ON c.tenant_id = t.id
        WHERE c.agent_id = ?
        ORDER BY c.last_message_at DESC`, [req.user.id]);
    } else if (req.user.role === 'admin') {
      rows = await all(db, `SELECT c.*, a.name as agent_name, t.name as tenant_name FROM conversations c
        JOIN users a ON c.agent_id = a.id
        JOIN users t ON c.tenant_id = t.id
        ORDER BY c.last_message_at DESC`);
    } else {
      return res.status(403).json({ message: 'Forbidden' });
    }
    return res.json({ conversations: rows });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to load conversations' });
  }
});

async function ensureMembership(db, user, conversationId) {
  const convo = await get(db, 'SELECT * FROM conversations WHERE id = ?', [conversationId]);
  if (!convo) return { ok: false, status: 404, message: 'Conversation not found' };
  if (user.role === 'admin') return { ok: true, convo };
  if (user.role === 'tenant' && convo.tenant_id !== user.id) return { ok: false, status: 403, message: 'Forbidden' };
  if (user.role === 'agent' && convo.agent_id !== user.id) return { ok: false, status: 403, message: 'Forbidden' };
  return { ok: true, convo };
}

router.get('/messages/conversations/:id/messages', async (req, res) => {
  const db = req.app.get('db');
  const convoId = Number(req.params.id);
  const check = await ensureMembership(db, req.user, convoId);
  if (!check.ok) return res.status(check.status).json({ message: check.message });
  try {
    const messages = await all(db, `SELECT m.*, u.name as sender_name FROM messages m
      JOIN users u ON m.sender_id = u.id
      WHERE m.conversation_id = ?
      ORDER BY m.created_at ASC`, [convoId]);
    return res.json({ messages });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to load messages' });
  }
});

router.post('/messages/conversations/:id/messages', async (req, res) => {
  const db = req.app.get('db');
  const convoId = Number(req.params.id);
  const { body } = req.body;
  if (!body) return res.status(400).json({ message: 'Message body required' });

  const check = await ensureMembership(db, req.user, convoId);
  if (!check.ok) return res.status(check.status).json({ message: check.message });

  try {
    const { id } = await run(db, 'INSERT INTO messages (conversation_id, sender_id, body) VALUES (?, ?, ?)', [convoId, req.user.id, body]);
    await run(db, 'UPDATE conversations SET last_message_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [convoId]);
    return res.status(201).json({ id, conversation_id: convoId });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to send message' });
  }
});

module.exports = router;