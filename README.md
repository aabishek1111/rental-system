# Digital Tenant and Room Rental System (Kathmandu Valley)

Express + SQLite web API with a lightweight EJS UI shell (home/login/dashboard) focused on secure data protection for youth-oriented room and tenant management. Defaults to port 5000.

## Features
- Auth with hashed passwords and JWT (HTTP-only cookie + bearer support).
- Property, room, tenant, lease, and payment CRUD flows guarded by auth.
- Helmet, CORS, and request logging for secure defaults.
- SQLite schema auto-migrates on boot; single-file DB for easy use.
- EJS pages for home/login/dashboard with role-aware navigation.
- Admin seeding: admin@local / adminpass (override via ADMIN_EMAIL/ADMIN_PASSWORD env vars) and admin@email.com / adminpass. On start these are created or refreshed so you can log in.
- Agent verification flow: agents submit national ID + document; admin approves/rejects; unverified agents cannot list properties.
- Listings enriched with media (photos/videos) and utility schedule (water/electricity) metadata; only verified agents can post rooms.
- In-app messaging: tenant ↔ verified agent conversations with stored messages (API-first; UI can be added later).
- Search & discovery: filter rooms by location, price range, room type, amenities, campus proximity; saved searches and favorites endpoints.

## Quickstart
1. Install Node.js 18+.
2. Copy `.env.example` to `.env` and set `JWT_SECRET`; default DB path now `./data/datapoint.db` (set `DB_PATH` if you want a different file).
3. Install deps: `npm install`.
4. Run dev server: `npm run dev` (or `npm start`).
5. API root: `http://localhost:5000/`.
6. UI pages: visit `http://localhost:5000/` (home), `/login`, `/dashboard` (after login), `/admin` (shortcut for admins).
7. Default admin: email `admin@local`, password `adminpass` (change via env).

## API Sketch
- `POST /api/auth/register` { name, email, password }
- `POST /api/auth/login` { email, password }
- `GET /api/auth/me` (auth)
- `POST /api/auth/logout`
- `GET /api/agent/verification` (agent auth)
- `POST /api/agent/verification` { national_id, document_url?, note? } (agent auth)
- `GET /api/admin/agents/pending` (admin)
- `POST /api/admin/agents/:id/approve` (admin)
- `POST /api/admin/agents/:id/reject` { note? } (admin)
- `POST /api/messages/conversations` { agent_id, tenant_id?, subject? } (tenant/agent; agent must be verified)
- `GET /api/messages/conversations` (tenant/agent/admin)
- `GET /api/messages/conversations/:id/messages` (participant/admin)
- `POST /api/messages/conversations/:id/messages` { body } (participant/admin)
- `GET /api/properties` (auth)
- `POST /api/properties` { name, location?, description? }
- `GET /api/properties/:id/rooms` (auth)
- `POST /api/properties/:id/rooms` { name, rent, status?, photos?, videos?, water_schedule?, electricity_schedule?, availability_note?, room_type?, amenities?, campus_proximity? }
- `GET /api/rooms` (auth)
- `GET /api/search/rooms` (auth) query: location, min_rent, max_rent, room_type, amenity, campus
- `GET /api/tenants` (auth)
- `POST /api/tenants` { name, email?, phone? }
- `GET /api/leases` (auth)
- `POST /api/leases` { room_id, tenant_id, start_date, end_date?, status? }
- `GET /api/payments` (auth)
- `POST /api/payments` { lease_id, amount, method? }
- `GET /api/favorites` (auth)
- `POST /api/rooms/:id/favorite` (auth)
- `DELETE /api/rooms/:id/favorite` (auth)
- `GET /api/saved-searches` (auth)
- `POST /api/saved-searches` { name?, criteria? } (auth)

Auth: send JWT via `Authorization: Bearer <token>` or rely on the issued HTTP-only cookie.
Listings: only verified agents can create properties/rooms. Admin can approve/reject agent verification requests.

## Security Notes
- Set a strong `JWT_SECRET` and prefer HTTPS in production (cookies use `secure` when `NODE_ENV=production`).
- SQLite DB path configurable via `DB_PATH`; ensure file permissions are restricted.
- Extend with rate limiting, audit logs, and input validation for production hardening.

## Project Scripts
- `npm run dev` – start with nodemon (port 5000 default).
- `npm start` – start normally.

## License
MIT
# rental-system
# rental-system
