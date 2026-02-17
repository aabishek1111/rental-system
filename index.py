import json
import os
import sqlite3
import time
from datetime import datetime, timedelta
from functools import wraps

from flask import Flask, g, jsonify, redirect, render_template, request, session, url_for, make_response
from werkzeug.security import check_password_hash, generate_password_hash
import pyotp

APP_SECRET = os.getenv("APP_SECRET", "dev-secret-change-me")
DB_PATH = os.getenv("DB_PATH", os.path.join(os.path.dirname(__file__), "data", "app.db"))
PORT = int(os.getenv("PORT", "5000"))

# Simple in-memory rate limiting buckets
_buckets = {}

def _allow(key: str, limit: int, window_seconds: int) -> bool:
    now = time.time()
    window_start = now - window_seconds
    bucket = _buckets.setdefault(key, [])
    # prune
    while bucket and bucket[0] < window_start:
        bucket.pop(0)
    if len(bucket) >= limit:
        return False
    bucket.append(now)
    return True


def rate_limit(limit: int = 60, window_seconds: int = 60):
    def decorator(fn):
        @wraps(fn)
        def wrapped(*args, **kwargs):
            ip = request.remote_addr or "anon"
            key = f"{ip}:{request.endpoint}"
            if not _allow(key, limit, window_seconds):
                return jsonify({"message": "Too many requests"}), 429
            return fn(*args, **kwargs)
        return wrapped
    return decorator


def get_db():
    if "db" not in g:
        g.db = sqlite3.connect(DB_PATH, detect_types=sqlite3.PARSE_DECLTYPES)
        g.db.row_factory = sqlite3.Row
    return g.db


