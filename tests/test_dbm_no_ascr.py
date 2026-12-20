"""Integration: use an isolated temporary FastAPI instance and fake players, never the local score DB."""
import importlib.util
import json
from pathlib import Path
import re
import shutil
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
from fastapi.testclient import TestClient
from core_engine.score_upsert import upsert_best_score

class ProvenLamps(unittest.TestCase):
    def test_ingest_preserves_proven_lamps(self):
        with tempfile.TemporaryDirectory(prefix="iidx-no-ascr-") as d:
            tmp=Path(d)
            for name in ("server/static","server/uploads","data"):
                (tmp/name).mkdir(parents=True)
            for name in ("server/main.py","server/static/yurizara-dbm.json"):
                shutil.copy2(ROOT/name,tmp/name)
            seed=(ROOT/"data/build_database.py").read_text()
            ddl=re.search(r'cur\.executescript\("""(\s*CREATE TABLE IF NOT EXISTS songs[\s\S]*?)"""\)',seed)[1]
            db=tmp/"data/iidx_database.sqlite3"
            with closing(sqlite3.connect(db)) as c, c:
                c.executescript(ddl)
                c.execute("INSERT INTO songs (id,key) VALUES (1321,'harmony'),(1932,'snow'),(999999,'outsider')")
                c.execute("UPDATE songs SET title = key, normalized_title = key, full_title = key")
                c.execute("INSERT INTO charts (song_key,style,difficulty,level) VALUES ('harmony','SP','ANOTHER',11),('snow','SP','ANOTHER',11),('outsider','SP','ANOTHER',11)")
            with closing(sqlite3.connect(db)) as c, c:
                c.execute("ALTER TABLE scores ADD COLUMN source TEXT")
                for name in ("eagate_title","eagate_version"):
                    c.execute(f"ALTER TABLE songs ADD COLUMN {name} TEXT")
                c.execute("INSERT INTO charts (song_key,style,difficulty,level) VALUES ('harmony','DP','ANOTHER',11)")
                for table,extra in (("dbm","table_name TEXT"),("dbr","chapter TEXT,is_cn_isolated INTEGER")):
                    c.execute(f"CREATE TABLE {table}_difficulty (id INTEGER PRIMARY KEY, chart_id INTEGER, song_key TEXT, difficulty TEXT, tier TEXT,tier_order INTEGER,raw_title TEXT,{extra})")
                c.execute("INSERT INTO dbm_difficulty VALUES (1,1,'harmony','ANOTHER','④',1,'H','10DBM')")
                c.execute("INSERT INTO dbr_difficulty VALUES (1,1,'harmony','ANOTHER','Я0',1,'H','入门篇',0)")
            spec=importlib.util.spec_from_file_location("scratch_iidx_server",tmp/"server/main.py")
            app=importlib.util.module_from_spec(spec)
            with patch("core_engine.obs_bridge.OBSAutoBridge"):
                spec.loader.exec_module(app)
            with closing(sqlite3.connect(db)) as c, c:
                c.execute("INSERT INTO users (id,dj_name) VALUES (2,'Tester2')")
                c.execute("""INSERT INTO scores (user_id,song_key,style,difficulty,battle_type,score,has_ascr,true_lamp,source)
                             VALUES (1,'snow','DP','ANOTHER','DBM',2629,0,'CLEAR','photo')""")
            def auth(request,db_path,user_id):
                if request.headers.get("x-test-user")!=str(user_id):
                    raise app.HTTPException(status_code=403,detail="not owner")
            app.require_owner_or_admin=auth
            client=TestClient(app.app)
            base=dict(user_id=1,song_key="harmony",style="DP",difficulty="ANOTHER",battle_type="DBM",source="streaming",
                      image_path="stream:obs-native-plugin",score=1800,true_lamp="H-CLEAR",mirror_type="RAN/RAN")
            def push(event,status=200):
                self.assertEqual(client.post("/api/scores",json=event,headers={"x-test-user":str(event["user_id"])}).status_code,status)
            def lamps(user_id):
                r=client.get("/api/yurizara-dbm/lamps",params={"user_id":user_id})
                self.assertEqual(r.status_code,200)
                return r.json()["lamps"]
            snow={"music_id":1932,"chart":"A","lamp":"CLEAR"}
            self.assertEqual(lamps(1),[snow])
            push(base) # Missing flag.
            push(dict(base,has_ascr="false"))
            push(dict(base,has_ascr=None))
            push(dict(base,has_ascr=False,image_path="local://device",source="photo"))
            push(dict(base,has_ascr=False,source="manual"))
            push(dict(base,has_ascr=False,play_options="BATTLE, A-SCR"))
            self.assertEqual(lamps(1),[snow])
            self.assertEqual(client.post("/api/scores",json=dict(base,has_ascr=False)).status_code,403)
            push(dict(base,has_ascr=False,score=1000,true_lamp="E-CLEAR",mirror_type="RAN/RAN",great=100))
            push(dict(base,has_ascr=True,score=2300,true_lamp="FAILED",mirror_type="MIR/OFF",great=300))
            push(dict(base,has_ascr=False,score=1200,true_lamp="H-CLEAR",mirror_type="MIR/OFF",great=200))
            push(dict(base,has_ascr=True,score=800,true_lamp="CLEAR",battle_type="DBR"))
            push(dict(base,has_ascr=False,score=900,true_lamp="F-COMBO",battle_type="DBR"))
            push(dict(base,user_id=2,has_ascr=False,mirror_type="OFF/MIR",true_lamp="FAILED"))
            push(dict(base,song_key="outsider",has_ascr=False))
            self.assertEqual(lamps(1),[{"music_id":1321,"chart":"A","lamp":"H-CLEAR"},snow])
            self.assertEqual(lamps(2),[{"music_id":1321,"chart":"A","lamp":"FAILED"}])
            self.assertEqual(lamps(999),[])
            with closing(sqlite3.connect(db)) as c, c:
                raw=c.execute("""SELECT has_ascr,score,true_lamp,great FROM scores WHERE song_key='harmony' AND user_id=1
                                 AND battle_type='DBM' ORDER BY has_ascr""").fetchall()
                self.assertEqual(raw,[(None,1800,"H-CLEAR",None),(0,1200,"H-CLEAR",200),(1,2300,"FAILED",300)])
                c.execute("INSERT INTO dbm_no_ascr_lamps VALUES (2,'snow','ANOTHER','EXH',6)")
            self.assertEqual(lamps(2),[{"music_id":1321,"chart":"A","lamp":"FAILED"},{"music_id":1932,"chart":"A","lamp":"EXH"}])
            # Restart migration is idempotent and does not alter canonical rows.
            app.init_db()
            rows=client.get("/api/scores?user_id=1&battle_type=DBM").json()["scores"]
            self.assertEqual(len(rows),3)
            r=next(x for x in rows if x["song_key"]=="harmony")
            self.assertEqual((r["score"],r["great"],r["has_ascr"],r["true_lamp"],r["score_true_lamp"]),(2300,300,1,"H-CLEAR","FAILED"))
            self.assertNotEqual(r["id"],r["lamp_score_id"])
            self.assertEqual(client.get("/api/stats?user_id=1").json()["total_saved_scores"],4)
            for kind,val in (("dbm","H-CLEAR"),("dbr","FC")):
                t=client.get(f"/api/{kind}-table?user_id=1")
                self.assertEqual(t.status_code,200,t.text)
                cards=[a for x in t.json()["tiers"] for a in x["charts"] if a["song_key"]=="harmony"]
                self.assertEqual(len(cards),1)
                self.assertEqual(app.canonical_lamp(cards[0]["lamp"]),val)
            self.assertEqual(client.get("/api/songs/harmony?user_id=1").status_code,200)
            self.assertEqual(client.get("/api/songs?search=harmony&user_id=1").status_code,200)
            q=client.get("/api/chart-leaderboard?song_key=harmony&difficulty=ANOTHER&battle_type=DBM").json()["leaderboard"]
            self.assertEqual(len(q),2)
            self.assertEqual((q[0]["ex_score"],q[0]["clear_lamp"],q[0]["score_true_lamp"]),(2300,"H-CLEAR","FAILED"))
            for lamp in ("FAILED","NO_PLAY"):
                m=client.post("/api/dbm-table/lamp",json=dict(song_key="harmony",difficulty="ANOTHER",lamp=lamp,user_id=1),headers={"x-test-user":"1"})
                self.assertEqual(m.status_code,200,m.text)
                self.assertEqual(lamps(1)[0]["lamp"],"H-CLEAR")
                rows=client.get("/api/scores?user_id=1&battle_type=DBM").json()["scores"]
                found=[a for a in rows if a["song_key"]=="harmony"]
                self.assertEqual([x["true_lamp"] for x in found],["FAILED"] if lamp=="FAILED" else [])
            # Deleting highest EX by ID never deletes the no-A-SCR sibling.
            gone=client.delete(f"/api/scores/{r['id']}",headers={"x-test-user":"1"})
            self.assertEqual(gone.status_code,200)
            self.assertEqual(lamps(1)[0]["lamp"],"H-CLEAR")
            # Simultaneous first inserts cannot create duplicate same-state rows.
            def concurrent_pair(value):
                state,n=value
                with closing(sqlite3.connect(db,timeout=6)) as c,c:
                    upsert_best_score(c.cursor(),dict(user_id=1,song_key="race",style="DP",difficulty="ANOTHER",
                        battle_type="DBM",score=n,true_lamp="CLEAR",has_ascr=state,source="streaming"))
            with ThreadPoolExecutor(max_workers=12) as pool:
                list(pool.map(concurrent_pair,[(i%2,500+i) for i in range(18)]))
            with closing(sqlite3.connect(db)) as c,c:
                self.assertEqual(c.execute("SELECT has_ascr,score FROM scores WHERE song_key='race' ORDER BY has_ascr").fetchall(),[(0,516),(1,517)])

if __name__=="__main__":
    unittest.main()
