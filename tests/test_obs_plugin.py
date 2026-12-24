"""
Unit tests for the native C++ OBS plugin vision core (obs-plugin/build/test_iidx_vision).

Verifies:
  - Mid-song PLAY frame (S->E cursor in middle of track): does NOT trigger [END]
    and does NOT run end-of-song fallback EX decoding.
  - Near-end PLAY frame (S->E cursor in bottom E zone): immediately triggers [END],
    locks song metadata, and begins capturing the end-of-song fallback EX score.
  - RESULT frame: matches the bottom-center DP triangle badge and enters RESULT.
"""

import os
import subprocess
import unittest

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CLI_BIN = os.path.join(REPO_ROOT, "obs-plugin", "build", "test_iidx_vision")
CATALOG_JSON = os.path.join(REPO_ROOT, "server", "static", "ocr", "iidx_database.json")
FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "fixtures")


@unittest.skipUnless(os.path.exists(CLI_BIN), "Native C++ test_iidx_vision binary not built")
class TestObsPluginVision(unittest.TestCase):
    def _run_cli(self, *fixture_names: str, paced_play: bool = False) -> str:
        paths = [os.path.join(FIXTURES_DIR, f) for f in fixture_names]
        for p in paths:
            self.assertTrue(os.path.exists(p), f"Missing fixture: {p}")
        out = subprocess.check_output(
            [CLI_BIN, *(["--paced-play"] if paced_play else []), CATALOG_JSON, *paths],
            stderr=subprocess.STDOUT,
            text=True,
            timeout=30,
        )
        return out

    def test_song_progress_cursor_mid_vs_end_arms_fallback(self):
        out = self._run_cli(
            "stream_2p_play_flamingo_mid.jpg",
            "stream_2p_play_flamingo_mid.jpg",
            "stream_2p_play_flamingo_mid.jpg",
            "stream_2p_play_flamingo.jpg",
            "stream_2p_flamingo_aclear.jpg",
            paced_play=True,
        )
        sections = out.split("=== ")[1:]
        self.assertEqual(len(sections), 5, out)
        first_sec, probe_sec, mid_sec, end_sec, res_sec = sections

        # AUTO requires two time-separated unique chart/header confirmations.
        for sec in (first_sec, probe_sec):
            self.assertIn("State: PLAY", sec)
            self.assertIn("[AUTO: unresolved]", sec)
            self.assertNotIn("EX ", sec)
        self.assertIn("[AUTO: 2P]", mid_sec)
        self.assertIn("Flämingo", mid_sec)

        # 1) Mid-song PLAY: no [END], no fallback EX capture yet
        self.assertIn("State: PLAY", mid_sec)
        self.assertNotIn("[END]", mid_sec, f"Mid-song should not trigger [END]: {mid_sec}")
        self.assertNotIn("EX ", mid_sec, f"Mid-song should skip fallback EX decoding: {mid_sec}")

        # 2) Near-end PLAY (cursor in E zone): triggers [END] and captures EX 2904
        self.assertIn("State: PLAY", end_sec)
        self.assertIn("[END]", end_sec, f"Near-end should trigger [END]: {end_sec}")
        self.assertIn("Flämingo", end_sec, f"Should match Flämingo: {end_sec}")
        self.assertIn("EX 2904", end_sec, f"Should capture end-of-song fallback EX 2904: {end_sec}")

        # 3) RESULT frame: matches Flämingo (HYPER) EX 2974 E-CLEAR cleanly
        self.assertIn("State: RESULT", res_sec, f"Expected RESULT state: {res_sec}")
        self.assertIn("Matched Flämingo (HYPER) EX 2974 E-CLEAR", res_sec, f"Expected exact Flämingo match: {res_sec}")

    def test_play_gauge_assist_is_40_red_60_green_no_purple(self):
        """ASSIST EASY gauge = 40% red + 60% green cells (NO purple). EASY/NORMAL = 20% red + 80%.
        Must hold for both full (lit red zone) and mid-song (unlit, dim-red zone) frames.
        *_assist_synth*.jpg = Flämingo EASY frames with the 60-80% band recolored red."""
        out = self._run_cli(
            "stream_2p_play_flamingo_mid.jpg",
            "stream_2p_play_flamingo.jpg",
            "stream_2p_play_assist_synth_mid.jpg",
            "stream_2p_play_assist_synth.jpg",
        )
        secs = out.split("=== ")[1:]
        self.assertEqual(len(secs), 4, out)
        self.assertIn(") easy 48%", secs[0])
        self.assertIn(") easy 100%", secs[1])
        self.assertIn(") assist 48%", secs[2])
        self.assertIn(") assist 100%", secs[3])

    def test_result_score_digit_2_and_dark_red_hard_gauge(self):
        """Regression from itM3Xj3dChY VOD audit:
        - IIDX 34 ZINRAI digit '2' in RESULT_SCORE has a top-left hook (1101111) that
          previously dropped '2' on 13/29 results (causing all 5 missed songs).
        - Dark-red HARD gauge box (R~40..50) previously failed the rv>55 check."""
        out1 = self._run_cli("stream_2p_chaotic_sunbird_hclear.jpg")
        self.assertIn("Matched CHAOTIC SUNBIRD (HYPER) EX 2638 H-CLEAR", out1)
        out2 = self._run_cli("stream_2p_bang_bang_dance_hclear.jpg")
        self.assertIn("Matched Bang Bang Dance (HYPER) EX 2604 H-CLEAR", out2)

    def test_music_select_overlay_dbr_and_dbm_modes(self):
        import json, tempfile
        dbr_mock = {
            "tiers": [
                {"tier": "Я8", "charts": [
                    {"song_key": "flamingo", "difficulty": "HYPER", "lamp": "E-CLEAR", "is_cn_isolated": False},
                    {"song_key": "mid_crnr", "difficulty": "HYPER", "lamp": "E-CLEAR", "is_cn_isolated": False},
                ]},
                {"tier": "Я5", "charts": [
                    {"song_key": "flyawayb", "difficulty": "HYPER", "lamp": "E-CLEAR", "is_cn_isolated": False},
                ]},
                {"tier": "Я9", "charts": [
                    {"song_key": "godmind", "difficulty": "HYPER", "lamp": "E-CLEAR", "is_cn_isolated": False},
                ]},
            ]
        }
        dbm_mock = {
            "tiers": [
                {"tier": "③", "charts": [
                    {"song_key": "flamingo", "difficulty": "HYPER", "lamp": "H-CLEAR"},
                ]},
            ]
        }
        with tempfile.TemporaryDirectory() as td:
            dbr_p = os.path.join(td, "dbr.json")
            dbm_p = os.path.join(td, "dbm.json")
            with open(dbr_p, "w") as f: json.dump(dbr_mock, f)
            with open(dbm_p, "w") as f: json.dump(dbm_mock, f)
            sel_img = os.path.join(FIXTURES_DIR, "stream_2p_select_flamingo.jpg")

            out_dbr = subprocess.check_output(
                [CLI_BIN, "--select-test", CATALOG_JSON, "DBR", dbr_p, dbm_p, sel_img],
                stderr=subprocess.STDOUT, text=True, timeout=30,
            )
            self.assertIn("Select=YES", out_dbr)
            self.assertIn("Frame1Scroll=NO", out_dbr)
            self.assertIn("Frame1Acquiring=YES", out_dbr)
            self.assertIn("Visible=YES", out_dbr)
            self.assertIn("Frames=3", out_dbr)
            self.assertIn("Flämingo", out_dbr)
            self.assertIn("tier=Я8", out_dbr)

            out_dbm = subprocess.check_output(
                [CLI_BIN, "--select-test", CATALOG_JSON, "DBM", dbr_p, dbm_p, sel_img],
                stderr=subprocess.STDOUT, text=True, timeout=30,
            )
            self.assertIn("Select=YES", out_dbm)
            self.assertIn("Visible=YES", out_dbm)
            self.assertIn("Frames=3", out_dbm)
            self.assertIn("Flämingo", out_dbm)
            self.assertIn("lamp=H-CLEAR", out_dbm)
            self.assertIn("tier=③", out_dbm)


if __name__ == "__main__":
    unittest.main()
