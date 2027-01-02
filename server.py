"""CollabTrack API. Run: python server.py"""

import os
import secrets
import sqlite3
import uuid
from datetime import datetime, timedelta
from pathlib import Path

from flask import Flask, g, jsonify, request, send_from_directory, session
from werkzeug.security import check_password_hash, generate_password_hash

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "collabtrack.db"
STATUSES = {"not-started", "in-progress", "in-review", "completed"}
PRIORITIES = {"low", "medium", "high"}

app = Flask(__name__)
app.secret_key = "collabtrack-local-dev-key"
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax", SESSION_COOKIE_SECURE=bool(os.environ.get("RENDER")),)

SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin', 'member')),
  title TEXT NOT NULL,
  department TEXT NOT NULL,
  must_change_password INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  status TEXT NOT NULL,
  progress INTEGER NOT NULL CHECK(progress BETWEEN 0 AND 100),
  priority TEXT NOT NULL,
  deadline TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS assignments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  assigned_at TEXT NOT NULL,
  UNIQUE(project_id, member_id)
);
CREATE TABLE IF NOT EXISTS feedback (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5),
  message TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS password_resets (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
"""


def now_iso():
    return datetime.now().isoformat(timespec="seconds")


def day_offset(days):
    return (datetime.now().date() + timedelta(days=days)).isoformat()


def new_id(prefix):
    return f"{prefix}-{uuid.uuid4().hex[:12]}"


def get_db():
    if "db" not in g:
        connection = sqlite3.connect(DB_PATH)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        g.db = connection
    return g.db


@app.teardown_appcontext
def close_db(_exc):
    connection = g.pop("db", None)
    if connection is not None:
        connection.close()


def public_user(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "email": row["email"],
        "role": row["role"],
        "title": row["title"],
        "department": row["department"],
        "mustChangePassword": bool(row["must_change_password"]) if "must_change_password" in row.keys() else False,
    }


def project_json(row):
    return {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"],
        "status": row["status"],
        "progress": row["progress"],
        "priority": row["priority"],
        "deadline": row["deadline"],
        "updatedAt": row["updated_at"],
    }


def assignment_json(row):
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "memberId": row["member_id"],
        "assignedAt": row["assigned_at"],
    }


def feedback_json(row):
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "memberId": row["member_id"],
        "authorId": row["author_id"],
        "rating": row["rating"],
        "message": row["message"],
        "createdAt": row["created_at"],
    }


def fetch_in(connection, sql, ids):
    if not ids:
        return []
    marks = ",".join("?" for _ in ids)
    return connection.execute(sql.format(marks=marks), tuple(ids)).fetchall()


def current_user():
    user_id = session.get("user_id")
    if not user_id:
        return None
    return get_db().execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()


def require_user():
    user = current_user()
    if user is None:
        return None, (jsonify(error="Sign in to continue."), 401)
    return user, None


def require_admin():
    user, error = require_user()
    if error:
        return None, error
    if user["role"] != "admin":
        return None, (jsonify(error="Only an administrator can do that."), 403)
    return user, None


def required_text(data, key, limit, label):
    text = str(data.get(key) or "").strip()
    if not text:
        return None, f"{label} is required."
    if len(text) > limit:
        return None, f"{label} is too long."
    return text, None


def seed(connection):
    users = [
        ("user-admin", "Obed Selasi", "admin@collabtrack.app", "admin123", "admin", "Program lead", "Leadership"),
        ("user-ama", "Ama Mensah", "ama@collabtrack.app", "member123", "member", "Product designer", "Design"),
        ("user-kofi", "Kofi Boateng", "kofi@collabtrack.app", "member123", "member", "Frontend engineer", "Engineering"),
        ("user-efua", "Efua Darko", "efua@collabtrack.app", "member123", "member", "Research associate", "Research"),
        ("user-yaw", "Yaw Owusu", "yaw@collabtrack.app", "member123", "member", "Operations coordinator", "Operations"),
    ]
    connection.executemany(
        "INSERT INTO users (id, name, email, password_hash, role, title, department) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [(uid, name, email, generate_password_hash(password), role, title, department) for uid, name, email, password, role, title, department in users],
    )
    projects = [
        ("proj-onboarding", "Campus onboarding portal", "A single place for new students to finish registration, pick a mentor, and see their first-week schedule.", "in-progress", 62, "high", day_offset(10), now_iso()),
        ("proj-field", "Field study tracker", "Log site visits, interview notes, and consent forms for the community health study.", "in-review", 84, "high", day_offset(3), now_iso()),
        ("proj-budget", "Department budget dashboard", "Show spending against the term budget so leads can catch overruns early.", "in-progress", 28, "medium", day_offset(-4), now_iso()),
        ("proj-mentor", "Mentor matching", "Pair incoming students with returning mentors based on program and availability.", "completed", 100, "medium", day_offset(-18), now_iso()),
        ("proj-workshop", "Workshop kit", "Prepare slides, handouts, and a run-of-show for the collaboration workshop.", "not-started", 0, "low", day_offset(21), now_iso()),
    ]
    connection.executemany(
        "INSERT INTO projects (id, name, description, status, progress, priority, deadline, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        projects,
    )
    assignments = [
        ("as-1", "proj-onboarding", "user-ama"),
        ("as-2", "proj-onboarding", "user-kofi"),
        ("as-3", "proj-field", "user-efua"),
        ("as-4", "proj-field", "user-ama"),
        ("as-5", "proj-budget", "user-yaw"),
        ("as-6", "proj-mentor", "user-kofi"),
        ("as-7", "proj-mentor", "user-efua"),
    ]
    connection.executemany(
        "INSERT INTO assignments (id, project_id, member_id, assigned_at) VALUES (?, ?, ?, ?)",
        [(item_id, project_id, member_id, now_iso()) for item_id, project_id, member_id in assignments],
    )
    notes = [
        ("fb-1", "proj-onboarding", "user-kofi", 4, "The registration flow is clear. Next, tighten the empty state so students know which documents are still missing."),
        ("fb-2", "proj-field", "user-efua", 5, "Consent tracking is in good shape. Please add the site name to each visit export before we call this done."),
        ("fb-3", "proj-budget", "user-yaw", 3, "The dashboard is behind the deadline. Start with the overspend alert, then layer on the category chart."),
        ("fb-4", "proj-mentor", "user-kofi", 5, "Matching shipped cleanly. Thank you for documenting how a coordinator can override a pair."),
    ]
    connection.executemany(
        "INSERT INTO feedback (id, project_id, member_id, author_id, rating, message, created_at) VALUES (?, ?, ?, 'user-admin', ?, ?, ?)",
        [(item_id, project_id, member_id, rating, message, now_iso()) for item_id, project_id, member_id, rating, message in notes],
    )
    connection.commit()


def ensure_user_columns(connection):
    columns = {row["name"] for row in connection.execute("PRAGMA table_info(users)")}
    if "must_change_password" not in columns:
        connection.execute("ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0")
        connection.execute("UPDATE users SET must_change_password = 1 WHERE role = 'member'")
        connection.commit()


def init_db():
    connection = sqlite3.connect(DB_PATH)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.executescript(SCHEMA)
    ensure_user_columns(connection)
    connection.close()


def reset_db():
    connection = get_db()
    connection.execute("DELETE FROM password_resets")
    connection.execute("DELETE FROM feedback")
    connection.execute("DELETE FROM assignments")
    connection.execute("DELETE FROM projects")
    connection.execute("DELETE FROM users")
    seed(connection)


def valid_email(email):
    return "@" in email and "." in email.split("@")[-1]


def issue_reset_code(connection, user_id):
    connection.execute("UPDATE password_resets SET used = 1 WHERE user_id = ? AND used = 0", (user_id,))
    code = f"{secrets.randbelow(1000000):06d}"
    expires_at = (datetime.now() + timedelta(minutes=15)).isoformat(timespec="seconds")
    connection.execute(
        "INSERT INTO password_resets (id, user_id, code_hash, expires_at, used) VALUES (?, ?, ?, ?, 0)",
        (new_id("reset"), user_id, generate_password_hash(code), expires_at),
    )
    return code


def workspace_payload(user):
    connection = get_db()
    if user["role"] == "admin":
        users = connection.execute("SELECT * FROM users ORDER BY name").fetchall()
        projects = connection.execute("SELECT * FROM projects ORDER BY deadline").fetchall()
        assignments = connection.execute("SELECT * FROM assignments").fetchall()
        feedback = connection.execute("SELECT * FROM feedback ORDER BY created_at DESC").fetchall()
    else:
        projects = connection.execute(
            """
            SELECT projects.* FROM projects
            JOIN assignments ON assignments.project_id = projects.id
            WHERE assignments.member_id = ?
            ORDER BY projects.deadline
            """,
            (user["id"],),
        ).fetchall()
        project_ids = [row["id"] for row in projects]
        assignments = fetch_in(connection, "SELECT * FROM assignments WHERE project_id IN ({marks})", project_ids)
        feedback = connection.execute(
            "SELECT * FROM feedback WHERE member_id = ? ORDER BY created_at DESC",
            (user["id"],),
        ).fetchall()
        visible_ids = {user["id"], *(row["member_id"] for row in assignments), *(row["author_id"] for row in feedback)}
        users = fetch_in(connection, "SELECT * FROM users WHERE id IN ({marks})", visible_ids)
    return {
        "currentUser": public_user(user),
        "users": [public_user(row) for row in users],
        "projects": [project_json(row) for row in projects],
        "assignments": [assignment_json(row) for row in assignments],
        "feedback": [feedback_json(row) for row in feedback],
    }


@app.get("/api/health")
def health():
    return jsonify(ok=True)


@app.post("/api/login")
def login():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    row = get_db().execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if row is None or not check_password_hash(row["password_hash"], password):
        return jsonify(error="Those details do not match a CollabTrack account."), 401
    session["user_id"] = row["id"]
    return jsonify(user=public_user(row))


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.post("/api/forgot-password")
def forgot_password():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or "").strip().lower()
    if not valid_email(email):
        return jsonify(error="Enter a valid email."), 400
    connection = get_db()
    row = connection.execute("SELECT id FROM users WHERE email = ?", (email,)).fetchone()
    if row is None:
        return jsonify(error="No CollabTrack account uses that email."), 404
    code = issue_reset_code(connection, row["id"])
    connection.commit()
    payload = {
        "ok": True,
        "message": "A reset code was created. It expires in 15 minutes.",
        "expiresInMinutes": 15,
    }
    if not os.environ.get("RENDER"):
        payload["resetCode"] = code
    return jsonify(payload)


@app.post("/api/reset-password")
def reset_password():
    data = request.get_json(silent=True) or {}
    email = str(data.get("email") or "").strip().lower()
    code = str(data.get("code") or "").strip()
    password = str(data.get("password") or "")
    if not valid_email(email):
        return jsonify(error="Enter a valid email."), 400
    if len(code) != 6 or not code.isdigit():
        return jsonify(error="Enter the 6-digit reset code."), 400
    if len(password) < 4:
        return jsonify(error="Passwords need at least 4 characters."), 400
    connection = get_db()
    user = connection.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
    if user is None:
        return jsonify(error="No CollabTrack account uses that email."), 404
    reset = connection.execute(
        """
        SELECT * FROM password_resets
        WHERE user_id = ? AND used = 0
        ORDER BY expires_at DESC
        LIMIT 1
        """,
        (user["id"],),
    ).fetchone()
    if reset is None or reset["expires_at"] < now_iso() or not check_password_hash(reset["code_hash"], code):
        return jsonify(error="That reset code is invalid or has expired."), 400
    connection.execute(
        "UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?",
        (generate_password_hash(password), user["id"]),
    )
    connection.execute("UPDATE password_resets SET used = 1 WHERE user_id = ?", (user["id"],))
    connection.commit()
    return jsonify(ok=True, message="Password updated. Sign in with your new password.")


@app.post("/api/change-password")
def change_password():
    user, error = require_user()
    if error:
        return error
    data = request.get_json(silent=True) or {}
    current_password = str(data.get("currentPassword") or "")
    new_password = str(data.get("newPassword") or "")
    if not check_password_hash(user["password_hash"], current_password):
        return jsonify(error="The current password is incorrect."), 400
    if len(new_password) < 4:
        return jsonify(error="Passwords need at least 4 characters."), 400
    if current_password == new_password:
        return jsonify(error="Choose a new password that is different from the current one."), 400
    connection = get_db()
    connection.execute(
        "UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?",
        (generate_password_hash(new_password), user["id"]),
    )
    connection.commit()
    row = connection.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    return jsonify(ok=True, user=public_user(row))

@app.post("/api/register")
def register():
    data = request.get_json(silent=True) or {}
    name, error = required_text(data, "name", 80, "Name")
    if error:
        return jsonify(error=error), 400
    title, error = required_text(data, "title", 80, "Title")
    if error:
        return jsonify(error=error), 400
    department, error = required_text(data, "department", 80, "Department")
    if error:
        return jsonify(error=error), 400
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    role = str(data.get("role") or "member").strip().lower()
    if role not in {"admin", "member"}:
        return jsonify(error="Choose a valid account role."), 400
    if role == "admin":
        admin_code = os.environ.get("ADMIN_SIGNUP_CODE")
        if not admin_code and not os.environ.get("RENDER"):
            admin_code = "letmein-local"
        if not admin_code or data.get("adminCode") != admin_code:
            return jsonify(error="Wrong admin code."), 403
    connection = get_db()
    if connection.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
        return jsonify(error="That email is already in use."), 400

    user_id = new_id("user")
    connection.execute(
        "INSERT INTO users (id, name, email, password_hash, role, title, department) VALUES (?, ?, ?, ?, ?, ?, ?)",
        (user_id, name, email, generate_password_hash(password), role, title, department),
    )
    connection.commit()
    session["user_id"] = user_id
    row = connection.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return jsonify(user=public_user(row)), 201

@app.get("/api/state")
def state():
    user, error = require_user()
    if error:
        return error
    return jsonify(workspace_payload(user))


@app.post("/api/reset")
def reset():
    _user, error = require_admin()
    if error:
        return error
    reset_db()
    return jsonify(ok=True)


@app.post("/api/members")
def create_member():
    _user, error = require_admin()
    if error:
        return error
    data = request.get_json(silent=True) or {}
    name, error = required_text(data, "name", 80, "Name")
    if error:
        return jsonify(error=error), 400
    title, error = required_text(data, "title", 80, "Title")
    if error:
        return jsonify(error=error), 400
    department, error = required_text(data, "department", 80, "Department")
    if error:
        return jsonify(error=error), 400
    email = str(data.get("email") or "").strip().lower()
    password = str(data.get("password") or "")
    if "@" not in email or "." not in email.split("@")[-1]:
        return jsonify(error="Enter a valid email."), 400
    if len(password) < 4:
        return jsonify(error="Passwords need at least 4 characters."), 400
    connection = get_db()
    if connection.execute("SELECT 1 FROM users WHERE email = ?", (email,)).fetchone():
        return jsonify(error="That email is already in use."), 400
    member_id = new_id("user")
    connection.execute(
        "INSERT INTO users (id, name, email, password_hash, role, title, department, must_change_password) VALUES (?, ?, ?, ?, 'member', ?, ?, 1)",
        (member_id, name, email, generate_password_hash(password), title, department),
    )
    connection.commit()
    return jsonify(id=member_id), 201


@app.patch("/api/members/<member_id>")
def update_member(member_id):
    _user, error = require_admin()
    if error:
        return error
    data = request.get_json(silent=True) or {}
    connection = get_db()
    row = connection.execute("SELECT * FROM users WHERE id = ?", (member_id,)).fetchone()
    if row is None or row["role"] != "member":
        return jsonify(error="That member was not found."), 404
    name, error = required_text(data, "name", 80, "Name")
    if error:
        return jsonify(error=error), 400
    title, error = required_text(data, "title", 80, "Title")
    if error:
        return jsonify(error=error), 400
    department, error = required_text(data, "department", 80, "Department")
    if error:
        return jsonify(error=error), 400
    password = str(data.get("password") or "")
    if password and len(password) < 4:
        return jsonify(error="Passwords need at least 4 characters."), 400
    if password:
        connection.execute(
            "UPDATE users SET name = ?, title = ?, department = ?, password_hash = ?, must_change_password = 1 WHERE id = ?",
            (name, title, department, generate_password_hash(password), member_id),
        )
    else:
        connection.execute(
            "UPDATE users SET name = ?, title = ?, department = ? WHERE id = ?",
            (name, title, department, member_id),
        )
    connection.commit()
    return jsonify(ok=True)


@app.delete("/api/members/<member_id>")
def delete_member(member_id):
    _user, error = require_admin()
    if error:
        return error
    connection = get_db()
    row = connection.execute("SELECT * FROM users WHERE id = ?", (member_id,)).fetchone()
    if row is None or row["role"] != "member":
        return jsonify(error="That member was not found."), 404
    connection.execute("DELETE FROM users WHERE id = ?", (member_id,))
    connection.commit()
    return jsonify(ok=True)


def apply_project_fields(data, existing=None):
    explicit = set(data)
    name = str(data.get("name", "" if existing is None else existing["name"])).strip()
    description = str(data.get("description", "" if existing is None else existing["description"])).strip()
    status = data.get("status", "not-started" if existing is None else existing["status"])
    priority = data.get("priority", "medium" if existing is None else existing["priority"])
    deadline = str(data.get("deadline", "" if existing is None else existing["deadline"])).strip()
    if existing is None or "progress" in explicit:
        try:
            progress = int(data.get("progress", 0))
        except (TypeError, ValueError):
            return None, "Progress must be a number from 0 to 100."
    else:
        progress = existing["progress"]
    if (existing is None or "name" in explicit) and (not name or len(name) > 80):
        return None, "Name is required." if not name else "Name is too long."
    if (existing is None or "description" in explicit) and (not description or len(description) > 400):
        return None, "Description is required." if not description else "Description is too long."
    if status not in STATUSES:
        return None, "Choose a valid status."
    if priority not in PRIORITIES:
        return None, "Choose a valid priority."
    if len(deadline) != 10 or deadline[4] != "-" or deadline[7] != "-":
        return None, "Choose a deadline."
    if "status" in explicit and status == "completed":
        progress = 100
    elif "progress" in explicit and progress >= 100:
        progress = 100
        status = "completed"
    elif "progress" in explicit and progress < 100 and status == "completed":
        status = "in-progress"
    elif "status" in explicit and status != "completed" and progress == 100:
        progress = 99
    elif existing is None and status == "completed":
        progress = 100
    if not 0 <= progress <= 100:
        return None, "Progress must be a number from 0 to 100."
    return {
        "name": name,
        "description": description,
        "status": status,
        "progress": progress,
        "priority": priority,
        "deadline": deadline,
    }, None


@app.post("/api/projects")
def create_project():
    _user, error = require_admin()
    if error:
        return error
    fields, error = apply_project_fields(request.get_json(silent=True) or {})
    if error:
        return jsonify(error=error), 400
    project_id = new_id("proj")
    connection = get_db()
    connection.execute(
        """
        INSERT INTO projects (id, name, description, status, progress, priority, deadline, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (project_id, fields["name"], fields["description"], fields["status"], fields["progress"], fields["priority"], fields["deadline"], now_iso()),
    )
    connection.commit()
    row = connection.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    return jsonify(project=project_json(row)), 201


@app.patch("/api/projects/<project_id>")
def update_project(project_id):
    _user, error = require_admin()
    if error:
        return error
    connection = get_db()
    row = connection.execute("SELECT * FROM projects WHERE id = ?", (project_id,)).fetchone()
    if row is None:
        return jsonify(error="That project was not found."), 404
    fields, error = apply_project_fields(request.get_json(silent=True) or {}, row)
    if error:
        return jsonify(error=error), 400
    connection.execute(
        """
        UPDATE projects
        SET name = ?, description = ?, status = ?, progress = ?, priority = ?, deadline = ?, updated_at = ?
        WHERE id = ?
        """,
        (fields["name"], fields["description"], fields["status"], fields["progress"], fields["priority"], fields["deadline"], now_iso(), project_id),
    )
    connection.commit()
    return jsonify(ok=True)


@app.delete("/api/projects/<project_id>")
def delete_project(project_id):
    _user, error = require_admin()
    if error:
        return error
    connection = get_db()
    row = connection.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
    if row is None:
        return jsonify(error="That project was not found."), 404
    connection.execute("DELETE FROM projects WHERE id = ?", (project_id,))
    connection.commit()
    return jsonify(ok=True)


@app.post("/api/assignments")
def create_assignment():
    _user, error = require_admin()
    if error:
        return error
    data = request.get_json(silent=True) or {}
    project_id = str(data.get("projectId") or "")
    member_id = str(data.get("memberId") or "")
    connection = get_db()
    project = connection.execute("SELECT id, name FROM projects WHERE id = ?", (project_id,)).fetchone()
    member = connection.execute("SELECT id, name, role FROM users WHERE id = ?", (member_id,)).fetchone()
    if project is None or member is None:
        return jsonify(error="Choose a project and a member."), 400
    if member["role"] != "member":
        return jsonify(error="Projects are assigned to members."), 400
    existing = connection.execute(
        "SELECT 1 FROM assignments WHERE project_id = ? AND member_id = ?",
        (project_id, member_id),
    ).fetchone()
    if existing:
        return jsonify(error="That member is already on this project."), 400
    connection.execute(
        "INSERT INTO assignments (id, project_id, member_id, assigned_at) VALUES (?, ?, ?, ?)",
        (new_id("as"), project_id, member_id, now_iso()),
    )
    connection.commit()
    return jsonify(ok=True, memberName=member["name"], projectName=project["name"])


@app.delete("/api/assignments")
def delete_assignment():
    _user, error = require_admin()
    if error:
        return error
    project_id = request.args.get("projectId", "")
    member_id = request.args.get("memberId", "")
    connection = get_db()
    connection.execute(
        "DELETE FROM assignments WHERE project_id = ? AND member_id = ?",
        (project_id, member_id),
    )
    connection.commit()
    return jsonify(ok=True)


@app.post("/api/feedback")
def create_feedback():
    user, error = require_admin()
    if error:
        return error
    data = request.get_json(silent=True) or {}
    project_id = str(data.get("projectId") or "")
    member_id = str(data.get("memberId") or "")
    message, text_error = required_text(data, "message", 600, "A note")
    if text_error:
        return jsonify(error="Write a short note."), 400
    try:
        rating = int(data.get("rating") or 0)
    except (TypeError, ValueError):
        rating = 0
    if rating < 1 or rating > 5:
        return jsonify(error="Choose a rating from 1 to 5."), 400
    connection = get_db()
    assigned = connection.execute(
        "SELECT 1 FROM assignments WHERE project_id = ? AND member_id = ?",
        (project_id, member_id),
    ).fetchone()
    member = connection.execute("SELECT name FROM users WHERE id = ? AND role = 'member'", (member_id,)).fetchone()
    if not assigned or member is None:
        return jsonify(error="Assign that member to the project before leaving feedback."), 400
    connection.execute(
        """
        INSERT INTO feedback (id, project_id, member_id, author_id, rating, message, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        """,
        (new_id("fb"), project_id, member_id, user["id"], rating, message, now_iso()),
    )
    connection.commit()
    return jsonify(ok=True, memberName=member["name"])


@app.delete("/api/feedback/<feedback_id>")
def delete_feedback(feedback_id):
    _user, error = require_admin()
    if error:
        return error
    connection = get_db()
    connection.execute("DELETE FROM feedback WHERE id = ?", (feedback_id,))
    connection.commit()
    return jsonify(ok=True)


@app.get("/")
def home():
    return send_from_directory(ROOT, "index.html")


@app.get("/styles.css")
def styles():
    return send_from_directory(ROOT, "styles.css")


@app.get("/app.js")
def scripts():
    return send_from_directory(ROOT, "app.js")


if __name__ == "__main__":
    init_db()
    print("CollabTrack running at http://127.0.0.1:5055")
    app.run(host="127.0.0.1", port=5055, debug=False)

init_db()

if __name__ == "__main__":
    print("CollabTrack running at http://127.0.0.1:5055")
    app.run(host="127.0.0.1", port=5055, debug=False)

