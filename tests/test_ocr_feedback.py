"""Exercise the real OCR-feedback endpoint with synthetic JPEG and temp storage."""
import importlib.util
from contextlib import closing
from datetime import datetime
import io
import json
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]


class OCRFeedbackStorage(unittest.TestCase):
    def test_multipart_feedback_timestamp_storage_and_boundaries(self):
        with tempfile.TemporaryDirectory(prefix="iidx-feedback-test-") as d:
            temporary = Path(d)
            for dirname in ("server/static", "server/uploads", "data"):
                (temporary / dirname).mkdir(parents=True)
            path = temporary / "server/main.py"
            shutil.copy2(ROOT / "server/main.py", path)
            seed = (ROOT / "data/build_database.py").read_text(encoding="utf-8")
            ddl = re.search(r'cur\.executescript\("""(\s*CREATE TABLE IF NOT EXISTS songs[\s\S]*?)"""\)', seed)[1]
            with closing(sqlite3.connect(temporary / "data/iidx_database.sqlite3")) as conn, conn:
                conn.executescript(ddl)
                conn.execute("ALTER TABLE scores ADD COLUMN source TEXT")
            spec = importlib.util.spec_from_file_location("test_feedback_iidx_server", path)
            server = importlib.util.module_from_spec(spec)
            with patch("core_engine.obs_bridge.OBSAutoBridge"):
                spec.loader.exec_module(server)
            client = TestClient(server.app)
            image = io.BytesIO()
            Image.new("RGB", (32, 24), (35, 70, 155)).save(image, format="JPEG")
            jpeg = image.getvalue()
            record_dir = temporary / "data/ocr_feedback"

            def post(data, **extra):
                return client.post("/api/ocr-feedback",
                    files={"image": ("synthetic.jpg", data, "image/jpeg")},
                    data={"metadata": '{"test_marker":"synthetic"}', "note": "test only"}, **extra)

            self.assertEqual(post(b"").status_code, 400)
            self.assertEqual(post(b"x" * 1_600_001).status_code, 400)
            self.assertFalse(record_dir.exists(), "Rejected uploads should not create feedback files")
            response = post(jpeg)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertTrue(response.json()["success"])
            self.assertEqual(response.json()["image_bytes"], len(jpeg))
            fid = response.json()["id"]
            self.assertRegex(fid, r"^\d{8}_\d{6}_[a-f0-9]{8}$")
            self.assertEqual((record_dir / f"{fid}.jpg").read_bytes(), jpeg)
            record = json.loads((record_dir / f"{fid}.json").read_text(encoding="utf-8"))
            self.assertEqual(datetime.fromisoformat(record["submitted_at"]).utcoffset().total_seconds(), 0)
            self.assertEqual(record["recognition"], {"test_marker": "synthetic"})
            self.assertIsNone(record["user_id"])
            self.assertIn(client.get("/api/ocr-feedback").status_code, (401, 403))
            self.assertEqual(client.get(f"/uploads/{fid}.jpg").status_code, 404)
            # Existing rate limit behavior is unchanged.
            server._OCR_FEEDBACK_RATE["blocked-test"] = [datetime.now().timestamp()] * 50
            self.assertEqual(post(jpeg, headers={"x-forwarded-for": "blocked-test"}).status_code, 429)
            self.assertEqual(len(list(record_dir.iterdir())), 2)
