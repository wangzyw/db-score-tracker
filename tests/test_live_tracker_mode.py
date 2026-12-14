import unittest

from core_engine.live_tracker import (
    _lock_recent_result_mode,
    _resolve_result_battle_mode,
    _select_result_ex_score,
)


class TestResultBattleMode(unittest.TestCase):
    def test_unreadable_option_does_not_fall_back_to_stale_battle_mode(self):
        option = {"is_battle": False, "raw_text": ""}

        self.assertIsNone(_resolve_result_battle_mode(option, "DBR", False))

    def test_ambiguous_battle_option_does_not_guess_dbr_or_dbm(self):
        option = {"is_battle": True, "battle_type": "UNKNOWN", "raw_text": "BATTLE MIRROR"}

        self.assertIsNone(_resolve_result_battle_mode(option, "DBR", False))

    def test_confirmed_dp_mode_stays_locked_when_result_ocr_changes(self):
        option = {"is_battle": True, "battle_type": "DBR", "raw_text": "BATTLE RAN/RAN"}

        self.assertEqual(
            _resolve_result_battle_mode(option, "DP", True, "OFF/OFF"),
            ("DP", "OFF/OFF"),
        )

    def test_explicit_battle_option_sets_battle_mode(self):
        option = {"is_battle": True, "battle_type": "DBR", "raw_text": "BATTLE RAN/RAN"}

        self.assertEqual(_resolve_result_battle_mode(option, "DBR", False), ("DBR", "RAN/RAN"))

    def test_play_ex_score_overrides_truncated_result_score(self):
        self.assertEqual(
            _select_result_ex_score(395, 750, 270, 1770, 750, 270, 2400),
            (1770, 750, 270, "PLAY"),
        )

    def test_result_score_wins_when_it_is_higher_than_play_snapshot(self):
        self.assertEqual(
            _select_result_ex_score(1800, 750, 300, 1770, 750, 270, 2400),
            (1800, 750, 300, "RESULT"),
        )

    def test_score_candidates_above_chart_maximum_are_rejected(self):
        self.assertEqual(
            _select_result_ex_score(2500, None, None, 2600, None, None, 2400),
            (None, None, None, None),
        )

    def test_unverified_result_score_is_rejected(self):
        self.assertEqual(
            _select_result_ex_score(42, None, None, None, None, None, 2400),
            (None, None, None, None),
        )

    def test_recent_same_song_result_keeps_its_original_mode(self):
        previous = {"song_key": "song-1", "battle_type": "DP", "mirror_type": "OFF/OFF"}

        self.assertEqual(
            _lock_recent_result_mode("DBM", "OFF/MIR", previous, "song-1", 110.0, 100.0),
            ("DP", "OFF/OFF"),
        )

    def test_old_result_does_not_lock_a_new_play_of_the_same_song(self):
        previous = {"song_key": "song-1", "battle_type": "DP", "mirror_type": "OFF/OFF"}

        self.assertEqual(
            _lock_recent_result_mode("DBM", "OFF/MIR", previous, "song-1", 140.0, 100.0),
            ("DBM", "OFF/MIR"),
        )


if __name__ == "__main__":
    unittest.main()
