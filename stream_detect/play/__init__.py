"""
Playing screen detection package.
Divided into 3 submodules:
- play_info: Song Title, Artist, Difficulty
- play_gauge: Gauge percentage, Gauge type color classification, EX Score
- play_detail: PGREAT, GREAT, GOOD, BAD, POOR, Combo Break, FAST, SLOW
"""

from stream_detect.play.play_info import (
    PLAY_SONGTITLE,
    PLAY_ARTIST,
    PLAY_DIFFICULTY,
    PLAY_DIFFCULTY,
    play_songtitle,
    play_artist,
    play_diffculty,
    play_difficulty,
    play_level,
    extract_play_header,
    play_has_target_graph,
)
from stream_detect.play.play_gauge import (
    PLAY_GAUGEPERCENT,
    PLAY_GAUGE,
    PLAY_EXSCORE,
    play_gaugepercent,
    play_gauge,
    play_exscore,
    extract_play_gauge_all,
)
from stream_detect.play.play_detail import (
    PLAY_PGREAT,
    PLAY_GREAT,
    PLAY_GOOD,
    PLAY_BAD,
    PLAY_POOR,
    PLAY_COMBOBREAK,
    PLAY_FAST,
    PLAY_SLOW,
    play_pgreat,
    play_great,
    play_good,
    play_bad,
    play_poor,
    play_combobreak,
    play_fast,
    play_slow,
    extract_play_detail_all,
)

__all__ = [
    "PLAY_SONGTITLE",
    "PLAY_ARTIST",
    "PLAY_DIFFICULTY",
    "PLAY_DIFFCULTY",
    "play_songtitle",
    "play_artist",
    "play_diffculty",
    "play_difficulty",
    "extract_play_header",
    "PLAY_GAUGEPERCENT",
    "PLAY_GAUGE",
    "PLAY_EXSCORE",
    "play_gaugepercent",
    "play_gauge",
    "play_exscore",
    "extract_play_gauge_all",
    "PLAY_PGREAT",
    "PLAY_GREAT",
    "PLAY_GOOD",
    "PLAY_BAD",
    "PLAY_POOR",
    "PLAY_COMBOBREAK",
    "PLAY_FAST",
    "PLAY_SLOW",
    "play_pgreat",
    "play_great",
    "play_good",
    "play_bad",
    "play_poor",
    "play_combobreak",
    "play_fast",
    "play_slow",
    "extract_play_detail_all",
]
