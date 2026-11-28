"""
Authentication, user registration, legacy account claiming, and session/API-token
management for IIDX.DOG.

Uses Python 3.12 stdlib (hashlib.scrypt + secrets + hmac) — zero external dependencies.
"""

import hashlib
import hmac
import re
import secrets
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

from fastapi import HTTPException, Request, Response

SESSION_COOKIE_NAME = "iidx_session"
SESSION_TTL_DAYS = 30

EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")
USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{3,24}$")
IIDX_ID_RE = re.compile(r"^\d{4}-?\d{4}$")


def hash_password(password: str) -> str:
    """Hash a password with scrypt + 16-byte random salt."""
    salt = secrets.token_bytes(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
    return f"scrypt${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    """Verify a plaintext password against a stored scrypt hash."""
    if not stored_hash or not stored_hash.startswith("scrypt$"):
        return False
    parts = stored_hash.split("$")
    if len(parts) != 3:
        return False
    try:
        salt = bytes.fromhex(parts[1])
        expected = bytes.fromhex(parts[2])
        dk = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32)
        return hmac.compare_digest(dk, expected)
    except Exception:
        return False


def generate_api_token() -> str:
    return "iidx_" + secrets.token_urlsafe(32)


def normalize_iidx_id(raw: Optional[str]) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    if not IIDX_ID_RE.match(s):
        raise HTTPException(status_code=400, detail="IIDX ID 格式应为 8 位数字（例如 1234-5678）")
    digits = s.replace("-", "")
    return f"{digits[:4]}-{digits[4:]}"


def validate_registration_fields(
    email: str,
    username: str,
    dj_name: str,
    password: str,
    iidx_id: Optional[str] = None,
) -> Dict[str, str]:
    email_clean = (email or "").strip().lower()
    username_clean = (username or "").strip()
    dj_clean = (dj_name or "").strip()
    pw = password or ""

    if not email_clean or not EMAIL_RE.match(email_clean):
        raise HTTPException(status_code=400, detail="请输入有效的邮箱地址")
    if not username_clean or not USERNAME_RE.match(username_clean):
        raise HTTPException(status_code=400, detail="用户名需为 3~24 位字母、数字、下划线或点号")
    if not dj_clean or len(dj_clean) > 16:
        raise HTTPException(status_code=400, detail="DJ NAME 需为 1~16 位字符")
    if len(pw) < 6:
        raise HTTPException(status_code=400, detail="密码至少需要 6 位")

    iidx_clean = normalize_iidx_id(iidx_id)
    return {
        "email": email_clean,
        "username": username_clean,
        "dj_name": dj_clean,
        "password": pw,
        "iidx_id": iidx_clean,
    }


def ensure_auth_schema(db_path: str) -> None:
    """Safely migrate `users` table and create `user_sessions` without losing existing data."""
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()

    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            dj_name TEXT UNIQUE NOT NULL COLLATE NOCASE,
            pin TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
        """
    )

    existing_cols = {row[1] for row in cur.execute("PRAGMA table_info(users)").fetchall()}
    migrations = [
        ("username", "TEXT DEFAULT ''"),
        ("email", "TEXT DEFAULT ''"),
        ("password_hash", "TEXT DEFAULT ''"),
        ("iidx_id", "TEXT DEFAULT ''"),
        ("is_admin", "INTEGER DEFAULT 0"),
        ("api_token", "TEXT DEFAULT ''"),
    ]
    for col_name, col_def in migrations:
        if col_name not in existing_cols:
            cur.execute(f"ALTER TABLE users ADD COLUMN {col_name} {col_def}")

    # Partial unique indexes (allow multiple empty strings for legacy unclaimed accounts)
    cur.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_unique "
        "ON users(username COLLATE NOCASE) WHERE username IS NOT NULL AND username != ''"
    )
    cur.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_unique "
        "ON users(email COLLATE NOCASE) WHERE email IS NOT NULL AND email != ''"
    )
    cur.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_users_api_token_unique "
        "ON users(api_token) WHERE api_token IS NOT NULL AND api_token != ''"
    )

    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS user_sessions (
            token TEXT PRIMARY KEY,
            user_id INTEGER NOT NULL,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            expires_at DATETIME NOT NULL,
            FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        )
        """
    )
    cur.execute("CREATE INDEX IF NOT EXISTS idx_user_sessions_uid ON user_sessions(user_id)")

    # Migrate legacy user id=1 (MAIN -> AdminDog, is_admin=1)
    row1 = cur.execute("SELECT id, dj_name, username, is_admin FROM users WHERE id = 1").fetchone()
    if row1:
        dj1, uname1, adm1 = row1[1], row1[2] or "", row1[3] or 0
        if dj1 and dj1.upper() == "MAIN":
            cur.execute("UPDATE users SET dj_name = 'AdminDog' WHERE id = 1")
        if not uname1:
            cur.execute("UPDATE users SET username = 'AdminDog' WHERE id = 1")
        if not adm1:
            cur.execute("UPDATE users SET is_admin = 1 WHERE id = 1")

    conn.commit()
    conn.close()


def serialize_public_user(row: Dict[str, Any]) -> Dict[str, Any]:
    """Safe public representation of a user (never exposes email, password_hash, or api_token)."""
    return {
        "id": row["id"],
        "username": row.get("username") or "",
        "dj_name": row["dj_name"],
        "iidx_id": row.get("iidx_id") or "",
        "is_admin": bool(row.get("is_admin")),
        "claimed": bool(row.get("password_hash")),
        "created_at": row.get("created_at"),
    }


def serialize_private_user(row: Dict[str, Any]) -> Dict[str, Any]:
    """Authenticated user's own profile representation (still omits password_hash)."""
    d = serialize_public_user(row)
    d["email"] = row.get("email") or ""
    d["has_api_token"] = bool(row.get("api_token"))
    return d


