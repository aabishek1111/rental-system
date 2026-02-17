const path = require('path');
const sqlite3 = require('sqlite3').verbose();

const dbPath = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'datapoint.db');

function connect() {
  const db = new sqlite3.Database(dbPath, (err) => {
    if (err) {
      console.error('Failed to connect to SQLite:', err.message);
    }
  });
  return db;
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function callback(err) {
      if (err) return reject(err);
      resolve({ id: this.lastID, changes: this.changes });
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) return reject(err);
      resolve(row);
    });
  });
}

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) return reject(err);
      resolve(rows);
    });
  });
}

async function initDb() {
  const db = connect();

  await run(db, `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'manager',
    mfa_secret TEXT,
    mfa_enabled INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );`);

  const maybeAddColumns = [
    "ALTER TABLE users ADD COLUMN agent_status TEXT DEFAULT 'none'",
    'ALTER TABLE users ADD COLUMN agent_national_id TEXT',
    'ALTER TABLE users ADD COLUMN agent_document_url TEXT',
    'ALTER TABLE users ADD COLUMN agent_note TEXT',
    'ALTER TABLE users ADD COLUMN agent_verified_at DATETIME',
    'ALTER TABLE users ADD COLUMN agent_submitted_at DATETIME',
    'ALTER TABLE users ADD COLUMN mfa_secret TEXT',
    'ALTER TABLE users ADD COLUMN mfa_enabled INTEGER DEFAULT 0'
  ];

  for (const sql of maybeAddColumns) {
    try {
      await run(db, sql);
    } catch (err) {
      if (!String(err.message).includes('duplicate column name')) {
        throw err;
      }
    }
  }

  await run(db, `CREATE TABLE IF NOT EXISTS properties (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    location TEXT,
    description TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (owner_id) REFERENCES users(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    property_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    rent REAL NOT NULL,
    status TEXT NOT NULL DEFAULT 'available',
    photos TEXT,
    videos TEXT,
    water_schedule TEXT,
    electricity_schedule TEXT,
    availability_note TEXT,
    room_type TEXT,
    amenities TEXT,
    campus_proximity TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (property_id) REFERENCES properties(id)
  );`);

  const maybeAddRoomColumns = [
    'ALTER TABLE rooms ADD COLUMN photos TEXT',
    'ALTER TABLE rooms ADD COLUMN videos TEXT',
    'ALTER TABLE rooms ADD COLUMN water_schedule TEXT',
    'ALTER TABLE rooms ADD COLUMN electricity_schedule TEXT',
    'ALTER TABLE rooms ADD COLUMN availability_note TEXT',
    'ALTER TABLE rooms ADD COLUMN room_type TEXT',
    'ALTER TABLE rooms ADD COLUMN amenities TEXT',
    'ALTER TABLE rooms ADD COLUMN campus_proximity TEXT'
  ];

  for (const sql of maybeAddRoomColumns) {
    try {
      await run(db, sql);
    } catch (err) {
      if (!String(err.message).includes('duplicate column name')) {
        throw err;
      }
    }
  }

  await run(db, `CREATE TABLE IF NOT EXISTS tenants (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS leases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    tenant_id INTEGER NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    FOREIGN KEY (room_id) REFERENCES rooms(id),
    FOREIGN KEY (tenant_id) REFERENCES tenants(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    lease_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    paid_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    method TEXT DEFAULT 'cash',
    FOREIGN KEY (lease_id) REFERENCES leases(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS reservations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_id INTEGER NOT NULL,
    tenant_id INTEGER NOT NULL,
    agent_id INTEGER NOT NULL,
    start_date TEXT,
    end_date TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    total_amount REAL,
    deposit_amount REAL,
    agreement_text TEXT,
    agreement_signed_at DATETIME,
    agreement_signature TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (room_id) REFERENCES rooms(id),
    FOREIGN KEY (tenant_id) REFERENCES users(id),
    FOREIGN KEY (agent_id) REFERENCES users(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS reservation_payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reservation_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    method TEXT DEFAULT 'cash',
    status TEXT NOT NULL DEFAULT 'completed',
    reference TEXT,
    note TEXT,
    receipt_number TEXT,
    paid_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (reservation_id) REFERENCES reservations(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    room_id INTEGER NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(user_id, room_id),
    FOREIGN KEY (user_id) REFERENCES users(id),
    FOREIGN KEY (room_id) REFERENCES rooms(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS saved_searches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    name TEXT,
    criteria_json TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER,
    action TEXT NOT NULL,
    meta_json TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    agent_id INTEGER NOT NULL,
    tenant_id INTEGER NOT NULL,
    subject TEXT,
    last_message_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (agent_id) REFERENCES users(id),
    FOREIGN KEY (tenant_id) REFERENCES users(id)
  );`);

  await run(db, `CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL,
    sender_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id),
    FOREIGN KEY (sender_id) REFERENCES users(id)
  );`);

  return db;
}

module.exports = {
  connect,
  run,
  get,
  all,
  initDb,
};
