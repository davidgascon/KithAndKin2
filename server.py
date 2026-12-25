"""Kith & Kin: birthdays, anniversaries and gifts for family and friends.

Python standard library only. Data lives in one SQLite file in DATA_DIR.
"""
import hashlib
import hmac
import json
import os
import re
import secrets
import signal
import sqlite3
import tempfile
import threading
import time
from http import HTTPStatus
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("DATA_DIR", ROOT / "data"))
DB = DATA / "kith.db"
CODE = os.environ.get("ACCESS_CODE", "").strip() or "4321"
PORT = int(os.environ.get("LISTEN_PORT", "8080"))
SESSION_DAYS = 90
MAX_BODY = 64 * 1024
MAX_SHARED_WISHES = 200

STATIC = {
    "app.js": "text/javascript; charset=utf-8",
    "app.css": "text/css; charset=utf-8",
    "icon.svg": "image/svg+xml",
    "icon-180.png": "image/png",
    "icon-512.png": "image/png",
    "manifest.webmanifest": "application/manifest+json",
    "bitter.woff": "font/woff",
    "fira-400.woff": "font/woff",
    "fira-600.woff": "font/woff",
}

SCHEMA = """
CREATE TABLE IF NOT EXISTS people (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  circle TEXT NOT NULL DEFAULT 'family', relation TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '', share_token TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS details (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  label TEXT NOT NULL, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS dates (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
  month INTEGER NOT NULL, day INTEGER NOT NULL, year INTEGER,
  yearly INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS date_people (
  date_id INTEGER NOT NULL REFERENCES dates(id) ON DELETE CASCADE,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  PRIMARY KEY (date_id, person_id));
CREATE TABLE IF NOT EXISTS wishes (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  title TEXT NOT NULL, url TEXT NOT NULL DEFAULT '', price INTEGER,
  notes TEXT NOT NULL DEFAULT '', added TEXT NOT NULL DEFAULT (date('now')));
CREATE TABLE IF NOT EXISTS gifts (
  id INTEGER PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  direction TEXT NOT NULL, title TEXT NOT NULL,
  occasion TEXT NOT NULL DEFAULT 'Christmas', year INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'idea', thanked INTEGER NOT NULL DEFAULT 0,
  price INTEGER, url TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '',
  wish_id INTEGER REFERENCES wishes(id) ON DELETE SET NULL);
"""


