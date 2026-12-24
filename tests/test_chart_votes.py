"""Test the real chart-votes API against an isolated database."""
import importlib.util
from pathlib import Path
import re
import shutil
import sqlite3
from contextlib import closing
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from fastapi.testclient import TestClient


class ChartVoteLevels(unittest.TestCase):
    def test_dbr_rr7_available_and_submit_enforces_two_steps(self):
        with tempfile.TemporaryDirectory(prefix="iidx-chart-votes-") as d:
            temp = Path(d)
            for name in ("server/static", "server/uploads", "data"):
                (temp / name).mkdir(parents=True)
            shutil.copy2(ROOT / "server/main.py", temp / "server/main.py")
            seed = (ROOT / "data/build_database.py").read_text()
            ddl = re.search(r'cur\.executescript\("""(\s*CREATE TABLE IF NOT EXISTS songs[\s\S]*?)"""\)', seed)[1]
            db = temp / "data/iidx_database.sqlite3"
            with closing(sqlite3.connect(db)) as c, c:
                c.executescript(ddl)
                c.execute("ALTER TABLE scores ADD COLUMN source TEXT")
                for name in ("eagate_title", "eagate_version"):
                    c.execute(f"ALTER TABLE songs ADD COLUMN {name} TEXT")
                c.execute("CREATE TABLE dbr_difficulty (chart_id INTEGER, song_key TEXT, difficulty TEXT, tier TEXT, chapter TEXT, tier_order INTEGER, is_cn_isolated INTEGER)")
                c.execute("CREATE TABLE dbm_difficulty (chart_id INTEGER, song_key TEXT, difficulty TEXT, table_name TEXT, tier TEXT, tier_order INTEGER)")
                c.execute("CREATE TABLE tier_change_logs (id INTEGER PRIMARY KEY, batch_id TEXT, chart_id INTEGER, table_type TEXT, old_tier TEXT, new_tier TEXT, is_cn INTEGER, comments_json TEXT, changed_at DATETIME)")
                for title, rank in (("new", "未划分"), ("r4", "ЯЯ4"), ("r5", "ЯЯ5"), ("r6", "ЯЯ6"), ("r7", "ЯЯ7")):
                    c.execute("INSERT INTO songs (key,title,full_title) VALUES (?,?,?)", (title,title,title))
                    cid = c.execute("INSERT INTO charts (song_key,style,difficulty,level) VALUES (?, 'SP','ANOTHER',10)",(title,)).lastrowid
                    c.execute("INSERT INTO dbr_difficulty VALUES (?,?,'ANOTHER',?,'外星人篇',1,0)",(cid,title,rank))
            spec = importlib.util.spec_from_file_location("scratch_iidx_chart_votes", temp / "server/main.py")
            module = importlib.util.module_from_spec(spec)
            with patch("core_engine.obs_bridge.OBSAutoBridge"):
                spec.loader.exec_module(module)
            module.require_auth = lambda request, db_path: {"id": 1, "dj_name": "MAIN"}
            client = TestClient(module.app)

            def allowed(song, table="DBR"):
                reply=client.get("/api/chart-votes",params={"song_key":song,"difficulty":"ANOTHER","table_type":table})
                self.assertEqual(reply.status_code,200,reply.text)
                return {t["tier"]:t["offset"] for t in reply.json()["allowed_tiers"]}

            def vote(song, tier, status=200, offset=None, table="DBR"):
                reply=client.post("/api/chart-votes",json={"song_key":song,"difficulty":"ANOTHER","table_type":table,"voted_tier":tier})
                self.assertEqual(reply.status_code,status,reply.text)
                if offset is not None:
                    self.assertEqual(reply.json()["tier_offset"],offset)
                    self.assertEqual(reply.json()["voted_tier"],tier)

            self.assertEqual(allowed("new")["ЯЯ7"],0)
            self.assertNotIn("ЯЯ7",allowed("r4"))
            self.assertEqual(allowed("r5")["ЯЯ7"],2)
            self.assertEqual(allowed("r6")["ЯЯ7"],1)
            self.assertEqual(allowed("r7"),{"ЯЯ5":-2,"ЯЯ6":-1,"ЯЯ7":0})
            vote("new","ЯЯ7",offset=0)
            vote("r5","ЯЯ7",offset=2)
            vote("r6","ЯЯ7",offset=1)
            vote("r7","ЯЯ7",offset=0)
            vote("r4","ЯЯ7",status=400)
            vote("r7","ЯЯ4",status=400)
            self.assertNotIn("ЯЯ7",allowed("new","DBM"))
            vote("new","ЯЯ7",status=400,table="DBM")
            with closing(sqlite3.connect(db)) as c:
                self.assertEqual(c.execute("SELECT COUNT(*) FROM chart_votes WHERE voted_tier='ЯЯ7'").fetchone()[0],4)
