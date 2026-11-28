#!/usr/bin/env python3
"""
Import DBM Difficulty Tables (小狗狗DBM☆9難易度表 & ☆10難易度表, 右M, 绿灯基准) into SQLite.
Imports:
- Level 9 Table: Tiers ⑥, ⑤, ④, ③, ②, ①, ⓪, -1, -2, 未划分
- Level 10 Table: Tiers ⑤, ④, ③, ②, ①, ⓪, -1, -2, 未划分
"""

import os
import re
import csv
import json
import html
import sqlite3
import unicodedata

DATA_DIR = os.path.dirname(os.path.abspath(__file__))
CSV_PATH = os.path.join(DATA_DIR, "dbm_difficulty.csv")
SQLITE_PATH = os.path.join(DATA_DIR, "iidx_database.sqlite3")
JSON_OUTPUT_PATH = os.path.join(DATA_DIR, "dbm_difficulty.json")

TIER_ORDER_MAP = {
    # (table_name, tier_str): order_num
    ("☆9 DBM 难易度表", "⑥"): 1,
    ("☆9 DBM 难易度表", "⑤"): 2,
    ("☆9 DBM 难易度表", "④"): 3,
    ("☆9 DBM 难易度表", "③"): 4,
    ("☆9 DBM 难易度表", "②"): 5,
    ("☆9 DBM 难易度表", "①"): 6,
    ("☆9 DBM 难易度表", "⓪"): 7,
    ("☆9 DBM 难易度表", "-1"): 8,
    ("☆9 DBM 难易度表", "-2"): 9,
    ("☆9 DBM 难易度表", "未划分"): 99,

    ("☆10 DBM 难易度表", "⑤"): 1,
    ("☆10 DBM 难易度表", "④"): 2,
    ("☆10 DBM 难易度表", "③"): 3,
    ("☆10 DBM 难易度表", "②"): 4,
    ("☆10 DBM 难易度表", "①"): 5,
    ("☆10 DBM 难易度表", "⓪"): 6,
    ("☆10 DBM 难易度表", "-1"): 7,
    ("☆10 DBM 难易度表", "-2"): 8,
    ("☆10 DBM 难易度表", "未划分"): 99,
}

DIFF_MAP = {'N': 'NORMAL', 'H': 'HYPER', 'A': 'ANOTHER', 'L': 'LEGGENDARIA'}
DIFF_PATTERN = re.compile(r'^(.*?)[\s\u3000]*\(([NHALnhal])\)$')

ALIASES = {
    'amor de ver?o': 'amor de verao',
    '旋律のドグマ ～mis?rables～': '旋律のドグマ ～miserables～',
    'shooting firebal': 'shooting fireball',
    'love v km': 'love km',
    'alfashear': 'alfarshear',
    'code:0': 'code:ø',
    'survival game': 'survival games',
    "feelings won't fade": "feeling won't fade",
}

CHAR_MAP = {
    'æ': 'ae', 'Æ': 'ae',
    'ø': 'o', 'Ø': 'o',
    'Λ': 'a', '∧': 'a',
    '×': 'x',
    'Χ': 'x', 'χ': 'x',
    'И': 'n', 'и': 'n',
    'ꓘ': 'k', '&#xA4D8;': 'k',
    'Φ': 'o', 'φ': 'o',
    'Ё': 'e', 'ё': 'e',
    '狱': '獄', '华': '華', '鱼': '魚',
    '焱': '炎', '焔': '炎', 'へ': 'ヘ',
}

REPLACES = {
    '～': '', '〜': '', '~': '', '-': '', '_': '', ':': '', ';': '',
    '∮': '', '♥': '', '♡': '', '∇': '', '▼': '', '†': '', '’': "'",
    '”': '"', '“': '"', '"': '', "'": '', '‘': '', ' ': '', '　': '',
    '！': '!', '？': '?', '!': '', '?': '', '＋': '+', '+': '', '/': '',
    '［': '[', '］': ']', '[': '', ']': '', '(': '', ')': '', '（': '', '）': '',
    '♨': '', '°': '', '。': '', '、': '', ',': '', '.': '', '&': '', '·': '',
    '・': '', '∽': '', '¡': '', '¿': ''
}

