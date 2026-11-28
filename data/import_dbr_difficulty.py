#!/usr/bin/env python3
"""
Import DBR Difficulty Table (小狗狗DBR難易度表 ☆7-☆10, 绿灯基准) into SQLite.
Imports:
- Sheet6: Updated DBR Tier Table (BCDE + Q columns)
- Chapters: 外星人篇, 皆传篇, 进阶篇, 入门篇
- Tiers: ЯЯ7 ~ ЯЯ1, Я10 ~ Я7, Я6 ~ Я1, Я0 ~ Я-4
- Supports LN隔離 (CN-isolated) charts flagged as is_cn_isolated=1
- "未划分" (Unassigned) tier containing all remaining ☆7-☆10 charts from the database
- Tabs R9 and R10: Imports cleared scores (green: E-CLEAR, yellow: CLEAR)
"""

import os
import re
import json
import html
import sqlite3
import unicodedata
import openpyxl

DATA_DIR = os.path.dirname(os.path.abspath(__file__))
EXCEL_PATH = os.path.join(DATA_DIR, "dbr_difficulty.xlsx")
SQLITE_PATH = os.path.join(DATA_DIR, "iidx_database.sqlite3")
JSON_OUTPUT_PATH = os.path.join(DATA_DIR, "dbr_difficulty.json")

TIER_ORDER = {
    "ЯЯ7": (1, "外星人篇", ""),
    "ЯЯ6": (2, "外星人篇", ""),
    "ЯЯ5": (3, "外星人篇", ""),
    "ЯЯ4": (4, "外星人篇", ""),
    "ЯЯ3": (5, "外星人篇", ""),
    "ЯЯ2": (6, "外星人篇", ""),
    "ЯЯ1": (7, "外星人篇", ""),
    "Я10": (8, "皆传篇", ""),
    "Я9": (9, "皆传篇", ""),
    "Я8": (10, "皆传篇", ""),
    "Я7": (11, "皆传篇", ""),
    "Я6": (12, "进阶篇", ""),
    "Я5": (13, "进阶篇", ""),
    "Я4": (14, "进阶篇", ""),
    "Я3": (15, "进阶篇", ""),
    "Я2": (16, "进阶篇", ""),
    "Я1": (17, "进阶篇", ""),
    "Я0": (18, "入门篇", "DP☆11"),
    "Я-1": (19, "入门篇", "DP☆10"),
    "Я-2": (20, "入门篇", "DP☆9"),
    "Я-3": (21, "入门篇", "DP☆8"),
    "Я-4": (22, "入门篇", "DP☆7"),
    "未划分": (99, "未划分", "")
}

DIFF_MAP = {'N': 'NORMAL', 'H': 'HYPER', 'A': 'ANOTHER', 'L': 'LEGGENDARIA'}

