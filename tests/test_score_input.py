"""Verify client score submissions just before the best-score merge."""
import unittest
from unittest.mock import patch

from tests.server_fixture import isolated_server


class ScoreInput(unittest.TestCase):
    def test_photo_and_streaming_submissions(self):
        counts = dict(pgreat=50, great=4, good=1, bad=0, poor=1,
                      fast=0, slow=5, combo_break=0, miss_count=1)
        with isolated_server() as (server, client, _), patch(
            "core_engine.score_upsert.upsert_best_score", return_value=20
        ) as save, patch.object(server, "require_owner_or_admin"):
            for source in ("photo", "streaming"):
                with self.subTest(source=source):
                    save.reset_mock()
                    response = client.post("/api/scores", json=dict(
                        counts, song_key="test", score=104, source=source, true_lamp="FC"))
                    self.assertEqual(response.json(), {"success": True, "score_id": 20})
                    save.assert_called_once()
                    payload = save.call_args.args[1]
                    self.assertEqual({key: payload[key] for key in counts}, counts)
                    self.assertEqual(payload["score"], 104)
                    self.assertEqual(payload["user_id"], 1)
                    self.assertEqual(payload["source"], source)
                    self.assertEqual(payload["true_lamp"], "FC")
