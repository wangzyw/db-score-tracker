#!/usr/bin/env python3
"""
IIDX Score Tracker & Scanner Backend (Battle DBR / DBM Specialized)
FastAPI server providing REST API for:
- BATTLE score saving (DBR vs DBM, Mirror configs, True Lamp evaluation)
- Song library with tags (ac_current, home_infinitas, deleted, cs_only)
- OCR recognition of result screen images
- Player score management & stats
- Static web dashboard
"""

import os
import re
import sys
import gzip
import json
import shutil
import sqlite3
import unicodedata
import cv2
import numpy as np
from datetime import datetime, timezone
from typing import Optional, List
from fastapi import FastAPI, Request, UploadFile, File, Form, Query, HTTPException, Depends
from fastapi.staticfiles import StaticFiles
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel

# Add project root to path
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.append(PROJECT_ROOT)

from core_engine.live_tracker import LiveStreamTracker
from core_engine.obs_bridge import OBSAutoBridge
from core_engine.dbm_no_ascr import ensure_schema as ensure_no_ascr_schema, normalize_ingest_ascr, public_guide_lamps
from core_engine.score_projection import ensure_normal_score_view, MANUAL_OVERRIDE
from server.auth import (
    SESSION_COOKIE_NAME,
    clear_session_cookie,
    create_session,
    ensure_auth_schema,
    generate_api_token,
    get_current_user,
    hash_password,
    normalize_iidx_id,
    require_admin,
    require_auth,
    require_owner_or_admin,
    serialize_private_user,
    serialize_public_user,
    set_session_cookie,
    validate_registration_fields,
    verify_password,
)

app = FastAPI(title="IIDX Score Scanner API", version="2.0.0")

app.add_middleware(GZipMiddleware, minimum_size=800)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

@app.middleware("http")
async def add_no_cache_headers(request, call_next):
    response = await call_next(request)
    path = request.url.path
    if path.endswith((".js", ".css", ".html")) or path == "/":
        response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
        response.headers["Pragma"] = "no-cache"
        response.headers["Expires"] = "0"
    return response

DB_PATH = os.path.join(PROJECT_ROOT, "data", "iidx_database.sqlite3")
UPLOAD_DIR = os.path.join(PROJECT_ROOT, "server", "uploads")
STATIC_DIR = os.path.join(PROJECT_ROOT, "server", "static")

os.makedirs(UPLOAD_DIR, exist_ok=True)
os.makedirs(STATIC_DIR, exist_ok=True)

live_tracker = LiveStreamTracker(DB_PATH)
obs_bridge = OBSAutoBridge(live_tracker)

def init_db():
    conn = sqlite3.connect(DB_PATH)
    ensure_no_ascr_schema(conn)
    cur = conn.cursor()
    # Create users table
    cur.execute("""
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            dj_name TEXT UNIQUE NOT NULL COLLATE NOCASE,
            pin TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
    """)
    cur.execute("INSERT OR IGNORE INTO users (id, dj_name) VALUES (1, 'MAIN')")

    # Check if columns exist in scores table, add if missing
    cur.execute("PRAGMA table_info(scores)")
    columns = [row[1] for row in cur.fetchall()]
    
    needed_cols = [
        ("battle_type", "TEXT DEFAULT 'DBM'"),
        ("mirror_type", "TEXT DEFAULT 'OFF/MIR'"),
        ("mirror_desc", "TEXT DEFAULT '右M (1P OFF / 2P MIR)'"),
        ("has_ascr", "INTEGER DEFAULT 1"),
        ("displayed_lamp", "TEXT DEFAULT 'A-CLEAR'"),
        ("true_lamp", "TEXT DEFAULT 'E-CLEAR'"),
        ("lamp_reason", "TEXT DEFAULT ''"),
        ("user_id", "INTEGER DEFAULT 1"),
    ]
    for col_name, col_def in needed_cols:
        if col_name not in columns:
            cur.execute(f"ALTER TABLE scores ADD COLUMN {col_name} {col_def}")
            
    cur.execute("UPDATE scores SET user_id = 1 WHERE user_id IS NULL")

    # Create chart_votes table for tier voting & comment system
    cur.execute("""
        CREATE TABLE IF NOT EXISTS chart_votes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            chart_id INTEGER,
            song_key TEXT NOT NULL,
            difficulty TEXT NOT NULL,
            table_type TEXT NOT NULL,
            user_id INTEGER NOT NULL,
            dj_name TEXT NOT NULL,
            current_tier TEXT DEFAULT '未划分',
            voted_tier TEXT NOT NULL,
            tier_offset INTEGER DEFAULT 0,
            is_cn INTEGER DEFAULT 0,
            comment TEXT DEFAULT '',
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            UNIQUE(song_key, difficulty, table_type, user_id)
        )
    """)
    cur.execute("CREATE INDEX IF NOT EXISTS idx_chart_votes_song ON chart_votes(song_key, difficulty, table_type)")

    cur.execute("PRAGMA table_info(chart_votes)")
    cv_cols = [c[1] for c in cur.fetchall()]
    if "is_cn" not in cv_cols:
        cur.execute("ALTER TABLE chart_votes ADD COLUMN is_cn INTEGER DEFAULT 0")

    ensure_normal_score_view(conn)
    conn.commit()
    conn.close()

init_db()

def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn

# ----------------- Models -----------------
class CreateUserRequest(BaseModel):
    dj_name: str
    pin: Optional[str] = ""

class VoteRequest(BaseModel):
    song_key: str
    difficulty: str
    table_type: str = "DBR"       # "DBR" or "DBM"
    voted_tier: str
    comment: Optional[str] = ""
    user_id: int = 1
    is_cn: Optional[bool] = False

class ApplyTierChangeRequest(BaseModel):
    table_type: str                  # "DBR" or "DBM"
    chart_id: int
    new_tier: str
    is_cn: Optional[bool] = False
    batch_id: Optional[str] = None

class SaveScoreRequest(BaseModel):
    song_key: str
    user_id: int = 1
    style: str = "DP"
    difficulty: str = "ANOTHER"
    battle_type: str = "DBM"           # "DBR" or "DBM"
    mirror_type: str = "OFF/MIR"       # "OFF/MIR", "MIR/OFF", "RAN/RAN"
    mirror_desc: Optional[str] = "右M (1P OFF / 2P MIR)"
    has_ascr: Optional[bool] = None
    displayed_lamp: Optional[str] = "A-CLEAR"
    true_lamp: str = "E-CLEAR"
    lamp_reason: Optional[str] = ""
    clear_lamp: Optional[str] = "E-CLEAR" # Backward compatibility
    dj_level: str = "B"
    score: int
    score_rate: Optional[float] = None
    miss_count: Optional[int] = None
    pgreat: Optional[int] = None
    great: Optional[int] = None
    good: Optional[int] = None
    bad: Optional[int] = None
    poor: Optional[int] = None
    fast: Optional[int] = None
    slow: Optional[int] = None
    combo_break: Optional[int] = None
    play_options: Optional[str] = None
    image_path: Optional[str] = None
    source: Optional[str] = None

class QuickLampRequest(BaseModel):
    song_key: str
    difficulty: str
    lamp: str                     # "NO_PLAY", "FAILED", "A-CLEAR", "E-CLEAR", "CLEAR", "H-CLEAR", "EXH", "FC"
    battle_type: str = "DBR"
    user_id: int = 1
    score: Optional[int] = None
    dj_level: Optional[str] = None

# ----------------- APIs -----------------

@app.get("/api/users")
def get_users():
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT * FROM users ORDER BY id ASC")
    users = [serialize_public_user(dict(r)) for r in cur.fetchall()]
    conn.close()
    return {"users": users}


class RegisterRequest(BaseModel):
    email: str
    username: str
    dj_name: str
    password: str
    iidx_id: Optional[str] = ""


class LoginRequest(BaseModel):
    identifier: str  # username or email
    password: str


class ClaimAccountRequest(BaseModel):
    user_id: int
    email: str
    username: str
    dj_name: Optional[str] = None
    password: str
    iidx_id: Optional[str] = ""


class UpdateProfileRequest(BaseModel):
    dj_name: Optional[str] = None
    iidx_id: Optional[str] = None
    email: Optional[str] = None
    current_password: Optional[str] = None
    new_password: Optional[str] = None


# Ensure auth schema & migrate legacy users (MAIN -> AdminDog, is_admin=1) on startup
ensure_auth_schema(DB_PATH)


@app.get("/api/auth/me")
def auth_me(request: Request):
    user = get_current_user(request, DB_PATH)
    if not user:
        return {"authenticated": False, "user": None}
    return {"authenticated": True, "user": serialize_private_user(user)}


@app.post("/api/auth/register")
def auth_register(req: RegisterRequest, request: Request, response: Response):
    fields = validate_registration_fields(
        req.email, req.username, req.dj_name, req.password, req.iidx_id
    )
    conn = get_db()
    cur = conn.cursor()
    try:
        if cur.execute(
            "SELECT 1 FROM users WHERE email = ? COLLATE NOCASE", (fields["email"],)
        ).fetchone():
            raise HTTPException(status_code=400, detail="该邮箱已被注册")
        if cur.execute(
            "SELECT 1 FROM users WHERE username = ? COLLATE NOCASE", (fields["username"],)
        ).fetchone():
            raise HTTPException(status_code=400, detail="该用户名已被占用")
        if cur.execute(
            "SELECT 1 FROM users WHERE dj_name = ? COLLATE NOCASE", (fields["dj_name"],)
        ).fetchone():
            raise HTTPException(status_code=400, detail="该 DJ NAME 已被占用")

        pw_hash = hash_password(fields["password"])
        api_token = generate_api_token()
        cur.execute(
            """
            INSERT INTO users (dj_name, username, email, password_hash, iidx_id, is_admin, api_token)
            VALUES (?, ?, ?, ?, ?, 0, ?)
            """,
            (
                fields["dj_name"],
                fields["username"],
                fields["email"],
                pw_hash,
                fields["iidx_id"],
                api_token,
            ),
        )
        uid = cur.lastrowid
        session_token = create_session(conn, uid)
        conn.commit()
        user_row = dict(cur.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone())
    finally:
        conn.close()

    set_session_cookie(response, request, session_token)
    return {
        "success": True,
        "user": serialize_private_user(user_row),
        "message": "注册成功并已自动登录",
    }


@app.post("/api/auth/login")
def auth_login(req: LoginRequest, request: Request, response: Response):
    ident = (req.identifier or "").strip()
    pw = req.password or ""
    if not ident or not pw:
        raise HTTPException(status_code=400, detail="请输入用户名/邮箱和密码")

    conn = get_db()
    cur = conn.cursor()
    try:
        row = cur.execute(
            """
            SELECT * FROM users
            WHERE username = ? COLLATE NOCASE OR email = ? COLLATE NOCASE OR dj_name = ? COLLATE NOCASE
            LIMIT 1
            """,
            (ident, ident.lower(), ident),
        ).fetchone()
        if not row:
            raise HTTPException(status_code=401, detail="用户名/邮箱或密码错误")
        user_row = dict(row)
        if not user_row.get("password_hash"):
            raise HTTPException(
                status_code=400,
                detail=f"账号「{user_row['dj_name']}」尚未认领，请点击「认领老账号」设置邮箱和密码",
            )
        if not verify_password(pw, user_row["password_hash"]):
            raise HTTPException(status_code=401, detail="用户名/邮箱或密码错误")

        if not user_row.get("api_token"):
            new_tok = generate_api_token()
            cur.execute("UPDATE users SET api_token = ? WHERE id = ?", (new_tok, user_row["id"]))
            user_row["api_token"] = new_tok

        session_token = create_session(conn, user_row["id"])
        conn.commit()
    finally:
        conn.close()

    set_session_cookie(response, request, session_token)
    return {
        "success": True,
        "user": serialize_private_user(user_row),
        "message": f"欢迎回来，DJ {user_row['dj_name']}",
    }


