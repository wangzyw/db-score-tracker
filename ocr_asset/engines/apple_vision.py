"""
Apple Vision OCR backend (macOS native VNRecognizeTextRequest).
"""

from typing import Any, Dict, List, Optional, Tuple
import cv2
import numpy as np

from ocr_asset.engines.base import OCREngine

HAS_APPLE_VISION: bool = False
try:
    import objc
    from Foundation import NSURL, NSData

    objc.loadBundle(
        "Vision",
        globals(),
        bundle_path="/System/Library/Frameworks/Vision.framework",
    )
    HAS_APPLE_VISION = True
except Exception:
    HAS_APPLE_VISION = False


class AppleVisionEngine(OCREngine):
    """macOS Apple Vision neural OCR engine."""

    name: str = "apple_vision"

    @classmethod
    def is_available(cls) -> bool:
        return HAS_APPLE_VISION

    def _build_request(self, langs: Optional[List[str]], level: int):
        if langs is None:
            langs = ["ja-JP", "en-US"]
        req = VNRecognizeTextRequest.alloc().init()
        req.setRecognitionLevel_(level)  # 0 = Accurate (ja+en), 1 = Fast (ASCII)
        req.setUsesLanguageCorrection_(False)
        req.setRecognitionLanguages_(langs)
        return req

    @staticmethod
    def _parse_observations(results, w: int, h: int) -> List[Dict[str, Any]]:
        obs_list: List[Dict[str, Any]] = []
        if not results or w <= 0 or h <= 0:
            return obs_list
        for obs in results:
            cands = obs.topCandidates_(1)
            if not cands:
                continue
            cand = cands[0]
            text = cand.string().strip()
            if not text:
                continue
            bbox = obs.boundingBox()
            x = float(bbox.origin.x) * w
            y = float(1.0 - bbox.origin.y - bbox.size.height) * h
            bw = float(bbox.size.width) * w
            bh = float(bbox.size.height) * h
            conf = float(cand.confidence()) if hasattr(cand, "confidence") else 1.0
            obs_list.append(
                {
                    "text": text,
                    "box": (x, y, bw, bh),
                    "rel_x": x / w,
                    "rel_y": y / h,
                    "rel_w": bw / w,
                    "rel_h": bh / h,
                    "confidence": conf,
                }
            )
        return obs_list

    def recognize_image(
        self,
        img: np.ndarray,
        langs: Optional[List[str]] = None,
        level: int = 0,
    ) -> List[Dict[str, Any]]:
        if not HAS_APPLE_VISION or img is None or img.size == 0:
            return []
        h, w = img.shape[:2]
        ok, buf = cv2.imencode(".bmp", img)
        if not ok:
            return []
        raw_bytes = buf.tobytes()
        ns_data = NSData.dataWithBytes_length_(raw_bytes, len(raw_bytes))

        req = self._build_request(langs, level)
        handler = VNImageRequestHandler.alloc().initWithData_options_(ns_data, None)
        handler.performRequests_error_([req], None)
        return self._parse_observations(req.results(), w, h)

    def recognize_file(
        self,
        img_path: str,
        langs: Optional[List[str]] = None,
        level: int = 0,
        dims: Optional[Tuple[int, int]] = None,
    ) -> List[Dict[str, Any]]:
        if not HAS_APPLE_VISION or not img_path:
            return []
        if dims is not None:
            w, h = dims
        else:
            img = cv2.imread(img_path)
            if img is None:
                return []
            h, w = img.shape[:2]

        url = NSURL.fileURLWithPath_(img_path)
        req = self._build_request(langs, level)
        handler = VNImageRequestHandler.alloc().initWithURL_options_(url, None)
        handler.performRequests_error_([req], None)
        return self._parse_observations(req.results(), w, h)
