"""
Unified best-score upsert logic for IIDX Battle (DBR/DBM) scores.

Rules per (user_id, song_key, style, difficulty, battle_type, has_ascr):
1. One canonical record per chart + battle_type + user_id (no duplicate rows).
2. EX score & judge details (score, score_rate, dj_level, pgreat, great, good,
   bad, poor, fast, slow, combo_break, miss_count) always belong to the play
   with the highest EX score.
   - If new_ex > old_ex: replace score & all detail fields with the new play.
   - If new_ex == old_ex: keep score and fill any missing (NULL) detail fields.
   - If new_ex < old_ex: keep existing score & all detail fields untouched.
3. Clear lamp (true_lamp / clear_lamp / displayed_lamp) always keeps the
   highest-ranked lamp:
   NO_PLAY (0) < FAILED (1) < A-CLEAR (2) < E-CLEAR (3) < CLEAR (4)
   < H-CLEAR (5) < EXH-CLEAR (6) < F-COMBO (7).
"""

import sqlite3
from typing import Any, Dict, Optional
from core_engine.score_projection import MANUAL_OVERRIDE


def lamp_rank(lamp: Optional[str]) -> int:
    if not lamp:
        return 0
    u = lamp.strip().upper().replace("_", "-")
    if u in ("FC", "F-COMBO", "FULL-COMBO", "FULLCOMBO"):
        return 7
    if u in ("EXH", "EXH-CLEAR", "EX-HARD", "EX-HARD-CLEAR"):
        return 6
    if u in ("H-CLEAR", "HARD", "HARD-CLEAR"):
        return 5
    if u in ("CLEAR", "NORMAL", "NORMAL-CLEAR"):
        return 4
    if u in ("E-CLEAR", "EASY", "EASY-CLEAR"):
        return 3
    if u in ("A-CLEAR", "ASSIST", "ASSIST-CLEAR"):
        return 2
    if u in ("FAILED", "FAIL"):
        return 1
    return 0


def _compute_miss_count(data: Dict[str, Any]) -> Optional[int]:
    mc = data.get("miss_count")
    b_type = data.get("battle_type")
    bad = data.get("bad")
    poor = data.get("poor")
    if (b_type in ("DBR", "DBM") or mc is None) and (bad is not None or poor is not None):
        return (bad or 0) + (poor or 0)
    return mc


def _normalize_difficulty(diff: Optional[str]) -> str:
    u = (diff or "").strip().upper()
    if any(k in u for k in ("LEGG", "LEGGEND")):
        return "LEGGENDARIA"
    if any(k in u for k in ("ANOTHER", "NOTHER", "OTHER")):
        return "ANOTHER"
    if any(k in u for k in ("HYPER", "HYPE", "HHPER", "HPER", "YPER")):
        return "HYPER"
    if any(k in u for k in ("NORMAL", "NORM", "RMAL")):
        return "NORMAL"
    if any(k in u for k in ("BEGINNER", "BEGIN")):
        return "BEGINNER"
    return "ANOTHER"


