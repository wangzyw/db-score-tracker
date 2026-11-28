#!/usr/bin/env python3
"""
Full IIDX Song Database Builder
Fetches and merges data from textage (titletbl, datatbl, actbl, cstbl)
Tags:
- ac_current: 街机现行 (Currently playable in arcade Pinky Crush)
- home_infinitas: 家用限定 (INFINITAS exclusive / home pack)
- deleted: 削除曲 (Originally released in AC but removed from current AC)
- cs_only: cs限定 (PlayStation 2 CS exclusive)
Outputs:
- data/iidx_database.json
- data/iidx_database.sqlite3
"""

import os
import re
import json
import html
import sqlite3
import subprocess
import urllib.request
import openpyxl
from typing import Dict, Any, List

DATA_DIR = os.path.dirname(os.path.abspath(__file__))
CACHE_DIR = os.path.join(DATA_DIR, "cache")
JSON_OUTPUT = os.path.join(DATA_DIR, "iidx_database.json")
SQLITE_OUTPUT = os.path.join(DATA_DIR, "iidx_database.sqlite3")

os.makedirs(CACHE_DIR, exist_ok=True)

VERSIONS = {
    0: "CS", 1: "1st Style / Substream", 2: "2nd Style", 3: "3rd Style",
    4: "4th Style", 5: "5th Style", 6: "6th Style", 7: "7th Style",
    8: "8th Style", 9: "9th Style", 10: "10th Style", 11: "IIDX RED",
    12: "HAPPY SKY", 13: "DistorteD", 14: "GOLD", 15: "DJ TROOPERS",
    16: "EMPRESS", 17: "SIRIUS", 18: "Resort Anthem", 19: "Lincle",
    20: "tricoro", 21: "SPADA", 22: "PENDUAL", 23: "copula",
    24: "SINOBUZ", 25: "CANNON BALLERS", 26: "Rootage", 27: "HEROIC VERSE",
    28: "BISTROVER", 29: "CastHour", 30: "RESIDENT", 31: "EPOLIS",
    32: "Pinky Crush", 33: "Sparkle Shower", 34: "ZINRAI"
}

SOURCES = {
    "titletbl.js": "https://textage.cc/score/titletbl.js",
    "datatbl.js": "https://textage.cc/score/datatbl.js",
    "actbl.js": "https://textage.cc/score/actbl.js",
    "cstbl.js": "https://textage.cc/score/cstbl.js"
}

def fetch_file(filename: str, url: str) -> None:
    cached_path = os.path.join(CACHE_DIR, filename)
    if not os.path.exists(cached_path) or os.path.getsize(cached_path) < 1000:
        print(f"Downloading {filename} from {url}...")
        headers = {"User-Agent": "Mozilla/5.0"}
        req = urllib.request.Request(url, headers=headers)
        with urllib.request.urlopen(req, timeout=15) as resp:
            content = resp.read().decode("shift_jis", errors="ignore")
            with open(cached_path, "w", encoding="utf-8") as f:
                f.write(content)

def normalize_title(title: str) -> str:
    """Normalize song title for robust fuzzy matching."""
    s = title.strip().lower()
    replacements = {
        '～': '~', '’': "'", '”': '"', '“': '"', '：': ':',
        '！': '!', '？': '?', '（': '(', '）': ')', '［': '[', '］': ']',
        '　': ' ', '★': '*', '☆': '*', '♥': '', '♡': '', '†': '', '<br>': ' ',
        '<b>': '', '</b>': ''
    }
    for k, v in replacements.items():
        s = s.replace(k, v)
    s = re.sub(r'<[^>]+>', '', s)
    s = re.sub(r'\s+', ' ', s)
    return s.strip()

