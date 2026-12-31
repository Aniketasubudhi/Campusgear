# app.py - the CampusGear web server (Flask)
# Each @app.get(...) below is a "route": a web address the browser can visit.
# The browser asks, Python runs a SQL query, and the answer goes back as JSON.
import json
import time
import os
import urllib.error
import urllib.request
from datetime import date, datetime
from decimal import Decimal
from flask import Flask, jsonify, request, send_from_directory, session
from werkzeug.security import generate_password_hash, check_password_hash
from flask.json.provider import DefaultJSONProvider

import psycopg2
import psycopg2.extras
from db import query, run, get_connection


class MyJSON(DefaultJSONProvider):
    """Money goes out as plain numbers, dates as 2026-11-10."""
    def default(self, o):
        if isinstance(o, Decimal):
            return float(o)
        if isinstance(o, (date, datetime)):
            return o.isoformat()
        return super().default(o)


app = Flask(__name__)
app.json = MyJSON(app)
app.secret_key = os.getenv("SECRET_KEY", "campusgear-class-project-key")

# ---------- login ----------
# Every student logs in with the USN, the admin with the id  admin.
STUDENT_PASSWORD = "campus123"     # first password of every student
ADMIN_PASSWORD = "admin123"        # first password of the admin
# these keys in a request say "this is done on behalf of user number N"
WHO_KEYS = ("user_id", "borrower_id", "owner_id", "seller_id", "buyer_id", "reviewer_id")
ADMIN_ONLY_REPORTS = {"users", "all_loans", "activity"}


def setup_login():
    """Adds the password column to users (once) and gives everybody a first password."""
    try:
        run("ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash TEXT")
        run("ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true")
        for u in query("SELECT user_id, role FROM users WHERE password_hash IS NULL"):
            pw = ADMIN_PASSWORD if u["role"] == "ADMIN" else STUDENT_PASSWORD
            run("UPDATE users SET password_hash = %s WHERE user_id = %s",
                (generate_password_hash(pw), u["user_id"]))
    except Exception as e:
        print("\n*** Could not prepare the login. Did you run 13_changes.sql in pgAdmin?\n   ", e, "\n")


@app.before_request
def guard():
    p = request.path
    if not p.startswith("/api/") or p in ("/api/login", "/api/logout", "/api/me"):
        return None
    uid, role = session.get("uid"), session.get("role")
    claimed = []
    for k in WHO_KEYS:
        if request.args.get(k):
            claimed.append(request.args.get(k))
    body = request.get_json(silent=True) if request.method == "POST" else None
    if isinstance(body, dict):
        claimed += [str(body[k]) for k in WHO_KEYS if body.get(k) is not None]
    if p.startswith("/api/admin/") and role != "ADMIN":
        return jsonify(error="Only the admin can do this."), 403
    needs_login = bool(claimed) or p == "/api/users" or p.startswith("/api/report")
    if not needs_login:
        return None
    if not uid:
        return jsonify(error="Please log in first."), 401
    if role != "ADMIN" and any(c != str(uid) for c in claimed):
        return jsonify(error="You can only act as yourself."), 403
    return None


@app.post("/api/login")
def login():
    b = request.get_json(force=True)
    ident = (b.get("id") or "").strip().lower()
    rows = query("SELECT user_id, fname, lname, role, password_hash, is_active FROM users "
                 "WHERE lower(usn) = %s OR (role = 'ADMIN' AND %s = 'admin')", (ident, ident))
    if not rows or not check_password_hash(rows[0]["password_hash"] or "", b.get("password") or ""):
        return jsonify(error="Wrong id or password."), 401
    u = rows[0]
    if not u["is_active"]:
        return jsonify(error="This account is blocked. Ask the admin."), 403
    session["uid"], session["role"] = u["user_id"], u["role"]
    session["name"] = u["fname"] if u["role"] == "ADMIN" else u["fname"] + " " + (u["lname"] or "")
    return jsonify(user_id=u["user_id"], role=u["role"], name=session["name"])


@app.get("/api/departments")
def departments():
    return jsonify(query("SELECT dept_id, dept_name FROM department ORDER BY dept_id"))


@app.post("/api/signup")
def signup():
    b = request.get_json(force=True)
    usn = (b.get("usn") or "").strip().upper()
    fname = (b.get("fname") or "").strip()
    lname = (b.get("lname") or "").strip() or None
    email = (b.get("email") or "").strip().lower()
    phone = (b.get("phone") or "").strip() or None
    pw = b.get("password") or ""
    if not (usn and fname and email and b.get("dept_id")):
        return jsonify(error="USN, first name, email and department are required."), 400
    if len(usn) > 15 or " " in usn or usn == "ADMIN":
        return jsonify(error="Enter a valid USN, for example 1RV24IS001."), 400
    if "@" not in email or "." not in email:
        return jsonify(error="Enter a valid email address."), 400
    if len(pw) < 6:
        return jsonify(error="The password needs at least 6 characters."), 400
    try:
        row = run("INSERT INTO users (usn, fname, lname, email, phone, dept_id, role, password_hash) "
                  "VALUES (%s, %s, %s, %s, %s, %s, 'STUDENT', %s) RETURNING user_id",
                  (usn, fname, lname, email, phone, int(b["dept_id"]), generate_password_hash(pw)))[0]
    except psycopg2.errors.UniqueViolation:
        return jsonify(error="An account with this USN or email already exists. Log in instead."), 409
    session["uid"], session["role"] = row["user_id"], "STUDENT"
    session["name"] = fname + " " + (lname or "")
    return jsonify(user_id=row["user_id"], role="STUDENT", name=session["name"])


# ---------- admin only (the guard above refuses /api/admin/... for students) ----------
# The changes go through stored functions from 14_admin.sql; each one checks
# the caller is an ADMIN and writes an activity_log row.

@app.get("/api/admin/overview")
def admin_overview():
    return jsonify(query("SELECT * FROM v_admin_overview")[0])


@app.get("/api/admin/users")
def admin_users():
    return jsonify(query("""
        SELECT u.user_id, u.usn, u.fname || ' ' || COALESCE(u.lname, '') AS name, u.email, u.phone,
               u.role, u.is_active, d.dept_name AS department,
               (SELECT COUNT(*) FROM ownership o WHERE o.owner_id = u.user_id AND o.end_date IS NULL) AS items_owned,
               (SELECT COUNT(*) FROM lending_request r JOIN loan l ON l.request_id = r.request_id
                 WHERE r.borrower_id = u.user_id) AS times_borrowed
        FROM users u LEFT JOIN department d ON d.dept_id = u.dept_id
        ORDER BY u.role, u.user_id"""))


