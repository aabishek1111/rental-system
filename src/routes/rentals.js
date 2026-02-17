const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { all, get, run } = require('../db');
const { logAudit } = require('../utils/audit');

const router = express.Router();

router.use(requireAuth);

async function ensureVerifiedAgent(db, userId) {
  const user = await get(db, 'SELECT id, role, agent_status FROM users WHERE id = ?', [userId]);
  if (!user) return { ok: false, status: 404, message: 'User not found' };
  if (user.role !== 'agent') return { ok: false, status: 403, message: 'Only agents can manage listings' };
  if (user.agent_status !== 'verified') return { ok: false, status: 403, message: 'Agent not verified; wait for admin approval' };
  return { ok: true, user };
}

function normalizeList(input) {
  if (!input) return null;
  if (Array.isArray(input)) return JSON.stringify(input.filter(Boolean));
  if (typeof input === 'string') {
    const parts = input.split(',').map((p) => p.trim()).filter(Boolean);
    return JSON.stringify(parts);
  }
  return null;
}

function parseList(jsonText) {
  if (!jsonText) return [];
  try {
    const arr = JSON.parse(jsonText);
    return Array.isArray(arr) ? arr : [];
  } catch (err) {
    return [];
  }
}

function buildSearchQuery(params) {
  const where = [];
  const values = [];

  if (params.location) {
    where.push('LOWER(properties.location) LIKE ?');
    values.push(`%${params.location.toLowerCase()}%`);
  }
  if (params.min_rent) {
    where.push('rooms.rent >= ?');
    values.push(Number(params.min_rent));
  }
  if (params.max_rent) {
    where.push('rooms.rent <= ?');
    values.push(Number(params.max_rent));
  }
  if (params.room_type) {
    where.push('LOWER(rooms.room_type) = ?');
    values.push(params.room_type.toLowerCase());
  }
  if (params.amenity) {
    where.push('rooms.amenities LIKE ?');
    values.push(`%${params.amenity}%`);
  }
  if (params.campus) {
    where.push('rooms.campus_proximity LIKE ?');
    values.push(`%${params.campus}%`);
  }
  if (params.agent_id) {
    where.push('properties.owner_id = ?');
    values.push(Number(params.agent_id));
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return { whereSql, values };
}

async function loadReservation(db, reservationId) {
  return get(db, `SELECT r.*, rooms.name as room_name, properties.name as property_name, properties.location
    FROM reservations r
    JOIN rooms ON r.room_id = rooms.id
    JOIN properties ON rooms.property_id = properties.id
    WHERE r.id = ?`, [reservationId]);
}

function canAccessReservation(user, reservation) {
  if (!reservation) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'tenant') return reservation.tenant_id === user.id;
  if (user.role === 'agent') return reservation.agent_id === user.id;
  return false;
}

router.get('/properties', async (req, res) => {
  const db = req.app.get('db');
  try {
    const rows = await all(db, 'SELECT * FROM properties WHERE owner_id = ? ORDER BY created_at DESC', [req.user.id]);
    res.json({ properties: rows });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch properties' });
  }
});

router.post('/properties', async (req, res) => {
  const { name, location, description } = req.body;
  if (!name) return res.status(400).json({ message: 'Name is required' });
  const db = req.app.get('db');
  try {
    const check = await ensureVerifiedAgent(db, req.user.id);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const { id } = await run(db, 'INSERT INTO properties (owner_id, name, location, description) VALUES (?, ?, ?, ?)', [req.user.id, name, location || '', description || '']);
    res.status(201).json({ id, name, location, description });
  } catch (err) {
    res.status(500).json({ message: 'Failed to create property' });
  }
});