@app.post("/api/auth/logout")
def auth_logout(request: Request, response: Response):
    token = (request.cookies.get(SESSION_COOKIE_NAME) or "").strip()
    if token:
        conn = get_db()
        conn.execute("DELETE FROM user_sessions WHERE token = ?", (token,))
        conn.commit()
        conn.close()
    clear_session_cookie(response)
    return {"success": True, "message": "已退出登录"}


@app.post("/api/auth/claim")
def auth_claim_account(req: ClaimAccountRequest, request: Request, response: Response):
    conn = get_db()
    cur = conn.cursor()
    try:
        row = cur.execute("SELECT * FROM users WHERE id = ?", (req.user_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标账号不存在")
        target = dict(row)
        if target.get("password_hash"):
            raise HTTPException(status_code=400, detail="该账号已被认领，请直接登录")

        dj_name_final = (req.dj_name or target["dj_name"] or "").strip()
        fields = validate_registration_fields(
            req.email, req.username, dj_name_final, req.password, req.iidx_id
        )

        if cur.execute(
            "SELECT 1 FROM users WHERE email = ? COLLATE NOCASE AND id != ?",
            (fields["email"], req.user_id),
        ).fetchone():
            raise HTTPException(status_code=400, detail="该邮箱已被其他账号使用")
        if cur.execute(
            "SELECT 1 FROM users WHERE username = ? COLLATE NOCASE AND id != ?",
            (fields["username"], req.user_id),
        ).fetchone():
            raise HTTPException(status_code=400, detail="该用户名已被其他账号占用")
        if cur.execute(
            "SELECT 1 FROM users WHERE dj_name = ? COLLATE NOCASE AND id != ?",
            (fields["dj_name"], req.user_id),
        ).fetchone():
            raise HTTPException(status_code=400, detail="该 DJ NAME 已被其他账号占用")

        pw_hash = hash_password(fields["password"])
        api_token = target.get("api_token") or generate_api_token()
        cur.execute(
            """
            UPDATE users
            SET email = ?, username = ?, dj_name = ?, password_hash = ?, iidx_id = ?, api_token = ?
            WHERE id = ?
            """,
            (
                fields["email"],
                fields["username"],
                fields["dj_name"],
                pw_hash,
                fields["iidx_id"],
                api_token,
                req.user_id,
            ),
        )
        session_token = create_session(conn, req.user_id)
        conn.commit()
        updated = dict(cur.execute("SELECT * FROM users WHERE id = ?", (req.user_id,)).fetchone())
    finally:
        conn.close()

    set_session_cookie(response, request, session_token)
    return {
        "success": True,
        "user": serialize_private_user(updated),
        "message": f"账号「{updated['dj_name']}」认领成功并已登录！",
    }


@app.put("/api/auth/profile")
def auth_update_profile(req: UpdateProfileRequest, request: Request):
    me = require_auth(request, DB_PATH)
    conn = get_db()
    cur = conn.cursor()
    try:
        updates = {}
        if req.dj_name is not None:
            dj = req.dj_name.strip()
            if not dj or len(dj) > 16:
                raise HTTPException(status_code=400, detail="DJ NAME 需为 1~16 位字符")
            if cur.execute(
                "SELECT 1 FROM users WHERE dj_name = ? COLLATE NOCASE AND id != ?", (dj, me["id"])
            ).fetchone():
                raise HTTPException(status_code=400, detail="该 DJ NAME 已被占用")
            updates["dj_name"] = dj

        if req.iidx_id is not None:
            updates["iidx_id"] = normalize_iidx_id(req.iidx_id)

        if req.email is not None:
            em = req.email.strip().lower()
            if not em or "@" not in em:
                raise HTTPException(status_code=400, detail="请输入有效的邮箱地址")
            if cur.execute(
                "SELECT 1 FROM users WHERE email = ? COLLATE NOCASE AND id != ?", (em, me["id"])
            ).fetchone():
                raise HTTPException(status_code=400, detail="该邮箱已被其他账号使用")
            updates["email"] = em

        if req.new_password:
            if len(req.new_password) < 6:
                raise HTTPException(status_code=400, detail="新密码至少需要 6 位")
            if not req.current_password or not verify_password(req.current_password, me.get("password_hash") or ""):
                raise HTTPException(status_code=400, detail="当前密码不正确")
            updates["password_hash"] = hash_password(req.new_password)

        if updates:
            set_clause = ", ".join(f"{k} = ?" for k in updates.keys())
            cur.execute(f"UPDATE users SET {set_clause} WHERE id = ?", (*updates.values(), me["id"]))
            conn.commit()
        updated = dict(cur.execute("SELECT * FROM users WHERE id = ?", (me["id"],)).fetchone())
    finally:
        conn.close()
    return {"success": True, "user": serialize_private_user(updated), "message": "资料已更新"}


@app.get("/api/auth/api-token")
def auth_get_api_token(request: Request):
    me = require_auth(request, DB_PATH)
    token = me.get("api_token") or ""
    if not token:
        token = generate_api_token()
        conn = get_db()
        conn.execute("UPDATE users SET api_token = ? WHERE id = ?", (token, me["id"]))
        conn.commit()
        conn.close()
    return {"api_token": token, "user_id": me["id"]}


@app.post("/api/auth/api-token/rotate")
def auth_rotate_api_token(request: Request):
    me = require_auth(request, DB_PATH)
    token = generate_api_token()
    conn = get_db()
    conn.execute("UPDATE users SET api_token = ? WHERE id = ?", (token, me["id"]))
    conn.commit()
    conn.close()
    return {"success": True, "api_token": token, "user_id": me["id"]}


@app.get("/api/obs-plugin/download")
def download_obs_plugin(request: Request):
    """Serve a personalized standalone OBS Auto-Pusher Python plugin with the user's API token pre-filled."""
    me = require_auth(request, DB_PATH)
    token = me.get("api_token") or ""
    if not token:
        token = generate_api_token()
        conn = get_db()
        conn.execute("UPDATE users SET api_token = ? WHERE id = ?", (token, me["id"]))
        conn.commit()
        conn.close()

    tpl_path = os.path.join(PROJECT_ROOT, "server", "templates", "iidx_dog_obs_pusher.py")
    if not os.path.exists(tpl_path):
        raise HTTPException(status_code=500, detail="OBS 插件模板文件缺失")

    with open(tpl_path, "r", encoding="utf-8") as f:
        code = f.read()

    proto = request.headers.get("x-forwarded-proto", request.url.scheme)
    host = request.headers.get("host") or "iidx.dog"
    server_url = f"{proto}://{host}"
    safe_dj = re.sub(r"[^a-zA-Z0-9_-]", "_", me["dj_name"] or "player")

    code = (
        code.replace("__SERVER_URL__", server_url)
        .replace("__USER_ID__", str(me["id"]))
        .replace("__DJ_NAME__", (me["dj_name"] or "PLAYER").replace('"', '\\"'))
        .replace("__API_TOKEN__", token)
    )

    return Response(
        content=code.encode("utf-8"),
        media_type="text/x-python; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="iidx_dog_obs_pusher_{safe_dj}.py"',
            "Cache-Control": "no-store",
        },
    )


@app.post("/api/users")
def create_user(req: CreateUserRequest, request: Request):
    require_admin(request, DB_PATH)
    name = req.dj_name.strip()
    if not name:
        raise HTTPException(status_code=400, detail="DJ NAME 不能为空")
    if len(name) > 16:
        raise HTTPException(status_code=400, detail="DJ NAME 最多16位字符")

    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT * FROM users WHERE dj_name = ? COLLATE NOCASE", (name,))
    existing = cur.fetchone()
    if existing:
        conn.close()
        return {"success": True, "user": serialize_public_user(dict(existing)), "message": "玩家已存在"}

    cur.execute("INSERT INTO users (dj_name, pin) VALUES (?, ?)", (name, req.pin or ""))
    uid = cur.lastrowid
    conn.commit()
    row = dict(cur.execute("SELECT * FROM users WHERE id = ?", (uid,)).fetchone())
    conn.close()
    return {"success": True, "user": serialize_public_user(row), "message": "创建成功"}

@app.get("/api/stats")
def get_stats(user_id: int = Query(1)):
    conn = get_db()
    cur = conn.cursor()

    cur.execute("SELECT COUNT(*) FROM songs")
    total_songs = cur.fetchone()[0]

    cur.execute("SELECT COUNT(*) FROM charts")
    total_charts = cur.fetchone()[0]

    cur.execute("SELECT tag_cn, COUNT(*) FROM songs GROUP BY tag_cn")
    tag_counts = {row[0]: row[1] for row in cur.fetchall()}

    cur.execute("SELECT COUNT(*) FROM scores_normal_view WHERE user_id = ?", (user_id,))
    total_saved_scores = cur.fetchone()[0]

    cur.execute("SELECT COUNT(*) FROM scores_normal_view WHERE user_id = ? AND image_path IS NOT NULL AND image_path != '' AND image_path NOT LIKE 'stream:%'", (user_id,))
    photo_scores_count = cur.fetchone()[0]

    cur.execute("SELECT COUNT(*) FROM scores_normal_view WHERE user_id = ? AND (source = 'streaming' OR image_path LIKE 'stream:%' OR (score > 0 AND (image_path IS NULL OR image_path = '')))", (user_id,))
    streaming_scores_count = cur.fetchone()[0]

    manual_lamp_count = total_saved_scores - photo_scores_count - streaming_scores_count

    cur.execute("SELECT true_lamp, COUNT(*) FROM scores_normal_view WHERE user_id = ? GROUP BY true_lamp", (user_id,))
    lamp_counts = {row[0]: row[1] for row in cur.fetchall() if row[0]}

    cur.execute("SELECT battle_type, COUNT(*) FROM scores_normal_view WHERE user_id = ? GROUP BY battle_type", (user_id,))
    battle_counts = {row[0]: row[1] for row in cur.fetchall() if row[0]}

    conn.close()
    return {
        "total_songs": total_songs,
        "total_charts": total_charts,
        "tag_counts": tag_counts,
        "total_saved_scores": total_saved_scores,
        "photo_scores_count": photo_scores_count,
        "streaming_scores_count": streaming_scores_count,
        "manual_lamp_count": manual_lamp_count,
        "lamp_counts": lamp_counts,
        "battle_counts": battle_counts
    }

@app.get("/api/songs")
def list_songs(
    search: Optional[str] = None,
    tag: Optional[str] = None,
    version: Optional[int] = None,
    level: Optional[int] = None,
    style: Optional[str] = None,
    limit: int = 50,
    offset: int = 0,
    user_id: int = Query(1)
):
    conn = get_db()
    cur = conn.cursor()

    query = """
        SELECT DISTINCT s.key, s.id, s.version, s.version_name, s.genre,
               s.artist, s.title, s.subtitle, s.full_title, s.bpm, s.tag, s.tag_cn
        FROM songs s
        LEFT JOIN charts c ON s.key = c.song_key
        WHERE COALESCE(c.availability, '') != 'HIDDEN'
    """
    params = []

    if search:
        search_raw = search.strip()
        search_nfkc = unicodedata.normalize('NFKC', search_raw)
        search_terms = {search_raw, search_nfkc}
        if 'matsuken' in search_raw.lower():
            search_terms.add(search_raw.lower().replace('matsuken', 'matuken'))
            search_terms.add('マツケン')
        elif 'matuken' in search_raw.lower():
            search_terms.add('マツケン')

        conds = []
        for st in search_terms:
            t = f"%{st}%"
            conds.append("(s.title LIKE ? OR s.full_title LIKE ? OR s.subtitle LIKE ? OR s.artist LIKE ? OR s.genre LIKE ? OR s.key LIKE ? OR s.normalized_title LIKE ?)")
            params.extend([t, t, t, t, t, t, t])
        query += f" AND ({' OR '.join(conds)})"

    if tag:
        query += " AND s.tag = ?"
        params.append(tag)

    if version is not None:
        query += " AND s.version = ?"
        params.append(version)

    if level is not None:
        query += " AND c.level = ?"
        params.append(level)

    if style:
        query += " AND c.style = ?"
        params.append(style)

    query += " ORDER BY s.version DESC, s.title ASC LIMIT ? OFFSET ?"
    params.extend([limit, offset])

    cur.execute(query, params)
    songs = [dict(row) for row in cur.fetchall()]

    for s in songs:
        cur.execute("""
            SELECT c.style, c.difficulty, c.level, c.notes, c.max_ex,
                   sc.true_lamp, sc.battle_type, sc.mirror_type, sc.score, sc.dj_level
            FROM charts c
            LEFT JOIN scores_normal_view sc ON c.song_key = sc.song_key AND c.style = sc.style AND c.difficulty = sc.difficulty AND sc.user_id = ?
            WHERE c.song_key = ?
            ORDER BY c.style ASC, c.level ASC
        """, (user_id, s["key"]))
        s["charts"] = [dict(r) for r in cur.fetchall()]

    conn.close()
    return {"songs": songs, "limit": limit, "offset": offset}

@app.get("/api/songs/{key}")
def get_song(key: str, user_id: int = Query(1)):
    conn = get_db()
    cur = conn.cursor()
    cur.execute("SELECT * FROM songs WHERE key = ?", (key,))
    song_row = cur.fetchone()
    if not song_row:
        conn.close()
        raise HTTPException(status_code=404, detail="Song not found")

    song = dict(song_row)
    cur.execute("""
        SELECT c.*, sc.true_lamp, sc.battle_type, sc.mirror_type, sc.dj_level, sc.score, sc.score_rate, sc.played_at
        FROM charts c
        LEFT JOIN scores_normal_view sc ON c.song_key = sc.song_key AND c.style = sc.style AND c.difficulty = sc.difficulty AND sc.user_id = ?
        WHERE c.song_key = ?
    """, (user_id, key))
    song["charts"] = [dict(r) for r in cur.fetchall()]
    conn.close()
    return song

async def _score_ingest_json(request: Request):
    # Read original typed JSON, not the Pydantic default or coercion of has_ascr.
    return await request.json()

@app.post("/api/scores")
def save_score(req: SaveScoreRequest, request: Request, raw_event=Depends(_score_ingest_json)):
    from core_engine.score_upsert import upsert_best_score

    user_id = req.user_id or 1
    require_owner_or_admin(request, DB_PATH, user_id)

    conn = get_db()
    cur = conn.cursor()

    lamp_to_save = req.true_lamp or req.clear_lamp or "E-CLEAR"

    req_source = getattr(req, "source", None)
    if not req_source:
        if (req.image_path or "").startswith("stream:"):
            req_source = "streaming"
        elif req.image_path:
            req_source = "photo"
        elif req.score and req.score > 0:
            req_source = "streaming"
        else:
            req_source = "manual"

    score_id = upsert_best_score(cur, {
        "user_id": user_id,
        "song_key": req.song_key,
        "style": req.style,
        "difficulty": req.difficulty,
        "battle_type": req.battle_type,
        "mirror_type": req.mirror_type,
        "mirror_desc": req.mirror_desc,
        "has_ascr": normalize_ingest_ascr(raw_event),
        "displayed_lamp": req.displayed_lamp or lamp_to_save,
        "true_lamp": lamp_to_save,
        "clear_lamp": lamp_to_save,
        "lamp_reason": req.lamp_reason,
        "dj_level": req.dj_level,
        "score": req.score,
        "score_rate": req.score_rate,
        "miss_count": req.miss_count,
        "pgreat": req.pgreat,
        "great": req.great,
        "good": req.good,
        "bad": req.bad,
        "poor": req.poor,
        "fast": req.fast,
        "slow": req.slow,
        "combo_break": req.combo_break,
        "play_options": req.play_options,
        "image_path": req.image_path,
        "source": req_source,
    })

    conn.commit()
    conn.close()
    return {"success": True, "score_id": score_id}

@app.get("/api/yurizara-dbm/lamps")
def get_yurizara_lamps(user_id: int = Query(..., ge=1)):
    # Same public-profile visibility as /api/dbm-table, but lamp only and guide charts only.
    with open(os.path.join(STATIC_DIR, "yurizara-dbm.json"), encoding="utf-8") as guide:
        cards = json.load(guide)["charts"]
    conn = get_db()
    try:
        return {"lamps": public_guide_lamps(conn, user_id, cards)}
    finally:
        conn.close()

@app.get("/api/scores")
def list_scores(
    battle_type: Optional[str] = None,
    lamp: Optional[str] = None,
    source: Optional[str] = None,
    user_id: int = Query(1)
):
    conn = get_db()
    cur = conn.cursor()

    query = """
        SELECT sc.*,
               CASE 
                   WHEN sc.source = 'streaming' OR sc.image_path LIKE 'stream:%' THEN 'streaming'
                   WHEN sc.source = 'photo' THEN 'photo'
                   WHEN sc.source = 'manual' THEN 'manual'
                   WHEN sc.image_path IS NOT NULL AND sc.image_path != '' THEN 'photo'
                   WHEN sc.score > 0 THEN 'streaming'
                   ELSE 'manual'
               END AS source,
               COALESCE(NULLIF(s.full_title, ''), s.title) AS title,
               s.title AS base_title,
               s.subtitle,
               s.artist, s.version, s.version_name, s.tag, s.tag_cn,
               s.id AS song_id,
               c.id AS chart_id,
               c.level,
               c.notes AS sp_notes,
               CASE WHEN sc.battle_type IN ('DBR', 'DBM') THEN (c.notes * 2) ELSE c.notes END as notes,
               CASE WHEN sc.battle_type IN ('DBR', 'DBM') THEN (c.notes * 4) ELSE (c.notes * 2) END as max_ex
        FROM scores_normal_view sc
        JOIN songs s ON sc.song_key = s.key
        JOIN charts c ON sc.song_key = c.song_key 
             AND c.style = (CASE WHEN sc.battle_type IN ('DBR', 'DBM') THEN 'SP' ELSE 'DP' END)
             AND c.difficulty = sc.difficulty
        WHERE sc.user_id = ?
    """
    params = [user_id]
    if battle_type:
        query += " AND sc.battle_type = ?"
        params.append(battle_type)
    if lamp:
        query += " AND (sc.true_lamp = ? OR sc.clear_lamp = ?)"
        params.extend([lamp, lamp])
    if source == "streaming":
        query += " AND (sc.source = 'streaming' OR sc.image_path LIKE 'stream:%')"
    elif source == "photo":
        query += " AND sc.source = 'photo' AND (sc.image_path IS NULL OR sc.image_path NOT LIKE 'stream:%')"
    elif source == "manual":
        query += " AND (sc.source = 'manual' OR ((sc.image_path IS NULL OR sc.image_path = '') AND (sc.score IS NULL OR sc.score = 0)))"

    query += " ORDER BY sc.played_at DESC"
    cur.execute(query, params)
    scores = [dict(r) for r in cur.fetchall()]

    cur.execute("""
        SELECT chart_id, tier, chapter, raw_title
        FROM dbr_difficulty
        ORDER BY tier_order ASC
    """)
    dbr_map = {r["chart_id"]: dict(r) for r in cur.fetchall()}

    cur.execute("""
        SELECT d.chart_id, d.table_name, d.tier, d.tier_order, d.raw_title
        FROM dbm_difficulty d
        JOIN charts c ON d.chart_id = c.id
        ORDER BY
            CASE WHEN (d.table_name LIKE '%10%' AND c.level = 10) OR (d.table_name LIKE '%9%' AND c.level = 9) THEN 0 ELSE 1 END ASC,
            d.tier_order ASC
    """)
    dbm_map = {}
    for r in cur.fetchall():
        if r["chart_id"] not in dbm_map:
            dbm_map[r["chart_id"]] = dict(r)

    for s in scores:
        src = s.get("source")
        img_p = s.get("image_path") or ""
        if img_p.startswith("stream:"):
            src = "streaming"
        elif not src:
            if img_p:
                src = "photo"
            elif s.get("score") and s.get("score") > 0:
                src = "streaming"
            else:
                src = "manual"
        s["source"] = src
        s["has_image"] = bool(img_p) and not img_p.startswith("stream:") and img_p != "local://device"
        s["is_streaming"] = (src == "streaming")
        s["is_manual"] = (src == "manual")

        cid = s.get("chart_id")
        dbr_info = dbr_map.get(cid) or {}
        dbm_info = dbm_map.get(cid) or {}
        s["dbr_tier"] = dbr_info.get("tier")
        s["dbr_chapter"] = dbr_info.get("chapter")
        s["dbm_tier"] = dbm_info.get("tier")
        s["dbm_table"] = dbm_info.get("table_name")
        if dbm_info.get("tier") and dbm_info.get("tier") != "未划分":
            tbl = dbm_info.get("table_name", "")
            prefix = "10DBM" if "10" in tbl else ("9DBM" if "9" in tbl else "DBM")
            s["dbm_label"] = f"{prefix}{dbm_info['tier']}"
        else:
            s["dbm_label"] = None
        s["raw_title"] = dbr_info.get("raw_title") or dbm_info.get("raw_title") or s.get("title")

    conn.close()
    return {"scores": scores}

@app.delete("/api/scores/{score_id}")
def delete_score(score_id: int, request: Request):
    conn = get_db()
    cur = conn.cursor()
    row = cur.execute("SELECT user_id FROM scores WHERE id = ?", (score_id,)).fetchone()
    if not row:
        conn.close()
        raise HTTPException(status_code=404, detail="成绩记录不存在")
    owner_id = row["user_id"] or 1
    conn.close()

    require_owner_or_admin(request, DB_PATH, owner_id)

    conn = get_db()
    cur = conn.cursor()
    cur.execute("DELETE FROM scores WHERE id = ?", (score_id,))
    conn.commit()
    conn.close()
    return {"success": True}

# ----------------- DBR DIFFICULTY TABLE APIS -----------------

LAMP_ORDER = {
    "FC": 7, "FULL_COMBO": 7,
    "EXH": 6, "EX_HARD_CLEAR": 6,
    "H-CLEAR": 5, "HARD_CLEAR": 5,
    "CLEAR": 4,
    "E-CLEAR": 3, "EASY_CLEAR": 3,
    "A-CLEAR": 2, "ASSIST_CLEAR": 2,
    "FAILED": 1,
    "NO_PLAY": 0
}

def canonical_lamp(lamp: Optional[str]) -> str:
    if not lamp:
        return "NO_PLAY"
    u = lamp.strip().upper()
    if u in ("FC", "F-COMBO", "FULL_COMBO", "FULL COMBO", "FULL-COMBO"):
        return "FC"
    if u in ("EXH", "EXH-CLEAR", "EXH_CLEAR", "EX_HARD_CLEAR", "EX-HARD", "EX-HARD-CLEAR", "EX HARD CLEAR"):
        return "EXH"
    if u in ("H-CLEAR", "HARD_CLEAR", "HARD"):
        return "H-CLEAR"
    if u in ("CLEAR", "NORMAL_CLEAR"):
        return "CLEAR"
    if u in ("E-CLEAR", "EASY_CLEAR", "EASY"):
        return "E-CLEAR"
    if u in ("A-CLEAR", "ASSIST_CLEAR", "ASSIST"):
        return "A-CLEAR"
    if u in ("FAILED", "FAIL"):
        return "FAILED"
    return "NO_PLAY"

DBR_TIER_REF_LEVEL = {
    "Я0": "DP☆11",
    "Я-1": "DP☆10",
    "Я-2": "DP☆9",
    "Я-3": "DP☆8",
    "Я-4": "DP☆7",
}

_TABLE_CACHE: dict = {}


def _db_mtime_ns() -> int:
    try:
        return os.stat(DB_PATH).st_mtime_ns
    except OSError:
        return 0


def _table_cache_get(cache_key: tuple, request: Request):
    entry = _TABLE_CACHE.get(cache_key)
    if entry and entry["mtime"] == _db_mtime_ns():
        accept_enc = request.headers.get("accept-encoding", "")
        if "gzip" in accept_enc.lower():
            return Response(
                content=entry["gz"],
                media_type="application/json",
                headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"},
            )
        return Response(content=entry["raw"], media_type="application/json")
    return None


def _table_cache_put(cache_key: tuple, payload: dict, request: Request):
    raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    gz = gzip.compress(raw, compresslevel=5)
    if len(_TABLE_CACHE) >= 24:
        _TABLE_CACHE.clear()
    _TABLE_CACHE[cache_key] = {"mtime": _db_mtime_ns(), "raw": raw, "gz": gz}
    accept_enc = request.headers.get("accept-encoding", "")
    if "gzip" in accept_enc.lower():
        return Response(
            content=gz,
            media_type="application/json",
            headers={"Content-Encoding": "gzip", "Vary": "Accept-Encoding"},
        )
    return Response(content=raw, media_type="application/json")


@app.get("/api/chart-tier")
def get_chart_tier(
    song_key: str = Query(...),
    difficulty: str = Query("ANOTHER"),
):
    """Return classified DBR & DBM tier labels for a chart (null if unclassified / 未划分)."""
    conn = get_db()
    cur = conn.cursor()
    diff = difficulty.strip().upper()

    dbr_row = cur.execute(
        """
        SELECT d.tier, d.chapter
        FROM dbr_difficulty d
        JOIN charts c ON d.chart_id = c.id
        WHERE d.song_key = ? AND UPPER(c.difficulty) = ? AND d.tier != '未划分'
        ORDER BY d.tier_order ASC LIMIT 1
        """,
        (song_key, diff),
    ).fetchone()

    dbm_row = cur.execute(
        """
        SELECT d.table_name, d.tier, c.level
        FROM dbm_difficulty d
        JOIN charts c ON d.chart_id = c.id
        WHERE d.song_key = ? AND UPPER(c.difficulty) = ? AND d.tier != '未划分'
        ORDER BY d.tier_order ASC LIMIT 1
        """,
        (song_key, diff),
    ).fetchone()
    conn.close()

    dbr_tier = dbr_row["tier"] if dbr_row else None
    dbr_chapter = dbr_row["chapter"] if dbr_row else None
    dbm_tier = dbm_row["tier"] if dbm_row else None
    dbm_label = None
    if dbm_row:
        tbl = dbm_row["table_name"] or ""
        prefix = "10DBM" if "10" in tbl else ("9DBM" if "9" in tbl else "DBM")
        dbm_label = f"{prefix} {dbm_tier}"

    return {
        "dbr_tier": dbr_tier,
        "dbr_chapter": dbr_chapter,
        "dbm_tier": dbm_tier,
        "dbm_label": dbm_label,
    }


@app.get("/api/chart-leaderboard")
def get_chart_leaderboard(
    song_key: str = Query(...),
    difficulty: str = Query("ANOTHER"),
    battle_type: str = Query("DBR"),
):
    """Public per-chart leaderboard across all players (DJ Name, EX Score, Clear Lamp, Update Date)."""
    conn = get_db()
    cur = conn.cursor()
    b_type = "DBM" if battle_type.upper() == "DBM" else "DBR"
    diff = difficulty.strip().upper()
    rows = cur.execute(
        """
        SELECT sc.user_id, u.dj_name, sc.score, sc.score_rate, sc.dj_level,
               sc.true_lamp, sc.clear_lamp, sc.played_at, sc.has_ascr, sc.lamp_has_ascr, sc.score_true_lamp, sc.lamp_score_id
        FROM scores_normal_view sc
        JOIN users u ON u.id = sc.user_id
        WHERE sc.song_key = ? AND UPPER(sc.difficulty) = ? AND UPPER(sc.battle_type) = ?
        """,
        (song_key, diff, b_type),
    ).fetchall()
    conn.close()

    entries = []
    for r in rows:
        lamp = canonical_lamp(r["true_lamp"] or r["clear_lamp"])
        if lamp == "NO_PLAY" and not (r["score"] and r["score"] > 0):
            continue
        entries.append(
            {
                "user_id": r["user_id"],
                "dj_name": r["dj_name"],
                "ex_score": r["score"] if (r["score"] and r["score"] > 0) else None,
                "score_rate": r["score_rate"],
                "dj_level": r["dj_level"],
                "clear_lamp": lamp,
                "score_has_ascr": r["has_ascr"], "lamp_has_ascr": r["lamp_has_ascr"],
                "score_true_lamp": r["score_true_lamp"], "lamp_score_id": r["lamp_score_id"],
                "lamp_rank": LAMP_ORDER.get(lamp, 0),
                "updated_at": r["played_at"] or "",
            }
        )

    entries.sort(
        key=lambda x: (
            x["ex_score"] if x["ex_score"] is not None else -1,
            x["lamp_rank"],
            x["updated_at"],
        ),
        reverse=True,
    )
    for idx, item in enumerate(entries, start=1):
        item["rank"] = idx
        item.pop("lamp_rank", None)

    return {"leaderboard": entries, "battle_type": b_type}


@app.get("/api/dbr-table")
def get_dbr_table(
    request: Request,
    chapter: Optional[str] = None,
    tier: Optional[str] = None,
    level: Optional[int] = None,
    lamp: Optional[str] = None,
    search: Optional[str] = None,
    user_id: int = Query(1)
):
    _ck = ("dbr", user_id, chapter, tier, level, lamp, search)
    _cached = _table_cache_get(_ck, request)
    if _cached is not None:
        return _cached
    conn = get_db()
    cur = conn.cursor()

    # DBR Difficulty Table strictly and solely queries battle_type = 'DBR' and user_id
    # Master charts.id is the single source of truth for all song & chart metadata
    sql = """
        SELECT d.id AS dbr_row_id, d.chart_id, d.tier, d.chapter, d.tier_order,
               d.is_cn_isolated, d.raw_title,
               c.level, c.notes, c.difficulty, c.availability, c.in_ac, c.in_inf,
               s.id AS song_id, s.key AS song_key,
               s.version, s.version_name,
               s.eagate_title, s.eagate_version,
               s.title AS base_title,
               s.subtitle,
               COALESCE(NULLIF(s.full_title, ''), s.title) AS song_title,
               CASE 
                   WHEN sc.source = 'streaming' OR sc.image_path LIKE 'stream:%' THEN 'streaming'
                   WHEN sc.source = 'photo' THEN 'photo'
                   WHEN sc.source = 'manual' THEN 'manual'
                   WHEN sc.image_path IS NOT NULL AND sc.image_path != '' THEN 'photo'
                   WHEN sc.score > 0 THEN 'streaming'
                   ELSE 'manual'
               END AS source,
               sc.true_lamp, sc.lamp_has_ascr, sc.lamp_score_id, sc.score_true_lamp, sc.score, sc.score_rate, sc.dj_level, sc.image_path, sc.played_at, sc.battle_type
        FROM dbr_difficulty d
        JOIN charts c ON d.chart_id = c.id
        JOIN songs s ON c.song_key = s.key
        LEFT JOIN scores_normal_view sc ON c.song_key = sc.song_key AND c.difficulty = sc.difficulty AND sc.battle_type = 'DBR' AND sc.user_id = ?
        WHERE COALESCE(c.availability, '') != 'HIDDEN'
        ORDER BY d.tier_order ASC, c.level DESC, s.full_title ASC
    """
    cur.execute(sql, (user_id,))
    all_rows = cur.fetchall()

    # Build lookup map for DBM classified tiers by chart_id
    cur.execute("""
        SELECT d.chart_id, d.table_name, d.tier, d.tier_order, d.raw_title, c.level, s.title
        FROM dbm_difficulty d
        JOIN charts c ON d.chart_id = c.id
        JOIN songs s ON c.song_key = s.key
        WHERE d.tier != '未划分'
        ORDER BY
            CASE WHEN (d.table_name LIKE '%10%' AND c.level = 10) OR (d.table_name LIKE '%9%' AND c.level = 9) THEN 0 ELSE 1 END ASC,
            CASE WHEN d.raw_title LIKE s.title || '%' THEN 0 ELSE 1 END ASC,
            d.tier_order ASC
    """)
    dbm_lookup = {}
    for m_row in cur.fetchall():
        cid = m_row["chart_id"]
        if cid not in dbm_lookup:
            tbl = m_row["table_name"]
            m_tier = m_row["tier"]
            prefix = "10DBM" if "10" in tbl else ("9DBM" if "9" in tbl else "DBM")
            dbm_lookup[cid] = {
                "dbm_table": tbl,
                "dbm_tier": m_tier,
                "dbm_label": f"{prefix}{m_tier}"
            }

    conn.close()

    # Organize data into tiers
    tier_map = {}
    chapter_stats_map = {}
    global_lamps = {"FC": 0, "EXH": 0, "H-CLEAR": 0, "CLEAR": 0, "E-CLEAR": 0, "A-CLEAR": 0, "FAILED": 0, "NO_PLAY": 0}
    total_count = 0
    cleared_count = 0
    green_cleared_count = 0 # 绿灯基准 (E-CLEAR or higher)

    for row in all_rows:
        t_name = row["tier"]
        ch_name = row["chapter"]
        c_lamp = canonical_lamp(row["true_lamp"])
        rank = LAMP_ORDER.get(c_lamp, 0)

        # Global stats accumulation
        total_count += 1
        global_lamps[c_lamp] = global_lamps.get(c_lamp, 0) + 1
        if rank >= 2:
            cleared_count += 1
        if rank >= 3:
            green_cleared_count += 1

        # Chapter stats
        if ch_name not in chapter_stats_map:
            chapter_stats_map[ch_name] = {
                "chapter": ch_name,
                "total": 0,
                "cleared": 0,
                "green_cleared": 0,
                "tiers": []
            }
        chapter_stats_map[ch_name]["total"] += 1
        if rank >= 2:
            chapter_stats_map[ch_name]["cleared"] += 1
        if rank >= 3:
            chapter_stats_map[ch_name]["green_cleared"] += 1
        if t_name not in chapter_stats_map[ch_name]["tiers"]:
            chapter_stats_map[ch_name]["tiers"].append(t_name)

        # Tier initialization
        if t_name not in tier_map:
            tier_map[t_name] = {
                "tier": t_name,
                "chapter": ch_name,
                "tier_order": row["tier_order"],
                "ref_level": DBR_TIER_REF_LEVEL.get(t_name, ""),
                "total": 0,
                "cleared": 0,
                "green_cleared": 0,
                "lamp_counts": {"FC": 0, "EXH": 0, "H-CLEAR": 0, "CLEAR": 0, "E-CLEAR": 0, "A-CLEAR": 0, "FAILED": 0, "NO_PLAY": 0},
                "all_charts": []
            }

        tier_obj = tier_map[t_name]
        tier_obj["total"] += 1
        tier_obj["lamp_counts"][c_lamp] = tier_obj["lamp_counts"].get(c_lamp, 0) + 1
        if rank >= 2:
            tier_obj["cleared"] += 1
        if rank >= 3:
            tier_obj["green_cleared"] += 1

        diff_char = row["difficulty"][0] if row["difficulty"] else ""
        chart_code = f"{row['song_id']}({diff_char})"
        dbm_info = dbm_lookup.get(row["chart_id"], {})
        chart_item = {
            "id": chart_code,
            "chart_id": row["chart_id"],
            "song_id": row["song_id"],
            "music_id": row["song_id"],
            "chart_code": chart_code,
            "dbr_id": row["dbr_row_id"],
            "song_key": row["song_key"],
            "version": row["version"],
            "version_name": row["version_name"],
            "eagate_title": row["eagate_title"],
            "eagate_version": row["eagate_version"],
            "song_title": row["song_title"],
            "base_title": row["base_title"],
            "subtitle": row["subtitle"] or "",
            "difficulty": row["difficulty"],
            "level": row["level"],
            "notes": row["notes"],
            "is_cn_isolated": bool(row["is_cn_isolated"]),
            "is_deleted": bool(row["availability"] == "DEL"),
            "availability": row["availability"],
            "in_ac": bool(row["in_ac"]),
            "in_inf": bool(row["in_inf"]),
            "raw_title": row["raw_title"],
            "dbm_tier": dbm_info.get("dbm_tier"),
            "dbm_label": dbm_info.get("dbm_label"),
            "lamp": c_lamp,
            "rank": rank,
            "score": row["score"],
            "score_rate": row["score_rate"],
            "dj_level": row["dj_level"],
            "image_path": row["image_path"],
            "source": row["source"],
            "is_streaming": bool(row["source"] == "streaming"),
            "has_image": bool(row["image_path"] and not (row["image_path"] or "").startswith("stream:")),
            "is_manual": bool(c_lamp != "NO_PLAY" and row["source"] == "manual" and not row["score"]),
            "played_at": row["played_at"],
            "battle_type": row["battle_type"],
            "lamp_has_ascr": row["lamp_has_ascr"],
            "lamp_score_id": row["lamp_score_id"],
            "score_true_lamp": row["score_true_lamp"]
        }
        tier_obj["all_charts"].append(chart_item)

    # Filter tiers and charts according to query parameters
    output_tiers = []
    filtered_charts_count = 0

    for t_name, t_info in sorted(tier_map.items(), key=lambda x: x[1]["tier_order"]):
        # Filter by chapter
        if chapter and t_info["chapter"] != chapter:
            continue
        # Filter by tier
        if tier and t_info["tier"] != tier:
            continue

        # Filter charts inside this tier
        matched_charts = []
        for ch in t_info["all_charts"]:
            if level is not None and ch["level"] != level:
                continue

            if search:
                term = search.strip().lower()
                if (term not in ch["song_title"].lower() and
                    term not in ch["raw_title"].lower() and
                    term not in ch.get("subtitle", "").lower()):
                    continue

            if lamp:
                l_filter = lamp.lower()
                if l_filter == "cleared" and ch["rank"] < 2:
                    continue
                elif l_filter == "green_cleared" and ch["rank"] < 3:
                    continue
                elif l_filter == "not_cleared" and ch["rank"] >= 2:
                    continue
                elif l_filter == "noplay" and ch["lamp"] != "NO_PLAY":
                    continue
                elif l_filter == "failed" and ch["lamp"] != "FAILED":
                    continue
                elif l_filter in ("assist", "a-clear") and ch["lamp"] != "A-CLEAR":
                    continue
                elif l_filter in ("easy", "e-clear") and ch["lamp"] != "E-CLEAR":
                    continue
                elif l_filter in ("clear", "normal") and ch["lamp"] != "CLEAR":
                    continue
                elif l_filter in ("hard", "h-clear") and ch["lamp"] != "H-CLEAR":
                    continue
                elif l_filter in ("exh", "ex_hard_clear") and ch["lamp"] != "EXH":
                    continue
                elif l_filter in ("fc", "full_combo") and ch["lamp"] != "FC":
                    continue

            matched_charts.append(ch)

        filtered_charts_count += len(matched_charts)
        tier_summary = {
            "tier": t_info["tier"],
            "chapter": t_info["chapter"],
            "tier_order": t_info["tier_order"],
            "ref_level": t_info["ref_level"],
            "total": t_info["total"],
            "cleared": t_info["cleared"],
            "green_cleared": t_info["green_cleared"],
            "clear_rate": round((t_info["cleared"] / t_info["total"] * 100), 1) if t_info["total"] > 0 else 0.0,
            "green_clear_rate": round((t_info["green_cleared"] / t_info["total"] * 100), 1) if t_info["total"] > 0 else 0.0,
            "lamp_counts": t_info["lamp_counts"],
            "charts_count": len(matched_charts),
            "charts": matched_charts
        }
        output_tiers.append(tier_summary)

    # Format chapter summaries
    chapters_list = []
    chapter_order = ["外星人篇", "皆传篇", "进阶篇", "入门篇", "未划分"]
    for ch_name in chapter_order:
        if ch_name in chapter_stats_map:
            cs = chapter_stats_map[ch_name]
            chapters_list.append({
                "chapter": ch_name,
                "total": cs["total"],
                "cleared": cs["cleared"],
                "green_cleared": cs["green_cleared"],
                "clear_rate": round((cs["cleared"] / cs["total"] * 100), 1) if cs["total"] > 0 else 0.0,
                "green_clear_rate": round((cs["green_cleared"] / cs["total"] * 100), 1) if cs["total"] > 0 else 0.0,
                "tiers": cs["tiers"]
            })

    return _table_cache_put(_ck, {
        "summary": {
            "total_charts": total_count,
            "cleared_charts": cleared_count,
            "green_cleared_charts": green_cleared_count,
            "clear_rate": round((cleared_count / total_count * 100), 2) if total_count > 0 else 0.0,
            "green_clear_rate": round((green_cleared_count / total_count * 100), 2) if total_count > 0 else 0.0,
            "lamp_breakdown": global_lamps,
            "chapters": chapters_list,
            "filtered_charts_count": filtered_charts_count
        },
        "tiers": output_tiers
    }, request)

def save_quick_lamp_record(req: QuickLampRequest, default_mirror: str = "OFF/MIR", default_desc: str = "右M (1P OFF / 2P MIR)"):
    """
    手动点灯专用逻辑：
    - 点灯无需输入 EX Score，纯粹修改/点亮通关灯（FC / EXH / H-CLEAR / CLEAR / E-CLEAR / A-CLEAR / FAILED / NO_PLAY）
    - 分数仅依靠照片记录（拍照识别自动录入详细分数、达成率与照片凭证）
    - 若已有照片成绩记录，手动改灯将保留原有照片与EX分，仅更新当前通关灯种
    - 若尚无照片成绩记录，纯手动点灯分数为 NULL，形成明确的“📷 照片实录”与“⚡ 手动点灯”区分度
    """
    conn = get_db()
    cur = conn.cursor()
    lamp = canonical_lamp(req.lamp)
    user_id = req.user_id or 1

    cur.execute("BEGIN IMMEDIATE")
    cur.execute("""SELECT id FROM scores WHERE song_key=? AND style='DP'
                   AND difficulty=? AND battle_type=? AND user_id=? AND lamp_reason=? AND source='manual' AND score IS NULL""",
                (req.song_key,req.difficulty,req.battle_type,user_id,MANUAL_OVERRIDE))
    manual=cur.fetchone()
    if manual:
        cur.execute("""UPDATE scores SET true_lamp=?,clear_lamp=?,displayed_lamp=?,played_at=CURRENT_TIMESTAMP
                       WHERE id=?""",(lamp,lamp,lamp,manual["id"]))
    else:
        cur.execute("""INSERT INTO scores (song_key,style,difficulty,battle_type,mirror_type,mirror_desc,
                     has_ascr,displayed_lamp,true_lamp,clear_lamp,lamp_reason,score,user_id,source)
                     VALUES (?, 'DP', ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, 'manual')""",
                    (req.song_key,req.difficulty,req.battle_type,default_mirror,default_desc,
                     lamp,lamp,lamp,MANUAL_OVERRIDE,user_id))
    conn.commit()
    conn.close()
    return {"success": True, "lamp": lamp}

@app.post("/api/dbr-table/lamp")
def update_dbr_lamp(req: QuickLampRequest, request: Request):
    require_owner_or_admin(request, DB_PATH, req.user_id or 1)
    req.battle_type = "DBR"
    return save_quick_lamp_record(req, default_mirror="RAN/RAN", default_desc="随机 (DBR: 1P/2P RAN)")

# ----------------- DBM DIFFICULTY TABLE APIS -----------------

@app.get("/api/dbm-table")
def get_dbm_table(
    request: Request,
    table_name: Optional[str] = None,
    tier: Optional[str] = None,
    level: Optional[int] = None,
    lamp: Optional[str] = None,
    search: Optional[str] = None,
    user_id: int = Query(1)
):
    _ck = ("dbm", user_id, table_name, tier, level, lamp, search)
    _cached = _table_cache_get(_ck, request)
    if _cached is not None:
        return _cached
    conn = get_db()
    cur = conn.cursor()

    # DBM Difficulty Table strictly and solely queries battle_type = 'DBM' and user_id
    # Master charts.id is the single source of truth for all song & chart metadata
    where_sql = "WHERE COALESCE(c.availability, '') != 'HIDDEN'"
    params = [user_id]
    if table_name:
        where_sql += " AND d.table_name = ?"
        params.append(table_name)
    elif level:
        where_sql += " AND c.level = ?"
        params.append(level)

    sql = f"""
        SELECT d.id AS dbm_row_id, d.chart_id, d.table_name, d.tier, d.tier_order, d.raw_title,
               c.level, c.notes, c.difficulty, c.availability, c.in_ac, c.in_inf,
               s.id AS song_id, s.key AS song_key,
               s.version, s.version_name,
               s.eagate_title, s.eagate_version,
               s.title AS base_title,
               s.subtitle,
               COALESCE(NULLIF(s.full_title, ''), s.title) AS song_title,
               CASE 
                   WHEN sc.source = 'streaming' OR sc.image_path LIKE 'stream:%' THEN 'streaming'
                   WHEN sc.source = 'photo' THEN 'photo'
                   WHEN sc.source = 'manual' THEN 'manual'
                   WHEN sc.image_path IS NOT NULL AND sc.image_path != '' THEN 'photo'
                   WHEN sc.score > 0 THEN 'streaming'
                   ELSE 'manual'
               END AS source,
               sc.true_lamp, sc.lamp_has_ascr, sc.lamp_score_id, sc.score_true_lamp, sc.score, sc.score_rate, sc.dj_level, sc.image_path, sc.played_at, sc.battle_type
        FROM dbm_difficulty d
        JOIN charts c ON d.chart_id = c.id
        JOIN songs s ON c.song_key = s.key
        LEFT JOIN scores_normal_view sc ON c.song_key = sc.song_key AND c.difficulty = sc.difficulty AND sc.battle_type = 'DBM' AND sc.user_id = ?
        {where_sql}
        ORDER BY
            CASE WHEN d.table_name LIKE '%11%' THEN 1
                 WHEN d.table_name LIKE '%10%' THEN 2
                 WHEN d.table_name LIKE '%9%' THEN 3
                 ELSE 4 END ASC,
            d.tier_order ASC,
            c.level DESC,
            s.full_title ASC
    """
    cur.execute(sql, params)
    all_rows = cur.fetchall()

    cur.execute("""
        SELECT chart_id, tier
        FROM dbr_difficulty
        WHERE tier != '未划分'
        ORDER BY tier_order ASC
    """)
    dbr_lookup = {}
    for dbr_row in cur.fetchall():
        cid = dbr_row["chart_id"]
        if cid not in dbr_lookup:
            dbr_lookup[cid] = dbr_row["tier"]

    conn.close()

    # Organize into tier groups keyed by (table_name, tier)
    group_map = {}
    table_stats_map = {}
    global_lamps = {"FC": 0, "EXH": 0, "H-CLEAR": 0, "CLEAR": 0, "E-CLEAR": 0, "A-CLEAR": 0, "FAILED": 0, "NO_PLAY": 0}
    total_count = 0
    cleared_count = 0
    green_cleared_count = 0

    for row in all_rows:
        tbl = row["table_name"]
        t_name = row["tier"]
        c_lamp = canonical_lamp(row["true_lamp"])
        rank = LAMP_ORDER.get(c_lamp, 0)

        total_count += 1
        global_lamps[c_lamp] = global_lamps.get(c_lamp, 0) + 1
        if rank >= 2:
            cleared_count += 1
        if rank >= 3:
            green_cleared_count += 1

        if tbl not in table_stats_map:
            table_stats_map[tbl] = {
                "table_name": tbl,
                "total": 0,
                "cleared": 0,
                "green_cleared": 0,
                "tiers": []
            }
        table_stats_map[tbl]["total"] += 1
        if rank >= 2:
            table_stats_map[tbl]["cleared"] += 1
        if rank >= 3:
            table_stats_map[tbl]["green_cleared"] += 1
        if t_name not in table_stats_map[tbl]["tiers"]:
            table_stats_map[tbl]["tiers"].append(t_name)

        group_key = f"{tbl}_{t_name}"
        if group_key not in group_map:
            disp_title = f"{t_name}" if tbl == "未划分" else f"{tbl.split()[0]} {t_name}"
            group_map[group_key] = {
                "key": group_key,
                "table_name": tbl,
                "tier": t_name,
                "display_name": disp_title,
                "tier_order": row["tier_order"],
                "level": row["level"],
                "total": 0,
                "cleared": 0,
                "green_cleared": 0,
                "lamp_counts": {"FC": 0, "EXH": 0, "H-CLEAR": 0, "CLEAR": 0, "E-CLEAR": 0, "A-CLEAR": 0, "FAILED": 0, "NO_PLAY": 0},
                "all_charts": []
            }

        g_obj = group_map[group_key]
        g_obj["total"] += 1
        g_obj["lamp_counts"][c_lamp] = g_obj["lamp_counts"].get(c_lamp, 0) + 1
        if rank >= 2:
            g_obj["cleared"] += 1
        if rank >= 3:
            g_obj["green_cleared"] += 1

        diff_char = row["difficulty"][0] if row["difficulty"] else ""
        chart_code = f"{row['song_id']}({diff_char})"
        chart_item = {
            "id": chart_code,
            "chart_id": row["chart_id"],
            "song_id": row["song_id"],
            "music_id": row["song_id"],
            "chart_code": chart_code,
            "dbm_id": row["dbm_row_id"],
            "song_key": row["song_key"],
            "version": row["version"],
            "version_name": row["version_name"],
            "eagate_title": row["eagate_title"],
            "eagate_version": row["eagate_version"],
            "song_title": row["song_title"],
            "base_title": row["base_title"],
            "subtitle": row["subtitle"] or "",
            "difficulty": row["difficulty"],
            "level": row["level"],
            "notes": row["notes"],
            "is_deleted": bool(row["availability"] == "DEL"),
            "availability": row["availability"],
            "in_ac": bool(row["in_ac"]),
            "in_inf": bool(row["in_inf"]),
            "raw_title": row["raw_title"],
            "dbr_tier": dbr_lookup.get(row["chart_id"]),
            "lamp": c_lamp,
            "rank": rank,
            "score": row["score"],
            "score_rate": row["score_rate"],
            "dj_level": row["dj_level"],
            "image_path": row["image_path"],
            "source": row["source"],
            "is_streaming": bool(row["source"] == "streaming"),
            "has_image": bool(row["image_path"] and not (row["image_path"] or "").startswith("stream:")),
            "is_manual": bool(c_lamp != "NO_PLAY" and row["source"] == "manual" and not row["score"]),
            "played_at": row["played_at"],
            "battle_type": row["battle_type"],
            "lamp_has_ascr": row["lamp_has_ascr"],
            "lamp_score_id": row["lamp_score_id"],
            "score_true_lamp": row["score_true_lamp"]
        }
        g_obj["all_charts"].append(chart_item)

    # Filter tiers and charts
    output_tiers = []
    filtered_charts_count = 0

    # Sort groups: ☆10 first, then ☆9, then 未划分; within table by tier_order
    def sort_key(item):
        tbl = item[1]["table_name"]
        order = item[1]["tier_order"]
        tbl_prio = 1 if "10" in tbl else (2 if "9" in tbl else 3)
        return (tbl_prio, order)

    for g_key, g_info in sorted(group_map.items(), key=sort_key):
        if table_name and g_info["table_name"] != table_name:
            continue
        if tier and g_info["tier"] != tier:
            continue

        matched_charts = []
        for ch in g_info["all_charts"]:
            if level is not None and ch["level"] != level:
                continue

            if search:
                term = search.strip().lower()
                if (term not in ch["song_title"].lower() and
                    term not in ch["raw_title"].lower() and
                    term not in ch.get("subtitle", "").lower()):
                    continue

            if lamp:
                l_filter = lamp.lower()
                if l_filter == "cleared" and ch["rank"] < 2:
                    continue
                elif l_filter == "green_cleared" and ch["rank"] < 3:
                    continue
                elif l_filter == "not_cleared" and ch["rank"] >= 2:
                    continue
                elif l_filter == "noplay" and ch["lamp"] != "NO_PLAY":
                    continue
                elif l_filter == "failed" and ch["lamp"] != "FAILED":
                    continue
                elif l_filter in ("assist", "a-clear") and ch["lamp"] != "A-CLEAR":
                    continue
                elif l_filter in ("easy", "e-clear") and ch["lamp"] != "E-CLEAR":
                    continue
                elif l_filter in ("clear", "normal") and ch["lamp"] != "CLEAR":
                    continue
                elif l_filter in ("hard", "h-clear") and ch["lamp"] != "H-CLEAR":
                    continue
                elif l_filter in ("exh", "ex_hard_clear") and ch["lamp"] != "EXH":
                    continue
                elif l_filter in ("fc", "full_combo") and ch["lamp"] != "FC":
                    continue

            matched_charts.append(ch)

        filtered_charts_count += len(matched_charts)
        tier_summary = {
            "key": g_info["key"],
            "table_name": g_info["table_name"],
            "tier": g_info["tier"],
            "display_name": g_info["display_name"],
            "tier_order": g_info["tier_order"],
            "level": g_info["level"],
            "total": g_info["total"],
            "cleared": g_info["cleared"],
            "green_cleared": g_info["green_cleared"],
            "clear_rate": round((g_info["cleared"] / g_info["total"] * 100), 1) if g_info["total"] > 0 else 0.0,
            "green_clear_rate": round((g_info["green_cleared"] / g_info["total"] * 100), 1) if g_info["total"] > 0 else 0.0,
            "lamp_counts": g_info["lamp_counts"],
            "charts_count": len(matched_charts),
            "charts": matched_charts
        }
        output_tiers.append(tier_summary)

    tables_list = []
    for tbl_name in ["☆11 DBM 难易度表", "☆10 DBM 难易度表", "☆9 DBM 难易度表", "未划分"]:
        if tbl_name in table_stats_map:
            ts = table_stats_map[tbl_name]
            tables_list.append({
                "table_name": tbl_name,
                "total": ts["total"],
                "cleared": ts["cleared"],
                "green_cleared": ts["green_cleared"],
                "clear_rate": round((ts["cleared"] / ts["total"] * 100), 1) if ts["total"] > 0 else 0.0,
                "green_clear_rate": round((ts["green_cleared"] / ts["total"] * 100), 1) if ts["total"] > 0 else 0.0,
                "tiers": ts["tiers"]
            })

    return _table_cache_put(_ck, {
        "summary": {
            "total_charts": total_count,
            "cleared_charts": cleared_count,
            "green_cleared_charts": green_cleared_count,
            "clear_rate": round((cleared_count / total_count * 100), 2) if total_count > 0 else 0.0,
            "green_clear_rate": round((green_cleared_count / total_count * 100), 2) if total_count > 0 else 0.0,
            "lamp_breakdown": global_lamps,
            "tables": tables_list,
            "filtered_charts_count": filtered_charts_count
        },
        "tiers": output_tiers
    }, request)

@app.post("/api/dbm-table/lamp")
def update_dbm_lamp(req: QuickLampRequest, request: Request):
    require_owner_or_admin(request, DB_PATH, req.user_id or 1)
    req.battle_type = "DBM"
    return save_quick_lamp_record(req, default_mirror="OFF/MIR", default_desc="右M (1P OFF / 2P MIR)")

# ----------------- TIER VOTING & COMMENTS SYSTEM -----------------

DBR_TIERS_ORDERED = [
    "Я-4", "Я-3", "Я-2", "Я-1", "Я0",
    "Я1", "Я2", "Я3", "Я4", "Я5", "Я6",
    "Я7", "Я8", "Я9", "Я10",
    "ЯЯ1", "ЯЯ2", "ЯЯ3", "ЯЯ4", "ЯЯ5", "ЯЯ6", "ЯЯ7"
]
DBM_11_TIERS_ORDERED = ["-2", "-1", "⓪", "①", "②", "③", "④", "⑤", "⑥"]
DBM_10_TIERS_ORDERED = ["-2", "-1", "⓪", "①", "②", "③", "④", "⑤"]
DBM_9_TIERS_ORDERED = ["-2", "-1", "⓪", "①", "②", "③", "④", "⑤", "⑥"]

DBR_TIER_MAP = {
    "ЯЯ7": (1, "外星人篇"), "ЯЯ6": (2, "外星人篇"), "ЯЯ5": (3, "外星人篇"),
    "ЯЯ4": (4, "外星人篇"), "ЯЯ3": (5, "外星人篇"), "ЯЯ2": (6, "外星人篇"),
    "ЯЯ1": (7, "外星人篇"), "Я10": (8, "皆传篇"), "Я9": (9, "皆传篇"),
    "Я8": (10, "皆传篇"), "Я7": (11, "皆传篇"), "Я6": (12, "进阶篇"),
    "Я5": (13, "进阶篇"), "Я4": (14, "进阶篇"), "Я3": (15, "进阶篇"),
    "Я2": (16, "进阶篇"), "Я1": (17, "进阶篇"), "Я0": (18, "入门篇"),
    "Я-1": (19, "入门篇"), "Я-2": (20, "入门篇"), "Я-3": (21, "入门篇"),
    "Я-4": (22, "入门篇"), "未划分": (99, "未划分")
}

DBM_11_TIER_ORDER = {"⑥": 1, "⑤": 2, "④": 3, "③": 4, "②": 5, "①": 6, "⓪": 7, "-1": 8, "-2": 9, "未划分": 99}
DBM_10_TIER_ORDER = {"⑤": 1, "④": 2, "③": 3, "②": 4, "①": 5, "⓪": 6, "-1": 7, "-2": 8, "未划分": 99}
DBM_9_TIER_ORDER = {"⑥": 1, "⑤": 2, "④": 3, "③": 4, "②": 5, "①": 6, "⓪": 7, "-1": 8, "-2": 9, "未划分": 99}

def _resolve_chart_tier_info(conn, song_key: str, difficulty: str, table_type: str):
    cur = conn.cursor()
    table_type = "DBM" if table_type.upper() == "DBM" else "DBR"
    chart_id = None
    level = None
    current_tier = "未划分"
    is_unassigned = True
    is_cn_isolated = False

    if table_type == "DBR":
        cur.execute("""
            SELECT d.chart_id, d.chapter, d.tier, d.is_cn_isolated, c.level
            FROM dbr_difficulty d
            JOIN charts c ON d.chart_id = c.id
            WHERE d.song_key = ? AND d.difficulty = ?
        """, (song_key, difficulty))
        row = cur.fetchone()
        if row:
            chart_id = row["chart_id"]
            level = row["level"]
            is_cn_isolated = bool(row["is_cn_isolated"])
            t = (row["tier"] or "").strip()
            if t and t != "未划分":
                current_tier = t
                is_unassigned = False
    else:
        cur.execute("""
            SELECT d.chart_id, d.table_name, d.tier, c.level
            FROM dbm_difficulty d
            JOIN charts c ON d.chart_id = c.id
            WHERE d.song_key = ? AND d.difficulty = ?
            ORDER BY CASE WHEN d.tier != '未划分' THEN 0 ELSE 1 END ASC
        """, (song_key, difficulty))
        row = cur.fetchone()
        if row:
            chart_id = row["chart_id"]
            level = row["level"]
            t = (row["tier"] or "").strip()
            if t and t != "未划分":
                current_tier = t
                is_unassigned = False

    if not chart_id:
        cur.execute("SELECT id, level FROM charts WHERE song_key = ? AND style = 'SP' AND difficulty = ?", (song_key, difficulty))
        ch_row = cur.fetchone()
        if ch_row:
            chart_id = ch_row["id"]
            level = ch_row["level"]

    allowed_tiers = []
    if table_type == "DBR":
        ordered = DBR_TIERS_ORDERED
        if not is_unassigned and current_tier in ordered:
            curr_idx = ordered.index(current_tier)
            for offset in range(-2, 3):
                idx = curr_idx + offset
                if 0 <= idx < len(ordered):
                    t = ordered[idx]
                    lbl = f"{t} ({'+' if offset > 0 else ''}{offset})" if offset != 0 else f"{t} (原评基准)"
                    allowed_tiers.append({"tier": t, "offset": offset, "label": lbl})
        else:
            for t in ordered:
                allowed_tiers.append({"tier": t, "offset": 0, "label": t})
    else:
        ordered = DBM_11_TIERS_ORDERED if (level == 11) else (DBM_10_TIERS_ORDERED if (level == 10) else (DBM_9_TIERS_ORDERED if level == 9 else DBM_10_TIERS_ORDERED))
        prefix = "11DBM" if level == 11 else ("10DBM" if level == 10 else ("9DBM" if level == 9 else "DBM"))
        if not is_unassigned and current_tier in ordered:
            curr_idx = ordered.index(current_tier)
            for offset in range(-2, 3):
                idx = curr_idx + offset
                if 0 <= idx < len(ordered):
                    t = ordered[idx]
                    disp_t = f"{prefix}{t}"
                    lbl = f"{disp_t} ({'+' if offset > 0 else ''}{offset})" if offset != 0 else f"{disp_t} (原评基准)"
                    allowed_tiers.append({"tier": t, "display_tier": disp_t, "offset": offset, "label": lbl})
        else:
            for t in ordered:
                disp_t = f"{prefix}{t}"
                allowed_tiers.append({"tier": t, "display_tier": disp_t, "offset": 0, "label": disp_t})

    return {
        "chart_id": chart_id,
        "level": level,
        "table_type": table_type,
        "current_tier": current_tier,
        "is_unassigned": is_unassigned,
        "is_cn_isolated": is_cn_isolated,
        "allowed_tiers": allowed_tiers
    }

@app.get("/api/chart-votes")
def get_chart_votes(
    song_key: str,
    difficulty: str,
    table_type: str = "DBR",
    user_id: int = Query(1)
):
    conn = get_db()
    info = _resolve_chart_tier_info(conn, song_key, difficulty, table_type)
    cur = conn.cursor()

    # Filter by current_tier so that past comments prior to the latest tier update are not shown outside
    cur.execute("""
        SELECT id, user_id, dj_name, current_tier, voted_tier, tier_offset, is_cn, comment,
               strftime('%Y-%m-%d %H:%M', created_at) as created_at
        FROM chart_votes
        WHERE song_key = ? AND difficulty = ? AND table_type = ? AND current_tier = ?
        ORDER BY created_at DESC
    """, (song_key, difficulty, info["table_type"], info["current_tier"]))
    votes = [dict(r) for r in cur.fetchall()]

    my_vote = None
    tier_counts = {}
    cn_votes_count = 0
    for v in votes:
        vt = v["voted_tier"]
        tier_counts[vt] = tier_counts.get(vt, 0) + 1
        v["is_cn"] = bool(v.get("is_cn", 0))
        if v["is_cn"]:
            cn_votes_count += 1
        if v["user_id"] == user_id:
            my_vote = v

    # Fetch change log history for this chart
    cur.execute("""
        SELECT id, batch_id, old_tier, new_tier, is_cn, comments_json,
               strftime('%Y-%m-%d %H:%M', changed_at) as changed_at
        FROM tier_change_logs
        WHERE chart_id = ? AND table_type = ?
        ORDER BY changed_at DESC
    """, (info["chart_id"], info["table_type"]))
    history = []
    for h in cur.fetchall():
        hd = dict(h)
        hd["is_cn"] = bool(hd.get("is_cn", 0))
        try:
            hd["comments"] = json.loads(hd.get("comments_json") or "[]")
        except Exception:
            hd["comments"] = []
        history.append(hd)

    conn.close()
    return {
        "song_key": song_key,
        "difficulty": difficulty,
        "table_type": info["table_type"],
        "chart_id": info["chart_id"],
        "level": info["level"],
        "current_tier": info["current_tier"],
        "is_unassigned": info["is_unassigned"],
        "is_cn_isolated": info.get("is_cn_isolated", False),
        "allowed_tiers": info["allowed_tiers"],
        "my_vote": my_vote,
        "summary": {
            "total_votes": len(votes),
            "tier_counts": tier_counts,
            "cn_votes": cn_votes_count
        },
        "votes": votes,
        "history": history
    }

@app.post("/api/chart-votes")
def submit_chart_vote(req: VoteRequest, request: Request):
    me = require_auth(request, DB_PATH)
    conn = get_db()
    cur = conn.cursor()
    table_type = "DBM" if req.table_type.upper() == "DBM" else "DBR"
    info = _resolve_chart_tier_info(conn, req.song_key, req.difficulty, table_type)

    user_id = me["id"]
    dj_name = me["dj_name"]

    voted_tier = req.voted_tier.strip()
    if not voted_tier:
        conn.close()
        raise HTTPException(status_code=400, detail="请选择体感难度")

    clean_voted_tier = voted_tier
    if table_type == "DBM":
        for pfx in ["10DBM", "9DBM", "DBM"]:
            if clean_voted_tier.startswith(pfx):
                clean_voted_tier = clean_voted_tier[len(pfx):]
                break

    tier_offset = 0
    valid_tiers = [item["tier"] for item in info["allowed_tiers"]]
    if clean_voted_tier not in valid_tiers and voted_tier not in valid_tiers:
        conn.close()
        raise HTTPException(status_code=400, detail=f"提议难度不在允许范围内 (可选: {', '.join(valid_tiers)})")

    for item in info["allowed_tiers"]:
        if item["tier"] in (clean_voted_tier, voted_tier):
            tier_offset = item.get("offset", 0)
            break

    is_cn = 1 if req.is_cn else 0

    cur.execute("""
        INSERT INTO chart_votes (
            chart_id, song_key, difficulty, table_type, user_id, dj_name,
            current_tier, voted_tier, tier_offset, is_cn, comment, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        ON CONFLICT(song_key, difficulty, table_type, user_id) DO UPDATE SET
            chart_id = excluded.chart_id,
            current_tier = excluded.current_tier,
            voted_tier = excluded.voted_tier,
            tier_offset = excluded.tier_offset,
            is_cn = excluded.is_cn,
            comment = excluded.comment,
            created_at = CURRENT_TIMESTAMP
    """, (
        info["chart_id"], req.song_key, req.difficulty, table_type, user_id, dj_name,
        info["current_tier"], clean_voted_tier, tier_offset, is_cn, (req.comment or "").strip()
    ))
    conn.commit()
    conn.close()

    return {
        "success": True,
        "message": "投票/提案成功！",
        "voted_tier": clean_voted_tier,
        "tier_offset": tier_offset,
        "is_cn": bool(is_cn)
    }

@app.delete("/api/chart-votes/{vote_id}")
def delete_chart_vote(vote_id: int):
    conn = get_db()
    cur = conn.cursor()
    cur.execute("DELETE FROM chart_votes WHERE id = ?", (vote_id,))
    conn.commit()
    conn.close()
    return {"success": True}

# ----------------- TIER CHANGE LOGS SYSTEM -----------------

@app.get("/api/tier-change-logs")
def get_tier_change_logs(
    table_type: Optional[str] = None,
    level: Optional[int] = None,
    chart_id: Optional[int] = None,
    song_key: Optional[str] = None
):
    conn = get_db()
    cur = conn.cursor()
    where_clauses = []
    params = []
    if table_type:
        where_clauses.append("table_type = ?")
        params.append(table_type.upper())
    if level is not None:
        where_clauses.append("table_level = ?")
        params.append(level)
    if chart_id is not None:
        where_clauses.append("chart_id = ?")
        params.append(chart_id)
    if song_key:
        where_clauses.append("song_key = ?")
        params.append(song_key)

    where_sql = ("WHERE " + " AND ".join(where_clauses)) if where_clauses else ""
    sql = f"""
        SELECT id, batch_id, table_type, table_level, chart_id, song_key, song_title,
               difficulty, old_tier, new_tier, is_cn, comments_json,
               strftime('%Y-%m-%d %H:%M', changed_at) as changed_at
        FROM tier_change_logs
        {where_sql}
        ORDER BY changed_at DESC, id DESC
    """
    cur.execute(sql, params)
    rows = cur.fetchall()
    logs = []
    for r in rows:
        d = dict(r)
        d["is_cn"] = bool(d.get("is_cn", 0))
        try:
            d["comments"] = json.loads(d.get("comments_json") or "[]")
        except Exception:
            d["comments"] = []
        logs.append(d)
    conn.close()
    return {"logs": logs, "total": len(logs)}

@app.post("/api/tier-change-logs/apply")
def apply_tier_change(req: ApplyTierChangeRequest, request: Request):
    require_admin(request, DB_PATH)
    conn = get_db()
    cur = conn.cursor()
    table_type = "DBM" if req.table_type.upper() == "DBM" else "DBR"

    cur.execute("""
        SELECT c.id, c.song_key, s.title, c.difficulty, c.level
        FROM charts c JOIN songs s ON c.song_key = s.key
        WHERE c.id = ?
    """, (req.chart_id,))
    ch_row = cur.fetchone()
    if not ch_row:
        conn.close()
        raise HTTPException(status_code=404, detail="谱面未找到")

    new_tier = req.new_tier.strip()
    is_cn_val = 1 if req.is_cn else 0

    if table_type == "DBR":
        cur.execute("SELECT tier, chapter, tier_order, is_cn_isolated FROM dbr_difficulty WHERE chart_id = ?", (req.chart_id,))
        row = cur.fetchone()
        old_tier = row["tier"] if row else "未划分"

        tier_info = DBR_TIER_MAP.get(new_tier, (99, "未划分"))
        tier_order, chapter = tier_info[0], tier_info[1]

        cur.execute("""
            UPDATE dbr_difficulty
            SET tier = ?, chapter = ?, tier_order = ?, is_cn_isolated = ?
            WHERE chart_id = ?
        """, (new_tier, chapter, tier_order, is_cn_val, req.chart_id))
    else:
        table_name = f"☆{ch_row['level']} DBM 难易度表"
        cur.execute("SELECT tier, tier_order FROM dbm_difficulty WHERE chart_id = ? AND table_name = ?", (req.chart_id, table_name))
        row = cur.fetchone()
        old_tier = row["tier"] if row else "未划分"

        tier_order = DBM_11_TIER_ORDER.get(new_tier, 50) if ch_row["level"] == 11 else (DBM_10_TIER_ORDER.get(new_tier, 50) if ch_row["level"] == 10 else DBM_9_TIER_ORDER.get(new_tier, 50))
        cur.execute("""
            UPDATE dbm_difficulty
            SET tier = ?, tier_order = ?
            WHERE chart_id = ? AND table_name = ?
        """, (new_tier, tier_order, req.chart_id, table_name))

    # Fetch active votes/comments to archive into the change log
    cur.execute("""
        SELECT id, user_id, dj_name, voted_tier, is_cn, comment,
               strftime('%Y-%m-%d %H:%M', created_at) as created_at
        FROM chart_votes
        WHERE chart_id = ? AND table_type = ?
        ORDER BY created_at ASC
    """, (req.chart_id, table_type))
    active_comments = [dict(r) for r in cur.fetchall()]
    for c in active_comments:
        c["is_cn"] = bool(c.get("is_cn", 0))

    batch_id = req.batch_id or datetime.now().strftime("%Y-%m-%d 定级更新")
    cur.execute("""
        INSERT INTO tier_change_logs (
            batch_id, table_type, table_level, chart_id, song_key, song_title,
            difficulty, old_tier, new_tier, is_cn, comments_json, changed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    """, (
        batch_id, table_type, ch_row["level"], ch_row["id"], ch_row["song_key"],
        ch_row["title"], ch_row["difficulty"], old_tier, new_tier, is_cn_val,
        json.dumps(active_comments, ensure_ascii=False)
    ))

    # Delete or archive from chart_votes so outside does not show these old comments
    cur.execute("DELETE FROM chart_votes WHERE chart_id = ? AND table_type = ?", (req.chart_id, table_type))

    conn.commit()
    conn.close()

    return {
        "success": True,
        "message": f"成功将 {ch_row['title']} 定级更新为 {new_tier}，已归档历史讨论",
        "chart_id": req.chart_id,
        "old_tier": old_tier,
        "new_tier": new_tier,
        "archived_comments_count": len(active_comments)
    }

# =========================================================================
# Livestream / VOD Score Scanner API
# =========================================================================
import uuid
import threading
from core_engine.video_scanner import IIDXVideoScanner

video_scanner = IIDXVideoScanner(DB_PATH)
video_scan_tasks = {}

class VideoScanRequest(BaseModel):
    url: str
    start_time: str
    end_time: str
    user_id: Optional[str] = "MAIN"
    auto_save: Optional[bool] = True

class VideoSaveRequest(BaseModel):
    results: List[dict]
    user_id: Optional[str] = "MAIN"

def _run_background_video_scan(task_id: str, req: VideoScanRequest):
    def on_progress(p):
        video_scan_tasks[task_id].update(p)

    try:
        results = video_scanner.scan_youtube_vod_range(
            youtube_url=req.url,
            start_time_str=req.start_time,
            end_time_str=req.end_time,
            progress_callback=on_progress,
            max_workers=10
        )
        saved_count = 0
        if req.auto_save and results:
            from core_engine.score_upsert import save_scores_batch
            saved_count = save_scores_batch(DB_PATH, results, user_id=req.user_id or "MAIN")
        
        video_scan_tasks[task_id].update({
            "status": "completed",
            "percent": 100,
            "message": f"✅ 录播切片解析完成！共提取 {len(results)} 首结算成绩" + (f"，已自动存库 {saved_count} 首" if req.auto_save else ""),
            "results": results,
            "saved_count": saved_count
        })
    except Exception as e:
        video_scan_tasks[task_id].update({
            "status": "error",
            "percent": 0,
            "message": f"录播扫描失败: {str(e)}",
            "results": []
        })

@app.post("/api/video/scan")
def start_video_scan(req: VideoScanRequest):
    if not req.url or not req.start_time or not req.end_time:
        raise HTTPException(status_code=400, detail="Missing url, start_time or end_time")
    
    task_id = str(uuid.uuid4())
    video_scan_tasks[task_id] = {
        "status": "starting",
        "percent": 0,
        "message": "正在初始化录播切片扫描...",
        "results": [],
        "url": req.url,
        "start_time": req.start_time,
        "end_time": req.end_time
    }
    th = threading.Thread(target=_run_background_video_scan, args=(task_id, req), daemon=True)
    th.start()
    return {"success": True, "task_id": task_id}

@app.get("/api/video/status/{task_id}")
def get_video_scan_status(task_id: str):
    task = video_scan_tasks.get(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return task

@app.post("/api/video/save")
def save_video_results(req: VideoSaveRequest):
    if not req.results:
        return {"success": True, "saved_count": 0}
    from core_engine.score_upsert import save_scores_batch
    saved_count = save_scores_batch(DB_PATH, req.results, user_id=req.user_id or "MAIN")
    return {"success": True, "saved_count": saved_count}

@app.get("/obs-overlay")
def get_obs_overlay_page():
    """Serves the OBS Studio Browser Source transparent overlay page."""
    overlay_path = os.path.join(STATIC_DIR, "obs_overlay.html")
    return FileResponse(overlay_path)

@app.get("/api/live/state")
def get_live_state():
    """Returns the current real-time live stream / OBS overlay state."""
    return live_tracker.get_status()

@app.get("/api/live/poll_event")
def poll_live_event(since_id: int = 0, timeout: float = 25.0):
    """Long-polls for the next key live event (song_enter / song_result)."""
    return live_tracker.wait_next_event(since_id=since_id, timeout=timeout)

@app.post("/api/live/mode")
def set_live_mode(mode: str = Query(..., description="DBR or DBM")):
    """Manually switches the active battle mode (DBR / DBM)."""
    m = mode.upper()
    if m in ["DBR", "DBM", "DP"]:
        live_tracker.active_battle_mode = m
        if live_tracker.current_song:
            live_tracker.current_song["battle_type"] = m
            sk = live_tracker.current_song.get("song_key")
            diff = live_tracker.current_song.get("difficulty", "ANOTHER")
            if sk:
                tiers = live_tracker.get_tier_info(sk, diff)
                live_tracker.current_song["dbr_tier"] = tiers.get("dbr")
                live_tracker.current_song["dbm_tier"] = tiers.get("dbm")
            live_tracker._emit("song_enter", live_tracker.current_song)
        return {"success": True, "mode": m}
    raise HTTPException(status_code=400, detail="Mode must be DBR, DBM, or DP")

@app.post("/api/live/feed_frame")
async def feed_live_frame(file: UploadFile = File(...)):
    """Receives a live broadcast frame (from OBS script / capture card) and drives the state machine in memory."""
    content = await file.read()
    arr = np.frombuffer(content, dtype=np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is not None:
        cv2.imwrite('/tmp/live_now.png', img)
        st = live_tracker.process_frame(img)
    else:
        st = live_tracker.get_status()
    return {"success": True, "state": st}

@app.get("/api/obs/status")
def get_obs_status():
    """Returns OBS WebSocket connection status and available sources."""
    return obs_bridge.get_status()

@app.post("/api/obs/source")
def set_obs_source(source: str = Query(..., description="Target source name")):
    """Switches the OBS source to be captured and analyzed."""
    obs_bridge.set_target_source(source)
    return {"success": True, "target_source": source}

@app.post("/api/live/simulate")
def simulate_live_step(step: str = Query("splash", description="splash | playing | result | idle")):
    """Simulates live stream lifecycle for testing OBS Studio browser source."""
    if step == "splash":
        # Simulate loading splash screen
        img_path = "/Users/wangzeyu/.gemini/antigravity/brain/b53c5dd3-406c-4152-9106-bcc6fcbd9ebe/.user_uploaded/media_1795129382124_0e4c767a.jpg"
        st = live_tracker.process_frame(img_path, save_to_db=False)
    elif step == "playing":
        # Simulate playing HUD
        img_path = "/Users/wangzeyu/.gemini/antigravity/brain/b53c5dd3-406c-4152-9106-bcc6fcbd9ebe/.user_uploaded/media_1795129428380_72dc7cbe.jpg"
        st = live_tracker.process_frame(img_path, save_to_db=False)
    elif step == "result":
        # Simulate result screen
        img_path = "/Users/wangzeyu/.gemini/antigravity/brain/b53c5dd3-406c-4152-9106-bcc6fcbd9ebe/.user_uploaded/media_1795129548329_055540df.jpg"
        st = live_tracker.process_frame(img_path, save_to_db=False)
    else:
        live_tracker.state = "IDLE"
        live_tracker.current_song = None
        st = live_tracker.get_status()
    return {"success": True, "state": st}

@app.get("/api/obs/status")
def get_obs_status():
    """Returns OBS WebSocket connection status and available sources."""
    return obs_bridge.get_status()

@app.post("/api/obs/source")
def set_obs_source(source: str = Query(..., description="Target source name")):
    """Switches the OBS source to be captured and analyzed."""
    obs_bridge.set_target_source(source)
    return {"success": True, "target_source": source}

OCR_FEEDBACK_DIR = os.path.join(os.path.dirname(DB_PATH), "ocr_feedback")
_OCR_FEEDBACK_RATE: dict = {}


@app.post("/api/ocr-feedback")
async def upload_ocr_feedback(
    request: Request,
    image: UploadFile = File(...),
    metadata: str = Form("{}"),
    note: str = Form(""),
):
    """Receives a compressed discrepancy photo + local OCR JSON for model improvement."""
    client_ip = request.headers.get("x-forwarded-for", "").split(",")[0].strip() or (
        request.client.host if request.client else "unknown"
    )
    now_ts = datetime.now(timezone.utc).timestamp()
    recent = [t for t in _OCR_FEEDBACK_RATE.get(client_ip, []) if now_ts - t < 3600]
    if len(recent) >= 50:
        raise HTTPException(status_code=429, detail="上传过于频繁，请稍后再试")
    recent.append(now_ts)
    _OCR_FEEDBACK_RATE[client_ip] = recent

    content = await image.read()
    if not content or len(content) > 1_600_000:
        raise HTTPException(status_code=400, detail="图片大小无效或超过 1.5MB 限制")

    os.makedirs(OCR_FEEDBACK_DIR, exist_ok=True)
    # Keep at most 300 feedback items to bound disk usage on always-free VM
    existing_jpgs = sorted(
        f for f in os.listdir(OCR_FEEDBACK_DIR) if f.endswith(".jpg")
    )
    if len(existing_jpgs) >= 300:
        for old_jpg in existing_jpgs[: len(existing_jpgs) - 299]:
            base = old_jpg[:-4]
            for ext in (".jpg", ".json"):
                p = os.path.join(OCR_FEEDBACK_DIR, base + ext)
                if os.path.exists(p):
                    try:
                        os.remove(p)
                    except OSError:
                        pass

    stamp = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S")
    fid = f"{stamp}_{uuid.uuid4().hex[:8]}"
    jpg_path = os.path.join(OCR_FEEDBACK_DIR, f"{fid}.jpg")
    json_path = os.path.join(OCR_FEEDBACK_DIR, f"{fid}.json")

    with open(jpg_path, "wb") as f:
        f.write(content)

    try:
        meta_obj = json.loads(metadata) if metadata else {}
        if not isinstance(meta_obj, dict):
            meta_obj = {"raw": str(metadata)[:500]}
    except Exception:
        meta_obj = {"raw": str(metadata)[:500]}

    me = get_current_user(request, DB_PATH)
    record = {
        "id": fid,
        "submitted_at": datetime.now(timezone.utc).isoformat(),
        "user_id": me["id"] if me else None,
        "dj_name": me.get("dj_name") if me else None,
        "note": (note or "").strip()[:300],
        "image_bytes": len(content),
        "user_agent": request.headers.get("user-agent", "")[:240],
        "recognition": meta_obj,
    }
    with open(json_path, "w", encoding="utf-8") as f:
        json.dump(record, f, ensure_ascii=False, indent=2)

    return {"success": True, "id": fid, "image_bytes": len(content)}


@app.get("/api/ocr-feedback")
def list_ocr_feedback(request: Request, limit: int = Query(50, ge=1, le=200)):
    """Admin-only listing of uploaded OCR discrepancy samples."""
    require_admin(request, DB_PATH)
    if not os.path.isdir(OCR_FEEDBACK_DIR):
        return {"items": []}
    files = sorted(
        (f for f in os.listdir(OCR_FEEDBACK_DIR) if f.endswith(".json")),
        reverse=True,
    )[:limit]
    items = []
    for fn in files:
        try:
            with open(os.path.join(OCR_FEEDBACK_DIR, fn), "r", encoding="utf-8") as f:
                items.append(json.load(f))
        except Exception:
            continue
    return {"items": items}


@app.get("/obs-dock")
def serve_obs_dock():
    """Serves the zero-install OBS Custom Browser Dock page."""
    dock_path = os.path.join(STATIC_DIR, "obs-dock.html")
    return FileResponse(dock_path, headers={"Cache-Control": "no-cache"})

# Serve uploaded images and static frontend
app.mount("/uploads", StaticFiles(directory=UPLOAD_DIR), name="uploads")
app.mount("/", StaticFiles(directory=STATIC_DIR, html=True), name="static")

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8080, reload=True)