@app.post("/api/admin/active")
def admin_active():
    b = request.get_json(force=True)
    run("SELECT fn_admin_set_user_active(%s, %s, %s)", (session["uid"], int(b["user_id"]), bool(b["active"])))
    return jsonify(ok=True)


@app.get("/api/admin/items")
def admin_items():
    return jsonify(query("""
        SELECT u.unit_id, u.serial_no, e.name AS equipment, c.category_name AS category, u.condition,
               u.status, u.rent_per_day, ow.fname || ' ' || COALESCE(ow.lname, '') AS owner,
               (SELECT COUNT(*) FROM lending_request r JOIN loan l ON l.request_id = r.request_id
                 WHERE r.unit_id = u.unit_id) AS times_lent
        FROM equipment_unit u
        JOIN equipment e ON e.equipment_id = u.equipment_id
        JOIN category c ON c.category_id = e.category_id
        LEFT JOIN ownership o ON o.unit_id = u.unit_id AND o.end_date IS NULL
        LEFT JOIN users ow ON ow.user_id = o.owner_id
        ORDER BY u.serial_no"""))


@app.post("/api/admin/item-hidden")
def admin_item_hidden():
    b = request.get_json(force=True)
    row = run("SELECT fn_admin_set_unit_hidden(%s, %s, %s) AS cancelled",
              (session["uid"], int(b["unit_id"]), bool(b["hide"])))
    return jsonify(row[0])


@app.get("/api/admin/requests")
def admin_requests():
    return jsonify(query("""
        SELECT r.request_id, r.status, r.request_date, r.required_from, r.required_until, r.purpose,
               u.serial_no, e.name AS equipment,
               b.fname || ' ' || COALESCE(b.lname, '') AS borrower,
               ow.fname || ' ' || COALESCE(ow.lname, '') AS owner
        FROM lending_request r
        JOIN equipment_unit u ON u.unit_id = r.unit_id
        JOIN equipment e ON e.equipment_id = u.equipment_id
        JOIN users b ON b.user_id = r.borrower_id
        LEFT JOIN ownership o ON o.unit_id = u.unit_id AND o.end_date IS NULL
        LEFT JOIN users ow ON ow.user_id = o.owner_id
        WHERE r.status IN ('PENDING', 'APPROVED')
          AND NOT EXISTS (SELECT 1 FROM loan l WHERE l.request_id = r.request_id)
        ORDER BY r.required_from"""))


@app.post("/api/admin/cancel-request")
def admin_cancel_request():
    b = request.get_json(force=True)
    run("SELECT fn_admin_cancel_request(%s, %s, %s)",
        (session["uid"], int(b["request_id"]), clean(b.get("reason"))))
    return jsonify(ok=True)


@app.get("/api/admin/catalogue")
def admin_catalogue():
    return jsonify(
        categories=query("""SELECT c.category_id, c.category_name, COUNT(e.equipment_id) AS equipment
                            FROM category c LEFT JOIN equipment e ON e.category_id = c.category_id
                            GROUP BY c.category_id ORDER BY c.category_name"""),
        projects=query("""SELECT p.type_id, p.type_name,
                                 string_agg(e.name || ' x' || pe.qty_needed, ', ' ORDER BY e.name) AS parts
                          FROM project_type p
                          LEFT JOIN project_equipment pe ON pe.type_id = p.type_id
                          LEFT JOIN equipment e ON e.equipment_id = pe.equipment_id
                          GROUP BY p.type_id ORDER BY p.type_name"""),
        equipment=query("SELECT equipment_id, name FROM equipment ORDER BY name"))


@app.post("/api/admin/category")
def admin_add_category():
    b = request.get_json(force=True)
    row = run("SELECT fn_admin_add_category(%s, %s) AS category_id", (session["uid"], b.get("name")))
    return jsonify(row[0]), 201


@app.post("/api/admin/category-delete")
def admin_delete_category():
    """body: {category_id} -> refused by the database if any equipment uses it"""
    b = request.get_json(force=True)
    run("SELECT fn_admin_delete_category(%s, %s)", (session["uid"], int(b["category_id"])))
    return jsonify(ok=True)


@app.post("/api/admin/project")
def admin_add_project():
    b = request.get_json(force=True)
    parts = b.get("parts") or []
    row = run("SELECT fn_admin_add_project_type(%s, %s, %s::int[], %s::int[]) AS type_id",
              (session["uid"], b.get("name"), [int(p["equipment_id"]) for p in parts],
               [int(p.get("qty") or 1) for p in parts]))
    return jsonify(row[0]), 201


@app.get("/api/admin/activity")
def admin_activity():
    return jsonify(query("""
        SELECT a.log_id, a.logged_at, a.action, a.entity, a.entity_id, a.details,
               COALESCE(u.fname || ' ' || COALESCE(u.lname, ''), 'system') AS who, u.role
        FROM activity_log a LEFT JOIN users u ON u.user_id = a.user_id
        WHERE (%s::text IS NULL OR a.action LIKE %s)
        ORDER BY a.log_id DESC LIMIT 100""",
        (clean(request.args.get("only")), (clean(request.args.get("only")) or "") + "%")))


@app.post("/api/admin/reset")
def admin_reset():
    b = request.get_json(force=True)
    run("UPDATE users SET password_hash = %s WHERE user_id = %s AND role = 'STUDENT'",
        (generate_password_hash(STUDENT_PASSWORD), int(b["user_id"])))
    run("INSERT INTO activity_log (user_id, action, entity, entity_id) VALUES (%s, 'ADMIN_RESET_PASSWORD', 'users', %s)",
        (session["uid"], int(b["user_id"])))
    return jsonify(ok=True, password=STUDENT_PASSWORD)


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify(ok=True)


@app.get("/api/me")
def whoami():
    if not session.get("uid"):
        return jsonify(user_id=None)
    return jsonify(user_id=session["uid"], role=session["role"], name=session["name"])


@app.errorhandler(psycopg2.Error)
def database_error(e):
    """A RAISE EXCEPTION written inside SQL arrives here; show its plain message."""
    msg = getattr(e.diag, "message_primary", None) or "Something went wrong"
    if getattr(e.diag, "constraint_name", None) == "loan_check":
        msg = "This booking has already ended. Ask the borrower to send a new request."
    return jsonify(error=msg), 400


