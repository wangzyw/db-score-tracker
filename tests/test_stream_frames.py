"""
Real-frame unit tests for live stream screen classification, Battle/Non-Battle
result extraction, special-character title matching, and post-PLAY transition
ordering (black fade vs. ZINRAI STAGE FAILED shutter).
"""

import os
import unittest
import cv2

import stream_detect as sd
from core_engine.live_tracker import LiveState, LiveStreamTracker, _is_black_transition

FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "fixtures")


def _load_fixture(name: str):
    path = os.path.join(FIXTURES_DIR, name)
    img = cv2.imread(path)
    assert img is not None, f"Missing test fixture: {path}"
    return img


class TestStreamFrameClassification(unittest.TestCase):
    def test_black_transition_and_zinrai_shutter(self):
        black = _load_fixture("stream_black_transition.jpg")
        shutter = _load_fixture("stream_shutter_zinrai.jpg")
        play = _load_fixture("stream_2p_play_flamingo.jpg")
        result = _load_fixture("stream_2p_flamingo_aclear.jpg")

        self.assertTrue(_is_black_transition(black))
        self.assertFalse(_is_black_transition(shutter))
        self.assertFalse(_is_black_transition(play))
        self.assertFalse(_is_black_transition(result))

    def test_screen_type_detection(self):
        self.assertEqual(sd.detect_screen_type(_load_fixture("stream_2p_play_flamingo.jpg")), sd.SCREEN_PLAY)
        self.assertEqual(sd.detect_screen_type(_load_fixture("stream_2p_flamingo_aclear.jpg")), sd.SCREEN_RESULT)
        self.assertEqual(sd.detect_screen_type(_load_fixture("stream_2p_fermi_failed.jpg")), sd.SCREEN_RESULT)
        self.assertNotIn(
            sd.detect_screen_type(_load_fixture("stream_2p_select_flamingo.jpg")),
            (sd.SCREEN_PLAY, sd.SCREEN_RESULT),
        )
        self.assertNotIn(
            sd.detect_screen_type(_load_fixture("stream_shutter_zinrai.jpg")),
            (sd.SCREEN_PLAY, sd.SCREEN_RESULT),
        )


class TestStreamResultExtraction(unittest.TestCase):
    def _run_frame(self, filename: str):
        tracker = LiveStreamTracker(persist_local=False)
        img = _load_fixture(filename)
        return tracker.process_frame(img, frame_time_str="00:00:00", save_to_db=False)

    def test_play_frame_flamingo_umlaut_hud(self):
        res = self._run_frame("stream_2p_play_flamingo.jpg")
        self.assertEqual(res.get("state"), LiveState.PLAYING)
        song = res.get("current_song") or {}
        self.assertEqual(song.get("song_key"), "flamingo", f"Unexpected play song: {song}")
        self.assertEqual(song.get("difficulty"), "HYPER")
        self.assertEqual(song.get("ex_score"), 2904)
        self.assertEqual(song.get("gauge_pct"), 100)

    def test_flamingo_umlaut_2p_dbr_aclear_to_eclear(self):
        res = self._run_frame("stream_2p_flamingo_aclear.jpg")
        self.assertEqual(res.get("state"), LiveState.RESULT)
        rec = res.get("last_result") or {}
        self.assertEqual(rec.get("song_key"), "flamingo", f"Unexpected match: {rec}")
        self.assertEqual(rec.get("difficulty"), "HYPER")
        self.assertEqual(rec.get("battle_type"), "DBR")
        self.assertEqual(rec.get("displayed_lamp"), "A-CLEAR")
        self.assertEqual(rec.get("true_lamp"), "E-CLEAR")

    def test_fermi_paradox_heart_symbol_2p_dbr_failed(self):
        res = self._run_frame("stream_2p_fermi_failed.jpg")
        self.assertEqual(res.get("state"), LiveState.RESULT)
        rec = res.get("last_result") or {}
        self.assertEqual(rec.get("song_key"), "fermipdx", f"Unexpected match: {rec}")
        self.assertEqual(rec.get("difficulty"), "ANOTHER")
        self.assertEqual(rec.get("battle_type"), "DBR")
        self.assertEqual(rec.get("true_lamp"), "FAILED")

    def test_nonbattle_normal_dp_is_not_classified_as_battle(self):
        img = _load_fixture("stream_2p_nonbattle_levelone.jpg")
        opt = sd.result_gauge_option(img, side="2P")
        self.assertFalse(opt.get("is_battle"), f"Normal DP should not be Battle: {opt}")


