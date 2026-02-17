const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const speakeasy = require('speakeasy');
const { get, run } = require('../db');
const { requireAuth } = require('../middleware/auth');
const { logAudit } = require('../utils/audit');

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

const router = express.Router();

router.post('/register', async (req, res) => {
  const { name, email, password, role } = req.body;
  if (!name || !email || !password) {
    return res.status(400).json({ message: 'Name, email, and password are required' });
  }

  const db = req.app.get('db');
  const allowedRoles = ['tenant', 'agent'];
  const normalizedRole = allowedRoles.includes(role) ? role : 'tenant';
  const agentStatus = normalizedRole === 'agent' ? 'pending' : 'none';

  try {
    const existing = await get(db, 'SELECT id FROM users WHERE email = ?', [email]);
    if (existing) return res.status(409).json({ message: 'Email already registered' });

    const hash = await bcrypt.hash(password, 10);
    const { id } = await run(db, 'INSERT INTO users (name, email, password_hash, role, agent_status) VALUES (?, ?, ?, ?, ?)', [name, email, hash, normalizedRole, agentStatus]);
    return res.status(201).json({ id, name, email, role: normalizedRole, agent_status: agentStatus });
  } catch (err) {
    console.error('register error', err);
    return res.status(500).json({ message: 'Registration failed' });
  }
});

router.post('/login', async (req, res) => {
  const { email, password, mfa_code } = req.body;
  if (!email || !password) {
    return res.status(400).json({ message: 'Email and password are required' });
  }

  const db = req.app.get('db');

  try {
    const user = await get(db, 'SELECT * FROM users WHERE email = ?', [email]);
    if (!user) return res.status(401).json({ message: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ message: 'Invalid credentials' });

    if (user.mfa_enabled) {
      if (!mfa_code) return res.status(401).json({ message: 'MFA code required' });
      const ok = speakeasy.totp.verify({ secret: user.mfa_secret, encoding: 'base32', token: mfa_code, window: 1 });
      if (!ok) return res.status(401).json({ message: 'Invalid MFA code' });
    }

    const token = jwt.sign({ id: user.id, email: user.email, role: user.role, name: user.name, agent_status: user.agent_status || 'none' }, JWT_SECRET, { expiresIn: '2h' });
    const sessionMs = Number(process.env.SESSION_MAX_AGE_MS || 30 * 60 * 1000);
    res.cookie('token', token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: sessionMs });
    logAudit(req.app.get('db'), user.id, 'login', { email: user.email, mfa: !!user.mfa_enabled });
    return res.json({ token, user: { id: user.id, name: user.name, email: user.email, role: user.role, agent_status: user.agent_status || 'none' } });
  } catch (err) {
    console.error('login error', err);
    return res.status(500).json({ message: 'Login failed' });
  }
});

router.get('/me', requireAuth, async (req, res) => {
  const db = req.app.get('db');
  try {
    const user = await get(db, 'SELECT id, name, email, role, agent_status, mfa_enabled, created_at FROM users WHERE id = ?', [req.user.id]);
    if (!user) return res.status(404).json({ message: 'User not found' });
    return res.json({ user });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to load profile' });
  }
});

router.post('/mfa/setup', requireAuth, async (req, res) => {
  const db = req.app.get('db');
  try {
    const secret = speakeasy.generateSecret({ length: 20, name: `Valley Rentals (${req.user.email})` });
    await run(db, 'UPDATE users SET mfa_secret = ?, mfa_enabled = 0 WHERE id = ?', [secret.base32, req.user.id]);
    logAudit(db, req.user.id, 'mfa_setup_requested', {});
    return res.json({ base32: secret.base32, otpauth_url: secret.otpauth_url });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to start MFA setup' });
  }
});

router.post('/mfa/enable', requireAuth, async (req, res) => {
  const db = req.app.get('db');
  const { code } = req.body;
  if (!code) return res.status(400).json({ message: 'code required' });
  try {
    const user = await get(db, 'SELECT mfa_secret FROM users WHERE id = ?', [req.user.id]);
    if (!user || !user.mfa_secret) return res.status(400).json({ message: 'No MFA secret set' });
    const ok = speakeasy.totp.verify({ secret: user.mfa_secret, encoding: 'base32', token: code, window: 1 });
    if (!ok) return res.status(401).json({ message: 'Invalid code' });
    await run(db, 'UPDATE users SET mfa_enabled = 1 WHERE id = ?', [req.user.id]);
    logAudit(db, req.user.id, 'mfa_enabled', {});
    return res.json({ message: 'MFA enabled' });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to enable MFA' });
  }
});

router.post('/mfa/disable', requireAuth, async (req, res) => {
  const db = req.app.get('db');
  try {
    await run(db, 'UPDATE users SET mfa_enabled = 0 WHERE id = ?', [req.user.id]);
    logAudit(db, req.user.id, 'mfa_disabled', {});
    return res.json({ message: 'MFA disabled' });
  } catch (err) {
    return res.status(500).json({ message: 'Failed to disable MFA' });
  }
});

router.post('/logout', (req, res) => {
  res.clearCookie('token', { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
  return res.json({ message: 'Logged out' });
});

module.exports = router;
