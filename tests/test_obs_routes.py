"""OBS recognition runs in the native plugin or browser dock."""
import unittest
from pathlib import Path

from tests.server_fixture import isolated_server


class ObsRoutes(unittest.TestCase):
    def test_dock_served_without_legacy_scanner(self):
        static = Path(__file__).resolve().parents[1] / "server" / "static"
        with isolated_server() as (server, client, _):
            (Path(server.STATIC_DIR) / "obs-dock.html").write_bytes((static / "obs-dock.html").read_bytes())
            dock = client.get("/obs-dock")
            self.assertEqual(dock.status_code, 200)
            self.assertIn("/obs-stream-engine.js", dock.text)
            self.assertIn("/api/scores", dock.text)
            paths = server.app.openapi()["paths"]
            self.assertIn("post", paths["/api/scores"])
            self.assertIn("/api/auth/api-token", paths)
            self.assertIn("/api/ocr-feedback", paths)
            for path in paths:
                self.assertFalse(path.startswith(("/api/live/", "/api/video/", "/api/obs/")), path)
            self.assertNotIn("/api/obs-plugin/download", paths)
            self.assertNotIn("/obs-overlay", paths)
