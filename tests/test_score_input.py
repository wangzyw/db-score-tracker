"""Compare payloads just before the existing best-score merge."""
import unittest
from unittest.mock import patch

from core_engine.live_tracker import LiveStreamTracker
from core_engine.score_upsert import save_scores_batch
from tests.server_fixture import isolated_server


class ScoreInput(unittest.TestCase):
    def test_three_ingest_paths(self):
        counts = dict(pgreat=50, great=4, good=1, bad=0, poor=1,
                      fast=0, slow=5, combo_break=0, miss_count=1)
        scan = dict(counts, title="Test", song_key="test", ex_score=104,
                    has_ascr=False, user_id=999, source="manual", battle_type="DBR")

        with isolated_server() as (server, client, _), patch(
            "core_engine.score_upsert.upsert_best_score", return_value=20
        ) as save:
            with patch.object(server, "require_owner_or_admin"):
                response = client.post("/api/scores", json=dict(
                    counts, song_key="test", score=104, source="photo", true_lamp="FC"))
                self.assertEqual(response.json(), {"success": True, "score_id": 20})

            tracker = LiveStreamTracker(db_path=server.DB_PATH)
            tracker._persist_score(scan)
            self.assertEqual(tracker.last_saved_score_id, 20)
            self.assertEqual(save_scores_batch(server.DB_PATH, [scan, {}]), 1)
            api, live, vod = [call.args[1] for call in save.call_args_list]

        for payload in (api, live, vod):
            self.assertEqual({key: payload[key] for key in counts}, counts)
            self.assertEqual(payload["score"], 104)
            self.assertEqual(payload["user_id"], 1)
        for payload in (live, vod):
            self.assertIsNone(payload["has_ascr"])
            self.assertEqual(payload["source"], "streaming")
            self.assertEqual(payload["difficulty"], "ANOTHER")
        self.assertEqual(api["source"], "photo")
        self.assertEqual(api["true_lamp"], "FC")
        self.assertEqual(live["true_lamp"], "FAILED")
        self.assertEqual(vod["true_lamp"], "CLEAR")
