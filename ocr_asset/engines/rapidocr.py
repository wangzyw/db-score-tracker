"""
RapidOCR (ONNX Runtime / PaddleOCR) cross-platform OCR backend.
Works on Linux (including Oracle Cloud), macOS, and Windows.
"""

import threading
from typing import Any, Dict, List, Optional
import cv2
import numpy as np

from ocr_asset.engines.base import OCREngine

HAS_RAPIDOCR: bool = False
_RapidOCRClass = None
MAX_INFER_DIM: int = 960

try:
    from rapidocr_onnxruntime import RapidOCR as _RapidOCRClass  # type: ignore

    HAS_RAPIDOCR = True
except Exception:
    try:
        from rapidocr import RapidOCR as _RapidOCRClass  # type: ignore

        HAS_RAPIDOCR = True
    except Exception:
        HAS_RAPIDOCR = False


class RapidOCREngine(OCREngine):
    """Cross-platform RapidOCR backend with lazy singleton ONNX session."""

    name: str = "rapidocr"
    _instance = None
    _lock = threading.Lock()

    @classmethod
    def is_available(cls) -> bool:
        return HAS_RAPIDOCR

    @classmethod
    def _get_client(cls):
        if cls._instance is None:
            with cls._lock:
                if cls._instance is None and _RapidOCRClass is not None:
                    try:
                        # Single-threaded ONNX avoids severe thread-contention stalls on 1-vCPU cloud VMs
                        cls._instance = _RapidOCRClass(
                            intra_op_num_threads=1,
                            inter_op_num_threads=1,
                        )
                    except TypeError:
                        cls._instance = _RapidOCRClass()
        return cls._instance

    def recognize_image(
        self,
        img: np.ndarray,
        langs: Optional[List[str]] = None,
        level: int = 0,
    ) -> List[Dict[str, Any]]:
        if not HAS_RAPIDOCR or img is None or img.size == 0:
            return []

        client = self._get_client()
        if client is None:
            return []

        h, w = img.shape[:2]
        if h <= 0 or w <= 0:
            return []

        scale = 1.0
        max_dim = max(h, w)
        if max_dim > MAX_INFER_DIM:
            scale = float(MAX_INFER_DIM) / float(max_dim)
            work_img = cv2.resize(
                img,
                (max(1, int(w * scale)), max(1, int(h * scale))),
                interpolation=cv2.INTER_AREA,
            )
        else:
            work_img = img

        try:
            try:
                raw_out = client(work_img, use_det=True, use_cls=False, use_rec=True)
            except TypeError:
                raw_out = client(work_img)
        except Exception:
            return []

        obs_list: List[Dict[str, Any]] = []
        inv_scale = 1.0 / scale

        # Support rapidocr_onnxruntime tuple format: (results, elapse)
        # where results is [[polygon_4pts, text, score], ...]
        if isinstance(raw_out, tuple):
            results = raw_out[0]
            if not results:
                return []
            for item in results:
                if not item or len(item) < 2:
                    continue
                pts = item[0]
                text = str(item[1]).strip()
                conf = float(item[2]) if len(item) >= 3 and item[2] is not None else 1.0
                if not text:
                    continue
                obs = self._polygon_to_obs(pts, text, conf, w, h, inv_scale)
                if obs is not None:
                    obs_list.append(obs)
            return obs_list

        # Support newer rapidocr>=2 object format (.boxes, .txts, .scores)
        boxes = getattr(raw_out, "boxes", None)
        txts = getattr(raw_out, "txts", None)
        scores = getattr(raw_out, "scores", None)
        if boxes is not None and txts is not None:
            for idx, (pts, txt) in enumerate(zip(boxes, txts)):
                text = str(txt).strip()
                if not text:
                    continue
                conf = float(scores[idx]) if scores is not None and idx < len(scores) else 1.0
                obs = self._polygon_to_obs(pts, text, conf, w, h, inv_scale)
                if obs is not None:
                    obs_list.append(obs)

        return obs_list

    @staticmethod
    def _polygon_to_obs(
        pts,
        text: str,
        conf: float,
        w: int,
        h: int,
        inv_scale: float = 1.0,
    ) -> Optional[Dict[str, Any]]:
        try:
            xs = [float(p[0]) * inv_scale for p in pts]
            ys = [float(p[1]) * inv_scale for p in pts]
            x1, x2 = min(xs), max(xs)
            y1, y2 = min(ys), max(ys)
            bw = max(1.0, x2 - x1)
            bh = max(1.0, y2 - y1)
            return {
                "text": text,
                "box": (x1, y1, bw, bh),
                "rel_x": x1 / w,
                "rel_y": y1 / h,
                "rel_w": bw / w,
                "rel_h": bh / h,
                "confidence": conf,
            }
        except Exception:
            return None