def clean(value):
    """Empty text from the URL becomes None (SQL NULL = 'no filter')."""
    return value if value not in (None, "") else None


# every page of the website: web address -> html file in the static folder
PAGES = {"/": "index.html", "/login": "login.html", "/browse": "browse.html",
         "/market": "market.html", "/requests": "requests.html", "/add": "add.html",
         "/reports": "reports.html", "/overdue": "overdue.html", "/admin": "admin.html",
         "/notifications": "notifications.html"}


def _make_page(filename):
    def view():
        return send_from_directory("static", filename)
    return view


for _path, _file in PAGES.items():
    app.add_url_rule(_path, endpoint="page_" + _file, view_func=_make_page(_file))


@app.get("/api/health")
def health():
    return jsonify(message="CampusGear server is running")


# ---------- lists used by the dropdowns on the website ----------

@app.get("/api/categories")
def categories():
    return jsonify(query("SELECT category_id, category_name FROM category ORDER BY category_name"))


@app.get("/api/project-types")
def project_types():
    return jsonify(query("SELECT type_id, type_name FROM project_type ORDER BY type_name"))


@app.get("/api/catalog")
def catalog():
    return jsonify(query("""
        SELECT e.equipment_id, e.name, c.category_name,
               COUNT(u.unit_id) FILTER (WHERE u.status = 'AVAILABLE') AS units_available
        FROM equipment e
        JOIN category c ON c.category_id = e.category_id
        LEFT JOIN equipment_unit u ON u.equipment_id = e.equipment_id
        GROUP BY e.equipment_id, e.name, c.category_name
        ORDER BY e.name"""))


# ---------- people ----------

@app.get("/api/users")
def users():
    return jsonify(query(
        "SELECT user_id, fname || COALESCE(' ' || lname, '') AS name, usn "
        "FROM users WHERE role = 'STUDENT' ORDER BY fname"))


# ---------- borrowing: request and approve ----------

@app.post("/api/request")
def make_request():
    """body: {borrower_id, unit_id, from, until, purpose}"""
    b = request.get_json(force=True)
    if not b.get("from") or not b.get("until"):
        return jsonify(error="Pick both dates"), 400
    if b["from"] < date.today().isoformat():
        return jsonify(error="The start date cannot be in the past"), 400
    if b["until"] < b["from"]:
        return jsonify(error="The return date is before the start date"), 400
    row = run("SELECT fn_request_equipment(%s, %s, %s::date, %s::date, %s) AS request_id",
              (b["borrower_id"], b["unit_id"], b["from"], b["until"], clean(b.get("purpose"))))
    return jsonify(row[0]), 201


@app.post("/api/request-kit")
def request_kit():
    """Request every part of a project kit in one go.
    body: {borrower_id, from, until, purpose, parts: [{equipment, qty}]}
    For each part it picks the cheapest free units that the borrower does not own.
    All the requests are saved together, or none of them (one transaction)."""
    b = request.get_json(force=True)
    if not b.get("from") or not b.get("until"):
        return jsonify(error="Pick both dates"), 400
    if b["from"] < date.today().isoformat():
        return jsonify(error="The start date cannot be in the past"), 400
    if b["until"] < b["from"]:
        return jsonify(error="The return date is before the start date"), 400
    parts = b.get("parts") or []
    if not parts:
        return jsonify(error="Tick at least one part for your kit"), 400
    sent, short, used = [], [], [0]
    conn = get_connection()
    try:
        with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
            for p in parts:
                want = max(int(p.get("qty") or 1), 1)
                cur.execute("""
                    SELECT s.unit_id, s.serial_no, s.equipment, s.rent_per_day, s.owner_name
                    FROM fn_search_equipment(NULL, NULL, NULL, %s::date, %s::date) s
                    JOIN ownership o ON o.unit_id = s.unit_id AND o.end_date IS NULL
                    WHERE s.equipment = %s AND o.owner_id <> %s AND s.unit_id <> ALL(%s)
                    ORDER BY s.rent_per_day, s.owner_rating DESC NULLS LAST
                    LIMIT %s""", (b["from"], b["until"], p.get("equipment"), b["borrower_id"], used, want))
                units = cur.fetchall()
                for u in units:
                    cur.execute("SELECT fn_request_equipment(%s, %s, %s::date, %s::date, %s) AS request_id",
                                (b["borrower_id"], u["unit_id"], b["from"], b["until"], clean(b.get("purpose"))))
                    used.append(u["unit_id"])
                    sent.append(dict(u, request_id=cur.fetchone()["request_id"]))
                if len(units) < want:
                    short.append({"equipment": p.get("equipment"), "missing": want - len(units)})
        if not sent:
            conn.rollback()
            return jsonify(error="None of these parts are free on your dates. Try other dates.", short=short), 400
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()
    return jsonify(sent=sent, short=short), 201


@app.post("/api/approve")
def approve():
    """body: {request_id, owner_id}"""
    b = request.get_json(force=True)
    run("SELECT fn_approve_request(%s, %s)", (b["request_id"], b["owner_id"]))
    return jsonify(ok=True)


@app.post("/api/reject")
def reject():
    """Owner turns a waiting request down. body: {request_id, owner_id}"""
    b = request.get_json(force=True)
    run("SELECT fn_reject_request(%s, %s)", (b["request_id"], b["owner_id"]))
    return jsonify(ok=True)


def require_owner(unit_sql, ident, owner_id):
    """Stop the action unless owner_id really owns that unit right now."""
    row = query(unit_sql, (ident,))
    if not row or row[0]["owner_id"] != owner_id:
        raise PermissionError("Only the owner of this unit can do that")


@app.errorhandler(PermissionError)
def not_allowed(e):
    return jsonify(error=str(e)), 403


@app.post("/api/issue")
def issue():
    """Owner hands the item over. body: {request_id, owner_id}"""
    b = request.get_json(force=True)
    require_owner("""SELECT vo.owner_id FROM lending_request r
                     JOIN v_current_ownership vo ON vo.unit_id = r.unit_id
                     WHERE r.request_id = %s""", b["request_id"], b["owner_id"])
    return jsonify(run("SELECT fn_issue_loan(%s) AS loan_id", (b["request_id"],))[0]), 201