def upsert_best_score(cur: sqlite3.Cursor, data: Dict[str, Any]) -> int:
    """
    Upserts a score into `scores` using the highest-EX-detail + best-lamp rule.
    Returns the affected `score_id`.
    """
    user_id = data.get("user_id") or 1
    song_key = data.get("song_key")
    style = data.get("style") or "DP"
    difficulty = _normalize_difficulty(data.get("difficulty"))
    battle_type = data.get("battle_type") or "DBR"

    value=data.get("has_ascr")
    ascr=int(value) if type(value) in (bool,int) and value in (0,1) else None
    # Serialize selection and upsert, including the first insert, without imposing
    # a new historical uniqueness index on existing rows.
    if not cur.connection.in_transaction:
        cur.execute("BEGIN IMMEDIATE")

    new_ex = data.get("score")
    if new_ex is None:
        new_ex = data.get("ex_score")
    new_ex_val = int(new_ex) if new_ex is not None else 0

    new_true_lamp = data.get("true_lamp") or data.get("clear_lamp") or "FAILED"
    new_disp_lamp = data.get("displayed_lamp") or new_true_lamp
    new_lamp_reason = data.get("lamp_reason")
    if new_lamp_reason==MANUAL_OVERRIDE: new_lamp_reason=None
    new_mc = _compute_miss_count(data)
    # A new score supersedes a prior ordinary clear/unplay override only when its
    # lamp is stronger, matching old upsert behavior. Never remove a real row.
    cur.execute("""SELECT id,true_lamp FROM scores WHERE user_id=? AND song_key=? AND style=?
                      AND difficulty=? AND battle_type=? AND lamp_reason=? AND source='manual' AND score IS NULL""",
                (user_id,song_key,style,difficulty,battle_type,MANUAL_OVERRIDE))
    stale=[r[0] for r in cur.fetchall() if lamp_rank(r[1]) < lamp_rank(new_true_lamp)]
    for rid in stale:cur.execute("DELETE FROM scores WHERE id=?", (rid,))

    cur.execute(
        """
        SELECT id, score, score_rate, dj_level, miss_count,
               pgreat, great, good, bad, poor, fast, slow, combo_break,
               clear_lamp, true_lamp, displayed_lamp, lamp_reason,
               mirror_type, mirror_desc, has_ascr, play_options,
               image_path, source, played_at
        FROM scores
        WHERE user_id = ? AND song_key = ? AND style = ? AND difficulty = ? AND battle_type = ?
          AND has_ascr IS ? AND NOT (COALESCE(lamp_reason,'') = ? AND COALESCE(source,'')='manual' AND score IS NULL)
        ORDER BY COALESCE(score, 0) DESC, id DESC
        LIMIT 1
        """,
        (user_id, song_key, style, difficulty, battle_type, ascr, MANUAL_OVERRIDE),
    )
    row = cur.fetchone()

    if not row:
        played_at = data.get("played_at")
        if played_at:
            cur.execute(
                """
                INSERT INTO scores (
                    song_key, style, difficulty, battle_type, mirror_type, mirror_desc, has_ascr,
                    displayed_lamp, true_lamp, clear_lamp, lamp_reason, dj_level, score, score_rate,
                    miss_count, pgreat, great, good, bad, poor, fast, slow, combo_break,
                    play_options, image_path, played_at, user_id, source
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?
                )
                """,
                (
                    song_key, style, difficulty, battle_type,
                    data.get("mirror_type"), data.get("mirror_desc"),
                    ascr,
                    new_disp_lamp, new_true_lamp, new_true_lamp, new_lamp_reason,
                    data.get("dj_level"), new_ex if new_ex is not None else None, data.get("score_rate"),
                    new_mc, data.get("pgreat"), data.get("great"), data.get("good"),
                    data.get("bad"), data.get("poor"), data.get("fast"), data.get("slow"),
                    data.get("combo_break"), data.get("play_options"), data.get("image_path"),
                    played_at, user_id, data.get("source") or "streaming",
                ),
            )
        else:
            cur.execute(
                """
                INSERT INTO scores (
                    song_key, style, difficulty, battle_type, mirror_type, mirror_desc, has_ascr,
                    displayed_lamp, true_lamp, clear_lamp, lamp_reason, dj_level, score, score_rate,
                    miss_count, pgreat, great, good, bad, poor, fast, slow, combo_break,
                    play_options, image_path, user_id, source
                ) VALUES (
                    ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?, ?, ?, ?, ?,
                    ?, ?, ?, ?
                )
                """,
                (
                    song_key, style, difficulty, battle_type,
                    data.get("mirror_type"), data.get("mirror_desc"),
                    ascr,
                    new_disp_lamp, new_true_lamp, new_true_lamp, new_lamp_reason,
                    data.get("dj_level"), new_ex if new_ex is not None else None, data.get("score_rate"),
                    new_mc, data.get("pgreat"), data.get("great"), data.get("good"),
                    data.get("bad"), data.get("poor"), data.get("fast"), data.get("slow"),
                    data.get("combo_break"), data.get("play_options"), data.get("image_path"),
                    user_id, data.get("source") or "streaming",
                ),
            )
        return cur.lastrowid

    (
        score_id, old_score, old_rate, old_dj, old_mc,
        old_pg, old_gr, old_gd, old_bd, old_pr, old_fa, old_sl, old_cb,
        old_clear, old_true, old_disp, old_reason,
        old_mtype, old_mdesc, old_ascr, old_opts,
        old_img, old_src, old_played_at,
    ) = row

    old_ex_val = int(old_score) if old_score is not None else 0
    old_lamp = old_true or old_clear

    # 1. Lamp: always keep the best lamp
    if lamp_rank(new_true_lamp) > lamp_rank(old_lamp):
        best_true = new_true_lamp
        best_clear = new_true_lamp
        best_disp = new_disp_lamp
        best_reason = new_lamp_reason or old_reason
    else:
        best_true = old_true or old_clear or new_true_lamp
        best_clear = best_true
        best_disp = old_disp or new_disp_lamp
        best_reason = old_reason or new_lamp_reason

    # 2. Score & detail: always belong to the highest EX score
    if new_ex is not None and new_ex_val > old_ex_val:
        out_score = new_ex_val
        out_rate = data.get("score_rate") if data.get("score_rate") is not None else old_rate
        out_dj = data.get("dj_level") or old_dj
        out_pg = data.get("pgreat")
        out_gr = data.get("great")
        out_gd = data.get("good")
        out_bd = data.get("bad")
        out_pr = data.get("poor")
        out_fa = data.get("fast")
        out_sl = data.get("slow")
        out_cb = data.get("combo_break")
        out_mc = new_mc
        out_mtype = data.get("mirror_type") or old_mtype
        out_mdesc = data.get("mirror_desc") or old_mdesc
        out_ascr = ascr
        out_opts = data.get("play_options") or old_opts
        out_img = data.get("image_path") or old_img
        out_src = data.get("source") or old_src
        out_played_at = data.get("played_at")
    elif new_ex is not None and new_ex_val == old_ex_val and new_ex_val > 0:
        # Same highest EX score: fill missing detail fields without losing existing ones
        out_score = old_score
        out_rate = old_rate if old_rate is not None else data.get("score_rate")
        out_dj = old_dj or data.get("dj_level")
        out_pg = old_pg if old_pg is not None else data.get("pgreat")
        out_gr = old_gr if old_gr is not None else data.get("great")
        out_gd = old_gd if old_gd is not None else data.get("good")
        out_bd = old_bd if old_bd is not None else data.get("bad")
        out_pr = old_pr if old_pr is not None else data.get("poor")
        out_fa = old_fa if old_fa is not None else data.get("fast")
        out_sl = old_sl if old_sl is not None else data.get("slow")
        out_cb = old_cb if old_cb is not None else data.get("combo_break")
        out_mc = old_mc if old_mc is not None else new_mc
        if out_mc is None and (out_bd is not None or out_pr is not None):
            out_mc = (out_bd or 0) + (out_pr or 0)
        out_mtype = old_mtype or data.get("mirror_type")
        out_mdesc = old_mdesc or data.get("mirror_desc")
        out_ascr = old_ascr if old_ascr is not None else (ascr)
        out_opts = old_opts or data.get("play_options")
        out_img = old_img or data.get("image_path")
        out_src = old_src or data.get("source")
        out_played_at = old_played_at
    else:
        # Lower EX score (or no score): keep existing score & all detail fields intact
        out_score = old_score
        out_rate = old_rate
        out_dj = old_dj
        out_pg = old_pg
        out_gr = old_gr
        out_gd = old_gd
        out_bd = old_bd
        out_pr = old_pr
        out_fa = old_fa
        out_sl = old_sl
        out_cb = old_cb
        out_mc = old_mc
        out_mtype = old_mtype
        out_mdesc = old_mdesc
        out_ascr = old_ascr
        out_opts = old_opts
        out_img = old_img
        out_src = old_src
        out_played_at = old_played_at

    if out_played_at:
        cur.execute(
            """
            UPDATE scores SET
                mirror_type = ?, mirror_desc = ?, has_ascr = ?,
                displayed_lamp = ?, true_lamp = ?, clear_lamp = ?, lamp_reason = ?,
                dj_level = ?, score = ?, score_rate = ?, miss_count = ?,
                pgreat = ?, great = ?, good = ?, bad = ?, poor = ?,
                fast = ?, slow = ?, combo_break = ?, play_options = ?,
                played_at = ?, image_path = ?, source = ?
            WHERE id = ?
            """,
            (
                out_mtype, out_mdesc, out_ascr,
                best_disp, best_true, best_clear, best_reason,
                out_dj, out_score, out_rate, out_mc,
                out_pg, out_gr, out_gd, out_bd, out_pr,
                out_fa, out_sl, out_cb, out_opts,
                out_played_at, out_img, out_src, score_id,
            ),
        )
    else:
        cur.execute(
            """
            UPDATE scores SET
                mirror_type = ?, mirror_desc = ?, has_ascr = ?,
                displayed_lamp = ?, true_lamp = ?, clear_lamp = ?, lamp_reason = ?,
                dj_level = ?, score = ?, score_rate = ?, miss_count = ?,
                pgreat = ?, great = ?, good = ?, bad = ?, poor = ?,
                fast = ?, slow = ?, combo_break = ?, play_options = ?,
                played_at = CURRENT_TIMESTAMP, image_path = ?, source = ?
            WHERE id = ?
            """,
            (
                out_mtype, out_mdesc, out_ascr,
                best_disp, best_true, best_clear, best_reason,
                out_dj, out_score, out_rate, out_mc,
                out_pg, out_gr, out_gd, out_bd, out_pr,
                out_fa, out_sl, out_cb, out_opts,
                out_img, out_src, score_id,
            ),
        )
    return score_id


