"""Independent best lamps for verified native OBS DBM attempts without A-SCR."""

from contextlib import closing
import re
from typing import Mapping

from core_engine.score_upsert import lamp_rank

DIFFICULTIES = frozenset(("BEGINNER", "NORMAL", "HYPER", "ANOTHER", "LEGGENDARIA"))
LAMP_CHART_CODES = {"BEGINNER":"B","NORMAL":"N","HYPER":"H","ANOTHER":"A","LEGGENDARIA":"L"}
CANONICAL = {1:"FAILED",2:"A-CLEAR",3:"E-CLEAR",4:"CLEAR",5:"H-CLEAR",6:"EXH",7:"FC"}

def ensure_schema(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS dbm_no_ascr_lamps (
            user_id INTEGER NOT NULL,
            song_key TEXT NOT NULL,
            difficulty TEXT NOT NULL,
            lamp TEXT NOT NULL,
            lamp_rank INTEGER NOT NULL CHECK (lamp_rank BETWEEN 1 AND 7),
            PRIMARY KEY (user_id, song_key, difficulty)
        )
    """)

def normalize_ingest_ascr(data):
    if not isinstance(data, Mapping):
        return None
    value=data.get("has_ascr")
    if value is True:return 1
    if value is not False:return None
    if data.get("source")=="manual":return None
    # The browser photo OCR's false currently means "token wasn't read".
    # Only a positive, verified absence can enter the no-A-SCR partition.
    if data.get("source")!="streaming" or data.get("image_path")!="stream:obs-native-plugin":
        return None
    options=data.get("play_options") or ""
    if not isinstance(options,str) or re.search(r"(?i)(?:\bA[\s_-]*SCR\b|AUTO[\s_-]*SCRATCH)",options):
        return None
    return 0

def public_guide_lamps(conn, user_id, cards):
    """Expose only these lamps for exact charts on the existing public-profile guide."""
    allowed = {(row.get("music_id"), row.get("chart")) for row in cards if isinstance(row,dict)}
    ranks = {}
    pending = conn.execute("""
        SELECT s.id, sc.difficulty, COALESCE(sc.true_lamp,sc.clear_lamp)
          FROM scores sc JOIN songs s ON s.key=sc.song_key JOIN users u ON u.id=sc.user_id
         WHERE sc.user_id=? AND sc.battle_type='DBM' AND sc.style='DP'
           AND sc.has_ascr=0 AND COALESCE(sc.source,'')!='manual'
        UNION ALL
        SELECT s.id, l.difficulty, l.lamp
          FROM dbm_no_ascr_lamps l JOIN songs s ON s.key=l.song_key JOIN users u ON u.id=l.user_id
         WHERE l.user_id=?
    """, (user_id,user_id))
    for mid,dif,lamp in pending:
        rank=lamp_rank(lamp)
        if mid is not None and dif in LAMP_CHART_CODES and rank>ranks.get((mid,dif),0):
            ranks[(mid,dif)]=rank
    matches=[(mid,dif,CANONICAL[rank]) for (mid,dif),rank in sorted(ranks.items())]
    return [{"music_id": mid, "chart": LAMP_CHART_CODES[difficulty], "lamp": lamp}
            for mid,difficulty,lamp in matches
            if difficulty in LAMP_CHART_CODES and (mid,LAMP_CHART_CODES[difficulty]) in allowed]