@app.post("/api/return")
def give_back():
    """Owner takes the item back. body: {loan_id, owner_id, condition}"""
    b = request.get_json(force=True)
    require_owner("""SELECT vo.owner_id FROM loan l
                     JOIN lending_request r ON r.request_id = l.request_id
                     JOIN v_current_ownership vo ON vo.unit_id = r.unit_id
                     WHERE l.loan_id = %s""", b["loan_id"], b["owner_id"])
    total = run("SELECT fn_return_loan(%s, %s) AS total", (b["loan_id"], b["condition"]))[0]["total"]
    bill = query("SELECT rent_charge, late_fee_charge FROM loan WHERE loan_id = %s", (b["loan_id"],))[0]
    charges = [{"charge_type": "RENT", "amount": bill["rent_charge"]}]
    if bill["late_fee_charge"] > 0:
        charges.append({"charge_type": "LATE_FEE", "amount": bill["late_fee_charge"]})
    who = query("""SELECT b.user_id, b.fname || COALESCE(' ' || b.lname, '') AS name
                   FROM loan l JOIN lending_request r ON r.request_id = l.request_id
                   JOIN users b ON b.user_id = r.borrower_id WHERE l.loan_id = %s""", (b["loan_id"],))[0]
    # the borrower is sent back so the page can ask the owner to rate them straight away
    return jsonify(total=total, charges=charges, loan_id=b["loan_id"],
                   borrower_id=who["user_id"], borrower=who["name"])


@app.get("/api/my/loans")
def my_loans():
    """/api/my/loans?user_id=2 -> items I am holding, and my items that are out"""
    uid = request.args.get("user_id", type=int)
    base = """
        SELECT l.loan_id, u.serial_no, e.name AS equipment, l.issued_at, l.due_date,
               l.rent_rate, l.condition_before,
               GREATEST(CURRENT_DATE - l.due_date, 0) AS days_late,
               GREATEST(CURRENT_DATE - l.due_date, 0) * l.late_fee_rate AS late_fee_so_far,
               b.fname || COALESCE(' ' || b.lname, '') AS borrower, vo.owner_id,
               x.extension_id, x.new_due_date AS asked_until, x.reason AS ask_reason,
               (SELECT MIN(nr.required_from) - 1 FROM lending_request nr
                 WHERE nr.unit_id = r.unit_id AND nr.status = 'APPROVED'
                   AND nr.request_id <> r.request_id AND nr.required_from > l.due_date) AS can_extend_until
        FROM loan l
        LEFT JOIN loan_extension x ON x.loan_id = l.loan_id AND x.status = 'PENDING'
        JOIN lending_request r ON r.request_id = l.request_id
        JOIN equipment_unit u ON u.unit_id = r.unit_id
        JOIN equipment e ON e.equipment_id = u.equipment_id
        JOIN users b ON b.user_id = r.borrower_id
        JOIN v_current_ownership vo ON vo.unit_id = u.unit_id
        WHERE l.returned_at IS NULL AND """
    return jsonify(
        holding=query(base + "r.borrower_id = %s ORDER BY l.due_date", (uid,)),
        lent_out=query(base + "vo.owner_id = %s ORDER BY l.due_date", (uid,)))


# ---------- notifications (written by triggers in 15_features.sql) ----------

@app.get("/api/notifications")
def notifications():
    """/api/notifications?user_id=2 -> my latest 40 messages and how many are unread.
    First adds today's due / late reminders (time passing cannot fire a trigger)."""
    uid = request.args.get("user_id", type=int)
    run("SELECT fn_make_due_reminders(%s)", (uid,))
    rows = query("""SELECT notification_id, kind, message, link, created_at, read_at,
                           EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - created_at))::int AS age_seconds
                    FROM notification WHERE user_id = %s
                    ORDER BY notification_id DESC LIMIT 40""", (uid,))
    unread = query("SELECT COUNT(*) AS n FROM notification WHERE user_id = %s AND read_at IS NULL", (uid,))[0]["n"]
    return jsonify(items=rows, unread=unread)


@app.get("/api/notifications/count")
def notification_count():
    uid = request.args.get("user_id", type=int)
    run("SELECT fn_make_due_reminders(%s)", (uid,))
    return jsonify(query("SELECT COUNT(*) AS unread FROM notification WHERE user_id = %s AND read_at IS NULL", (uid,))[0])


@app.post("/api/notifications/read")
def notifications_read():
    """body: {user_id, notification_id?}  no id = mark all as read"""
    b = request.get_json(force=True)
    run("""UPDATE notification SET read_at = CURRENT_TIMESTAMP
           WHERE user_id = %s AND read_at IS NULL AND (%s::int IS NULL OR notification_id = %s::int)""",
        (b["user_id"], b.get("notification_id"), b.get("notification_id")))
    return jsonify(ok=True)


# ---------- notify me when free ----------

@app.post("/api/watch")
def watch():
    """body: {user_id, equipment_id, on: true|false}"""
    b = request.get_json(force=True)
    run("SELECT fn_watch(%s, %s, %s)", (b["user_id"], int(b["equipment_id"]), bool(b.get("on", True))))
    return jsonify(ok=True)


@app.get("/api/my/watches")
def my_watches():
    uid = request.args.get("user_id", type=int)
    return jsonify(query("""SELECT w.equipment_id, e.name AS equipment, w.created_at
                            FROM watch w JOIN equipment e ON e.equipment_id = w.equipment_id
                            WHERE w.user_id = %s ORDER BY e.name""", (uid,)))


@app.get("/api/out-now")
def out_now():
    """Items that are with a borrower right now, and when they should be back."""
    return jsonify(query("""
        SELECT u.unit_id, u.serial_no, e.equipment_id, e.name AS equipment, c.category_name AS category,
               u.rent_per_day, u.condition, l.due_date, (l.due_date < CURRENT_DATE) AS late,
               vo.owner_id, o.fname || COALESCE(' ' || o.lname, '') AS owner_name,
               vr.avg_rating AS owner_rating
        FROM loan l
        JOIN lending_request r ON r.request_id = l.request_id
        JOIN equipment_unit u ON u.unit_id = r.unit_id
        JOIN equipment e ON e.equipment_id = u.equipment_id
        JOIN category c ON c.category_id = e.category_id
        JOIN v_current_ownership vo ON vo.unit_id = u.unit_id
        JOIN users o ON o.user_id = vo.owner_id
        LEFT JOIN v_user_rating vr ON vr.user_id = vo.owner_id
        WHERE l.returned_at IS NULL
        ORDER BY l.due_date"""))


# ---------- ask for more days ----------