class Bad(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def connect():
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys=ON")
    return con


class Db:
    """One connection per request: commit on success, roll back on error."""

    def __enter__(self):
        self.con = connect()
        return self.con

    def __exit__(self, kind, *_):
        try:
            self.con.rollback() if kind else self.con.commit()
        finally:
            self.con.close()


# ---------- input checks ----------

def text(d, key, limit=200, required=False):
    v = d.get(key) or ""
    if not isinstance(v, str):
        raise Bad(f"{key} must be text")
    v = v.strip()
    if required and not v:
        raise Bad(f"Enter a {key}")
    if len(v) > limit:
        raise Bad(f"Keep {key} under {limit} characters")
    return v


def whole(d, key, low, high, optional=False):
    v = d.get(key)
    if v is None and optional:
        return None
    if type(v) is not int or not low <= v <= high:
        raise Bad(f"{key.capitalize()} must be between {low} and {high}")
    return v


def choice(d, key, options):
    v = d.get(key)
    if v not in options:
        raise Bad(f"{key} must be one of: {', '.join(options)}")
    return v


def link(d):
    v = text(d, "url", 2000)
    if v and not re.match(r"https?://", v, re.I):
        if re.match(r"[a-z][a-z0-9+.-]*:(?!\d)", v, re.I):
            raise Bad("Links must start with http:// or https://")
        v = "https://" + v
    return v


def person_ref(con, value):
    if type(value) is not int or not con.execute(
            "SELECT 1 FROM people WHERE id=?", (value,)).fetchone():
        raise Bad("Choose a person")
    return value


def clean_people(con, d):
    return {"name": text(d, "name", 100, True),
            "circle": choice(d, "circle", ("family", "friends")),
            "relation": text(d, "relation", 100), "notes": text(d, "notes", 4000)}


def clean_dates(con, d):
    kind = choice(d, "kind", ("birthday", "anniversary", "other"))
    month = whole(d, "month", 1, 12)
    year = whole(d, "year", 1800, 2200, True)
    leap = year is None or (year % 4 == 0 and (year % 100 != 0 or year % 400 == 0))
    longest = (29 if leap else 28) if month == 2 else 30 if month in (4, 6, 9, 11) else 31
    yearly = 1 if kind != "other" or d.get("yearly") else 0
    if not yearly and year is None:
        raise Bad("A one-time date needs a year")
    return {"kind": kind, "title": text(d, "title", 200, kind == "other"),
            "month": month, "day": whole(d, "day", 1, longest), "year": year,
            "yearly": yearly}


def clean_details(con, d):
    return {"person_id": person_ref(con, d.get("person_id")),
            "label": text(d, "label", 60, True), "value": text(d, "value", 2000, True)}


def clean_wishes(con, d):
    return {"person_id": person_ref(con, d.get("person_id")), **wish_fields(d)}


def wish_fields(d):
    return {"title": text(d, "title", 200, True), "url": link(d),
            "price": whole(d, "price", 0, 10**9, True), "notes": text(d, "notes", 1000)}


def clean_gifts(con, d):
    person = person_ref(con, d.get("person_id"))
    direction = choice(d, "direction", ("given", "received"))
    wish = d.get("wish_id") if direction == "given" else None
    # The wish may have been removed from their list in the meantime.
    if wish is not None and (type(wish) is not int or not con.execute(
            "SELECT 1 FROM wishes WHERE id=? AND person_id=?", (wish, person)).fetchone()):
        wish = None
    return {"person_id": person, "direction": direction,
            "title": text(d, "title", 200, True),
            "occasion": text(d, "occasion", 60, True),
            "year": whole(d, "year", 1900, 2200),
            "status": choice(d, "status", ("idea", "bought", "wrapped", "given"))
            if direction == "given" else "given",
            "thanked": 1 if direction == "received" and d.get("thanked") else 0,
            "price": whole(d, "price", 0, 10**9, True), "url": link(d),
            "notes": text(d, "notes", 1000), "wish_id": wish}


TABLES = {"people": clean_people, "details": clean_details, "dates": clean_dates,
          "wishes": clean_wishes, "gifts": clean_gifts}


def save(con, table, d, row_id=None):
    row = TABLES[table](con, d)
    people = None
    if table == "dates":
        people = d.get("people")
        if not isinstance(people, list) or not people:
            raise Bad("Choose at least one person")
        people = {person_ref(con, p) for p in people}
    # Table and column names come from the code above, never from the request.
    if row_id is None:
        row_id = con.execute(
            f"INSERT INTO {table} ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
            tuple(row.values())).lastrowid
    elif not con.execute(
            f"UPDATE {table} SET {','.join(k + '=?' for k in row)} WHERE id=?",
            (*row.values(), row_id)).rowcount:
        raise Bad("That entry no longer exists", 404)
    if people is not None:
        con.execute("DELETE FROM date_people WHERE date_id=?", (row_id,))
        con.executemany("INSERT INTO date_people VALUES (?,?)",
                        [(row_id, p) for p in people])
    return {"id": row_id}


def state(con):
    out = {t: [dict(r) for r in con.execute(f"SELECT * FROM {t} ORDER BY id")]
           for t in TABLES}
    linked = {}
    for r in con.execute("SELECT * FROM date_people ORDER BY person_id"):
        linked.setdefault(r["date_id"], []).append(r["person_id"])
    for d in out["dates"]:
        d["people"] = linked.get(d["id"], [])
    out["default_code"] = CODE == "4321"
    return out


# ---------- access code ----------

class Throttle:
    """Five wrong codes from one address start a wait that doubles to 15 minutes."""

    def __init__(self):
        self.lock = threading.Lock()
        self.seen = {}

    def wait(self, ip):
        with self.lock:
            return max(0, int(self.seen.get(ip, (0, 0))[1] - time.time() + 0.999))

    def miss(self, ip):
        with self.lock:
            now = time.time()
            self.seen = {k: v for k, v in self.seen.items() if now - v[1] < 86400}
            n = self.seen.get(ip, (0, 0))[0] + 1
            pause = min(900, 30 * 2 ** (n - 5)) if n >= 5 else 0
            self.seen[ip] = (n, now + pause)

    def clear(self, ip):
        with self.lock:
            self.seen.pop(ip, None)


throttle = Throttle()
session_key = b""


def load_key():
    """Sessions are signed with a stored secret plus the code, so changing the
    code signs every device out."""
    path = DATA / "session.key"
    if not path.exists():
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(secrets.token_bytes(32))
    return hmac.new(path.read_bytes(), CODE.encode(), hashlib.sha256).digest()


def sign(expires):
    return hmac.new(session_key, str(expires).encode(), hashlib.sha256).hexdigest()


def session_ok(cookie):
    m = re.fullmatch(r"(\d{1,12})\.([0-9a-f]{64})", cookie or "")
    return bool(m and int(m[1]) > time.time()
                and hmac.compare_digest(sign(int(m[1])), m[2]))


# ---------- http ----------

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "kith"
    sys_version = ""
    timeout = 30

    def do_GET(self):
        self.handle_request()

    do_POST = do_PUT = do_DELETE = do_GET

    def handle_request(self):
        try:
            self.body = self.read_body()
            self.route(self.command, self.path.split("?")[0])
        except Bad as e:
            body = {"error": str(e)}
            if e.status == 401:  # lets phones show a number pad only when it's enough
                body["digits"] = CODE.isdecimal()
            self.reply(body, e.status)
        except (BrokenPipeError, ConnectionResetError, TimeoutError):
            self.close_connection = True
        except Exception as e:  # keep serving, log the cause
            self.log_error("error: %r", e)
            self.reply({"error": "Something went wrong on the server. Check its log."}, 500)

    def read_body(self):
        try:
            size = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            size = -1
        if size < 0 or size > MAX_BODY or self.headers.get("Transfer-Encoding"):
            self.close_connection = True
            raise Bad("That request is too large", 413)
        return self.rfile.read(size)

    def json(self):
        # Requiring JSON also stops other sites from posting forms here.
        if self.headers.get_content_type() != "application/json":
            raise Bad("Send JSON", 415)
        try:
            d = json.loads(self.body)
        except ValueError:
            raise Bad("Send valid JSON")
        if not isinstance(d, dict):
            raise Bad("Send a JSON object")
        return d

    def reply(self, body, status=200, kind="application/json", headers=()):
        raw = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; base-uri 'none'; form-action 'self'; "
                         "frame-ancestors 'self'")
        names = [h[0] for h in headers]
        if "Cache-Control" not in names:
            self.send_header("Cache-Control", "no-store")
        for k, v in headers:
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(raw)

    def signed_in(self):
        try:
            c = SimpleCookie(self.headers.get("Cookie", "")).get("kith")
        except CookieError:
            return False
        return session_ok(c.value if c else "")

    def cookie(self, value, age):
        secure = "; Secure" if self.headers.get("X-Forwarded-Proto") == "https" else ""
        return ("Set-Cookie", f"kith={value}; Path=/; Max-Age={age}; HttpOnly; SameSite=Lax{secure}")

    def route(self, method, path):
        if method == "GET":
            if path == "/" or re.fullmatch(r"/list/[\w-]{20,64}", path):
                return self.reply((ROOT / "static/index.html").read_bytes(),
                                  kind="text/html; charset=utf-8")
            if path == "/healthz":
                with Db() as con:
                    con.execute("SELECT 1 FROM people LIMIT 1").fetchone()
                return self.reply({"ok": True})
            name = path.removeprefix("/static/")
            if path.startswith("/static/") and name in STATIC:
                return self.reply((ROOT / "static" / name).read_bytes(), kind=STATIC[name],
                                  headers=[("Cache-Control", "no-cache" if name.startswith("app")
                                            else "max-age=604800")])
        if m := re.fullmatch(r"/api/list/([\w-]{20,64})(?:/(\d{1,15}))?", path):
            return self.shared_list(method, m[1], m[2])
        if (method, path) == ("POST", "/api/enter"):
            return self.enter()
        if not path.startswith("/api/"):
            raise Bad("Page not found", 404)
        if not self.signed_in():
            raise Bad("Enter the code to continue", 401)
        if (method, path) == ("POST", "/api/leave"):
            return self.reply({"ok": True}, headers=[self.cookie("", 0)])
        if (method, path) == ("GET", "/api/backup"):
            return self.backup()
        with Db() as con:
            result = self.api(con, method, path)
        self.reply(result)

    def enter(self):
        ip = self.client_address[0]
        code = self.json().get("code")
        if wait := throttle.wait(ip):
            raise Bad(f"Too many wrong codes. Try again in {wait} seconds.", 429)
        if not isinstance(code, str) or not hmac.compare_digest(
                code.strip().encode(), CODE.encode()):
            throttle.miss(ip)
            raise Bad("That code isn't right. Try again.", 403)
        throttle.clear(ip)
        expires = int(time.time()) + SESSION_DAYS * 86400
        self.reply({"ok": True}, headers=[
            self.cookie(f"{expires}.{sign(expires)}", SESSION_DAYS * 86400)])

    def api(self, con, method, path):
        if (method, path) == ("GET", "/api/state"):
            return state(con)
        if m := re.fullmatch(r"/api/people/(\d{1,15})/share", path):
            if method not in ("POST", "DELETE"):
                raise Bad("Not allowed", 405)
            token = secrets.token_urlsafe(18) if method == "POST" else None
            if not con.execute("UPDATE people SET share_token=? WHERE id=?",
                               (token, int(m[1]))).rowcount:
                raise Bad("That person no longer exists", 404)
            return {"token": token}
        m = re.fullmatch(r"/api/(people|details|dates|wishes|gifts)(?:/(\d{1,15}))?", path)
        if not m:
            raise Bad("Not found", 404)
        table, row_id = m[1], int(m[2]) if m[2] else None
        if method == "POST" and row_id is None:
            return save(con, table, self.json())
        if method == "PUT" and row_id is not None:
            return save(con, table, self.json(), row_id)
        if method == "DELETE" and row_id is not None:
            con.execute(f"DELETE FROM {table} WHERE id=?", (row_id,))
            if table == "people":  # drop dates that belonged only to them
                con.execute("DELETE FROM dates WHERE id NOT IN (SELECT date_id FROM date_people)")
            return {"ok": True}
        raise Bad("Not allowed", 405)

    def shared_list(self, method, token, wish_id):
        """What one person sees through their own link: their name and their
        list. Gifts, prices paid and claimed items are never included."""
        with Db() as con:
            p = con.execute("SELECT id, name FROM people WHERE share_token=?",
                            (token,)).fetchone()
            if not p:
                raise Bad("This link has been turned off. Ask for a new one.", 404)
            if method == "POST" and not wish_id:
                n = con.execute("SELECT count(*) FROM wishes WHERE person_id=?",
                                (p["id"],)).fetchone()[0]
                if n >= MAX_SHARED_WISHES:
                    raise Bad("This list is full. Remove something first.")
                save(con, "wishes", {**self.json(), "person_id": p["id"]})
            elif method == "DELETE" and wish_id:
                con.execute("DELETE FROM wishes WHERE id=? AND person_id=?",
                            (int(wish_id), p["id"]))
            elif method != "GET" or wish_id:
                raise Bad("Not allowed", 405)
            result = {"name": p["name"], "wishes": [dict(r) for r in con.execute(
                "SELECT id, title, url, price, notes FROM wishes WHERE person_id=? ORDER BY id",
                (p["id"],))]}
        self.reply(result)

    def backup(self):
        with tempfile.TemporaryDirectory(dir=DATA) as tmp:
            copy = Path(tmp) / "copy.db"
            con = connect()
            try:
                con.execute("VACUUM INTO ?", (str(copy),))
            finally:
                con.close()
            raw = copy.read_bytes()
        name = time.strftime("kith-backup-%Y-%m-%d.db")
        self.reply(raw, kind="application/octet-stream",
                   headers=[("Content-Disposition", f'attachment; filename="{name}"')])

    def log_message(self, fmt, *args):
        line = fmt % args
        if "/healthz" not in line:
            # Share links work without the code, so keep them out of the log.
            line = re.sub(r"(/list/)[\w-]+", r"\1***", line)
            print(time.strftime("%F %T"), self.client_address[0], line, flush=True)


def main():
    global session_key
    DATA.mkdir(parents=True, exist_ok=True)
    con = connect()
    con.execute("PRAGMA journal_mode=WAL")
    con.executescript(SCHEMA)
    con.close()
    session_key = load_key()
    ThreadingHTTPServer.daemon_threads = True
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown).start())
    print(f"Kith & Kin listening on port {PORT}", flush=True)
    if CODE == "4321":
        print("Using the default code 4321. Set ACCESS_CODE to change it.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