def create_session(conn: sqlite3.Connection, user_id: int, days: int = SESSION_TTL_DAYS) -> str:
    token = secrets.token_urlsafe(32)
    expires_at = (datetime.now(timezone.utc) + timedelta(days=days)).strftime("%Y-%m-%d %H:%M:%S")
    conn.execute(
        "INSERT INTO user_sessions (token, user_id, expires_at) VALUES (?, ?, ?)",
        (token, user_id, expires_at),
    )
    return token


def set_session_cookie(response: Response, request: Request, token: str) -> None:
    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    is_https = proto == "https"
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        secure=is_https,
        max_age=SESSION_TTL_DAYS * 86400,
        path="/",
    )


def clear_session_cookie(response: Response) -> None:
    response.delete_cookie(key=SESSION_COOKIE_NAME, path="/")


def get_current_user(request: Request, db_path: str) -> Optional[Dict[str, Any]]:
    """
    Resolve currently authenticated user from either:
      1. Authorization: Bearer <api_token or session_token>
      2. HttpOnly cookie `iidx_session`
    Returns user row dict or None.
    """
    auth_header = (request.headers.get("authorization") or "").strip()
    bearer_token = ""
    if auth_header.lower().startswith("bearer "):
        bearer_token = auth_header[7:].strip()

    cookie_token = (request.cookies.get(SESSION_COOKIE_NAME) or "").strip()

    if not bearer_token and not cookie_token:
        return None

    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        # 1. Check Bearer token (personal API token first, then session token)
        if bearer_token:
            row = conn.execute(
                "SELECT * FROM users WHERE api_token = ? AND api_token != '' LIMIT 1",
                (bearer_token,),
            ).fetchone()
            if row:
                return dict(row)
            row = conn.execute(
                """
                SELECT u.* FROM user_sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ? AND s.expires_at > datetime('now')
                LIMIT 1
                """,
                (bearer_token,),
            ).fetchone()
            if row:
                return dict(row)

        # 2. Check HttpOnly session cookie
        if cookie_token:
            row = conn.execute(
                """
                SELECT u.* FROM user_sessions s
                JOIN users u ON u.id = s.user_id
                WHERE s.token = ? AND s.expires_at > datetime('now')
                LIMIT 1
                """,
                (cookie_token,),
            ).fetchone()
            if row:
                return dict(row)
    finally:
        conn.close()

    return None


def require_auth(request: Request, db_path: str) -> Dict[str, Any]:
    user = get_current_user(request, db_path)
    if not user:
        raise HTTPException(status_code=401, detail="请先登录后再进行操作")
    return user


def require_owner_or_admin(request: Request, db_path: str, target_user_id: int) -> Dict[str, Any]:
    user = require_auth(request, db_path)
    if user["id"] != target_user_id and not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="无权修改其他玩家的数据，请先切换回你自己的账号")
    return user


def require_admin(request: Request, db_path: str) -> Dict[str, Any]:
    user = require_auth(request, db_path)
    if not user.get("is_admin"):
        raise HTTPException(status_code=403, detail="需要管理员权限")
    return user