@app.post("/api/extension")
def ask_extension():
    """body: {borrower_id, loan_id, new_due_date, reason}"""
    b = request.get_json(force=True)
    row = run("SELECT fn_ask_extension(%s, %s, %s::date, %s) AS extension_id",
              (b["borrower_id"], int(b["loan_id"]), clean(b.get("new_due_date")), clean(b.get("reason"))))
    return jsonify(row[0]), 201


@app.post("/api/extension/answer")
def answer_extension():
    """body: {owner_id, extension_id, approve: true|false}"""
    b = request.get_json(force=True)
    run("SELECT fn_answer_extension(%s, %s, %s)", (b["owner_id"], int(b["extension_id"]), bool(b["approve"])))
    return jsonify(ok=True)


# ---------- calendar ----------

@app.get("/api/availability")
def availability():
    """/api/availability?from=2026-11-24&days=14 -> the busy days of every unit"""
    start = clean(request.args.get("from")) or date.today().isoformat()
    days = min(max(request.args.get("days", 14, type=int), 1), 60)
    return jsonify(query("SELECT unit_id, day, state FROM fn_availability(%s::date, %s)", (start, days)))


# ---------- adding equipment ----------

@app.post("/api/add-item")
def add_item():
    """body: {owner_id, equipment_id | new_name + category_id (+ description),
              serial_no?, condition, rent, late_fee}"""
    b = request.get_json(force=True)
    try:
        rent, late = float(b.get("rent")), float(b.get("late_fee"))
    except (TypeError, ValueError):
        return jsonify(error="Enter the rent and the late fee (0 is allowed)"), 400
    equipment_id = clean(b.get("equipment_id"))
    if equipment_id is None and not clean(b.get("new_name")):
        return jsonify(error="Pick the equipment, or choose Something else and name it"), 400
    # one statement = one transaction: a new type and its first unit are saved together or not at all
    row = run("""SELECT fn_add_unit(
                    %s,
                    COALESCE(%s::int, fn_add_equipment_type(%s, %s::int, %s)),
                    %s, %s, %s, %s) AS unit_id""",
              (b["owner_id"], equipment_id, clean(b.get("new_name")), clean(b.get("category_id")),
               clean(b.get("description")), clean(b.get("serial_no")), b.get("condition"), rent, late))
    return jsonify(row[0]), 201


@app.get("/api/my/dues")
def my_dues():
    """/api/my/dues?user_id=2 -> money I owe, and money others owe me"""
    uid = request.args.get("user_id", type=int)
    cols = "loan_id, serial_no, equipment, borrower, returned_at, rent_due, late_fee_due, other_due, total_due"
    return jsonify(
        owe=query(f"SELECT {cols} FROM v_dues WHERE borrower_id = %s ORDER BY returned_at", (uid,)),
        collect=query(f"SELECT {cols} FROM v_dues WHERE owner_id = %s ORDER BY returned_at", (uid,)))


@app.post("/api/pay")
def pay():
    """Owner confirms the money arrived. body: {owner_id, loan_id}"""
    b = request.get_json(force=True)
    row = run("SELECT fn_record_payment(%s, %s) AS paid", (b["owner_id"], b["loan_id"]))
    return jsonify(row[0])


@app.post("/api/waive")
def waive():
    """Owner forgives the late fee. body: {owner_id, loan_id}"""
    b = request.get_json(force=True)
    row = run("SELECT fn_waive_late_fee(%s, %s) AS waived", (b["owner_id"], b["loan_id"]))
    return jsonify(row[0])


@app.get("/api/my/items")
def my_items():
    """Every unit I own, with its status, so I can remove or restore it."""
    uid = request.args.get("user_id", type=int)
    return jsonify(query("""
        SELECT vo.unit_id, vo.serial_no, vo.equipment, u.status, u.condition, u.rent_per_day
        FROM v_current_ownership vo
        JOIN equipment_unit u ON u.unit_id = vo.unit_id
        WHERE vo.owner_id = %s
        ORDER BY vo.serial_no""", (uid,)))


@app.post("/api/remove-item")
def remove_item():
    """body: {owner_id, unit_id} -> {result: 'DELETED' | 'HIDDEN'}"""
    b = request.get_json(force=True)
    row = run("SELECT fn_remove_unit(%s, %s) AS result", (b["owner_id"], b["unit_id"]))
    return jsonify(row[0])


@app.post("/api/restore-item")
def restore_item():
    """body: {owner_id, unit_id}"""
    b = request.get_json(force=True)
    run("SELECT fn_restore_unit(%s, %s)", (b["owner_id"], b["unit_id"]))
    return jsonify(ok=True)


# ---------- selling, buying, reviews ----------

@app.get("/api/listings")
def listings():
    return jsonify(query("""
        SELECT s.listing_id, s.price, s.description, s.seller_id,
               u.serial_no, e.name AS equipment, u.condition, u.status AS unit_status,
               a.fname || COALESCE(' ' || a.lname, '') AS seller_name,
               (SELECT avg_rating FROM v_user_rating WHERE user_id = s.seller_id) AS seller_rating
        FROM sale_listing s
        JOIN equipment_unit u ON u.unit_id = s.unit_id
        JOIN equipment e ON e.equipment_id = u.equipment_id
        JOIN users a ON a.user_id = s.seller_id
        WHERE s.status = 'ACTIVE'
        ORDER BY s.created_at DESC"""))


@app.get("/api/my/units")
def my_units():
    """Units I own that I could list for sale."""
    uid = request.args.get("user_id", type=int)
    return jsonify(query("""
        SELECT vo.unit_id, vo.serial_no, vo.equipment, u.status, u.condition
        FROM v_current_ownership vo
        JOIN equipment_unit u ON u.unit_id = vo.unit_id
        WHERE vo.owner_id = %s
          AND NOT EXISTS (SELECT 1 FROM sale_listing s
                          WHERE s.unit_id = vo.unit_id AND s.status IN ('ACTIVE','RESERVED'))
        ORDER BY vo.serial_no""", (uid,)))


@app.post("/api/sell")
def sell():
    """body: {seller_id, unit_id, price, description}"""
    b = request.get_json(force=True)
    try:
        price = float(b.get("price"))
    except (TypeError, ValueError):
        return jsonify(error="Enter a price"), 400
    if price < 0:
        return jsonify(error="The price cannot be negative"), 400
    row = run("SELECT fn_create_listing(%s, %s, %s, %s) AS listing_id",
              (b["seller_id"], b["unit_id"], price, clean(b.get("description"))))
    return jsonify(row[0]), 201


