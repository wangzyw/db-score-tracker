"""
Compatibility shim: photo alignment & region decoding now live in `ocr_asset.regions.photo_aligner`.
"""

from ocr_asset.regions.photo_aligner import (
    DEFAULT_TEMPLATE_PATH,
    align_photo_to_1080p,
    extract_aligned_result,
)

__all__ = [
    "DEFAULT_TEMPLATE_PATH",
    "align_photo_to_1080p",
    "extract_aligned_result",
]
