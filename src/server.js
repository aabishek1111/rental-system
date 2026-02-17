require('dotenv').config();
const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const morgan = require('morgan');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const { initDb, get, run } = require('./db');
const { parseUser } = require('./middleware/auth');
const { authLimiter, apiLimiter } = require('./middleware/rateLimiters');

const authRoutes = require('./routes/auth');
const rentalRoutes = require('./routes/rentals');
const pageRoutes = require('./routes/pages');
const agentRoutes = require('./routes/agents');
const messageRoutes = require('./routes/messages');

async function start() {
  const app = express();
  const db = await initDb();
  app.set('db', db);
  await ensureAdmin(db);

  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));

  app.use(helmet());
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());
  app.use(morgan('dev'));
  app.use('/api/auth', authLimiter);
  app.use('/api', apiLimiter);
  app.use(express.static(path.join(__dirname, 'public')));

  app.use(parseUser);

  // Hydrate the latest user data for views and RBAC decisions.
  app.use(async (req, res, next) => {
    if (!req.user) return next();
    try {
      const fresh = await get(db, 'SELECT id, name, email, role, agent_status FROM users WHERE id = ?', [req.user.id]);
      if (fresh) {
        req.user = { ...req.user, ...fresh };
        res.locals.user = req.user;
      }
    } catch (err) {
      console.error('user hydrate error', err);
    }
    next();
  });

  app.use('/', pageRoutes);

  app.get('/health', (req, res) => {
    res.json({ status: 'ok', message: 'Digital Tenant and Room Rental System', region: 'Kathmandu Valley' });
  });

  app.use('/api/auth', authRoutes);
  app.use('/api', rentalRoutes);
  app.use('/api', agentRoutes);
  app.use('/api', messageRoutes);

  app.use((req, res) => {
    res.status(404).json({ message: 'Not found' });
  });

  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).json({ message: 'Internal server error' });
  });

  const port = process.env.PORT || 5000;
  app.listen(port, () => {
    console.log(`Server listening on port ${port}`);
  });
}

start();

async function ensureAdmin(db) {
  const admins = [
    {
      email: process.env.ADMIN_EMAIL || 'admin@local',
      password: process.env.ADMIN_PASSWORD || 'adminpass',
      name: 'Admin'
    }
  ];

  for (const admin of admins) {
    const existing = await get(db, 'SELECT id, role FROM users WHERE email = ?', [admin.email]);
    const hash = await bcrypt.hash(admin.password, 10);

    if (!existing) {
      await run(db, 'INSERT INTO users (name, email, password_hash, role, agent_status) VALUES (?, ?, ?, ?, ?)', [admin.name, admin.email, hash, 'admin', 'verified']);
      console.log(`Seeded admin user (${admin.email}) with configured/DEFAULT password.`);
      continue;
    }

    // If the email exists, force it to be admin with the desired password to unblock login.
    await run(db, 'UPDATE users SET role = ?, password_hash = ?, agent_status = ? WHERE id = ?', ['admin', hash, 'verified', existing.id]);
    console.log(`Refreshed admin user (${admin.email}) with configured/DEFAULT password.`);
  }
}
