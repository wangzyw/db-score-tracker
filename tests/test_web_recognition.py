"""
End-to-end unit tests for browser-local photo/screenshot recognition
(server/static/app.js + server/static/local-recognition.js) using headless Chromium.

Covers:
  - Upload page no longer displays the 4 sample quick-load buttons
  - 4 original real cabinet phone photos (moved out of the upload UI into tests):
      sample_kurenai.jpg  (九十九ノ恋結ビ, DBM 右M, A-SCR, A-CLEAR -> E-CLEAR)
      sample_harmony.jpg  (Harmony and Lovely, DBM 右M, no A-SCR, E-CLEAR)
      sample_android.jpg  (And-RoiD, DBM 右M, A-SCR, true H-CLEAR)
      sample_result.jpg   (BRAVE OUT, DBR, A-SCR, A-CLEAR -> E-CLEAR)
  - 1P 16:9 screenshots (CLEAR + FAILED dark-red checkerboard background)
  - 2P 720p stream screenshots (umlaut Flämingo, heart FERMI♡PARADOX)
  - Non-Battle Normal DP rejection (Level One)
"""

import http.server
import os
import socketserver
import threading
import unittest

from playwright.sync_api import sync_playwright

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
STATIC_DIR = os.path.join(REPO_ROOT, "server", "static")
FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "fixtures")


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format, *args):
        pass


class _TestStaticServer:
    def __init__(self):
        self._httpd = None
        self._thread = None
        self.port = None

    def start(self):
        class Router(_QuietHandler):
            def translate_path(self, path):
                clean = path.split("?", 1)[0]
                if clean.startswith("/fixtures/"):
                    return os.path.join(FIXTURES_DIR, clean[len("/fixtures/"):])
                if clean.startswith("/static/"):
                    return os.path.join(STATIC_DIR, clean[len("/static/"):])
                if clean == "/" or clean == "/index.html":
                    return os.path.join(STATIC_DIR, "index.html")
                return os.path.join(STATIC_DIR, clean.lstrip("/"))

        self._httpd = socketserver.TCPServer(("127.0.0.1", 0), Router)
        self.port = self._httpd.server_address[1]
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()

    def stop(self):
        if self._httpd:
            self._httpd.shutdown()
            self._httpd.server_close()


