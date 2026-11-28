"""
Canonical ROI / region definitions for IIDX Result screen photos and aligned 1920x1080 frames.
"""

from typing import Dict, List, Tuple

# Canonical aligned canvas dimensions
CANONICAL_WIDTH = 1920
CANONICAL_HEIGHT = 1080

# SIFT alignment static UI chrome masks on 1920x1080 canvas: (y1, y2, x1, x2)
GLOBAL_CHROME_MASKS: List[Tuple[int, int, int, int]] = [
    (40, 1050, 1320, 1915),   # 2P scoreboard panel
    (940, 1075, 500, 1400),   # Bottom song title / artist bar
    (0, 100, 500, 1400),      # Top header bar
]

PANEL_2P_MASK: Tuple[int, int, int, int] = (40, 1050, 1320, 1915)

# Panel corner reference points used to validate Stage-2 SIFT refinement shift
PANEL_2P_CORNERS: List[Tuple[int, int]] = [
    (1350, 80),
    (1890, 80),
    (1890, 1020),
    (1350, 1020),
]

# Aligned 1920x1080 Result screen sub-ROIs: (y1, y2, x1, x2)
ALIGNED_USE_OPTION_ROI: Tuple[int, int, int, int] = (325, 365, 1480, 1885)

# Relative subregions (rx1, ry1, rx2, ry2) used for unaligned photo fallback OCR
PHOTO_REL_REGIONS: Dict[str, Tuple[float, float, float, float]] = {
    "active_body": (0.14, 0.31, 0.97, 0.97),
    "bottom_title_ja": (0.15, 0.78, 0.85, 0.99),
}