@app.post("/api/buy")
def buy():
    """body: {listing_id, buyer_id}"""
    b = request.get_json(force=True)
    row = run("SELECT fn_complete_purchase(%s, %s) AS purchase_id", (b["listing_id"], b["buyer_id"]))
    return jsonify(row[0]), 201


@app.get("/api/my/reviews")
def my_reviews():
    """People I have dealt with, and the rating I already gave them."""
    uid = request.args.get("user_id", type=int)
    return jsonify(query("""
        SELECT d.other_id AS user_id,
               a.fname || COALESCE(' ' || a.lname, '') AS name,
               r.rating, r.comment
        FROM v_dealings d
        JOIN users a ON a.user_id = d.other_id
        LEFT JOIN review r ON r.reviewer_id = d.person_id AND r.reviewee_id = d.other_id
        WHERE d.person_id = %s
        ORDER BY a.fname""", (uid,)))


@app.post("/api/review")
def review():
    """body: {reviewer_id, reviewee_id, rating, comment}"""
    b = request.get_json(force=True)
    run("SELECT fn_add_review(%s, %s, %s, %s)",
        (b["reviewer_id"], b["reviewee_id"], int(b["rating"]), clean(b.get("comment"))))
    return jsonify(ok=True)


@app.get("/api/my/requests")
def my_requests():
    """/api/my/requests?user_id=2 -> what I asked for, and what others asked me for"""
    uid = request.args.get("user_id", type=int)
    mine = query("""
        SELECT r.request_id, u.serial_no, e.name AS equipment, r.required_from, r.required_until,
               r.status, o.fname AS owner_name
        FROM lending_request r
        JOIN equipment_unit u ON u.unit_id = r.unit_id
        JOIN equipment e ON e.equipment_id = u.equipment_id
        JOIN v_current_ownership vo ON vo.unit_id = u.unit_id
        JOIN users o ON o.user_id = vo.owner_id
        WHERE r.borrower_id = %s AND r.purpose IS DISTINCT FROM 'Seed history'
        ORDER BY r.request_date DESC""", (uid,))
    incoming = query("""
        SELECT r.request_id, u.serial_no, e.name AS equipment, r.required_from, r.required_until,
               r.status, b.fname || COALESCE(' ' || b.lname, '') AS borrower, r.purpose,
               r.borrower_id, vr.avg_rating, COALESCE(vr.review_count, 0) AS review_count,
               -- the borrower's track record: loans finished, and how many came back late
               (SELECT COUNT(*) FROM loan l2 JOIN lending_request r2 ON r2.request_id = l2.request_id
                 WHERE r2.borrower_id = r.borrower_id AND l2.returned_at IS NOT NULL) AS loans_done,
               (SELECT COUNT(*) FROM loan l2 JOIN lending_request r2 ON r2.request_id = l2.request_id
                 WHERE r2.borrower_id = r.borrower_id AND l2.returned_at > l2.due_date) AS late_returns
        FROM lending_request r
        JOIN equipment_unit u ON u.unit_id = r.unit_id
        JOIN equipment e ON e.equipment_id = u.equipment_id
        JOIN v_current_ownership vo ON vo.unit_id = u.unit_id
        JOIN users b ON b.user_id = r.borrower_id
        LEFT JOIN v_user_rating vr ON vr.user_id = r.borrower_id
        WHERE vo.owner_id = %s AND r.status IN ('PENDING','APPROVED')
          AND r.purpose IS DISTINCT FROM 'Seed history'
          AND NOT EXISTS (SELECT 1 FROM loan l WHERE l.request_id = r.request_id)
        ORDER BY r.request_date DESC""", (uid,))
    return jsonify(mine=mine, incoming=incoming)


# ---------- smart search: Gemini picks the project type ----------

KEYWORDS = {   # offline fallback, used when Gemini cannot be reached
    "Drone": ["drone", "quadcopter", "uav", "flight", "propeller", "fly"],
    "IoT": ["iot", "sensor", "esp32", "weather", "smart home", "temperature", "wifi", "monitor", "fire", "smoke", "alarm", "detector", "gas", "humidity"],
    "Machine Learning": ["machine learning", "ml", "ai", "neural", "model", "training", "vision", "classifier", "gpu",
                         "object detection", "detection", "yolo", "opencv", "image", "deep learning", "recognition",
                         "tensorflow", "pytorch", "nlp", "face", "dataset", "cnn"],
    "Photography": ["photo", "camera", "video", "film", "lens", "tripod", "shoot", "fest"],
    "Robotics": ["robot", "arduino", "line follow", "servo", "motor", "obstacle", "rover", "arm"],
}


def pick_with_gemini(text, types, catalog):
    """Ask Gemini for the project type AND the parts this project needs.
    Gemini may only answer with names from OUR lists. Returns (project_type, parts)."""
    key = os.getenv("GEMINI_API_KEY")
    if not key:
        raise RuntimeError("No GEMINI_API_KEY in .env")
    url = ("https://generativelanguage.googleapis.com/v1beta/models/"
           + os.getenv("GEMINI_MODEL", "gemini-3.1-flash-lite") + ":generateContent")
    config = {
        "temperature": 0,
        "responseMimeType": "application/json",
        "responseSchema": {
            "type": "OBJECT", "required": ["project_type", "parts"],
            "properties": {
                "project_type": {"type": "STRING", "enum": types + ["none"]},
                "parts": {"type": "ARRAY", "items": {
                    "type": "OBJECT", "required": ["equipment", "quantity", "reason"],
                    "properties": {"equipment": {"type": "STRING", "enum": catalog},
                                   "quantity": {"type": "INTEGER"},
                                   "reason": {"type": "STRING"}}}},
            }},
    }
    prompt = ("A student describes what they want to build. Choose the single best matching "
              "project type, or none if nothing fits. Then list ONLY the equipment from the allowed "
              "list that this exact project really needs (3 to 6 items, no unrelated items, empty list "
              "if nothing fits). These are college engineering projects built with a computer or "
              "microcontroller board, sensors and wiring. Prefer boards, sensors and electronics (for "
              "example an ultrasonic sensor to detect objects or measure distance). Choose camera or "
              "photography gear ONLY if the student clearly talks about photography or video. "
              "Give a reason of at most 8 words for each.\n\n"
              f"Student: {text}")

    def ask(generation_config):
        body = {"contents": [{"parts": [{"text": prompt}]}], "generationConfig": generation_config}
        req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json", "x-goog-api-key": key})
        for attempt in range(2):   # Gemini is sometimes busy (503) or slow: try twice
            try:
                with urllib.request.urlopen(req, timeout=10) as resp:
                    return json.load(resp)
            except urllib.error.HTTPError as e:
                if e.code not in (429, 500, 503) or attempt == 1:
                    raise
            except (TimeoutError, urllib.error.URLError):
                if attempt == 1:
                    raise
            time.sleep(1)

    model = os.getenv("GEMINI_MODEL", "gemini-3.1-flash-lite")
    # each model family switches thinking off in its own way; thinking is what makes answers slow
    think = {"thinkingBudget": 0} if "2.5" in model else {"thinkingLevel": "minimal"}
    config["maxOutputTokens"] = 700   # the answer is short, so do not let it ramble
    try:   # first try: ask the model to think as little as possible (fast)
        data = ask({**config, "thinkingConfig": think})
    except urllib.error.HTTPError as e:
        if e.code != 400:
            raise
        data = ask(config)   # this model does not know that setting: ask without it
    answer = json.loads(data["candidates"][0]["content"]["parts"][0]["text"])
    project = answer.get("project_type")
    parts, seen = [], set()
    for p in answer.get("parts", []):   # never trust the AI: keep only real catalog names
        name = p.get("equipment")
        if name in catalog and name not in seen:
            seen.add(name)
            parts.append({"equipment": name, "quantity": min(max(int(p.get("quantity") or 1), 1), 4),
                          "reason": str(p.get("reason") or "")[:80]})
    return (project if project in types else None), parts[:6]