def close_db(e=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    os.makedirs(os.path.dirname(DB_PATH), exist_ok=True)
    db = sqlite3.connect(DB_PATH)
    cur = db.cursor()
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'tenant',
            phone TEXT,
            agent_status TEXT DEFAULT 'none',
            agent_national_id TEXT,
            agent_document_url TEXT,
            agent_note TEXT,
            mfa_secret TEXT,
            mfa_enabled INTEGER DEFAULT 0,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS properties (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            owner_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            location TEXT,
            description TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            FOREIGN KEY(owner_id) REFERENCES users(id)
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS rooms (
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
            FOREIGN KEY(property_id) REFERENCES properties(id)
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS favorites (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            room_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(user_id, room_id)
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS saved_searches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER NOT NULL,
            name TEXT,
            criteria_json TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS conversations (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            agent_id INTEGER NOT NULL,
            tenant_id INTEGER NOT NULL,
            subject TEXT,
            last_message_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            conversation_id INTEGER NOT NULL,
            sender_id INTEGER NOT NULL,
            body TEXT NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS reservations (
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
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS reservation_payments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            reservation_id INTEGER NOT NULL,
            amount REAL NOT NULL,
            method TEXT DEFAULT 'cash',
            status TEXT NOT NULL DEFAULT 'completed',
            reference TEXT,
            note TEXT,
            receipt_number TEXT,
            paid_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        """
    )
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_id INTEGER,
            action TEXT NOT NULL,
            meta_json TEXT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        );
        """
    )
    db.commit()

    # seed admin
    admin_email = os.getenv("ADMIN_EMAIL", "admin@local")
    admin_pass = os.getenv("ADMIN_PASSWORD", "adminpass")
    cur = db.cursor()
    cur.execute("SELECT id FROM users WHERE email=?", (admin_email,))
    if cur.fetchone() is None:
        cur.execute(
            "INSERT INTO users (name,email,password_hash,role,agent_status) VALUES (?,?,?,?,?)",
            ("Admin", admin_email, generate_password_hash(admin_pass), "admin", "verified"),
        )
        db.commit()


def log_action(user_id, action, meta=None):
    db = get_db()
    db.execute(
        "INSERT INTO audit_logs (user_id, action, meta_json) VALUES (?,?,?)",
        (user_id, action, json.dumps(meta or {})),
    )
    db.commit()


def current_user():
    uid = session.get("user_id")
    if not uid:
        return None
    db = get_db()
    row = db.execute(
        "SELECT id, name, email, role, agent_status, mfa_enabled FROM users WHERE id=?", (uid,)
    ).fetchone()
    return dict(row) if row else None


def login_required(fn):
    @wraps(fn)
    def wrapped(*args, **kwargs):
        user = current_user()
        if not user:
            return jsonify({"message": "Authentication required"}), 401
        g.user = user
        return fn(*args, **kwargs)
    return wrapped


def role_required(roles):
    def decorator(fn):
        @wraps(fn)
        def wrapped(*args, **kwargs):
            user = current_user()
            if not user or user.get("role") not in roles:
                return jsonify({"message": "Forbidden"}), 403
            g.user = user
            return fn(*args, **kwargs)
        return wrapped
    return decorator


app = Flask(__name__)
app.config.update(
    SECRET_KEY=APP_SECRET,
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=os.getenv("FLASK_ENV") == "production",
    PERMANENT_SESSION_LIFETIME=timedelta(minutes=30),
)

init_db()
app.teardown_appcontext(close_db)


@app.before_request
def load_user_and_security():
    # Anti-scraping headers are set in after_request; here we enforce session timeout and rate limit for auth
    if session.get("user_id"):
        session.permanent = True
    # Light global rate limit
    if not _allow(f"global:{request.remote_addr}", 300, 60):
        return jsonify({"message": "Too many requests"}), 429


@app.after_request
def set_security_headers(resp):
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    resp.headers["Cross-Origin-Opener-Policy"] = "same-origin"
    resp.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    resp.headers["Cross-Origin-Embedder-Policy"] = "require-corp"
    return resp


@app.context_processor
def inject_user():
    return {"current_user": current_user()}


# ---------- Auth ----------
@app.post("/api/auth/register")
@rate_limit(10, 60)
def register():
    data = request.get_json(silent=True) or request.form
    name = (data.get("name") or "").strip()
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    phone = (data.get("phone") or "").strip()
    role = data.get("role") or "tenant"
    if not name or not email or not password:
        return jsonify({"message": "Name, email, and password are required"}), 400
    if role not in ["tenant", "agent"]:
        role = "tenant"
    agent_status = "pending" if role == "agent" else "none"
    db = get_db()
    exists = db.execute("SELECT id FROM users WHERE email=?", (email,)).fetchone()
    if exists:
        return jsonify({"message": "Email already registered"}), 409
    db.execute(
        "INSERT INTO users (name,email,password_hash,role,phone,agent_status) VALUES (?,?,?,?,?,?)",
        (name, email, generate_password_hash(password), role, phone, agent_status),
    )
    db.commit()
    return jsonify({"message": "Registered"}), 201


@app.post("/api/auth/login")
@rate_limit(10, 60)
def login():
    data = request.get_json(silent=True) or request.form
    email = (data.get("email") or "").strip().lower()
    password = data.get("password") or ""
    mfa_code = data.get("mfa_code") or None
    if not email or not password:
        return jsonify({"message": "Email and password are required"}), 400
    db = get_db()
    user = db.execute("SELECT * FROM users WHERE email=?", (email,)).fetchone()
    if not user or not check_password_hash(user["password_hash"], password):
        return jsonify({"message": "Invalid credentials"}), 401
    if user["mfa_enabled"]:
        if not mfa_code:
            return jsonify({"message": "MFA code required"}), 401
        totp = pyotp.TOTP(user["mfa_secret"])
        if not totp.verify(mfa_code, valid_window=1):
            return jsonify({"message": "Invalid MFA code"}), 401
    session.clear()
    session["user_id"] = user["id"]
    session["role"] = user["role"]
    session["agent_status"] = user["agent_status"]
    log_action(user["id"], "login", {"email": user["email"], "mfa": bool(user["mfa_enabled"])})
    return jsonify({
        "token": None,
        "user": {
            "id": user["id"],
            "name": user["name"],
            "email": user["email"],
            "role": user["role"],
            "agent_status": user["agent_status"],
        },
    })


@app.post("/api/auth/logout")
def logout():
    uid = session.get("user_id")
    session.clear()
    resp = jsonify({"message": "Logged out"})
    resp.set_cookie("session", "", expires=0)
    if uid:
        log_action(uid, "logout", {})
    return resp


@app.get("/api/auth/me")
@login_required
def me():
    return jsonify({"user": g.user})


@app.post("/api/auth/mfa/setup")
@login_required
def mfa_setup():
    secret = pyotp.random_base32()
    db = get_db()
    db.execute("UPDATE users SET mfa_secret=?, mfa_enabled=0 WHERE id=?", (secret, g.user["id"]))
    db.commit()
    log_action(g.user["id"], "mfa_setup", {})
    return jsonify({"base32": secret, "otpauth_url": pyotp.totp.TOTP(secret).provisioning_uri(name=g.user["email"], issuer_name="Rental App")})


@app.post("/api/auth/mfa/enable")
@login_required
def mfa_enable():
    code = (request.get_json(silent=True) or request.form).get("code")
    db = get_db()
    row = db.execute("SELECT mfa_secret FROM users WHERE id=?", (g.user["id"],)).fetchone()
    if not row or not row["mfa_secret"]:
        return jsonify({"message": "No secret set"}), 400
    if not code:
        return jsonify({"message": "Code required"}), 400
    totp = pyotp.TOTP(row["mfa_secret"])
    if not totp.verify(code, valid_window=1):
        return jsonify({"message": "Invalid code"}), 401
    db.execute("UPDATE users SET mfa_enabled=1 WHERE id=?", (g.user["id"],))
    db.commit()
    log_action(g.user["id"], "mfa_enabled", {})
    return jsonify({"message": "MFA enabled"})


@app.post("/api/auth/mfa/disable")
@login_required
def mfa_disable():
    db = get_db()
    db.execute("UPDATE users SET mfa_enabled=0 WHERE id=?", (g.user["id"],))
    db.commit()
    log_action(g.user["id"], "mfa_disabled", {})
    return jsonify({"message": "MFA disabled"})


# ---------- Agent verification ----------
@app.post("/api/agent/verification")
@role_required(["agent"])
def submit_verification():
    nat_id = request.form.get("national_id") or ""
    note = request.form.get("note") or ""
    
    # Handle multiple file uploads
    doc_urls = []
    if 'documents' in request.files:
        files = request.files.getlist('documents')
        
        # Create uploads directory if it doesn't exist
        upload_dir = os.path.join('static', 'uploads')
        os.makedirs(upload_dir, exist_ok=True)
        
        import uuid
        from werkzeug.utils import secure_filename
        
        for file in files:
            if file and file.filename:
                # Generate a safe filename
                ext = os.path.splitext(secure_filename(file.filename))[1]
                filename = f"agent_doc_{g.user['id']}_{uuid.uuid4().hex}{ext}"
                filepath = os.path.join(upload_dir, filename)
                
                # Save the file
                file.save(filepath)
                doc_urls.append(f"/static/uploads/{filename}")
    
    # Store multiple URLs as JSON
    doc_url_json = json.dumps(doc_urls) if doc_urls else ""
    
    db = get_db()
    db.execute(
        "UPDATE users SET agent_status='pending', agent_national_id=?, agent_document_url=?, agent_note=? WHERE id=?",
        (nat_id, doc_url_json, note, g.user["id"]),
    )
    db.commit()
    log_action(g.user["id"], "agent_verification_submitted", {"files_count": len(doc_urls)})
    return jsonify({"message": "Submitted", "files_uploaded": len(doc_urls)})


@app.get("/api/admin/agents/pending")
@role_required(["admin"])
def pending_agents():
    db = get_db()
    rows = db.execute(
        "SELECT id,name,email,agent_status,agent_national_id,agent_document_url,agent_note FROM users WHERE role='agent' AND agent_status='pending'"
    ).fetchall()
    return jsonify({"agents": [dict(r) for r in rows]})


@app.get("/api/admin/pending-agents")
@role_required(["admin"])
def get_pending_agents():
    db = get_db()
    rows = db.execute("""
        SELECT id, name, email, agent_national_id as national_id, agent_document_url as document_url, 
               agent_note as verification_note, agent_status, created_at
        FROM users
        WHERE role='agent' AND agent_status='pending'
        ORDER BY created_at DESC
    """).fetchall()
    return jsonify({"agents": [dict(r) for r in rows]})


@app.post("/api/admin/agents/<int:user_id>/<action>")
@role_required(["admin"])
def review_agent(user_id, action):
    if action not in ["approve", "reject"]:
        return jsonify({"message": "Invalid action"}), 400
    status = "verified" if action == "approve" else "rejected"
    db = get_db()
    db.execute("UPDATE users SET agent_status=? WHERE id=?", (status, user_id))
    db.commit()
    log_action(g.user["id"], f"agent_{status}", {"agent_id": user_id})
    return jsonify({"message": f"Agent {status}"})


# ---------- Listings ----------
def _ensure_verified_agent(user):
    return user.get("role") == "agent" and user.get("agent_status") == "verified"


def _json_list(val):
    if not val:
        return None
    if isinstance(val, list):
        return json.dumps(val)
    if isinstance(val, str):
        parts = [p.strip() for p in val.split(",") if p.strip()]
        return json.dumps(parts)
    return None


@app.get("/api/properties")
@role_required(["agent"])
def my_properties():
    db = get_db()
    rows = db.execute("SELECT * FROM properties WHERE owner_id=? ORDER BY created_at DESC", (g.user["id"],)).fetchall()
    return jsonify({"properties": [dict(r) for r in rows]})


@app.post("/api/properties")
@role_required(["agent"])
def create_property():
    if not _ensure_verified_agent(g.user):
        return jsonify({"message": "Agent must be verified"}), 403
    data = request.get_json(silent=True) or request.form
    name = (data.get("name") or "").strip()
    location = data.get("location") or ""
    description = data.get("description") or ""
    if not name:
        return jsonify({"message": "Name required"}), 400
    db = get_db()
    cur = db.execute(
        "INSERT INTO properties (owner_id,name,location,description) VALUES (?,?,?,?)",
        (g.user["id"], name, location, description),
    )
    db.commit()
    log_action(g.user["id"], "property_created", {"property_id": cur.lastrowid})
    return jsonify({"id": cur.lastrowid, "name": name, "location": location, "description": description}), 201


@app.post("/api/properties/<int:pid>/rooms")
@role_required(["agent"])
def create_room(pid):
    if not _ensure_verified_agent(g.user):
        return jsonify({"message": "Agent must be verified"}), 403
    
    name = request.form.get("name") or ""
    rent = request.form.get("rent")
    if not name or rent is None:
        return jsonify({"message": "Name and rent required"}), 400
    
    db = get_db()
    prop = db.execute("SELECT id FROM properties WHERE id=? AND owner_id=?", (pid, g.user["id"])).fetchone()
    if not prop:
        return jsonify({"message": "Property not found"}), 404
    
    # Handle file uploads
    photos_list = []
    if 'photos' in request.files:
        files = request.files.getlist('photos')
        for file in files:
            if file and file.filename:
                # Create uploads directory if it doesn't exist
                os.makedirs(os.path.join(os.path.dirname(__file__), 'static', 'uploads'), exist_ok=True)
                # Save file with timestamp to avoid conflicts
                timestamp = int(time.time() * 1000)
                filename = f"{g.user['id']}_{timestamp}_{file.filename}"
                filepath = os.path.join(os.path.dirname(__file__), 'static', 'uploads', filename)
                file.save(filepath)
                photos_list.append(f"/static/uploads/{filename}")
    
    photos_json = json.dumps(photos_list) if photos_list else None
    
    cur = db.execute(
        """
        INSERT INTO rooms (property_id,name,rent,status,photos,videos,water_schedule,electricity_schedule,availability_note,room_type,amenities,campus_proximity)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        """,
        (
            pid,
            name,
            float(rent),
            request.form.get("status") or "available",
            photos_json,
            _json_list(request.form.get("videos")),
            request.form.get("water_schedule") or "",
            request.form.get("electricity_schedule") or "",
            request.form.get("availability_note") or "",
            request.form.get("room_type") or "",
            _json_list(request.form.get("amenities")),
            request.form.get("campus_proximity") or "",
        ),
    )
    db.commit()
    log_action(g.user["id"], "room_created", {"room_id": cur.lastrowid})
    return jsonify({"id": cur.lastrowid}), 201


@app.get("/api/rooms")
@login_required
def get_agent_rooms():
    db = get_db()
    rows = db.execute("""
        SELECT rooms.*, properties.name as property_name, properties.location
        FROM rooms
        JOIN properties ON rooms.property_id = properties.id
        WHERE properties.owner_id = ?
        ORDER BY rooms.created_at DESC
    """, (g.user["id"],)).fetchall()
    return jsonify({"rooms": [dict(r) for r in rows]})


@app.get("/api/rooms/<int:rid>")
@login_required
def get_room_detail(rid):
    db = get_db()
    room = db.execute("""
        SELECT rooms.*, properties.name as property_name, properties.location
        FROM rooms
        JOIN properties ON rooms.property_id = properties.id
        WHERE rooms.id = ?
    """, (rid,)).fetchone()
    if not room:
        return jsonify({"message": "Room not found"}), 404
    return jsonify({"room": dict(room)})


@app.delete("/api/rooms/<int:rid>")
@login_required
def delete_agent_room(rid):
    db = get_db()
    room = db.execute("""
        SELECT rooms.id FROM rooms
        JOIN properties ON rooms.property_id = properties.id
        WHERE rooms.id = ? AND properties.owner_id = ?
    """, (rid, g.user["id"])).fetchone()
    if not room:
        return jsonify({"message": "Room not found or not owned by agent"}), 404
    db.execute("DELETE FROM rooms WHERE id=?", (rid,))
    db.commit()
    log_action(g.user["id"], "room_deleted", {"room_id": rid})
    return jsonify({"message": "Room deleted successfully"})


@app.get("/api/search/rooms")
def search_rooms():
    params = request.args
    db = get_db()
    clauses = []
    values = []
    if params.get("location"):
        clauses.append("LOWER(properties.location) LIKE ?")
        values.append(f"%{params['location'].lower()}%")
    if params.get("min_rent"):
        clauses.append("rooms.rent >= ?")
        values.append(float(params["min_rent"]))
    if params.get("max_rent"):
        clauses.append("rooms.rent <= ?")
        values.append(float(params["max_rent"]))
    if params.get("room_type"):
        clauses.append("LOWER(rooms.room_type)=?")
        values.append(params["room_type"].lower())
    if params.get("amenity"):
        clauses.append("rooms.amenities LIKE ?")
        values.append(f"%{params['amenity']}%")
    if params.get("campus"):
        clauses.append("rooms.campus_proximity LIKE ?")
        values.append(f"%{params['campus']}%")
    where = " WHERE " + " AND ".join(clauses) if clauses else ""
    rows = db.execute(
        f"""
        SELECT rooms.*, properties.name as property_name, properties.location, properties.owner_id,
               users.name as agent_name, users.email as agent_email, users.phone as agent_phone
        FROM rooms
        JOIN properties ON rooms.property_id = properties.id
        JOIN users ON properties.owner_id = users.id
        {where}
        ORDER BY rooms.created_at DESC
        """,
        values,
    ).fetchall()
    def parse_list(val):
        try:
            return json.loads(val) if val else []
        except Exception:
            return []
    normalized = []
    for r in rows:
        item = dict(r)
        item["photos"] = parse_list(r["photos"])
        item["videos"] = parse_list(r["videos"])
        item["amenities"] = parse_list(r["amenities"])
        normalized.append(item)
    return jsonify({"rooms": normalized})


@app.post("/api/rooms/<int:rid>/favorite")
@login_required
def add_favorite(rid):
    db = get_db()
    db.execute("INSERT OR IGNORE INTO favorites (user_id,room_id) VALUES (?,?)", (g.user["id"], rid))
    db.commit()
    log_action(g.user["id"], "favorite_added", {"room_id": rid})
    return jsonify({"message": "Added"})


@app.get("/api/favorites")
@login_required
def list_favorites():
    db = get_db()
    rows = db.execute("""
        SELECT rooms.*, properties.name as property_name, properties.location
        FROM favorites f
        JOIN rooms ON f.room_id = rooms.id
        JOIN properties ON rooms.property_id = properties.id
        WHERE f.user_id = ?
        ORDER BY f.created_at DESC
    """, (g.user["id"],)).fetchall()
    return jsonify({"favorites": [dict(r) for r in rows]})


@app.delete("/api/rooms/<int:rid>/favorite")
@login_required
def remove_favorite(rid):
    db = get_db()
    db.execute("DELETE FROM favorites WHERE user_id=? AND room_id=?", (g.user["id"], rid))
    db.commit()
    log_action(g.user["id"], "favorite_removed", {"room_id": rid})
    return jsonify({"message": "Removed"})


@app.get("/api/saved-searches")
@login_required
def saved_searches():
    db = get_db()
    rows = db.execute("SELECT * FROM saved_searches WHERE user_id=? ORDER BY created_at DESC", (g.user["id"],)).fetchall()
    return jsonify({"saved_searches": [dict(r) for r in rows]})


@app.post("/api/saved-searches")
@login_required
def save_search():
    data = request.get_json(silent=True) or request.form
    name = data.get("name")
    crit = data.get("criteria") or data
    db = get_db()
    cur = db.execute(
        "INSERT INTO saved_searches (user_id,name,criteria_json) VALUES (?,?,?)",
        (g.user["id"], name, json.dumps(crit)),
    )
    db.commit()
    log_action(g.user["id"], "search_saved", {"id": cur.lastrowid})
    return jsonify({"id": cur.lastrowid}), 201


@app.get("/users")
def users_page():
    return render_template("users.html")


@app.get("/conversation")
@login_required
def conversation_page():
    return render_template("conversation.html", current_user=g.user)


@app.get("/api/users")
@login_required
def list_users():
    search = request.args.get("search", "").strip()
    db = get_db()
    query = "SELECT id, name, email, role, phone, agent_status FROM users WHERE role='agent'"
    params = []
    if search:
        query += " AND (CAST(id AS TEXT)=? OR LOWER(name) LIKE ? OR LOWER(email) LIKE ?)"
        search_lower = search.lower()
        try:
            params = [search, f"%{search_lower}%", f"%{search_lower}%"]
        except ValueError:
            params = [f"%{search_lower}%", f"%{search_lower}%"]
    query += " ORDER BY agent_status DESC, name"
    rows = db.execute(query, params).fetchall()
    return jsonify({"users": [dict(r) for r in rows]})


@app.post("/api/messages/conversations/with/<int:other_user_id>")
@login_required
def start_conversation_with(other_user_id):
    """Start conversation with a specific user (agent or tenant)"""
    if other_user_id == g.user["id"]:
        return jsonify({"message": "Cannot chat with yourself"}), 400
    db = get_db()
    # Check if user exists
    other = db.execute("SELECT id, name FROM users WHERE id=?", (other_user_id,)).fetchone()
    if not other:
        return jsonify({"message": "User not found"}), 404
    # Check if conversation already exists
    existing = db.execute(
        "SELECT id FROM conversations WHERE (agent_id=? AND tenant_id=?) OR (agent_id=? AND tenant_id=?)",
        (g.user["id"], other_user_id, other_user_id, g.user["id"]),
    ).fetchone()
    if existing:
        return jsonify({"conversation_id": existing["id"], "message": "Conversation already exists"})
    # Create new conversation
    subject = request.json.get("subject", f"Conversation with {other['name']}") if request.is_json else f"Conversation with {other['name']}"
    cur = db.execute(
        "INSERT INTO conversations (agent_id, tenant_id, subject) VALUES (?,?,?)",
        (g.user["id"], other_user_id, subject),
    )
    db.commit()
    convo_id = cur.lastrowid
    log_action(g.user["id"], "conversation_started", {"other_user_id": other_user_id, "conversation_id": convo_id})
    return jsonify({"conversation_id": convo_id, "message": "Conversation started"})


# ---------- Messaging ----------
@app.post("/api/booking/initiate")
@login_required
def initiate_booking():
    """Create conversation with agent about a specific room"""
    data = request.get_json(silent=True) or request.form
    room_id = data.get("room_id")
    if not room_id:
        return jsonify({"message": "room_id required"}), 400
    db = get_db()
    room = db.execute(
        """
        SELECT rooms.*, properties.name as property_name, properties.location, properties.owner_id,
               users.name as agent_name, users.email as agent_email
        FROM rooms
        JOIN properties ON rooms.property_id = properties.id
        JOIN users ON properties.owner_id = users.id
        WHERE rooms.id=?
        """,
        (room_id,),
    ).fetchone()
    if not room:
        return jsonify({"message": "Room not found"}), 404
    agent_id = room["owner_id"]
    tenant_id = g.user["id"]
    # Check if conversation exists
    existing = db.execute(
        "SELECT id FROM conversations WHERE agent_id=? AND tenant_id=?",
        (agent_id, tenant_id),
    ).fetchone()
    if existing:
        convo_id = existing["id"]
    else:
        cur = db.execute(
            "INSERT INTO conversations (agent_id, tenant_id, subject) VALUES (?,?,?)",
            (agent_id, tenant_id, f"Inquiry about {room['name']}"),
        )
        db.commit()
        convo_id = cur.lastrowid
    # Send initial message with room details
    initial_msg = f"Hi! I'm interested in '{room['name']}' at {room['property_name']}, {room['location']}. Rent: Rs {room['rent']}/month. Can we discuss availability?"
    db.execute(
        "INSERT INTO messages (conversation_id, sender_id, body) VALUES (?,?,?)",
        (convo_id, tenant_id, initial_msg),
    )
    db.execute(
        "UPDATE conversations SET last_message_at=CURRENT_TIMESTAMP WHERE id=?",
        (convo_id,),
    )
    db.commit()
    log_action(g.user["id"], "booking_initiated", {"room_id": room_id, "conversation_id": convo_id})
    return jsonify({"conversation_id": convo_id, "message": "Chat started with agent"})


@app.post("/api/messages/conversations")
@login_required
def create_conversation():
    data = request.get_json(silent=True) or request.form
    agent_id = data.get("agent_id")
    tenant_id = data.get("tenant_id")
    subject = data.get("subject")
    if not agent_id or not tenant_id:
        return jsonify({"message": "agent_id and tenant_id required"}), 400
    db = get_db()
    # Ensure participants exist
    agent = db.execute("SELECT id, role, agent_status FROM users WHERE id=?", (agent_id,)).fetchone()
    tenant = db.execute("SELECT id, role FROM users WHERE id=?", (tenant_id,)).fetchone()
    if not agent or agent["role"] != "agent" or agent["agent_status"] != "verified":
        return jsonify({"message": "Agent must be verified"}), 400
    if not tenant or tenant["role"] != "tenant":
        return jsonify({"message": "Tenant must exist"}), 400
    # RBAC: user must be one of participants unless admin
    if g.user["role"] != "admin" and g.user["id"] not in [agent_id, tenant_id]:
        return jsonify({"message": "Forbidden"}), 403
    existing = db.execute(
        "SELECT id FROM conversations WHERE agent_id=? AND tenant_id=?", (agent_id, tenant_id)
    ).fetchone()
    if existing:
        return jsonify({"conversation_id": existing["id"], "reused": True})
    cur = db.execute(
        "INSERT INTO conversations (agent_id, tenant_id, subject) VALUES (?,?,?)",
        (agent_id, tenant_id, subject),
    )
    db.commit()
    log_action(g.user["id"], "conversation_created", {"id": cur.lastrowid})
    return jsonify({"conversation_id": cur.lastrowid, "reused": False}), 201


@app.get("/api/messages/conversations")
@login_required
def list_conversations():
    db = get_db()
    if g.user["role"] == "tenant":
        rows = db.execute(
            "SELECT * FROM conversations WHERE tenant_id=? ORDER BY last_message_at DESC",
            (g.user["id"],),
        ).fetchall()
    elif g.user["role"] == "agent":
        rows = db.execute(
            "SELECT * FROM conversations WHERE agent_id=? ORDER BY last_message_at DESC",
            (g.user["id"],),
        ).fetchall()
    else:
        rows = db.execute("SELECT * FROM conversations ORDER BY last_message_at DESC").fetchall()
    return jsonify({"conversations": [dict(r) for r in rows]})


def _ensure_membership(convo_id):
    db = get_db()
    convo = db.execute("SELECT * FROM conversations WHERE id=?", (convo_id,)).fetchone()
    if not convo:
        return None, (jsonify({"message": "Conversation not found"}), 404)
    if g.user["role"] == "admin":
        return convo, None
    if g.user["role"] == "tenant" and convo["tenant_id"] != g.user["id"]:
        return None, (jsonify({"message": "Forbidden"}), 403)
    if g.user["role"] == "agent" and convo["agent_id"] != g.user["id"]:
        return None, (jsonify({"message": "Forbidden"}), 403)
    return convo, None


@app.get("/api/messages/conversations/<int:cid>/messages")
@login_required
def list_messages(cid):
    convo, err = _ensure_membership(cid)
    if err:
        return err
    db = get_db()
    rows = db.execute(
        "SELECT m.*, u.name as sender_name FROM messages m JOIN users u ON m.sender_id=u.id WHERE conversation_id=? ORDER BY created_at ASC",
        (cid,),
    ).fetchall()
    return jsonify({"messages": [dict(r) for r in rows]})


@app.post("/api/messages/conversations/<int:cid>/messages")
@login_required
def send_message(cid):
    convo, err = _ensure_membership(cid)
    if err:
        return err
    data = request.get_json(silent=True) or request.form
    body = data.get("body")
    if not body:
        return jsonify({"message": "body required"}), 400
    db = get_db()
    cur = db.execute(
        "INSERT INTO messages (conversation_id,sender_id,body) VALUES (?,?,?)",
        (cid, g.user["id"], body),
    )
    db.execute(
        "UPDATE conversations SET last_message_at=CURRENT_TIMESTAMP WHERE id=?",
        (cid,),
    )
    db.commit()
    log_action(g.user["id"], "message_sent", {"conversation_id": cid, "message_id": cur.lastrowid})
    return jsonify({"id": cur.lastrowid}), 201


# ---------- Reservations & payments ----------

def _load_reservation(res_id):
    db = get_db()
    return db.execute(
        """
        SELECT r.*, rooms.name as room_name, p.name as property_name, p.location
        FROM reservations r
        JOIN rooms ON r.room_id = rooms.id
        JOIN properties p ON rooms.property_id = p.id
        WHERE r.id=?
        """,
        (res_id,),
    ).fetchone()


def _can_access_reservation(res_row):
    if not res_row:
        return False
    if g.user["role"] == "admin":
        return True
    if g.user["role"] == "tenant" and res_row["tenant_id"] == g.user["id"]:
        return True
    if g.user["role"] == "agent" and res_row["agent_id"] == g.user["id"]:
        return True
    return False


@app.get("/api/reservations")
@login_required
def list_reservations():
    db = get_db()
    if g.user["role"] == "tenant":
        rows = db.execute(
            "SELECT * FROM reservations WHERE tenant_id=? ORDER BY created_at DESC",
            (g.user["id"],),
        ).fetchall()
    elif g.user["role"] == "agent":
        rows = db.execute(
            "SELECT * FROM reservations WHERE agent_id=? ORDER BY created_at DESC",
            (g.user["id"],),
        ).fetchall()
    else:
        rows = db.execute("SELECT * FROM reservations ORDER BY created_at DESC").fetchall()
    return jsonify({"reservations": [dict(r) for r in rows]})


@app.post("/api/reservations")
@login_required
def create_reservation():
    data = request.get_json(silent=True) or request.form
    room_id = data.get("room_id")
    tenant_id = data.get("tenant_id") or g.user.get("id")
    start_date = data.get("start_date")
    end_date = data.get("end_date")
    total_amount = data.get("total_amount")
    deposit_amount = data.get("deposit_amount")
    agreement_text = data.get("agreement_text")
    if not room_id:
        return jsonify({"message": "room_id required"}), 400
    db = get_db()
    room = db.execute(
        """
        SELECT rooms.id, p.owner_id, u.agent_status FROM rooms
        JOIN properties p ON rooms.property_id = p.id
        JOIN users u ON p.owner_id = u.id
        WHERE rooms.id=?
        """,
        (room_id,),
    ).fetchone()
    if not room:
        return jsonify({"message": "Room not found"}), 404
    if room["agent_status"] != "verified":
        return jsonify({"message": "Listing agent must be verified"}), 403
    cur = db.execute(
        """
        INSERT INTO reservations (room_id, tenant_id, agent_id, start_date, end_date, status, total_amount, deposit_amount, agreement_text)
        VALUES (?,?,?,?,?,'pending',?,?,?)
        """,
        (
            room_id,
            tenant_id,
            room["owner_id"],
            start_date,
            end_date,
            float(total_amount) if total_amount else None,
            float(deposit_amount) if deposit_amount else None,
            agreement_text,
        ),
    )
    db.commit()
    log_action(g.user["id"], "reservation_created", {"id": cur.lastrowid})
    return jsonify({"id": cur.lastrowid, "status": "pending"}), 201


@app.post("/api/reservations/<int:rid>/sign")
@login_required
def sign_reservation(rid):
    data = request.get_json(silent=True) or request.form
    signature = data.get("signature")
    if not signature:
        return jsonify({"message": "signature required"}), 400
    res_row = _load_reservation(rid)
    if not res_row:
        return jsonify({"message": "Not found"}), 404
    if not _can_access_reservation(res_row):
        return jsonify({"message": "Forbidden"}), 403
    db = get_db()
    next_status = "confirmed" if res_row["status"] == "pending" else res_row["status"]
    db.execute(
        "UPDATE reservations SET agreement_signature=?, agreement_signed_at=CURRENT_TIMESTAMP, status=? WHERE id=?",
        (signature, next_status, rid),
    )
    db.commit()
    log_action(g.user["id"], "reservation_signed", {"id": rid})
    return jsonify({"message": "Signed", "status": next_status})


@app.get("/api/reservations/<int:rid>/payments")
@login_required
def list_reservation_payments(rid):
    res_row = _load_reservation(rid)
    if not res_row:
        return jsonify({"message": "Not found"}), 404
    if not _can_access_reservation(res_row):
        return jsonify({"message": "Forbidden"}), 403
    db = get_db()
    rows = db.execute(
        "SELECT * FROM reservation_payments WHERE reservation_id=? ORDER BY paid_at DESC",
        (rid,),
    ).fetchall()
    return jsonify({"payments": [dict(r) for r in rows]})


@app.post("/api/reservations/<int:rid>/payments")
@login_required
def add_reservation_payment(rid):
    data = request.get_json(silent=True) or request.form
    amount = data.get("amount")
    if amount is None:
        return jsonify({"message": "amount required"}), 400
    res_row = _load_reservation(rid)
    if not res_row:
        return jsonify({"message": "Not found"}), 404
    if not _can_access_reservation(res_row):
        return jsonify({"message": "Forbidden"}), 403
    method = data.get("method") or "cash"
    status = data.get("status") or "completed"
    ref = data.get("reference")
    note = data.get("note")
    receipt = f"RCPT-{rid}-{int(time.time())}"
    db = get_db()
    cur = db.execute(
        """
        INSERT INTO reservation_payments (reservation_id, amount, method, status, reference, note, receipt_number)
        VALUES (?,?,?,?,?,?,?)
        """,
        (rid, float(amount), method, status, ref, note, receipt),
    )
    db.commit()
    log_action(g.user["id"], "reservation_payment", {"payment_id": cur.lastrowid, "reservation_id": rid})
    return jsonify({"payment_id": cur.lastrowid, "receipt_number": receipt}), 201


@app.get("/api/reservations/<int:rid>/receipts/<int:pid>")
@login_required
def reservation_receipt(rid, pid):
    res_row = _load_reservation(rid)
    if not res_row:
        return jsonify({"message": "Not found"}), 404
    if not _can_access_reservation(res_row):
        return jsonify({"message": "Forbidden"}), 403
    db = get_db()
    pay = db.execute(
        "SELECT * FROM reservation_payments WHERE id=? AND reservation_id=?",
        (pid, rid),
    ).fetchone()
    if not pay:
        return jsonify({"message": "Receipt not found"}), 404
    return jsonify({"reservation": dict(res_row), "payment": dict(pay)})


# ---------- Pages ----------
@app.get("/")
def home():
    return render_template("home.html")


@app.get("/listings")
def listings_page():
    return render_template("listings.html")


@app.get("/listing/<int:rid>")
@login_required
def listing_detail_page(rid):
    return render_template("listing-detail.html")


@app.get("/login")
def login_page():
    return render_template("login.html")


@app.get("/register")
def register_page():
    return render_template("register.html")


@app.get("/dashboard")
@login_required
def dashboard():
    return render_template("dashboard.html")


@app.get("/admin")
@role_required(["admin"])
def admin_page():
    return render_template("admin.html")


@app.get("/health")
def health():
    return jsonify({"status": "ok", "port": PORT})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=PORT, debug=True)