def normalize(s: str) -> str:
    if not s:
        return ""
    s = re.sub(r'<[^>]+>', '', s)
    s = html.unescape(s)
    s_low = s.lower().strip()
    for k, v in ALIASES.items():
        if k in s_low and v not in s_low:
            s = re.sub(re.escape(k), v, s, flags=re.I)
    for k, v in CHAR_MAP.items():
        s = s.replace(k, v)
    s = unicodedata.normalize('NFKD', s)
    s = ''.join(c for c in s if not unicodedata.combining(c))
    s = s.lower()
    for k, v in REPLACES.items():
        s = s.replace(k, v)
    return s

def import_table():
    print(f"Loading DBM CSV file from {CSV_PATH}...")
    with open(CSV_PATH, "r", encoding="utf-8") as f:
        rows = list(csv.reader(f))

    conn = sqlite3.connect(SQLITE_PATH)
    cur = conn.cursor()

    cur.execute("""
        SELECT c.id, s.id, c.song_key, s.version, s.title, s.subtitle, c.difficulty, c.level, c.notes, s.tag, c.availability
        FROM charts c
        JOIN songs s ON c.song_key = s.key
        WHERE c.style = 'SP'
    """)
    db_charts = []
    for cid, sid, skey, sver, title, subtitle, diff, lvl, notes, tag, avail in cur.fetchall():
        db_charts.append({
            "chart_id": cid,
            "song_id": sid,
            "song_key": skey,
            "version": sver,
            "title": title,
            "subtitle": subtitle or "",
            "norm_title": normalize(title),
            "norm_full": normalize(f"{title}{subtitle}" if subtitle else title),
            "diff": diff,
            "level": lvl,
            "notes": notes,
            "tag": tag,
            "availability": avail or ("AC" if tag == "ac_current" else ("INF" if tag == "home_infinitas" else "DEL"))
        })
    print(f"Loaded {len(db_charts)} SP charts from database")

    def find_chart(raw_title: str, diff_full: str, target_level: int):
        norm_raw = normalize(raw_title)

        hits = [c for c in db_charts if (c['norm_title'] == norm_raw or c['norm_full'] == norm_raw) and c['diff'] == diff_full]

        # If looking for LEGGENDARIA and only DEL chart exists, check if Kuro-another was revived as AC ANOTHER
        if diff_full == 'LEGGENDARIA':
            ac_revivals = [c for c in db_charts if (c['norm_title'] == norm_raw or c['norm_full'] == norm_raw) and c['diff'] == 'ANOTHER' and c['availability'] == 'AC']
            if hits and hits[0]['availability'] == 'DEL' and ac_revivals:
                same_notes = [c for c in ac_revivals if c['notes'] == hits[0]['notes']]
                if same_notes:
                    hits = same_notes

        if hits:
            def hit_score(c):
                exact_m = 3 if c['title'].strip() == raw_title.strip() else 1
                full_m = 3 if c['norm_full'] == norm_raw else 1
                lvl_m = 3 if (target_level is not None and c['level'] == target_level) else 1
                avail_score = 3 if c['availability'] == 'AC' else (2 if c['availability'] == 'INF' else 1)
                return (exact_m, full_m, lvl_m, avail_score)

            hits.sort(key=hit_score, reverse=True)
            hit = hits[0]

            if hit['level'] != target_level and target_level is not None:
                same_title = [c for c in db_charts if c['norm_title'] == norm_raw and c['diff'] == diff_full]
                lvl_m = [c for c in same_title if c['level'] == target_level]
                if lvl_m:
                    lvl_m.sort(key=lambda c: (3 if c['title'].strip() == raw_title.strip() else 1, 3 if c['availability'] == 'AC' else (2 if c['availability'] == 'INF' else 1)), reverse=True)
                    return lvl_m[0]

                # Handle BMS-converter difficulty label shifts (e.g. 22 PENDUAL songs where (H) in CSV is actually ANOTHER ☆10 or (N) is HYPER ☆9, or >=2 level gap)
                if hit['version'] == 22 or abs(hit['level'] - target_level) >= 2:
                    same_song = [c for c in db_charts if c['song_key'] == hit['song_key']]
                    song_lvl_m = [c for c in same_song if c['level'] == target_level]
                    if song_lvl_m:
                        return song_lvl_m[0]
                    if target_level == 10 and hit['level'] <= 8 and hit['title'] in ('Sakura Mirage', 'Rave Saves You feat. Cardz'):
                        song_rerated = [c for c in same_song if c['level'] in (10, 11) and c['diff'] in ('ANOTHER', 'LEGGENDARIA')]
                        if song_rerated:
                            return song_rerated[0]
            return hit

        if '†' in raw_title:
            hits = [c for c in db_charts if (c['norm_title'] == norm_raw or c['norm_full'] == norm_raw) and c['diff'] == 'LEGGENDARIA']
            if hits:
                hits.sort(key=lambda c: 2 if c['availability'] == 'AC' else (1 if c['availability'] == 'INF' else 0), reverse=True)
                return hits[0]

        if len(norm_raw) >= 3:
            hits = [c for c in db_charts if (
                c['norm_title'].startswith(norm_raw) or
                norm_raw.startswith(c['norm_title']) or
                (len(c['norm_title']) >= 4 and c['norm_title'] in norm_raw) or
                (len(norm_raw) >= 4 and norm_raw in c['norm_full'])
            ) and c['diff'] == diff_full]
            if hits:
                hits.sort(key=lambda c: (
                    3 if c['availability'] == 'AC' else (2 if c['availability'] == 'INF' else 1),
                    1 if c['level'] == target_level else 0
                ), reverse=True)
                lvl_hits = [c for c in hits if c['level'] == target_level]
                if lvl_hits:
                    return lvl_hits[0]
                for h in hits:
                    same_song = [c for c in db_charts if c['song_key'] == h['song_key']]
                    lvl_m = [c for c in same_song if c['level'] == target_level]
                    if lvl_m:
                        return lvl_m[0]
                # Only allow level mismatch on prefix/substring fallback if the song's norm_title starts with norm_raw (truncated title, not a missing CS remix with extra subtitle)
                prefix_hits = [c for c in hits if c['norm_title'].startswith(norm_raw) or c['norm_full'].startswith(norm_raw)]
                if prefix_hits:
                    return prefix_hits[0]

        title_hits = [c for c in db_charts if (c['norm_title'] == norm_raw or c['norm_full'] == norm_raw)]
        if title_hits:
            title_hits.sort(key=lambda c: (
                3 if c['availability'] == 'AC' else (2 if c['availability'] == 'INF' else 1),
                1 if c['level'] == target_level else 0
            ), reverse=True)
            lvl_hits = [c for c in title_hits if c['level'] == target_level]
            if lvl_hits:
                return lvl_hits[0]
            return title_hits[0]

        return None

    classified_entries = []
    classified_table_chart_ids = set() # (table_name, chart_id)

    current_table = None
    current_tier = None
    current_level = None

    for row_idx, r in enumerate(rows):
        if not r:
            continue
        c1 = r[1].strip() if len(r) > 1 else ""

        if "DBM☆9" in c1:
            current_table = "☆9 DBM 难易度表"
            current_level = 9
            current_tier = None
            continue
        elif "DBM☆10" in c1:
            current_table = "☆10 DBM 难易度表"
            current_level = 10
            current_tier = None
            continue

        if not current_table:
            continue

        if c1:
            current_tier = c1

        if not current_tier:
            continue

        tier_order = TIER_ORDER_MAP.get((current_table, current_tier), 50)

        for c_idx in range(2, len(r)):
            val = r[c_idx].strip()
            if not val or val == "削除曲":
                continue

            if val == "魔法のかくれんぼ":
                raw_title, d_char = val, "H"
            else:
                m = DIFF_PATTERN.match(val)
                if not m:
                    print(f"Warning: unable to parse DBM chart: '{val}'")
                    continue
                raw_title, d_char = m.group(1).strip(), m.group(2).upper()

            diff_full = DIFF_MAP.get(d_char, "ANOTHER")
            chart = find_chart(raw_title, diff_full, current_level)

            if chart:
                chart_id = chart["chart_id"]
            else:
                print(f"Warning: unmatched DBM chart: '{val}' in {current_table} {current_tier}")
                continue

            classified_entries.append({
                "chart_id": chart_id,
                "song_id": chart["song_id"],
                "song_key": chart["song_key"],
                "difficulty": chart["diff"],
                "song_title": chart["title"],
                "subtitle": chart["subtitle"],
                "level": chart["level"],
                "notes": chart["notes"],
                "availability": chart["availability"],
                "table_name": current_table,
                "tier": current_tier,
                "tier_order": tier_order,
                "raw_title": val
            })
            classified_table_chart_ids.add((current_table, chart_id))

    print(f"Total classified chart entries in DBM tables: {len(classified_entries)}")

    # Populate "未划分" (Unassigned) tier with remaining ☆9 and ☆10 SP charts
    # Allocated directly to ☆9 DBM 难易度表 and ☆10 DBM 难易度表 based on official charts.level
    unassigned_entries = []

    # For ☆9 DBM table: all SP charts where c.level == 9
    cur.execute("""
        SELECT c.id, s.id, c.song_key, s.title, s.subtitle, c.difficulty, c.level, c.notes, c.availability
        FROM charts c
        JOIN songs s ON c.song_key = s.key
        WHERE c.style = 'SP' AND c.level = 9
        ORDER BY s.title ASC
    """)
    for cid, sid, skey, stitle, ssub, sdiff, slvl, snotes, savail in cur.fetchall():
        if ("☆9 DBM 难易度表", cid) in classified_table_chart_ids:
            continue
        classified_table_chart_ids.add(("☆9 DBM 难易度表", cid))
        unassigned_entries.append({
            "chart_id": cid,
            "song_id": sid,
            "song_key": skey,
            "difficulty": sdiff,
            "song_title": stitle,
            "subtitle": ssub or "",
            "level": slvl,
            "notes": snotes,
            "availability": savail or "DEL",
            "table_name": "☆9 DBM 难易度表",
            "tier": "未划分",
            "tier_order": 99,
            "raw_title": f"{stitle} ({sdiff[0]})"
        })

    # For ☆10 DBM table: all SP charts where c.level == 10
    cur.execute("""
        SELECT c.id, s.id, c.song_key, s.title, s.subtitle, c.difficulty, c.level, c.notes, c.availability
        FROM charts c
        JOIN songs s ON c.song_key = s.key
        WHERE c.style = 'SP' AND c.level = 10
        ORDER BY s.title ASC
    """)
    for cid, sid, skey, stitle, ssub, sdiff, slvl, snotes, savail in cur.fetchall():
        if ("☆10 DBM 难易度表", cid) in classified_table_chart_ids:
            continue
        classified_table_chart_ids.add(("☆10 DBM 难易度表", cid))
        unassigned_entries.append({
            "chart_id": cid,
            "song_id": sid,
            "song_key": skey,
            "difficulty": sdiff,
            "song_title": stitle,
            "subtitle": ssub or "",
            "level": slvl,
            "notes": snotes,
            "availability": savail or "DEL",
            "table_name": "☆10 DBM 难易度表",
            "tier": "未划分",
            "tier_order": 99,
            "raw_title": f"{stitle} ({sdiff[0]})"
        })

    print(f"Total unassigned ☆9-☆10 charts added to '未划分': {len(unassigned_entries)}")

    # Create SQLite table referencing song_key + difficulty (immune to chart_id shifts!)
    cur.executescript("""
    DROP TABLE IF EXISTS dbm_difficulty;

    CREATE TABLE dbm_difficulty (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chart_id INTEGER NOT NULL,
        song_key TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        table_name TEXT NOT NULL,
        tier TEXT NOT NULL,
        tier_order INTEGER NOT NULL,
        raw_title TEXT DEFAULT ''
    );

    CREATE INDEX idx_dbm_song_diff ON dbm_difficulty(song_key, difficulty);
    CREATE INDEX idx_dbm_chart_id ON dbm_difficulty(chart_id);
    CREATE INDEX idx_dbm_table_tier ON dbm_difficulty(table_name, tier_order);
    CREATE INDEX idx_dbm_tier ON dbm_difficulty(tier);
    """)

    all_to_insert = classified_entries + unassigned_entries
    for item in all_to_insert:
        cur.execute("""
            INSERT INTO dbm_difficulty (
                chart_id, song_key, difficulty, table_name, tier, tier_order, raw_title
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (
            item["chart_id"], item["song_key"], item["difficulty"],
            item["table_name"], item["tier"], item["tier_order"],
            item["raw_title"]
        ))

    conn.commit()

    # Export compact, human-readable JSON grouped by Table -> Tier -> ["music_id(diff)", ...]
    dbm_json = {
        "☆9": {},
        "☆10": {}
    }
    for (tbl_name, t_name), _ in sorted(TIER_ORDER_MAP.items(), key=lambda x: x[1]):
        if t_name == "未划分":
            continue
        short_tbl = "☆9" if "9" in tbl_name else "☆10"
        ids = list(dict.fromkeys(
            f"{x['song_id']}({x['difficulty'][0]})"
            for x in classified_entries
            if x["table_name"] == tbl_name and x["tier"] == t_name
        ))
        dbm_json[short_tbl][t_name] = ids

    lines = ["{"]
    tbl_keys = ["☆9", "☆10"]
    for t_i, short_tbl in enumerate(tbl_keys):
        lines.append(f'  "{short_tbl}": {{')
        tiers_dict = dbm_json[short_tbl]
        t_names = list(tiers_dict.keys())
        for idx, t_name in enumerate(t_names):
            c_str = ", ".join(f'"{i}"' for i in tiers_dict[t_name])
            comma = "," if idx < len(t_names) - 1 else ""
            lines.append(f'    "{t_name}": [{c_str}]{comma}')
        tbl_comma = "," if t_i < len(tbl_keys) - 1 else ""
        lines.append(f'  }}{tbl_comma}')
    lines.append("}")
    with open(JSON_OUTPUT_PATH, "w", encoding="utf-8") as jf:
        jf.write("\n".join(lines) + "\n")
    print(f"Exported compact DBM tables JSON to {JSON_OUTPUT_PATH} ({len(classified_entries)} classified music_id(diff) entries)")

    # Print summary
    cur.execute("SELECT table_name, tier, COUNT(*) FROM dbm_difficulty GROUP BY table_name, tier ORDER BY table_name, tier_order ASC")
    print("\n=== DBM Difficulty Tables Summary ===")
    for tbl, t, count in cur.fetchall():
        print(f"  [{tbl:^16}] Tier {t:<6}: {count:>4} charts")

    cur.execute("SELECT COUNT(*) FROM dbm_difficulty")
    total_total = cur.fetchone()[0]
    print(f"\nSuccessfully populated dbm_difficulty table with {total_total} charts!\n")
    conn.close()

if __name__ == "__main__":
    import_table()