def stock_for(parts):
    """Real stock, price and borrow counts for the chosen parts, straight from the database."""
    rows = query("""
        SELECT e.name AS equipment,
               COUNT(u.unit_id) FILTER (WHERE u.status = 'AVAILABLE') AS units_available,
               MIN(u.rent_per_day) FILTER (WHERE u.status = 'AVAILABLE') AS cheapest_rent,
               (SELECT COUNT(*) FROM loan l
                  JOIN lending_request r ON r.request_id = l.request_id
                  JOIN equipment_unit  x ON x.unit_id    = r.unit_id
                 WHERE x.equipment_id = e.equipment_id) AS times_borrowed
        FROM equipment e
        LEFT JOIN equipment_unit u ON u.equipment_id = e.equipment_id
        WHERE e.name = ANY(%s)
        GROUP BY e.equipment_id, e.name""", ([p["equipment"] for p in parts],))
    by_name = {r["equipment"]: r for r in rows}
    return [{**by_name[p["equipment"]], "qty_needed": p["quantity"], "reason": p["reason"]} for p in parts]


def pick_with_keywords(text, types):
    low = text.lower()
    scores = {t: sum(1 for w in KEYWORDS.get(t, []) if w in low) for t in types}
    best = max(scores, key=scores.get) if scores else None
    return best if best and scores[best] > 0 else None


SMART_CACHE = {}   # same text asked again -> instant answer (also keeps the demo fast)


@app.get("/api/smart")
def smart():
    """/api/smart?text=I want to build a line following robot -> {project, source}"""
    text = (request.args.get("text") or "").strip()
    if not text:
        return jsonify(error="Describe your project first"), 400
    types = [r["type_name"] for r in query("SELECT type_name FROM project_type ORDER BY type_name")]
    try:
        catalog = [r["name"] for r in query("SELECT name FROM equipment ORDER BY name")]
        key = text.lower()
        if key not in SMART_CACHE:
            SMART_CACHE[key] = pick_with_gemini(text, types, catalog)
        project, parts = SMART_CACHE[key]
        return jsonify(project=project, source="gemini", parts=stock_for(parts) if parts else [])
    except Exception as e:   # no key, no internet, quota, bad answer: use keywords instead
        reason = f"{type(e).__name__}: {e}"
        if isinstance(e, urllib.error.HTTPError):   # Google explains what is wrong in the reply body
            try:
                reason = "HTTP %s: %s" % (e.code, json.load(e)["error"]["message"])
            except Exception:
                reason = f"HTTP {e.code}"
        reason = reason.replace(os.getenv("GEMINI_API_KEY") or "<none>", "[key]")[:200]
        print("Gemini unavailable:", reason)
        return jsonify(project=pick_with_keywords(text, types), source="keywords", reason=reason)


# ---------- search and recommendations ----------

@app.get("/api/equipment")
def search_equipment():
    """/api/equipment?category=Electronics&max_rent=20&min_condition=GOOD&from=2026-12-01&until=2026-12-05"""
    a = request.args
    rows = query(
        "SELECT * FROM fn_search_equipment(%s, %s::numeric, %s, %s::date, %s::date)",
        (clean(a.get("category")), clean(a.get("max_rent")),
         clean(a.get("min_condition")), clean(a.get("from")), clean(a.get("until"))))
    return jsonify(rows)


@app.get("/api/suggest")
def suggest():
    """/api/suggest?project=iot"""
    project = request.args.get("project", "")
    return jsonify(query("SELECT * FROM fn_equipment_for_project(%s)", (project,)))


@app.get("/api/also-borrowed/<int:equipment_id>")
def also_borrowed(equipment_id):
    return jsonify(query("SELECT * FROM fn_also_borrowed(%s)", (equipment_id,)))


# ---------- history and reports ----------

@app.get("/api/unit/<int:unit_id>/history")
def unit_history(unit_id):
    return jsonify(query(
        "SELECT event_date, event_type, details FROM v_unit_timeline "
        "WHERE unit_id = %s ORDER BY event_date", (unit_id,)))