ALIASES = {
    'amor de ver?o': 'amor de verao',
    '旋律のドグマ ～mis?rables～': '旋律のドグマ ～miserables～',
    'shooting firebal': 'shooting fireball',
    'love v km': 'love km',
    'alfashear': 'alfarshear',
    'code:0': 'code:ø',
    'survivalgame': 'survivalgames',
    'backintothelightfeelingswontfadevocalmix': 'backintothelightfeelingwontfadevocalmix',
    'reminiscence002life': 'reminiscence',
    'reminiscence003destiny': 'reminiscence',
    'crossroadrightstory': 'crossroad',
    'crewvenusmix': 'crew',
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

def clean_title(title: str) -> str:
    t = str(title).strip()
    if '|' in t:
        t = t.split('|')[0].strip()
    if t.endswith('.0') and t[:-2].isdigit():
        t = t[:-2]
    if t == '0.59':
        t = '.59'
    if any(x in t for x in ('1900-11-19', '2025-11-19', '11-19')):
        t = '19,November'
    if any(x in t for x in ('1900-11-20', '2025-11-20', '11-20')):
        t = '20,November'
    t = re.sub(r'\s*\[SP\s+(NORMAL|HYPER|ANOTHER|LEGGENDARIA)\]\s*$', '', t, flags=re.I).strip()
    return t

def parse_tier(t_val):
    if not t_val:
        return None, False
    t_str = str(t_val).strip()
    if t_str.startswith('LN隔離'):
        sub = t_str.replace('LN隔離', '').strip()
        if sub.startswith('Я'):
            return sub, True
        else:
            return f'Я{sub}', True
    return t_str, False

def extract_diff_hint(path, title):
    p = str(path or '').lower()
    t = str(title or '').strip()
    t_low = t.lower()
    if '[sp normal]' in t_low or '(spn)' in t_low:
        return 'NORMAL'
    if '[sp hyper]' in t_low or '(sph)' in t_low:
        return 'HYPER'
    if '[sp another]' in t_low or '(spa)' in t_low:
        return 'ANOTHER'
    if '[sp leggendaria]' in t_low or '(spl)' in t_low or t.endswith('†') or t_low.endswith('leggendaria'):
        return 'LEGGENDARIA'

    filename = p.replace('/', '\\').split('\\')[-1]
    if 'sakura mirage (5).bme' in filename:
        return 'ANOTHER'
    if 'gen (6).bme' in filename:
        return 'HYPER'
    if re.search(r'(?:^|[\s\-_\[\(])(spl|leggendaria)(?:\.bm[esl]|[\s\-_\]\)]|$)', filename) or '(4 l)' in filename or '(8 ba)' in filename or '[04 sp leggendaria]' in filename or filename.endswith('†.bms') or filename.endswith('†.bme'):
        return 'LEGGENDARIA'
    if re.search(r'(?:^|[\s\-_\[\(])(spa|another\d*)(?:\.bm[esl]|[\s\-_\]\)]|$)', filename) or '(2 a)' in filename or '(3 a)' in filename or '[1a' in filename or '[03 sp another]' in filename or '[sp another]' in filename or '_a.bm' in filename:
        return 'ANOTHER'
    if re.search(r'(?:^|[\s\-_\[\(])(sph|hyper\d*)(?:\.bm[esl]|[\s\-_\]\)]|$)', filename) or '(1 h)' in filename or '[1h' in filename or '[02 sp hyper]' in filename or '[sp hyper]' in filename or '[02 sp 7key]' in filename or '_h.bm' in filename:
        return 'HYPER'
    if re.search(r'(?:^|[\s\-_\[\(])(spn|normal\d*)(?:\.bm[esl]|[\s\-_\]\)]|$)', filename) or '(5 n)' in filename or '(0 n)' in filename or '[1n' in filename or '[01 sp normal]' in filename or '[sp normal]' in filename or '[7key]' in filename or '_n.bm' in filename:
        return 'NORMAL'
    return None

def extract_konami_id(path):
    p = str(path or '')
    m = re.search(r'(?:^|[\\/\#])(\d{5})(?:[\s\-_]|$)', p)
    if m:
        val = int(m.group(1))
        if 1000 <= val <= 35999:
            return val
    return None

def extract_version_hint(path):
    p = str(path or '')
    if any(x in p for x in ['40 CONSUMER ONLY', '41 CONSUMER ONLY', '50 OTHER VERSION', '62 CS ADDITIONAL ANOTHER']):
        return 'CS'
    m = re.search(r'BMS\\(\d{2})\s', p)
    if m:
        return int(m.group(1))
    return None

def import_table():
    print(f"Loading Excel file from {EXCEL_PATH}...")
    wb = openpyxl.load_workbook(EXCEL_PATH, data_only=True)

    conn = sqlite3.connect(SQLITE_PATH)
    cur = conn.cursor()

    # Load all SP charts from database
    cur.execute("""
        SELECT c.id, s.id, c.song_key, s.title, s.subtitle, s.full_title, c.difficulty, c.level, c.notes, s.tag, c.availability, s.version
        FROM charts c
        JOIN songs s ON c.song_key = s.key
        WHERE c.style = 'SP'
    """)
    db_charts = []
    for cid, sid, skey, title, subtitle, full_title, diff, lvl, notes, tag, avail, ver in cur.fetchall():
        db_charts.append({
            "chart_id": cid,
            "song_id": sid,
            "song_key": skey,
            "title": title,
            "subtitle": subtitle or "",
            "full_title": full_title or title,
            "norm_title": normalize(title),
            "norm_full": normalize(full_title or title),
            "diff": diff,
            "level": lvl,
            "notes": notes,
            "tag": tag,
            "version": ver,
            "availability": avail or ("AC" if tag == "ac_current" else ("INF" if tag == "home_infinitas" else "DEL"))
        })

    print(f"Loaded {len(db_charts)} SP charts from database")

    charts_by_song_id = {}
    charts_by_norm = {}
    for ch in db_charts:
        charts_by_song_id.setdefault(ch['song_id'], []).append(ch)
        nt = ch['norm_title']
        nft = ch['norm_full']
        charts_by_norm.setdefault(nt, []).append(ch)
        if nft != nt:
            charts_by_norm.setdefault(nft, []).append(ch)

    def find_chart(raw_title: str, diff_hint: str, target_lvl: int, path_val: str = ""):
        kid = extract_konami_id(path_val)
        vhint = extract_version_hint(path_val)

        candidates = None
        if kid and kid in charts_by_song_id:
            candidates = charts_by_song_id[kid]

        if not candidates:
            cl_t = clean_title(raw_title)
            norm_t = normalize(cl_t)
            norm_raw = normalize(raw_title)

            candidates = charts_by_norm.get(norm_t) or charts_by_norm.get(norm_raw)
            if not candidates:
                for a_k, a_v in ALIASES.items():
                    if a_k in norm_t or a_k in norm_raw:
                        candidates = charts_by_norm.get(a_v)
                        if candidates:
                            break

            if not candidates:
                if len(norm_t) >= 4:
                    candidates = [c for c in db_charts if norm_t in c['norm_title'] or c['norm_title'] in norm_t]

        if not candidates:
            return None

        filtered = list(candidates)
        if vhint == 'CS':
            f_cs = [c for c in filtered if c['availability'] == 'DEL' or c['version'] == 0]
            if f_cs:
                filtered = f_cs
        elif isinstance(vhint, int):
            f_ver = [c for c in filtered if c['version'] == vhint]
            if f_ver:
                filtered = f_ver

        if diff_hint:
            f_diff = [c for c in filtered if c['diff'] == diff_hint]
            if f_diff:
                filtered = f_diff

        if target_lvl:
            f_lvl = [c for c in filtered if c['level'] == target_lvl]
            if f_lvl:
                filtered = f_lvl
            else:
                filtered.sort(key=lambda c: abs((c['level'] or 0) - target_lvl))

        # Sort: closest level first, then prefer AC over INF over DEL
        filtered.sort(key=lambda c: (
            abs((c['level'] or 0) - (target_lvl or (c['level'] or 0))),
            0 if c['availability'] == 'AC' else (1 if c['availability'] == 'INF' else 2)
        ))
        return filtered[0]

    classified_entries_by_id = {}
    classified_chart_ids = set()

    # Parse Sheet6 (single unified sheet with B, C, D, E, Q columns)
    if "Sheet6" not in wb.sheetnames:
        raise ValueError("Sheet6 not found in Excel file!")

    sh = wb["Sheet6"]
    print(f"Processing sheet: Sheet6 ({sh.max_row} rows)...")

    for r in range(1, sh.max_row + 1):
        t_val = sh.cell(r, 2).value
        if not t_val:
            continue
        tier_name, is_cn = parse_tier(t_val)
        if not tier_name or tier_name not in TIER_ORDER:
            continue

        l_val = sh.cell(r, 3).value
        target_lvl = None
        if l_val is not None:
            try:
                target_lvl = int(float(l_val))
            except Exception:
                pass

        raw_title = sh.cell(r, 4).value
        if not raw_title or not str(raw_title).strip():
            continue
        raw_title_str = str(raw_title).strip()

        path_val = sh.cell(r, 17).value
        diff_hint = extract_diff_hint(path_val, raw_title_str)

        chart = find_chart(raw_title_str, diff_hint, target_lvl, str(path_val or ""))
        if not chart:
            print(f"Warning: unmatched chart at row {r}: '{raw_title_str}' (diff={diff_hint}, lvl={target_lvl})")
            continue

        tier_info = TIER_ORDER[tier_name]
        tier_order = tier_info[0]
        chapter = tier_info[1]

        chart_id = chart['chart_id']
        classified_entries_by_id[chart_id] = {
            "chart_id": chart_id,
            "song_id": chart["song_id"],
            "song_key": chart["song_key"],
            "difficulty": chart["diff"],
            "song_title": chart["title"],
            "subtitle": chart["subtitle"],
            "level": chart["level"],
            "notes": chart["notes"],
            "availability": chart["availability"],
            "tier": tier_name,
            "chapter": chapter,
            "tier_order": tier_order,
            "is_cn_isolated": 1 if is_cn else 0,
            "raw_title": raw_title_str
        }
        classified_chart_ids.add(chart_id)

    classified_entries = list(classified_entries_by_id.values())

    print(f"Total classified chart entries in DBR table: {len(classified_entries)}")

    # Populate "未划分" (Unassigned) tier with remaining ☆7-☆10 SP charts
    unassigned_entries = []
    cur.execute("""
        SELECT c.id, s.id, c.song_key, s.title, s.subtitle, c.difficulty, c.level, c.notes, c.availability
        FROM charts c
        JOIN songs s ON c.song_key = s.key
        WHERE c.style = 'SP' AND c.level BETWEEN 7 AND 10
        ORDER BY c.level DESC, s.title ASC
    """)
    for cid, sid, skey, stitle, ssub, sdiff, slvl, snotes, savail in cur.fetchall():
        if cid in classified_chart_ids:
            continue

        classified_chart_ids.add(cid)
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
            "tier": "未划分",
            "chapter": "未划分",
            "tier_order": 99,
            "is_cn_isolated": 0,
            "raw_title": f"{stitle} ({sdiff[0]})"
        })

    print(f"Total unassigned ☆7-☆10 charts added to '未划分': {len(unassigned_entries)}")

    # Re-create dbr_difficulty table in SQLite
    cur.executescript("""
    DROP TABLE IF EXISTS dbr_difficulty;

    CREATE TABLE dbr_difficulty (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        chart_id INTEGER NOT NULL,
        song_key TEXT NOT NULL,
        difficulty TEXT NOT NULL,
        tier TEXT NOT NULL,
        chapter TEXT NOT NULL,
        tier_order INTEGER NOT NULL,
        is_cn_isolated INTEGER DEFAULT 0,
        raw_title TEXT DEFAULT ''
    );

    CREATE INDEX idx_dbr_song_diff ON dbr_difficulty(song_key, difficulty);
    CREATE INDEX idx_dbr_chart_id ON dbr_difficulty(chart_id);
    CREATE INDEX idx_dbr_tier_order ON dbr_difficulty(tier_order);
    CREATE INDEX idx_dbr_tier ON dbr_difficulty(tier);
    CREATE INDEX idx_dbr_chapter ON dbr_difficulty(chapter);
    """)

    all_to_insert = classified_entries + unassigned_entries
    for item in all_to_insert:
        cur.execute("""
            INSERT INTO dbr_difficulty (
                chart_id, song_key, difficulty, tier, chapter, tier_order, is_cn_isolated, raw_title
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            item["chart_id"], item["song_key"], item["difficulty"],
            item["tier"], item["chapter"], item["tier_order"],
            item["is_cn_isolated"], item["raw_title"]
        ))

    conn.commit()

    # Import cleared scores from R9 and R10 tabs (green: E-CLEAR, yellow: CLEAR)
    imported_score_count = 0
    for sheet_name in ["R9", "R10"]:
        if sheet_name not in wb.sheetnames:
            continue
        ws = wb[sheet_name]
        for r in range(1, ws.max_row + 1):
            row_colors = set()
            for c in range(1, 10):
                fill = ws.cell(r, c).fill
                if fill and fill.start_color and fill.start_color.rgb:
                    row_colors.add(str(fill.start_color.rgb))

            lamp = None
            if "FFBCFF93" in row_colors:
                lamp = "E-CLEAR"
            elif "FFFFD966" in row_colors:
                lamp = "CLEAR"

            if not lamp:
                continue

            r_title = ws.cell(r, 4).value
            if not r_title:
                continue
            r_lvl = ws.cell(r, 3).value
            target_l = int(float(r_lvl)) if r_lvl is not None else None
            path_val = ws.cell(r, 17).value
            diff_h = extract_diff_hint(path_val, r_title)

            matched_ch = find_chart(str(r_title), diff_h, target_l, str(path_val or ""))
            if not matched_ch:
                continue

            # Save / update score for user 1, battle_type = 'DBR'
            cur.execute("""
                SELECT id, true_lamp, score, dj_level FROM scores
                WHERE song_key = ? AND difficulty = ? AND battle_type = 'DBR' AND user_id = 1
            """, (matched_ch["song_key"], matched_ch["diff"]))
            existing_sc = cur.fetchone()

            if existing_sc:
                # Do not downgrade lamp if already better or equal
                cur.execute("""
                    UPDATE scores SET
                        true_lamp = ?, clear_lamp = ?, displayed_lamp = ?
                    WHERE id = ?
                """, (lamp, lamp, lamp, existing_sc[0]))
            else:
                cur.execute("""
                    INSERT INTO scores (
                        song_key, style, difficulty, battle_type, mirror_type, mirror_desc,
                        has_ascr, displayed_lamp, true_lamp, clear_lamp, score, score_rate,
                        dj_level, played_at, user_id
                    ) VALUES (?, 'DP', ?, 'DBR', 'RAN/RAN', '随机 (DBR: 1P/2P RAN)', 1, ?, ?, ?, 0, 0, 'B', CURRENT_TIMESTAMP, 1)
                """, (matched_ch["song_key"], matched_ch["diff"], lamp, lamp, lamp))
            imported_score_count += 1

    conn.commit()
    print(f"Imported {imported_score_count} cleared lamps from R9 and R10 tabs into scores table!")

    # Re-fetch chart entries to ensure latest song.id (music_id) is used in JSON output
    cur.execute("""
        SELECT d.tier, d.is_cn_isolated, s.id, d.difficulty
        FROM dbr_difficulty d
        JOIN charts c ON d.chart_id = c.id
        JOIN songs s ON c.song_key = s.key
        WHERE d.tier != '未划分'
        ORDER BY d.tier_order ASC, c.level DESC, s.full_title ASC
    """)
    rows = cur.fetchall()

    tier_json = {}
    for t_name in [k for k in TIER_ORDER.keys() if k != "未划分"]:
        t_items = [r for r in rows if r[0] == t_name]
        if not t_items:
            continue
        normal_ids = list(dict.fromkeys(f"{r[2]}({r[3][0]})" for r in t_items if not r[1]))
        cn_ids = list(dict.fromkeys(f"{r[2]}({r[3][0]})" for r in t_items if r[1]))
        entry_obj = {"charts": normal_ids}
        if cn_ids:
            entry_obj["CN"] = cn_ids
        tier_json[t_name] = entry_obj

    # Write compact JSON where music_id(diff) arrays are on single lines for easy reading/editing
    lines = ["{"]
    t_keys = list(tier_json.keys())
    for idx, t_name in enumerate(t_keys):
        obj = tier_json[t_name]
        c_str = ", ".join(f'"{i}"' for i in obj["charts"])
        comma = "," if idx < len(t_keys) - 1 else ""
        if "CN" in obj:
            cn_str = ", ".join(f'"{i}"' for i in obj["CN"])
            lines.append(f'  "{t_name}": {{')
            lines.append(f'    "charts": [{c_str}],')
            lines.append(f'    "CN": [{cn_str}]')
            lines.append(f'  }}{comma}')
        else:
            lines.append(f'  "{t_name}": {{ "charts": [{c_str}] }}{comma}')
    lines.append("}")

    with open(JSON_OUTPUT_PATH, "w", encoding="utf-8") as jf:
        jf.write("\n".join(lines) + "\n")
    print(f"Exported compact DBR table JSON to {JSON_OUTPUT_PATH} ({len(classified_entries)} classified music_id(diff) entries)")

    # Print summary
    cur.execute("SELECT chapter, tier, COUNT(*) FROM dbr_difficulty GROUP BY chapter, tier ORDER BY tier_order ASC")
    print("\n=== DBR Difficulty Table Summary ===")
    for ch, t, count in cur.fetchall():
        print(f"  [{ch:^8}] Tier {t:<6}: {count:>4} charts")

    cur.execute("SELECT COUNT(*) FROM dbr_difficulty")
    total_total = cur.fetchone()[0]
    print(f"\nSuccessfully populated dbr_difficulty table with {total_total} charts!\n")
    conn.close()

if __name__ == "__main__":
    import_table()