class TestPostPlayShutterOrdering(unittest.TestCase):
    def _seed_playing_hard_dbr(self, tracker: LiveStreamTracker):
        tracker.state = LiveState.PLAYING
        tracker.current_song = {
            "song_key": "flamingo",
            "title": "Flämingo",
            "artist": "CANVAS feat. Quimär",
            "difficulty": "HYPER",
            "level": 10,
            "notes": 2416,
            "battle_type": "DBR",
            "battle_type_confirmed": True,
            "mirror_type": "RAN/RAN",
            "gauge_type": "hard gauge",
            "play_clear_type": "H-CLEAR",
            "gauge_pct": 60,
            "ex_score": 2904,
            "pgreat": 1164,
            "great": 576,
            "good": 300,
            "bad": 41,
            "poor": 80,
            "combo_break": 78,
            "fast": 468,
            "slow": 408,
            "has_ascr": True,
        }
        tracker._other_streak = 0
        tracker._other_start_ts = 0.0
        tracker._saw_black_after_play = False
        tracker._saw_nonblack_after_play = False

    def test_play_to_black_to_select_keeps_hard_clear_fallback(self):
        tracker = LiveStreamTracker(persist_local=False)
        self._seed_playing_hard_dbr(tracker)
        black = _load_fixture("stream_black_transition.jpg")
        select = _load_fixture("stream_2p_select_flamingo.jpg")

        tracker.process_frame(black, frame_time_str="00:01:00", save_to_db=False)
        self.assertTrue(tracker._saw_black_after_play)
        self.assertFalse(tracker._saw_nonblack_after_play)

        res = None
        for i in range(6):
            res = tracker.process_frame(select, frame_time_str=f"00:01:0{i+1}", save_to_db=False)
            if res.get("last_result"):
                break
        self.assertIsNotNone(res)
        rec = res.get("last_result") or {}
        self.assertEqual(rec.get("true_lamp"), "H-CLEAR", f"Direct black fade should keep H-CLEAR: {res}")

    def test_play_to_zinrai_shutter_to_black_forces_failed_fallback(self):
        tracker = LiveStreamTracker(persist_local=False)
        self._seed_playing_hard_dbr(tracker)
        shutter = _load_fixture("stream_shutter_zinrai.jpg")
        black = _load_fixture("stream_black_transition.jpg")
        select = _load_fixture("stream_2p_select_flamingo.jpg")

        tracker.process_frame(shutter, frame_time_str="00:01:00", save_to_db=False)
        self.assertTrue(tracker._saw_nonblack_after_play)
        self.assertFalse(tracker._saw_black_after_play)

        # Even if a black transition follows the shutter, it must NOT unlock H-CLEAR
        tracker.process_frame(black, frame_time_str="00:01:01", save_to_db=False)
        self.assertFalse(tracker._saw_black_after_play)

        res = None
        for i in range(6):
            res = tracker.process_frame(select, frame_time_str=f"00:01:0{i+2}", save_to_db=False)
            if res.get("last_result"):
                break
        self.assertIsNotNone(res)
        rec = res.get("last_result") or {}
        self.assertEqual(rec.get("true_lamp"), "FAILED", f"Shutter before black must force FAILED: {res}")


if __name__ == "__main__":
    unittest.main()