def build():
    print("Building full IIDX database...")
    for filename, url in SOURCES.items():
        fetch_file(filename, url)

    # Run node extractor to cleanly parse JS files into JSON
    export_js_path = os.path.join(DATA_DIR, "export_textage.js")
    parsed_json_path = os.path.join(CACHE_DIR, "textage_parsed.json")
    if not os.path.exists(parsed_json_path):
        subprocess.run(["node", export_js_path], check=True)

    with open(parsed_json_path, "r", encoding="utf-8") as f:
        textage_data = json.load(f)

    raw_titles = textage_data["titletbl"]
    raw_data = textage_data["datatbl"]
    actbl_entries = textage_data.get("actbl_entries", {})
    ac_active = textage_data["actbl_active"]
    ac_deleted = textage_data["actbl_deleted"]
    cs_keys = set()
    raw_cstbl = textage_data.get("cstbl", [])
    if isinstance(raw_cstbl, list):
        for item in raw_cstbl:
            if isinstance(item, dict):
                cs_keys.update(item.keys())
    elif isinstance(raw_cstbl, dict):
        cs_keys.update(raw_cstbl.keys())

    # 1. Parse titletbl
    songs: Dict[str, Dict[str, Any]] = {}
    for key, vals in raw_titles.items():
        ver = vals[0] if len(vals) > 0 else 0
        internal_id = vals[1] if len(vals) > 1 else 0
        genre = html.unescape(re.sub(r"<[^>]+>", "", vals[3])).strip() if len(vals) > 3 and vals[3] else ""
        artist = html.unescape(re.sub(r"<[^>]+>", "", vals[4])).strip() if len(vals) > 4 and vals[4] else ""
        title = vals[5] if len(vals) > 5 else ""
        subtitle = vals[6] if len(vals) > 6 else ""
        # Clean title strings of HTML tags and HTML entities (&aelig;, &hearts;, &eacute;, &iexcl;, etc.)
        clean_title = html.unescape(re.sub(r"<[^>]+>", "", title)).strip()
        clean_sub = html.unescape(re.sub(r"<[^>]+>", "", subtitle)).strip() if subtitle else ""
        full_title = f"{clean_title} {clean_sub}".strip() if clean_sub else clean_title

        songs[key] = {
            "key": key,
            "id": internal_id,
            "version": ver,
            "version_name": VERSIONS.get(ver, f"{ver}th Style"),
            "genre": genre,
            "artist": artist,
            "title": clean_title,
            "subtitle": clean_sub,
            "full_title": full_title,
            "normalized_title": normalize_title(clean_title),
            "normalized_full_title": normalize_title(full_title),
            "bpm": "",
            "tag": "ac_current",
            "tag_cn": "街机现行",
            "in_ac": 0,
            "in_inf": 0,
            "charts": {}
        }

    print(f"Loaded {len(songs)} songs from titletbl")

    # 2. Parse datatbl for notes and bpm
    notes_table: Dict[str, Dict[str, int]] = {}
    for key, vals in raw_data.items():
        notes_table[key] = {
            "SP_NORMAL": vals[2] if len(vals) > 2 else 0,
            "SP_HYPER": vals[3] if len(vals) > 3 else 0,
            "SP_ANOTHER": vals[4] if len(vals) > 4 else 0,
            "SP_LEGGENDARIA": vals[5] if len(vals) > 5 else 0,
            "DP_NORMAL": vals[7] if len(vals) > 7 else 0,
            "DP_HYPER": vals[8] if len(vals) > 8 else 0,
            "DP_ANOTHER": vals[9] if len(vals) > 9 else 0,
            "DP_LEGGENDARIA": vals[10] if len(vals) > 10 else 0,
            "BPM": str(vals[11]) if len(vals) > 11 else ""
        }

    # 3. Parse actbl for AC charts & difficulty levels
    chart_levels: Dict[str, Dict[str, int]] = {}
    all_actbl = {}
    all_actbl.update(ac_deleted)
    all_actbl.update(ac_active)

    for key, raw_arr in all_actbl.items():
        levels = {}
        if len(raw_arr) > 6:
            levels["SP_NORMAL"] = raw_arr[5]
        if len(raw_arr) > 8:
            levels["SP_HYPER"] = raw_arr[7]
        if len(raw_arr) > 10:
            levels["SP_ANOTHER"] = raw_arr[9]
        if len(raw_arr) > 12:
            levels["SP_LEGGENDARIA"] = raw_arr[11]
        if len(raw_arr) > 16:
            levels["DP_NORMAL"] = raw_arr[15]
        if len(raw_arr) > 18:
            levels["DP_HYPER"] = raw_arr[17]
        if len(raw_arr) > 20:
            levels["DP_ANOTHER"] = raw_arr[19]
        if len(raw_arr) > 22:
            levels["DP_LEGGENDARIA"] = raw_arr[21]
        chart_levels[key] = levels

    # 4. Merge charts and assign tags
    CHART_TYPES = [
        ("SP", "NORMAL", "SP_NORMAL", 5, 6),
        ("SP", "HYPER", "SP_HYPER", 7, 8),
        ("SP", "ANOTHER", "SP_ANOTHER", 9, 10),
        ("SP", "LEGGENDARIA", "SP_LEGGENDARIA", 11, 12),
        ("DP", "NORMAL", "DP_NORMAL", 15, 16),
        ("DP", "HYPER", "DP_HYPER", 17, 18),
        ("DP", "ANOTHER", "DP_ANOTHER", 19, 20),
        ("DP", "LEGGENDARIA", "DP_LEGGENDARIA", 21, 22),
    ]

    for key, song in songs.items():
        entry = actbl_entries.get(key)
        if entry:
            arr = entry.get("arr", [])
            arr0 = entry.get("arr0", 0)
            in_ac = entry.get("in_ac", False)
            in_inf = entry.get("in_inf", False)
        else:
            arr = []
            arr0 = 0
            in_ac = False
            in_inf = False

        song["in_ac"] = 1 if in_ac else 0
        song["in_inf"] = 1 if in_inf else 0

        if in_ac:
            song["tag"] = "ac_current"
            song["tag_cn"] = "街机现行"
        elif in_inf:
            song["tag"] = "home_infinitas"
            song["tag_cn"] = "INF收录"
        elif key in cs_keys:
            song["tag"] = "cs_only"
            song["tag_cn"] = "CS限定"
        else:
            song["tag"] = "deleted"
            song["tag_cn"] = "削除曲"

        if key in notes_table and notes_table[key].get("BPM"):
            song["bpm"] = notes_table[key]["BPM"]

        c_levels = chart_levels.get(key, {})
        n_counts = notes_table.get(key, {})

        charts = {}
        for style, diff_name, chart_key, lv_idx, opt_idx in CHART_TYPES:
            lvl = c_levels.get(chart_key, 0)
            notes = n_counts.get(chart_key, 0)
            opt = arr[opt_idx] if opt_idx < len(arr) and isinstance(arr[opt_idx], int) else 0

            if notes > 0 or lvl > 0:
                chart_in_ac = bool(in_ac and (opt & 4))
                if in_inf:
                    if diff_name == "LEGGENDARIA":
                        chart_in_inf = bool(arr0 & 8)
                    else:
                        chart_in_inf = bool((opt & 4) or (arr0 & 8))
                else:
                    chart_in_inf = False

                if chart_in_ac:
                    avail = "AC"
                elif chart_in_inf:
                    avail = "INF"
                else:
                    avail = "DEL"

                charts[f"{style}_{diff_name}"] = {
                    "style": style,
                    "difficulty": diff_name,
                    "level": lvl,
                    "notes": notes,
                    "max_ex": notes * 2,
                    "target_aaa": int(round(notes * 2 * 8 / 9)),
                    "target_aa": int(round(notes * 2 * 7 / 9)),
                    "target_a": int(round(notes * 2 * 6 / 9)),
                    "in_ac": 1 if chart_in_ac else 0,
                    "in_inf": 1 if chart_in_inf else 0,
                    "availability": avail,
                }
        song["charts"] = charts

    # Inject extra songs present in Sheet6 if missing from textage
    if "mei_so" not in songs:
        songs["mei_so"] = {
            "key": "mei_so",
            "id": 28099,
            "version": 28,
            "version_name": VERSIONS.get(28, "28 BISTROVER"),
            "genre": "REMIX",
            "artist": "Remixed by かめりあ",
            "title": '冥 (かめりあ\'s "甦" Remix)',
            "subtitle": "",
            "full_title": '冥 (かめりあ\'s "甦" Remix)',
            "normalized_title": normalize_title('冥 (かめりあ\'s "甦" Remix)'),
            "normalized_full_title": normalize_title('冥 (かめりあ\'s "甦" Remix)'),
            "bpm": "200",
            "tag": "ac_current",
            "tag_cn": "街机现行",
            "in_ac": 1,
            "in_inf": 0,
            "charts": {
                "SP_NORMAL": {
                    "style": "SP",
                    "difficulty": "NORMAL",
                    "level": 7,
                    "notes": 643,
                    "max_ex": 1286,
                    "target_aaa": int(round(1286 * 8 / 9)),
                    "target_aa": int(round(1286 * 7 / 9)),
                    "target_a": int(round(1286 * 6 / 9)),
                    "in_ac": 1,
                    "in_inf": 0,
                    "availability": "AC"
                }
            }
        }

    song_list = list(songs.values())

    # Export to SQLite database (preserve existing songs.id, charts.id, and scores! Only append new entries at the tail!)
    conn = sqlite3.connect(SQLITE_OUTPUT)
    cur = conn.cursor()

    cur.executescript("""
    CREATE TABLE IF NOT EXISTS songs (
        id INTEGER,
        key TEXT PRIMARY KEY,
        version INTEGER,
        version_name TEXT,
        genre TEXT,
        artist TEXT,
        title TEXT,
        subtitle TEXT,
        full_title TEXT,
        normalized_title TEXT,
        bpm TEXT,
        tag TEXT,
        tag_cn TEXT,
        in_ac INTEGER DEFAULT 0,
        in_inf INTEGER DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS charts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        song_key TEXT,
        style TEXT,             -- SP or DP
        difficulty TEXT,        -- NORMAL, HYPER, ANOTHER, LEGGENDARIA
        level INTEGER,          -- 1-12
        notes INTEGER,
        max_ex INTEGER,
        target_aaa INTEGER,
        target_aa INTEGER,
        target_a INTEGER,
        in_ac INTEGER DEFAULT 0,
        in_inf INTEGER DEFAULT 0,
        availability TEXT DEFAULT 'DEL',
        FOREIGN KEY(song_key) REFERENCES songs(key)
    );

    CREATE TABLE IF NOT EXISTS scores (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        song_key TEXT,
        style TEXT,
        difficulty TEXT,
        clear_lamp TEXT,
        dj_level TEXT,
        score INTEGER,
        score_rate REAL,
        miss_count INTEGER,
        pgreat INTEGER,
        great INTEGER,
        good INTEGER,
        bad INTEGER,
        poor INTEGER,
        fast INTEGER,
        slow INTEGER,
        combo_break INTEGER,
        play_options TEXT,
        played_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        image_path TEXT,
        battle_type TEXT DEFAULT 'DBM',
        mirror_type TEXT DEFAULT 'OFF/MIR',
        mirror_desc TEXT DEFAULT '右M (1P OFF / 2P MIR)',
        has_ascr INTEGER DEFAULT 1,
        displayed_lamp TEXT DEFAULT 'A-CLEAR',
        true_lamp TEXT DEFAULT 'E-CLEAR',
        lamp_reason TEXT DEFAULT '',
        FOREIGN KEY(song_key) REFERENCES songs(key)
    );

    CREATE INDEX IF NOT EXISTS idx_songs_title ON songs(normalized_title);
    CREATE INDEX IF NOT EXISTS idx_songs_tag ON songs(tag);
    CREATE INDEX IF NOT EXISTS idx_songs_ver ON songs(version);
    CREATE INDEX IF NOT EXISTS idx_charts_notes ON charts(notes);
    CREATE INDEX IF NOT EXISTS idx_charts_song ON charts(song_key);
    CREATE INDEX IF NOT EXISTS idx_charts_sp_lvl ON charts(style, level);
    CREATE INDEX IF NOT EXISTS idx_scores_song ON scores(song_key, style, difficulty);
    """)

    # Extract authentic Konami 5-digit music_ids from Sheet6 of dbr_difficulty.xlsx
    excel_path = os.path.join(DATA_DIR, "dbr_difficulty.xlsx")
    key_to_konami_id = {}
    if os.path.exists(excel_path):
        try:
            wb = openpyxl.load_workbook(excel_path, data_only=True)
            if "Sheet6" in wb.sheetnames:
                s6 = wb["Sheet6"]
                songs_by_norm = {}
                for s in song_list:
                    nt = normalize_title(s["title"])
                    nft = normalize_title(s["full_title"])
                    songs_by_norm.setdefault(nt, []).append(s)
                    if nft != nt:
                        songs_by_norm.setdefault(nft, []).append(s)

                def _extract_konami_id(path):
                    if not path: return None
                    path_str = str(path).replace('/', '\\\\')
                    for p in reversed(path_str.split('\\\\')):
                        m = re.match(r'^(\d{5})[-_\s]', p) or re.search(r'(\d{5})\s*-\s*SP', p, re.I)
                        if m: return int(m.group(1))
                        m = re.search(r'(\d{5})', p)
                        if m:
                            val = int(m.group(1))
                            if 10000 <= val <= 33000:
                                return val
                    return None

                def _clean_s6_title(t):
                    t = str(t).strip()
                    if '|' in t: t = t.split('|')[0].strip()
                    if t.endswith('.0') and t[:-2].isdigit(): t = t[:-2]
                    if t == '0.59': t = '.59'
                    if '1900-11-19' in t or '2025-11-19' in t or '11-19' in t: t = '19,November'
                    if '1900-11-20' in t or '2025-11-20' in t or '11-20' in t: t = '20,November'
                    t = re.sub(r'\s*\[SP\s+(NORMAL|HYPER|ANOTHER|LEGGENDARIA)\]\s*$', '', t, flags=re.I).strip()
                    return t

                for r in range(1, s6.max_row + 1):
                    p_val = s6.cell(r, 17).value
                    kid = _extract_konami_id(p_val)
                    if not kid: continue
                    raw_title = str(s6.cell(r, 4).value or '').strip()
                    cl_t = _clean_s6_title(raw_title)
                    cand = songs_by_norm.get(normalize_title(cl_t)) or songs_by_norm.get(normalize_title(raw_title))
                    if cand:
                        ver_from_kid = kid // 1000
                        cand_sorted = sorted(
                            cand,
                            key=lambda s: (
                                0 if s["version"] == ver_from_kid else 1,
                                0 if s["tag"] == "ac_current" else (1 if s["tag"] == "home_infinitas" else 2),
                                -len(s.get("charts", {}))
                            )
                        )
                        key_to_konami_id[cand_sorted[0]["key"]] = kid
        except Exception as e:
            print(f"Warning: could not extract Konami IDs from Excel: {e}")

    # Assign unique permanent numeric music_id:
    # 1. Konami authentic IDs first
    used_music_ids = set()
    final_music_ids = {}
    for k, kid in key_to_konami_id.items():
        used_music_ids.add(kid)
        final_music_ids[k] = kid

    # 2. Existing unique song IDs for remaining songs
    cur.execute("SELECT key, id FROM songs")
    existing_song_ids = {r[0]: r[1] for r in cur.fetchall() if r[1] is not None and r[1] > 0}
    for s in song_list:
        k = s["key"]
        if k in final_music_ids: continue
        old_id = existing_song_ids.get(k)
        if old_id and old_id not in used_music_ids:
            used_music_ids.add(old_id)
            final_music_ids[k] = old_id

    # 3. New songs or collision resolutions get unique tail IDs
    tail_id = 4000
    for s in song_list:
        k = s["key"]
        if k in final_music_ids:
            s["id"] = final_music_ids[k]
        else:
            while tail_id in used_music_ids:
                tail_id += 1
            used_music_ids.add(tail_id)
            final_music_ids[k] = tail_id
            s["id"] = tail_id

    # Export compact, human-readable Master Song Table JSON with music_id and inline difficulty sub-columns (N/H/A/L)
    DIFF_SHORT = {"NORMAL": "N", "HYPER": "H", "ANOTHER": "A", "LEGGENDARIA": "L"}
    lines = ["["]
    sorted_songs = sorted(song_list, key=lambda x: x["id"])
    for idx, s in enumerate(sorted_songs):
        sp_parts = []
        dp_parts = []
        for c_key, c in s["charts"].items():
            d_short = DIFF_SHORT.get(c["difficulty"], c["difficulty"][0])
            part = f'"{d_short}": {{ "level": {c["level"]}, "notes": {c["notes"]}, "avail": "{c["availability"]}" }}'
            if c["style"] == "SP":
                sp_parts.append(part)
            else:
                dp_parts.append(part)
        comma = "," if idx < len(sorted_songs) - 1 else ""
        lines.append("  {")
        lines.append(f'    "music_id": {s["id"]}, "key": {json.dumps(s["key"])}, "version": {s["version"]}, "version_name": {json.dumps(s["version_name"], ensure_ascii=False)},')
        lines.append(f'    "title": {json.dumps(s["title"], ensure_ascii=False)}, "subtitle": {json.dumps(s["subtitle"], ensure_ascii=False)}, "artist": {json.dumps(s["artist"], ensure_ascii=False)}, "bpm": {json.dumps(s["bpm"])}, "tag": {json.dumps(s["tag"])},')
        lines.append(f'    "SP": {{ {", ".join(sp_parts)} }},')
        lines.append(f'    "DP": {{ {", ".join(dp_parts)} }}')
        lines.append(f"  }}{comma}")
    lines.append("]")

    with open(JSON_OUTPUT, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")

    print(f"Exported {len(sorted_songs)} songs (with unique music_id & SP/DP N/H/A/L columns) to {JSON_OUTPUT}")

    # Load existing chart IDs so existing charts keep their exact numeric id forever, and new charts append at the tail
    cur.execute("SELECT song_key, style, difficulty, id FROM charts")
    existing_chart_ids = {(r[0], r[1], r[2]): r[3] for r in cur.fetchall()}

    for s in song_list:
        cur.execute("""
            INSERT INTO songs (id, key, version, version_name, genre, artist, title, subtitle, full_title, normalized_title, bpm, tag, tag_cn, in_ac, in_inf)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(key) DO UPDATE SET
                id=excluded.id, version=excluded.version, version_name=excluded.version_name,
                genre=excluded.genre, artist=excluded.artist, title=excluded.title,
                subtitle=excluded.subtitle, full_title=excluded.full_title,
                normalized_title=excluded.normalized_title, bpm=excluded.bpm,
                tag=excluded.tag, tag_cn=excluded.tag_cn, in_ac=excluded.in_ac, in_inf=excluded.in_inf
        """, (
            s["id"], s["key"], s["version"], s["version_name"], s["genre"],
            s["artist"], s["title"], s["subtitle"], s["full_title"],
            s["normalized_title"], s["bpm"], s["tag"], s["tag_cn"],
            s["in_ac"], s["in_inf"]
        ))

        for c_key, c in s["charts"].items():
            cid = existing_chart_ids.get((s["key"], c["style"], c["difficulty"]))
            if cid is not None:
                cur.execute("""
                    UPDATE charts
                    SET level=?, notes=?, max_ex=?, target_aaa=?, target_aa=?, target_a=?, in_ac=?, in_inf=?, availability=?
                    WHERE id=?
                """, (
                    c["level"], c["notes"], c["max_ex"], c["target_aaa"], c["target_aa"], c["target_a"],
                    c["in_ac"], c["in_inf"], c["availability"], cid
                ))
            else:
                cur.execute("""
                    INSERT INTO charts (song_key, style, difficulty, level, notes, max_ex, target_aaa, target_aa, target_a, in_ac, in_inf, availability)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    s["key"], c["style"], c["difficulty"], c["level"],
                    c["notes"], c["max_ex"], c["target_aaa"], c["target_aa"], c["target_a"],
                    c["in_ac"], c["in_inf"], c["availability"]
                ))

    conn.commit()
    conn.close()
    print(f"Exported database to SQLite: {SQLITE_OUTPUT}")

    tag_counts = {}
    for s in song_list:
        tag_counts[s["tag_cn"]] = tag_counts.get(s["tag_cn"], 0) + 1
    print("Database build complete! Tag Breakdown:")
    for tag_cn, cnt in tag_counts.items():
        print(f"  {tag_cn}: {cnt} songs")

    # Always re-sync DBR and DBM difficulty tables so chart_id foreign keys match the newly generated charts.id!
    try:
        import import_dbr_difficulty
        import import_dbm_difficulty
        import_dbr_difficulty.import_table()
        import_dbm_difficulty.import_table()
    except Exception as e:
        print(f"Warning: failed to auto-sync DBR/DBM difficulty tables: {e}")

if __name__ == "__main__":
    build()
