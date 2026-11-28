"""
Photo ROI / layout definitions and perspective alignment decoders.
"""

from ocr_asset.regions.layout import (
    CANONICAL_WIDTH,
    CANONICAL_HEIGHT,
    GLOBAL_CHROME_MASKS,
    PANEL_2P_MASK,
    PANEL_2P_CORNERS,
    ALIGNED_USE_OPTION_ROI,
    PHOTO_REL_REGIONS,
)
from ocr_asset.regions.photo_aligner import (
    align_photo_to_1080p,
    extract_aligned_result,
)

__all__ = [
    "CANONICAL_WIDTH",
    "CANONICAL_HEIGHT",
    "GLOBAL_CHROME_MASKS",
    "PANEL_2P_MASK",
    "PANEL_2P_CORNERS",
    "ALIGNED_USE_OPTION_ROI",
    "PHOTO_REL_REGIONS",
    "align_photo_to_1080p",
    "extract_aligned_result",
]
