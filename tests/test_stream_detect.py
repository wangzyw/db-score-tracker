"""
Automated test suite for stream_detect refactoring.
Tests scaling, decide, play, and result screen extractors against real capture frames.
"""

import os
import cv2
import unittest
import numpy as np
from unittest.mock import patch

import canvas.scaling as scaling
import stream_detect as sd


class TestScaling(unittest.TestCase):
    def test_scale_box_1080_to_720(self):
        # 1920x1080 -> 1280x720 (2/3 ratio) in [x, y, w, h]
        box_1080 = [300, 450, 600, 300]
        box_720 = scaling.scale_box(box_1080, target_width=1280, target_height=720)
        self.assertEqual(box_720, [200, 300, 400, 200])

    def test_mirror_box_x(self):
        # 2P box at x=1620, w=200 -> mirrored to 1P: 1920 - (1620 + 200) = 100
        box_2p = [1620, 50, 200, 80]
        box_1p = scaling.mirror_box_x(box_2p, base_width=1920)
        self.assertEqual(box_1p, [100, 50, 200, 80])

    def test_gaugepercent_user_box(self):
        # User specified PLAY_GAUGEPERCENT: [902, 217, 98, 33]
        box = [902, 217, 98, 33]
        topleft = scaling.xywh_to_topleft(box, 1920, 1080)
        self.assertEqual(topleft, [902, 830, 1000, 863])
        back_to_xywh = scaling.topleft_to_xywh(topleft, 1920, 1080)
        self.assertEqual(back_to_xywh, box)

    def test_get_scaled_box_with_side(self):
        box_2p = [1620, 50, 200, 80]
        # For 2P at 1920x1080, top-left is [1620, 1080-130, 1820, 1080-50]
        self.assertEqual(scaling.get_scaled_box(box_2p, 1920, 1080, side="2P"), [1620, 950, 1820, 1030])
        # For 1P at 1920x1080, mirrored x=100 -> [100, 950, 300, 1030]
        self.assertEqual(scaling.get_scaled_box(box_2p, 1920, 1080, side="1P"), [100, 950, 300, 1030])


class TestDecideScreen(unittest.TestCase):
    def setUp(self):
        self.img_path = "/Users/wangzeyu/.gemini/antigravity/brain/b53c5dd3-406c-4152-9106-bcc6fcbd9ebe/.user_uploaded/media_1795129382124_0e4c767a.jpg"
        self.img = cv2.imread(self.img_path)

    def test_decide_extractors(self):
        self.assertIsNotNone(self.img, "Decide test image should exist")
        title = sd.decide_songtitle(self.img)
        artist = sd.decide_artist(self.img)
        diff = sd.decide_difficulty(self.img)

        self.assertIn("Proof", title)
        self.assertIn("HuZeR", artist)
        self.assertEqual(diff, "ANOTHER")


class TestPlayScreen(unittest.TestCase):
    def setUp(self):
        self.img_path = "stream_detect/samples/stream_play_1920x1080.png"
        self.img = cv2.imread(self.img_path)

    def test_play_info(self):
        self.assertIsNotNone(self.img, "Play test image should exist")
        title = sd.play_songtitle(self.img, side="2P")
        artist = sd.play_artist(self.img, side="2P")
        diff = sd.play_diffculty(self.img, side="2P")

        self.assertIn("Chronos", title)
        self.assertIn("BEMANI", artist)
        self.assertEqual(diff, "HYPER")

    def test_play_gauge_and_score(self):
        gauge_type = sd.play_gauge(self.img)
        self.assertIn("gauge", gauge_type)

        ex = sd.play_exscore(self.img)
        self.assertIsNotNone(ex)
        self.assertGreater(ex, 0)


class TestResultScreen(unittest.TestCase):
    def setUp(self):
        self.img_path = "/Users/wangzeyu/.gemini/antigravity/brain/b53c5dd3-406c-4152-9106-bcc6fcbd9ebe/.user_uploaded/media_1795129548329_055540df.jpg"
        self.img = cv2.imread(self.img_path)

    def test_result_gauge_option(self):
        self.assertIsNotNone(self.img, "Result test image should exist")
        opt = sd.result_gauge_option(self.img, side="2P")
        self.assertTrue(opt["is_battle"])
        self.assertEqual(opt["battle_type"], "DBR")
        self.assertTrue(opt["has_ascr"])

    @patch("stream_detect.result.result_gauge.get_text_from_obs_or_crop")
    def test_result_gauge_option_recognizes_battle_mirror_text_without_battle_word(self, mock_ocr):
        mock_ocr.return_value = "RAN/RAN"

        opt = sd.result_gauge_option(np.zeros((1080, 1920, 3), dtype=np.uint8), side="2P")

        self.assertTrue(opt["is_battle"])
        self.assertEqual(opt["battle_type"], "DBR")

    @patch("stream_detect.result.result_gauge.get_text_from_obs_or_crop")
    def test_result_gauge_option_requires_explicit_dbm_mirror_pair(self, mock_ocr):
        mock_ocr.return_value = "BATTLE MIRROR"

        opt = sd.result_gauge_option(np.zeros((1080, 1920, 3), dtype=np.uint8), side="2P")

        self.assertTrue(opt["is_battle"])
        self.assertEqual(opt["battle_type"], "UNKNOWN")

    @patch("stream_detect.result.result_gauge.get_text_from_obs_or_crop")
    def test_result_gauge_option_recognizes_dbm_without_punctuation(self, mock_ocr):
        mock_ocr.return_value = "BATTLE OFF MIR"

        opt = sd.result_gauge_option(np.zeros((1080, 1920, 3), dtype=np.uint8), side="2P")

        self.assertTrue(opt["is_battle"])
        self.assertEqual(opt["battle_type"], "DBM")
        self.assertEqual(opt["mirror_type"], "OFF/MIR (右M)")

    def test_result_detail(self):
        cleartype = sd.result_cleartype(self.img, side="2P")
        self.assertEqual(cleartype, "FAILED")

        djlevel = sd.result_djlevel(self.img, side="2P")
        self.assertEqual(djlevel, "B")

        score = sd.result_score(self.img, side="2P")
        self.assertEqual(score, 2759)

    def test_result_song_banner(self):
        title = sd.result_songtitle(self.img)
        artist = sd.result_artist(self.img)
        self.assertIn("Proof", title)
        self.assertTrue(any(k in artist for k in ["HuZeR", "HuZoR", "HuZ"]))

    def test_result_1080p_stream_details(self):
        img_1080 = cv2.imread("stream_detect/samples/stream_result_1920x1080.png")
        if img_1080 is None:
            return
        details = sd.extract_result_detail_all(img_1080, side="2P", is_battle=True, notes=2224)
        self.assertEqual(details["score"], 2749)
        self.assertEqual(details["pgreat"], 1069)
        self.assertEqual(details["great"], 611)
        self.assertEqual(details["good"], 421)
        self.assertEqual(details["bad"], 12)
        self.assertEqual(details["poor"], 106)
        self.assertEqual(details["miss_count"], 118)
        self.assertEqual(details["combo_break"], 90)
        self.assertEqual(details["fast"], 537)
        self.assertEqual(details["slow"], 495)


if __name__ == "__main__":
    unittest.main()