class TestWebLocalRecognition(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = _TestStaticServer()
        cls.server.start()
        cls.pw = sync_playwright().start()
        cls.browser = cls.pw.chromium.launch(headless=True)
        cls.page = cls.browser.new_page()

        def handle_api(route):
            url = route.request.url
            if "/api/auth/me" in url:
                route.fulfill(status=200, content_type="application/json", body='{"logged_in": false}')
            else:
                route.fulfill(status=200, content_type="application/json", body='{}')

        cls.page.route("**/api/**", handle_api)
        cls.page.goto(f"http://127.0.0.1:{cls.server.port}/", wait_until="domcontentloaded")
        cls.page.wait_for_function(
            "() => typeof window.recognizeIIDXLocally === 'function' && typeof analyzeGaugeAndMaskCanvas === 'function'",
            timeout=20000,
        )

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.server.stop()

    def _recognize(self, filename: str) -> dict:
        return self.page.evaluate(
            """async (fname) => {
                const resp = await fetch(`/fixtures/${fname}`);
                if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${fname}`);
                const blob = await resp.blob();
                const file = new File([blob], fname, { type: 'image/jpeg' });
                const bmp = await createImageBitmap(blob);
                const canvas = document.createElement('canvas');
                canvas.width = bmp.width;
                canvas.height = bmp.height;
                canvas.getContext('2d').drawImage(bmp, 0, 0);
                const gauge = analyzeGaugeAndMaskCanvas(canvas);
                const rec = await window.recognizeIIDXLocally(file);
                return { gauge, rec };
            }""",
            filename,
        )

    def test_upload_page_hides_sample_buttons(self):
        count = self.page.locator("button[onclick*='loadSampleImage']").count()
        self.assertEqual(count, 0, "The 4 sample quick-load buttons must not appear on the upload page")

    def test_four_original_cabinet_photos(self):
        cases = [
            ("sample_kurenai.jpg",  "DBM", True,  "E-CLEAR", "九十九"),
            ("sample_harmony.jpg",  "DBM", False, "E-CLEAR", "Harmony"),
            ("sample_android.jpg",  "DBM", True,  "H-CLEAR", "And-RoiD"),
            ("sample_result.jpg",   "DBR", True,  "A-CLEAR", "BRAVE OUT"),
        ]
        for fname, exp_mode, exp_ascr, exp_lamp, exp_title_sub in cases:
            with self.subTest(fixture=fname):
                out = self._recognize(fname)
                rec = out["rec"]
                self.assertTrue(rec.get("is_battle"), f"{fname}: expected is_battle=True, got {rec}")
                self.assertEqual(rec.get("battle_type"), exp_mode, f"{fname}: {rec}")
                self.assertEqual(bool(rec.get("has_ascr")), exp_ascr, f"{fname}: {rec}")
                self.assertEqual(rec.get("true_lamp"), exp_lamp, f"{fname}: {rec}")
                self.assertIn(exp_title_sub.lower(), (rec.get("title") or "").lower(), f"{fname}: {rec}")

    def test_1p_16x9_screenshots_including_failed_checkerboard(self):
        # 1P A-CLEAR -> E-CLEAR
        out_bcs = self._recognize("stream_1p_bcs_aclear.jpg")
        rec_bcs = out_bcs["rec"]
        self.assertEqual(out_bcs["gauge"].get("player_side"), "1P")
        self.assertTrue(rec_bcs.get("is_battle"), f"BCS: {rec_bcs}")
        self.assertEqual(rec_bcs.get("battle_type"), "DBM", f"BCS: {rec_bcs}")
        self.assertEqual(rec_bcs.get("true_lamp"), "E-CLEAR", f"BCS: {rec_bcs}")
        self.assertEqual(rec_bcs.get("ex_score"), 2453, f"BCS: {rec_bcs}")
        self.assertIn("bitter chocolate striker", (rec_bcs.get("title") or "").lower())

        # 1P FAILED dark-red checkerboard
        out_ec = self._recognize("stream_1p_elemental_failed.jpg")
        rec_ec = out_ec["rec"]
        self.assertEqual(out_ec["gauge"].get("player_side"), "1P")
        self.assertTrue(rec_ec.get("is_battle"), f"Elemental: {rec_ec}")
        self.assertEqual(rec_ec.get("battle_type"), "DBM", f"Elemental: {rec_ec}")
        self.assertEqual(rec_ec.get("true_lamp"), "FAILED", f"Elemental: {rec_ec}")
        self.assertEqual(rec_ec.get("ex_score"), 2868, f"Elemental: {rec_ec}")
        self.assertIn("elemental creation", (rec_ec.get("title") or "").lower())

    def test_2p_720p_stream_screenshots(self):
        cases = [
            ("stream_2p_flamingo_aclear.jpg", "DBR", "HYPER",   "E-CLEAR", "flämingo"),
            ("stream_2p_fermi_failed.jpg",    "DBR", "ANOTHER", "FAILED",  "fermi"),
        ]
        for fname, exp_mode, exp_diff, exp_lamp, exp_title_sub in cases:
            with self.subTest(fixture=fname):
                out = self._recognize(fname)
                rec = out["rec"]
                self.assertEqual(out["gauge"].get("player_side"), "2P")
                self.assertTrue(rec.get("is_battle"), f"{fname}: {rec}")
                self.assertEqual(rec.get("battle_type"), exp_mode, f"{fname}: {rec}")
                self.assertEqual(rec.get("difficulty"), exp_diff, f"{fname}: {rec}")
                self.assertEqual(rec.get("true_lamp"), exp_lamp, f"{fname}: {rec}")
                self.assertGreater(rec.get("ex_score") or 0, 0, f"{fname}: {rec}")
                self.assertIn(exp_title_sub, (rec.get("title") or "").lower(), f"{fname}: {rec}")

    def test_nonbattle_normal_dp_rejected(self):
        out = self._recognize("stream_2p_nonbattle_levelone.jpg")
        rec = out["rec"]
        self.assertFalse(rec.get("is_battle"), f"Normal DP should be rejected as non-battle: {rec}")


if __name__ == "__main__":
    unittest.main()
