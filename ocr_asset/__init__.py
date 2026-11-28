"""
ocr_asset: Unified Photo & Screen OCR package.

Structure:
  - ocr_asset/engine.py          : Main OCR orchestration & backend auto-selection
  - ocr_asset/engines/           : Pluggable OCR backends (Apple Vision & RapidOCR)
  - ocr_asset/regions/           : Photo ROI definitions & SIFT perspective aligner
"""

from ocr_asset.engine import (
    HAS_APPLE_VISION,
    HAS_RAPIDOCR,
    available_engines,
    get_engine,
    active_engine_name,
    has_ocr,
    run_ocr_file,
    run_ocr_image,
    run_ocr_subregion,
    run_ocr_lines,
    ocr_text,
    ocr_number,
)
from ocr_asset.regions import (
    align_photo_to_1080p,
    extract_aligned_result,
)

__all__ = [
    "HAS_APPLE_VISION",
    "HAS_RAPIDOCR",
    "available_engines",
    "get_engine",
    "active_engine_name",
    "has_ocr",
    "run_ocr_file",
    "run_ocr_image",
    "run_ocr_subregion",
    "run_ocr_lines",
    "ocr_text",
    "ocr_number",
    "align_photo_to_1080p",
    "extract_aligned_result",
]