def save_scores_batch(db_path: str, results: list, user_id: Any = 1) -> int:
    """Batch-upserts a list of scanned/parsed score dicts into SQLite using upsert_best_score."""
    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    if isinstance(user_id, str):
        cur.execute("SELECT id FROM users WHERE dj_name = ?", (user_id,))
        u_row = cur.fetchone()
        user_id = u_row[0] if u_row else 1

    saved = 0
    for r in results:
        if not r.get("title") or not r.get("ex_score"):
            continue
        true_lamp = r.get("true_lamp", "CLEAR")
        upsert_best_score(cur, {
            "user_id": user_id,
            "song_key": r.get("song_key") or r.get("title"),
            "style": "DP",
            "difficulty": r.get("difficulty", "ANOTHER"),
            "battle_type": r.get("battle_type", "DBR"),
            "mirror_type": r.get("mirror_type", "RAN/RAN"),
            "mirror_desc": r.get("mirror_desc", "随机 (DBR: 1P/2P RAN)"),
            "has_ascr": None, # legacy VOD scan has no reliable negative A-SCR proof
            "displayed_lamp": r.get("displayed_lamp", true_lamp),
            "true_lamp": true_lamp,
            "clear_lamp": true_lamp,
            "lamp_reason": r.get("lamp_reason", "VOD 切片自动识别"),
            "dj_level": r.get("dj_level"),
            "score": r.get("ex_score", 0),
            "score_rate": r.get("score_rate"),
            "miss_count": r.get("miss_count"),
            "pgreat": r.get("pgreat"),
            "great": r.get("great"),
            "good": r.get("good"),
            "bad": r.get("bad"),
            "poor": r.get("poor"),
            "fast": r.get("fast"),
            "slow": r.get("slow"),
            "combo_break": r.get("combo_break"),
            "play_options": ", ".join(r.get("options", [])),
            "image_path": r.get("image_path") or "stream://live",
            "source": "streaming",
        })
        saved += 1
    conn.commit()
    conn.close()
    return saved
