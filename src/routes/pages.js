const express = require('express');
const { requireAuthView } = require('../middleware/auth');

const router = express.Router();

router.get('/', (req, res) => {
  res.render('home', { title: 'Home' });
});

router.get('/admin', (req, res) => {
  if (!req.user) return res.redirect('/login');
  if (req.user.role !== 'admin') return res.redirect('/dashboard');
  return res.render('admin', { title: 'Admin', user: req.user });
});

router.get('/login', (req, res) => {
  res.render('login', { title: 'Login', user: req.user || null });
});

router.get('/register', (req, res) => {
  res.render('register', { title: 'Register', user: req.user || null });
});

router.get('/rooms', (req, res) => {
  res.render('rooms', { title: 'Browse Rooms', user: req.user || null });
});

router.get('/agents', (req, res) => {
  res.render('agents', { title: 'Find Agents', user: req.user || null });
});

router.get('/dashboard', requireAuthView, (req, res) => {
  if (req.user.role === 'admin') {
    return res.redirect('/admin');
  }
  const role = req.user.role || 'tenant';
  const agent_status = req.user.agent_status || 'none';
  const actions = {
    tenant: [
      { title: 'Search rooms', detail: 'Find rooms by price, location, amenities, and proximity to campuses.' },
      { title: 'Bookings', detail: 'Track reservations, agreements, and receipts.' },
      { title: 'Messages', detail: 'Chat with verified agents and landlords.' },
      { title: 'Favorites', detail: 'Save and compare shortlisted rooms.' }
    ],
    agent: [
      { title: 'Verify identity', detail: 'Upload national ID for admin verification to list rooms.' },
      { title: 'Manage listings', detail: 'Post rooms with pricing, utilities, photos, and availability.' },
      { title: 'Leads & chats', detail: 'Respond to tenant inquiries quickly.' },
      { title: 'Payments', detail: 'Track received payments and generate receipts.' }
    ],
    admin: [
      { title: 'Verify agents', detail: 'Review national IDs and approve agent accounts.' },
      { title: 'Audit logs', detail: 'Monitor sensitive actions and access control.' },
      { title: 'Platform health', detail: 'Check booking volumes, disputes, and reports.' }
    ]
  };

  res.render('dashboard', {
    title: 'Dashboard',
    role,
    agent_status,
    actions: actions[role] || actions.tenant
  });
});

router.get('/account', requireAuthView, (req, res) => {
  res.render('account', { title: 'Account', user: req.user });
});

module.exports = router;