router.get('/properties/:id/rooms', async (req, res) => {
  const db = req.app.get('db');
  try {
    const property = await get(db, 'SELECT id FROM properties WHERE id = ? AND owner_id = ?', [req.params.id, req.user.id]);
    if (!property) return res.status(404).json({ message: 'Property not found' });
    const rooms = await all(db, 'SELECT * FROM rooms WHERE property_id = ? ORDER BY created_at DESC', [req.params.id]);
    const normalized = rooms.map((r) => ({
      ...r,
      photos: parseList(r.photos),
      videos: parseList(r.videos),
      amenities: parseList(r.amenities)
    }));
    res.json({ rooms: normalized });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch rooms' });
  }
});

router.post('/properties/:id/rooms', async (req, res) => {
  const { name, rent, status, photos, videos, water_schedule, electricity_schedule, availability_note, room_type, amenities, campus_proximity } = req.body;
  if (!name || rent === undefined) return res.status(400).json({ message: 'Name and rent are required' });
  const db = req.app.get('db');
  try {
    const check = await ensureVerifiedAgent(db, req.user.id);
    if (!check.ok) return res.status(check.status).json({ message: check.message });
    const property = await get(db, 'SELECT id FROM properties WHERE id = ? AND owner_id = ?', [req.params.id, req.user.id]);
    if (!property) return res.status(404).json({ message: 'Property not found' });

    const photosJson = normalizeList(photos);
    const videosJson = normalizeList(videos);
    const amenitiesJson = normalizeList(amenities);

    const { id } = await run(
      db,
      'INSERT INTO rooms (property_id, name, rent, status, photos, videos, water_schedule, electricity_schedule, availability_note, room_type, amenities, campus_proximity) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [
        req.params.id,
        name,
        Number(rent),
        status || 'available',
        photosJson,
        videosJson,
        water_schedule || '',
        electricity_schedule || '',
        availability_note || '',
        room_type || '',
        amenitiesJson,
        campus_proximity || ''
      ]
    );

    res.status(201).json({
      id,
      name,
      rent: Number(rent),
      status: status || 'available',
      photos: photosJson,
      videos: videosJson,
      water_schedule: water_schedule || '',
      electricity_schedule: electricity_schedule || '',
      availability_note: availability_note || '',
      room_type: room_type || '',
      amenities: amenitiesJson,
      campus_proximity: campus_proximity || ''
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to create room' });
  }
});

router.get('/rooms', async (req, res) => {
  const db = req.app.get('db');
  try {
    const rows = await all(db, `SELECT rooms.*, properties.name as property_name FROM rooms
      JOIN properties ON rooms.property_id = properties.id
      WHERE properties.owner_id = ?
      ORDER BY rooms.created_at DESC`, [req.user.id]);
    const normalized = rows.map((r) => ({
      ...r,
      photos: parseList(r.photos),
      videos: parseList(r.videos),
      amenities: parseList(r.amenities)
    }));
    res.json({ rooms: normalized });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch rooms' });
  }
});

router.get('/tenants', async (req, res) => {
  const db = req.app.get('db');
  try {
    const rows = await all(db, 'SELECT * FROM tenants ORDER BY created_at DESC');
    res.json({ tenants: rows });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch tenants' });
  }
});

router.get('/search/rooms', async (req, res) => {
  const db = req.app.get('db');
  try {
    const { whereSql, values } = buildSearchQuery(req.query || {});
    const rows = await all(db, `SELECT rooms.*, properties.name as property_name, properties.location, properties.owner_id,
      users.name as agent_name, users.email as agent_email
      FROM rooms
      JOIN properties ON rooms.property_id = properties.id
      JOIN users ON properties.owner_id = users.id
      ${whereSql}
      ORDER BY rooms.created_at DESC`, values);
    const normalized = rows.map((r) => ({
      ...r,
      photos: parseList(r.photos),
      videos: parseList(r.videos),
      amenities: parseList(r.amenities)
    }));
    res.json({ rooms: normalized });
  } catch (err) {
    res.status(500).json({ message: 'Failed to search rooms' });
  }
});

router.get('/reservations', async (req, res) => {
  const db = req.app.get('db');
  try {
    let rows = [];
    if (req.user.role === 'tenant') {
      rows = await all(db, `SELECT r.*, rooms.name as room_name, properties.name as property_name, properties.location
        FROM reservations r
        JOIN rooms ON r.room_id = rooms.id
        JOIN properties ON rooms.property_id = properties.id
        WHERE r.tenant_id = ?
        ORDER BY r.created_at DESC`, [req.user.id]);
    } else if (req.user.role === 'agent') {
      rows = await all(db, `SELECT r.*, rooms.name as room_name, properties.name as property_name, properties.location
        FROM reservations r
        JOIN rooms ON r.room_id = rooms.id
        JOIN properties ON rooms.property_id = properties.id
        WHERE r.agent_id = ?
        ORDER BY r.created_at DESC`, [req.user.id]);
    } else if (req.user.role === 'admin') {
      rows = await all(db, `SELECT r.*, rooms.name as room_name, properties.name as property_name, properties.location
        FROM reservations r
        JOIN rooms ON r.room_id = rooms.id
        JOIN properties ON rooms.property_id = properties.id
        ORDER BY r.created_at DESC`);
    } else {
      return res.status(403).json({ message: 'Forbidden' });
    }
    res.json({ reservations: rows });
  } catch (err) {
    res.status(500).json({ message: 'Failed to load reservations' });
  }
});

router.post('/reservations', async (req, res) => {
  const db = req.app.get('db');
  const { room_id, start_date, end_date, total_amount, deposit_amount, agreement_text, tenant_id } = req.body;
  if (!room_id) return res.status(400).json({ message: 'room_id is required' });

  try {
    const room = await get(db, `SELECT rooms.id, rooms.name as room_name, properties.id as property_id, properties.owner_id, properties.name as property_name, properties.location, u.agent_status
      FROM rooms
      JOIN properties ON rooms.property_id = properties.id
      JOIN users u ON properties.owner_id = u.id
      WHERE rooms.id = ?`, [Number(room_id)]);
    if (!room) return res.status(404).json({ message: 'Room not found' });
    if (room.agent_status !== 'verified') return res.status(403).json({ message: 'Listing agent must be verified' });

    const actingTenantId = req.user.role === 'tenant' ? req.user.id : Number(tenant_id);
    if (!actingTenantId) return res.status(400).json({ message: 'tenant_id is required' });
    if (req.user.role === 'agent' && room.owner_id !== req.user.id) return res.status(403).json({ message: 'Agents can only book their own listings' });

    const { id } = await run(db, `INSERT INTO reservations (room_id, tenant_id, agent_id, start_date, end_date, status, total_amount, deposit_amount, agreement_text)
      VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
      , [room.id, actingTenantId, room.owner_id, start_date || null, end_date || null, total_amount !== undefined ? Number(total_amount) : null, deposit_amount !== undefined ? Number(deposit_amount) : null, agreement_text || null]);

    logAudit(db, req.user.id, 'reservation_created', { reservation_id: id, room_id: room.id });
    res.status(201).json({
      id,
      room_id: room.id,
      tenant_id: actingTenantId,
      agent_id: room.owner_id,
      status: 'pending',
      start_date: start_date || null,
      end_date: end_date || null,
      total_amount: total_amount !== undefined ? Number(total_amount) : null,
      deposit_amount: deposit_amount !== undefined ? Number(deposit_amount) : null,
      agreement_text: agreement_text || null
    });
  } catch (err) {
    res.status(500).json({ message: 'Failed to create reservation' });
  }
});

router.post('/reservations/:id/agreement', async (req, res) => {
  const db = req.app.get('db');
  const reservationId = Number(req.params.id);
  const { agreement_text } = req.body;
  if (!agreement_text) return res.status(400).json({ message: 'agreement_text is required' });

  try {
    const reservation = await loadReservation(db, reservationId);
    if (!reservation) return res.status(404).json({ message: 'Reservation not found' });
    if (!(req.user.role === 'admin' || (req.user.role === 'agent' && reservation.agent_id === req.user.id))) {
      return res.status(403).json({ message: 'Forbidden' });
    }

    await run(db, 'UPDATE reservations SET agreement_text = ? WHERE id = ?', [agreement_text, reservationId]);
    logAudit(db, req.user.id, 'reservation_agreement_updated', { reservation_id: reservationId });
    res.json({ message: 'Agreement updated' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to update agreement' });
  }
});

router.post('/reservations/:id/sign', async (req, res) => {
  const db = req.app.get('db');
  const reservationId = Number(req.params.id);
  const { signature } = req.body;
  if (!signature) return res.status(400).json({ message: 'signature is required' });

  try {
    const reservation = await loadReservation(db, reservationId);
    if (!reservation) return res.status(404).json({ message: 'Reservation not found' });
    if (!canAccessReservation(req.user, reservation) || req.user.role === 'agent') return res.status(403).json({ message: 'Forbidden' });

    const nextStatus = reservation.status === 'pending' ? 'confirmed' : reservation.status;
    await run(db, 'UPDATE reservations SET agreement_signature = ?, agreement_signed_at = CURRENT_TIMESTAMP, status = ? WHERE id = ?', [signature, nextStatus, reservationId]);
    logAudit(db, req.user.id, 'reservation_signed', { reservation_id: reservationId });
    res.json({ message: 'Agreement signed', status: nextStatus });
  } catch (err) {
    res.status(500).json({ message: 'Failed to sign agreement' });
  }
});

router.get('/reservations/:id/payments', async (req, res) => {
  const db = req.app.get('db');
  const reservationId = Number(req.params.id);
  try {
    const reservation = await loadReservation(db, reservationId);
    if (!reservation) return res.status(404).json({ message: 'Reservation not found' });
    if (!canAccessReservation(req.user, reservation)) return res.status(403).json({ message: 'Forbidden' });

    const payments = await all(db, 'SELECT * FROM reservation_payments WHERE reservation_id = ? ORDER BY paid_at DESC', [reservationId]);
    res.json({ payments });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch payments' });
  }
});

router.post('/reservations/:id/payments', async (req, res) => {
  const db = req.app.get('db');
  const reservationId = Number(req.params.id);
  const { amount, method, reference, note, status } = req.body;
  if (amount === undefined || Number(amount) <= 0) return res.status(400).json({ message: 'amount must be greater than zero' });

  try {
    const reservation = await loadReservation(db, reservationId);
    if (!reservation) return res.status(404).json({ message: 'Reservation not found' });
    if (!canAccessReservation(req.user, reservation)) return res.status(403).json({ message: 'Forbidden' });

    const receiptNumber = `RCPT-${reservationId}-${Date.now()}`;
    const payStatus = status || 'completed';
    const { id } = await run(db, `INSERT INTO reservation_payments (reservation_id, amount, method, status, reference, note, receipt_number)
      VALUES (?, ?, ?, ?, ?, ?, ?)`
      , [reservationId, Number(amount), method || 'cash', payStatus, reference || null, note || null, receiptNumber]);

    logAudit(db, req.user.id, 'reservation_payment_recorded', { reservation_id: reservationId, payment_id: id });
    res.status(201).json({ payment_id: id, receipt_number: receiptNumber, status: payStatus });
  } catch (err) {
    res.status(500).json({ message: 'Failed to record payment' });
  }
});

router.get('/reservations/:reservationId/receipts/:paymentId', async (req, res) => {
  const db = req.app.get('db');
  const reservationId = Number(req.params.reservationId);
  const paymentId = Number(req.params.paymentId);

  try {
    const reservation = await loadReservation(db, reservationId);
    if (!reservation) return res.status(404).json({ message: 'Reservation not found' });
    if (!canAccessReservation(req.user, reservation)) return res.status(403).json({ message: 'Forbidden' });

    const payment = await get(db, 'SELECT * FROM reservation_payments WHERE id = ? AND reservation_id = ?', [paymentId, reservationId]);
    if (!payment) return res.status(404).json({ message: 'Receipt not found' });

    res.json({ reservation, payment });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch receipt' });
  }
});

router.post('/tenants', async (req, res) => {
  const { name, email, phone } = req.body;
  if (!name) return res.status(400).json({ message: 'Name is required' });
  const db = req.app.get('db');
  try {
    const { id } = await run(db, 'INSERT INTO tenants (name, email, phone) VALUES (?, ?, ?)', [name, email || '', phone || '']);
    res.status(201).json({ id, name, email, phone });
  } catch (err) {
    res.status(500).json({ message: 'Failed to create tenant' });
  }
});

router.get('/leases', async (req, res) => {
  const db = req.app.get('db');
  try {
    const rows = await all(db, `SELECT leases.*, rooms.name as room_name, tenants.name as tenant_name FROM leases
      JOIN rooms ON leases.room_id = rooms.id
      JOIN properties ON rooms.property_id = properties.id
      JOIN tenants ON leases.tenant_id = tenants.id
      WHERE properties.owner_id = ?
      ORDER BY leases.start_date DESC`, [req.user.id]);
    res.json({ leases: rows });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch leases' });
  }
});

router.get('/favorites', async (req, res) => {
  const db = req.app.get('db');
  try {
    const rows = await all(db, `SELECT f.id as favorite_id, rooms.*, properties.name as property_name
      FROM favorites f
      JOIN rooms ON f.room_id = rooms.id
      JOIN properties ON rooms.property_id = properties.id
      WHERE f.user_id = ?
      ORDER BY f.created_at DESC`, [req.user.id]);
    const normalized = rows.map((r) => ({
      ...r,
      photos: parseList(r.photos),
      videos: parseList(r.videos),
      amenities: parseList(r.amenities)
    }));
    res.json({ favorites: normalized });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch favorites' });
  }
});

router.post('/rooms/:id/favorite', async (req, res) => {
  const db = req.app.get('db');
  try {
    await run(db, 'INSERT OR IGNORE INTO favorites (user_id, room_id) VALUES (?, ?)', [req.user.id, req.params.id]);
    res.json({ message: 'Added to favorites' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to add favorite' });
  }
});

router.delete('/rooms/:id/favorite', async (req, res) => {
  const db = req.app.get('db');
  try {
    await run(db, 'DELETE FROM favorites WHERE user_id = ? AND room_id = ?', [req.user.id, req.params.id]);
    res.json({ message: 'Removed from favorites' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to remove favorite' });
  }
});

router.get('/my-listings', async (req, res) => {
  const db = req.app.get('db');
  try {
    const check = await ensureVerifiedAgent(db, req.user.id);
    if (!check.ok) return res.status(check.status).json({ message: check.message });

    const rows = await all(db, `SELECT rooms.*, properties.name as property_name, properties.location
      FROM rooms
      JOIN properties ON rooms.property_id = properties.id
      WHERE properties.owner_id = ?
      ORDER BY rooms.created_at DESC`, [req.user.id]);
    
    const normalized = rows.map((r) => ({
      ...r,
      photos: parseList(r.photos),
      videos: parseList(r.videos),
      amenities: parseList(r.amenities)
    }));
    
    res.json({ listings: normalized });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch listings' });
  }
});

router.delete('/rooms/:id', async (req, res) => {
  const db = req.app.get('db');
  const roomId = Number(req.params.id);
  try {
    const check = await ensureVerifiedAgent(db, req.user.id);
    if (!check.ok) return res.status(check.status).json({ message: check.message });

    const room = await get(db, `SELECT rooms.id FROM rooms
      JOIN properties ON rooms.property_id = properties.id
      WHERE rooms.id = ? AND properties.owner_id = ?`, [roomId, req.user.id]);
    
    if (!room) return res.status(404).json({ message: 'Room not found or not owned by agent' });

    await run(db, 'DELETE FROM favorites WHERE room_id = ?', [roomId]);
    await run(db, 'DELETE FROM rooms WHERE id = ?', [roomId]);
    
    logAudit(db, req.user.id, 'listing_deleted', { room_id: roomId });
    res.json({ message: 'Listing deleted successfully' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to delete listing' });
  }
});

router.get('/saved-searches', async (req, res) => {
  const db = req.app.get('db');
  try {
    const rows = await all(db, 'SELECT * FROM saved_searches WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
    const parsed = rows.map((r) => ({ ...r, criteria: JSON.parse(r.criteria_json || '{}') }));
    res.json({ saved_searches: parsed });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch saved searches' });
  }
});

router.post('/saved-searches', async (req, res) => {
  const db = req.app.get('db');
  const { name, criteria } = req.body;
  const crit = criteria || req.body; // allow sending filters directly
  try {
    const { id } = await run(db, 'INSERT INTO saved_searches (user_id, name, criteria_json) VALUES (?, ?, ?)', [req.user.id, name || null, JSON.stringify(crit)]);
    res.status(201).json({ id, name: name || null, criteria: crit });
  } catch (err) {
    res.status(500).json({ message: 'Failed to save search' });
  }
});

router.post('/leases', async (req, res) => {
  const { room_id, tenant_id, start_date, end_date, status } = req.body;
  if (!room_id || !tenant_id || !start_date) return res.status(400).json({ message: 'room_id, tenant_id, and start_date are required' });
  const db = req.app.get('db');
  try {
    const room = await get(db, `SELECT rooms.id FROM rooms
      JOIN properties ON rooms.property_id = properties.id
      WHERE rooms.id = ? AND properties.owner_id = ?`, [room_id, req.user.id]);
    if (!room) return res.status(404).json({ message: 'Room not found or not owned by user' });

    const { id } = await run(db, 'INSERT INTO leases (room_id, tenant_id, start_date, end_date, status) VALUES (?, ?, ?, ?, ?)', [room_id, tenant_id, start_date, end_date || null, status || 'active']);
    res.status(201).json({ id, room_id, tenant_id, start_date, end_date: end_date || null, status: status || 'active' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to create lease' });
  }
});

router.get('/payments', async (req, res) => {
  const db = req.app.get('db');
  try {
    const rows = await all(db, `SELECT payments.*, tenants.name as tenant_name, rooms.name as room_name FROM payments
      JOIN leases ON payments.lease_id = leases.id
      JOIN rooms ON leases.room_id = rooms.id
      JOIN properties ON rooms.property_id = properties.id
      JOIN tenants ON leases.tenant_id = tenants.id
      WHERE properties.owner_id = ?
      ORDER BY payments.paid_at DESC`, [req.user.id]);
    res.json({ payments: rows });
  } catch (err) {
    res.status(500).json({ message: 'Failed to fetch payments' });
  }
});

router.post('/payments', async (req, res) => {
  const { lease_id, amount, method } = req.body;
  if (!lease_id || amount === undefined) return res.status(400).json({ message: 'lease_id and amount are required' });
  const db = req.app.get('db');
  try {
    const lease = await get(db, `SELECT leases.id FROM leases
      JOIN rooms ON leases.room_id = rooms.id
      JOIN properties ON rooms.property_id = properties.id
      WHERE leases.id = ? AND properties.owner_id = ?`, [lease_id, req.user.id]);
    if (!lease) return res.status(404).json({ message: 'Lease not found or not owned by user' });

    const { id } = await run(db, 'INSERT INTO payments (lease_id, amount, method) VALUES (?, ?, ?)', [lease_id, Number(amount), method || 'cash']);
    res.status(201).json({ id, lease_id, amount: Number(amount), method: method || 'cash' });
  } catch (err) {
    res.status(500).json({ message: 'Failed to create payment' });
  }
});

module.exports = router;