# ---------- reports : the queries an examiner is likely to ask ----------
REPORTS = {
    "users": ("All students (admin)", """SELECT user_id, usn, fname || ' ' || COALESCE(lname, '') AS name,
       email, phone, role, d.dept_name AS department
FROM users u LEFT JOIN department d ON d.dept_id = u.dept_id
ORDER BY user_id"""),
    "all_loans": ("Every loan (admin)", """SELECT l.loan_id, u.serial_no AS item, e.name AS equipment,
       b.fname || ' ' || b.lname AS borrower, l.issued_at, l.due_date,
       COALESCE(l.returned_at::text, 'still out') AS returned,
       l.rent_charge + l.late_fee_charge - l.late_fee_waived + l.damage_charge AS billed,
       l.amount_paid AS paid
FROM loan l
JOIN lending_request r ON r.request_id = l.request_id
JOIN equipment_unit  u ON u.unit_id = r.unit_id
JOIN equipment       e ON e.equipment_id = u.equipment_id
JOIN users           b ON b.user_id = r.borrower_id
ORDER BY l.loan_id DESC"""),
    "activity": ("Activity log, latest 50 (admin)", """SELECT log_id, logged_at, user_id, action, entity, entity_id, details
FROM activity_log ORDER BY log_id DESC LIMIT 50"""),
    "lent_out": ("All items lent out right now", """SELECT u.serial_no AS item, e.name AS equipment,
       b.fname || ' ' || b.lname AS borrower, l.issued_at, l.due_date,
       GREATEST(CURRENT_DATE - l.due_date, 0) AS days_late
FROM loan l
JOIN lending_request r ON r.request_id = l.request_id
JOIN equipment_unit  u ON u.unit_id = r.unit_id
JOIN equipment       e ON e.equipment_id = u.equipment_id
JOIN users           b ON b.user_id = r.borrower_id
WHERE l.returned_at IS NULL
ORDER BY l.due_date"""),
    "booked": ("Booked, waiting for hand over", """SELECT u.serial_no AS item, e.name AS equipment,
       b.fname || ' ' || COALESCE(b.lname, '') AS borrower,
       ow.fname || ' ' || COALESCE(ow.lname, '') AS owner,
       r.required_from AS booked_from, r.required_until AS booked_until,
       CASE WHEN r.required_from <= CURRENT_DATE THEN 'should be handed over now'
            ELSE 'starts in ' || (r.required_from - CURRENT_DATE) || ' day(s)' END AS note
FROM lending_request r
JOIN equipment_unit  u  ON u.unit_id = r.unit_id
JOIN equipment       e  ON e.equipment_id = u.equipment_id
JOIN users           b  ON b.user_id = r.borrower_id
JOIN ownership       o  ON o.unit_id = u.unit_id AND o.end_date IS NULL
JOIN users           ow ON ow.user_id = o.owner_id
WHERE r.status = 'APPROVED'
  AND NOT EXISTS (SELECT 1 FROM loan l WHERE l.request_id = r.request_id)
ORDER BY r.required_from"""),
    "who_borrowed": ("Who borrowed what item", """SELECT b.fname || ' ' || b.lname AS borrower,
       u.serial_no AS item, e.name AS equipment, l.issued_at,
       COALESCE(l.returned_at::text, 'still out') AS returned
FROM loan l
JOIN lending_request r ON r.request_id = l.request_id
JOIN equipment_unit  u ON u.unit_id = r.unit_id
JOIN equipment       e ON e.equipment_id = u.equipment_id
JOIN users           b ON b.user_id = r.borrower_id
ORDER BY l.issued_at DESC, borrower
LIMIT 50"""),
    "most_borrowed": ("Most borrowed equipment", """SELECT e.name AS equipment, COUNT(l.loan_id) AS times_borrowed
FROM equipment e
JOIN equipment_unit  u ON u.equipment_id = e.equipment_id
JOIN lending_request r ON r.unit_id = u.unit_id
JOIN loan            l ON l.request_id = r.request_id
GROUP BY e.name
ORDER BY times_borrowed DESC, e.name
LIMIT 10"""),
    "never_borrowed": ("Items nobody has borrowed yet", """SELECT u.serial_no AS item, e.name AS equipment, u.status
FROM equipment_unit u
JOIN equipment e ON e.equipment_id = u.equipment_id
WHERE NOT EXISTS (SELECT 1 FROM lending_request r
                  JOIN loan l ON l.request_id = r.request_id
                  WHERE r.unit_id = u.unit_id)
ORDER BY u.serial_no"""),
    "earnings": ("Rent earned by each owner", """SELECT o.fname || ' ' || o.lname AS owner,
       COUNT(l.loan_id) AS loans, SUM(l.rent_charge + l.late_fee_charge - l.late_fee_waived) AS earned
FROM loan l
JOIN lending_request r ON r.request_id = l.request_id
JOIN users           o ON o.user_id = fn_owner_at(r.unit_id, r.request_date)
WHERE l.returned_at IS NOT NULL
GROUP BY o.user_id, o.fname, o.lname
ORDER BY earned DESC"""),
    "ratings": ("Average rating of each student", """SELECT student, review_count, avg_rating
FROM v_user_rating
WHERE review_count > 0
ORDER BY avg_rating DESC, review_count DESC"""),
    "dues": ("Money still owed", """SELECT serial_no AS item, borrower, total_due
FROM v_dues
ORDER BY total_due DESC"""),
}


@app.get("/api/reports")
def report_list():
    admin = session.get("role") == "ADMIN"
    return jsonify([{"key": k, "title": v[0]} for k, v in REPORTS.items()
                    if admin or k not in ADMIN_ONLY_REPORTS])


@app.get("/api/report/<key>")
def report(key):
    """Runs one saved query and sends back its SQL text, columns and rows."""
    if key not in REPORTS:
        return jsonify(error="Unknown report"), 404
    if key in ADMIN_ONLY_REPORTS and session.get("role") != "ADMIN":
        return jsonify(error="Only the admin can open this report."), 403
    title, sql = REPORTS[key]
    rows = query(sql)
    return jsonify(title=title, sql=sql, columns=list(rows[0].keys()) if rows else [], rows=rows)


@app.get("/api/overdue")
def overdue():
    uid = request.args.get("user_id", type=int)
    if not uid:
        return jsonify([])
    if session.get("role") == "ADMIN":
        return jsonify(query("SELECT v.*, false AS i_am_borrower FROM v_overdue_loans v ORDER BY v.days_late DESC"))
    # only loans where I am the borrower, or I own the item
    return jsonify(query("""
        SELECT v.*, (v.borrower_id = %s) AS i_am_borrower
        FROM v_overdue_loans v
        JOIN loan l ON l.loan_id = v.loan_id
        JOIN lending_request r ON r.request_id = l.request_id
        WHERE v.borrower_id = %s OR fn_owner_at(r.unit_id, r.request_date) = %s
        ORDER BY v.days_late DESC""", (uid, uid, uid)))


setup_login()

# On the hosted site ADMIN_PASSWORD is set in the hosting settings, so the public
# site does not use the default admin password. On a laptop it is not set: no change.
if os.getenv("ADMIN_PASSWORD"):
    run("UPDATE users SET password_hash = %s WHERE role = 'ADMIN'",
        (generate_password_hash(os.environ["ADMIN_PASSWORD"]),))

if __name__ == "__main__":
    app.run(debug=True)
