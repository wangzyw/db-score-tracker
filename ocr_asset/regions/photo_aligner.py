"""
Photo-to-1920x1080 Result Screen Perspective Aligner & Deterministic Decoder.

Aligns handheld phone photos of IIDX Result screens onto the canonical 1920x1080
canvas via two-stage SIFT homography (global UI chrome -> scoreboard panel
sub-pixel refinement), then runs the deterministic 7-segment & gauge decoders
and OCR option/title extraction via ocr_asset.engine.
"""

from collections import Counter
import os
import re
from typing import Any, Dict, List, Optional, Tuple
import cv2
import numpy as np

from canvas.scaling import crop_region
from ocr_asset.engine import run_ocr_lines
from ocr_asset.regions.layout import (
    CANONICAL_WIDTH,
    CANONICAL_HEIGHT,
    GLOBAL_CHROME_MASKS,
    PANEL_2P_MASK,
    PANEL_2P_CORNERS,
    ALIGNED_USE_OPTION_ROI,
)
PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_TEMPLATE_PATH = os.path.join(PROJECT_ROOT, "canvas", "result_template_1920x1080.png")

_CACHE: Dict[str, Any] = {}


def _get_reference():
    if "kp_global" in _CACHE:
        return _CACHE

    ref = cv2.imread(DEFAULT_TEMPLATE_PATH)
    if ref is None:
        return None
    ref_gray = cv2.cvtColor(ref, cv2.COLOR_BGR2GRAY)

    # Global static UI chrome mask (2P panel + bottom title bar + top header)
    mask_global = np.zeros(ref_gray.shape, dtype=np.uint8)
    for y1, y2, x1, x2 in GLOBAL_CHROME_MASKS:
        mask_global[y1:y2, x1:x2] = 255

    # Local 2P scoreboard panel mask for sub-pixel refinement
    mask_panel = np.zeros(ref_gray.shape, dtype=np.uint8)
    py1, py2, px1, px2 = PANEL_2P_MASK
    mask_panel[py1:py2, px1:px2] = 255

    sift_global = cv2.SIFT_create(nfeatures=4000)
    kp_global, des_global = sift_global.detectAndCompute(ref_gray, mask_global)

    sift_panel = cv2.SIFT_create(nfeatures=3000)
    kp_panel, des_panel = sift_panel.detectAndCompute(ref_gray, mask_panel)

    _CACHE.update(
        {
            "kp_global": kp_global,
            "des_global": des_global,
            "kp_panel": kp_panel,
            "des_panel": des_panel,
            "bf": cv2.BFMatcher(cv2.NORM_L2),
        }
    )
    return _CACHE


def _is_valid_homography(H: Optional[np.ndarray], src_w: int, src_h: int) -> bool:
    if H is None or H.shape != (3, 3):
        return False
    det = np.linalg.det(H[:2, :2])
    if not np.isfinite(det) or det <= 0.05 or det >= 50.0:
        return False
    return True


def align_photo_to_1080p(img: np.ndarray) -> Tuple[Optional[np.ndarray], int]:
    """
    Warps a phone photo onto the canonical 1920x1080 Result screen canvas.
    Returns (warped_bgr_1920x1080, inlier_count) or (None, 0) if alignment fails.
    """
    if img is None or img.size == 0:
        return None, 0
    ref_data = _get_reference()
    if not ref_data:
        return None, 0

    h, w = img.shape[:2]
    scale = 1.0
    max_dim = max(h, w)
    if max_dim > CANONICAL_WIDTH:
        scale = float(CANONICAL_WIDTH) / float(max_dim)
        small = cv2.resize(img, (int(w * scale), int(h * scale)), interpolation=cv2.INTER_AREA)
    else:
        small = img

    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    sift = cv2.SIFT_create(nfeatures=4500)
    kp2, des2 = sift.detectAndCompute(gray, None)
    if des2 is None or len(kp2) < 20:
        return None, 0

    bf = ref_data["bf"]
    matches = bf.knnMatch(des2, ref_data["des_global"], k=2)
    good = [m for m, n in matches if len((m, n)) == 2 and m.distance < 0.72 * n.distance]
    if len(good) < 15:
        return None, 0

    src_pts = np.float32([kp2[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
    dst_pts = np.float32([ref_data["kp_global"][m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
    H1, mask1 = cv2.findHomography(src_pts, dst_pts, cv2.RANSAC, 4.0)
    inliers1 = int(mask1.sum()) if mask1 is not None else 0
    if not _is_valid_homography(H1, small.shape[1], small.shape[0]) or inliers1 < 18:
        return None, inliers1

    S = np.array([[scale, 0, 0], [0, scale, 0], [0, 0, 1]], dtype=np.float64)
    H_full = H1 @ S

    # Stage 2: Sub-pixel refinement locked specifically to the 2P scoreboard panel
    w1 = cv2.warpPerspective(img, H_full, (CANONICAL_WIDTH, CANONICAL_HEIGHT))
    w1_gray = cv2.cvtColor(w1, cv2.COLOR_BGR2GRAY)
    panel_mask = np.zeros(w1_gray.shape, dtype=np.uint8)
    py1, py2, px1, px2 = PANEL_2P_MASK
    panel_mask[py1:py2, px1:px2] = 255

    sift_p = cv2.SIFT_create(nfeatures=3000)
    kp_p, des_p = sift_p.detectAndCompute(w1_gray, panel_mask)
    best_inliers = inliers1
    if des_p is not None and len(kp_p) >= 20:
        m_p = bf.knnMatch(des_p, ref_data["des_panel"], k=2)
        good_p = [m for m, n in m_p if m.distance < 0.72 * n.distance]
        if len(good_p) >= 20:
            sp = np.float32([kp_p[m.queryIdx].pt for m in good_p]).reshape(-1, 1, 2)
            dp = np.float32([ref_data["kp_panel"][m.trainIdx].pt for m in good_p]).reshape(-1, 1, 2)
            H2, mask2 = cv2.findHomography(sp, dp, cv2.RANSAC, 2.0)
            inliers2 = int(mask2.sum()) if mask2 is not None else 0
            if H2 is not None and inliers2 >= 25:
                corners = np.float32(PANEL_2P_CORNERS).reshape(-1, 1, 2)
                shifted = cv2.perspectiveTransform(corners, H2)
                max_shift = float(np.max(np.linalg.norm(shifted - corners, axis=2)))
                if max_shift < 45.0:
                    H_full = H2 @ H_full
                    best_inliers = max(best_inliers, inliers2)
                    w1 = cv2.warpPerspective(img, H_full, (CANONICAL_WIDTH, CANONICAL_HEIGHT))

    return w1, best_inliers


def _stretch_crop(crop: np.ndarray, lo_pct: float = 25.0, hi_pct: float = 99.5, per_channel: bool = True) -> np.ndarray:
    f = crop.astype(np.float32)
    if per_channel and len(f.shape) == 3:
        out = np.empty_like(f)
        for ch in range(3):
            c = f[:, :, ch]
            lo = float(np.percentile(c, lo_pct))
            hi = float(np.percentile(c, hi_pct))
            if hi - lo < 25.0:
                out[:, :, ch] = c
            else:
                out[:, :, ch] = np.clip((c - lo) / (hi - lo) * 245.0 + 10.0, 0, 255)
        return out.astype(np.uint8)
    lo = float(np.percentile(f, lo_pct))
    hi = float(np.percentile(f, hi_pct))
    if hi - lo < 25.0:
        return crop
    return np.clip((f - lo) / (hi - lo) * 245.0 + 10.0, 0, 255).astype(np.uint8)


def _decode_field_candidates(
    warped: np.ndarray,
    box: List[int],
    is_cyan: bool = False,
    is_judge: bool = False,
) -> List[int]:
    """
    Collects deterministic 7-segment readings across raw + white-balanced
    contrast-stretched + grayscale + slightly padded crops so phone glare,
    color cast, and exposure variations all decode cleanly.
    """
    # stream_detect.ocr imports this package while registering its readers.
    # Resolve stream readers only when an aligned frame actually needs them.
    from stream_detect.result.result_detail import decode_result_7segment

    x, y, w, h = box
    variants = [
        crop_region(warped, box),
        crop_region(warped, [max(0, x - 3), max(0, y - 2), w + 6, h + 4]),
    ]
    cands: List[int] = []
    for c in variants:
        if c is None or c.size == 0:
            continue
        test_imgs = [
            _stretch_crop(c, 25.0, 99.5, per_channel=True),
            _stretch_crop(c, 40.0, 99.5, per_channel=True),
            c,
        ]
        if is_cyan:
            test_imgs.append(_stretch_crop(c, 25.0, 99.5, per_channel=False))
        else:
            g = cv2.cvtColor(c, cv2.COLOR_BGR2GRAY)
            g_bgr = cv2.cvtColor(_stretch_crop(g, 30.0, 99.5, per_channel=False), cv2.COLOR_GRAY2BGR)
            test_imgs.append(g_bgr)
        for img_v in test_imgs:
            val = decode_result_7segment(img_v, is_cyan=is_cyan, is_judge=is_judge)
            if val is not None:
                cands.append(val)
    return cands


def _pick_voted(cands: List[int], max_val: int = 9999) -> Optional[int]:
    valid = [v for v in cands if 0 <= v <= max_val]
    if not valid:
        return None
    counts = Counter(valid)
    return max(counts.keys(), key=lambda v: (counts[v], len(str(v)), v))


def extract_aligned_result(warped: np.ndarray) -> Dict[str, Any]:
    """
    Extracts full IIDX Result data from a 1920x1080 aligned canvas using
    deterministic 7-segment decoding with mathematical invariant selection
    (EX == 2*PG + GR, FAST + SLOW == GR + GD).
    """
    from stream_detect.result import result_detail as rd
    from stream_detect.result.result_song import result_songtitle, result_difficulty

    ex_cands = _decode_field_candidates(warped, rd.RESULT_SCORE, is_cyan=True)
    pg_cands = _decode_field_candidates(warped, rd.RESULT_PGREAT, is_judge=True)
    gr_cands = _decode_field_candidates(warped, rd.RESULT_GREAT, is_judge=True)
    gd_cands = _decode_field_candidates(warped, rd.RESULT_GOOD, is_judge=True)
    bd_cands = _decode_field_candidates(warped, rd.RESULT_BAD, is_judge=True)
    pr_cands = _decode_field_candidates(warped, rd.RESULT_POOR, is_judge=True)
    cb_cands = _decode_field_candidates(warped, rd.RESULT_COMBOBREAK, is_judge=True)
    fa_cands = _decode_field_candidates(warped, rd.RESULT_FAST, is_judge=False)
    sl_cands = _decode_field_candidates(warped, rd.RESULT_SLOW, is_judge=False)

    def _uniq_voted(cs: List[int], max_val: int = 9999) -> List[int]:
        valid = [v for v in cs if 0 <= v <= max_val]
        counts = Counter(valid)
        return sorted(counts.keys(), key=lambda v: (counts[v], len(str(v)), v), reverse=True)

    ex_u = _uniq_voted(ex_cands, 9999)
    pg_u = _uniq_voted(pg_cands, 5000)
    gr_u = _uniq_voted(gr_cands, 5000)
    gd_u = _uniq_voted(gd_cands, 3000)
    fa_u = _uniq_voted(fa_cands, 3000)
    sl_u = _uniq_voted(sl_cands, 3000)

    # 1. Lock (ex, pg, gr) via exact invariant EX == 2 * PG + GR
    ex = pg = gr = None
    ex_exact = False
    for e_v in ex_u:
        for p_v in pg_u:
            for g_v in gr_u:
                if p_v * 2 + g_v == e_v and e_v > 0:
                    ex, pg, gr = e_v, p_v, g_v
                    ex_exact = True
                    break
            if ex_exact:
                break
        if ex_exact:
            break

    # Suffix rescue
    if not ex_exact:
        for p_v in pg_u:
            for g_v in gr_u:
                calc = p_v * 2 + g_v
                if calc >= 100 and any(str(calc).endswith(str(e_v)) and len(str(e_v)) >= 2 for e_v in ex_u):
                    ex, pg, gr = calc, p_v, g_v
                    ex_exact = True
                    break
            if ex_exact:
                break

    if not ex_exact:
        ex = _pick_voted(ex_cands, 9999)
        pg = _pick_voted(pg_cands, 5000)
        gr = _pick_voted(gr_cands, 5000)
        if pg is not None and gr is not None and (ex is None or ex < pg):
            ex = pg * 2 + gr

    # 2. Lock (gd, fa, sl) via exact invariant FA + SL == GR + GD
    gd = fa = sl = None
    fs_exact = False
    if gr is not None:
        for gd_v in gd_u:
            target_fs = gr + gd_v
            for fa_v in fa_u:
                for sl_v in sl_u:
                    if fa_v + sl_v == target_fs:
                        gd, fa, sl = gd_v, fa_v, sl_v
                        fs_exact = True
                        break
                if fs_exact:
                    break
            if fs_exact:
                break
    if not fs_exact:
        gd = _pick_voted(gd_cands, 3000)
        fa = _pick_voted(fa_cands, 3000)
        sl = _pick_voted(sl_cands, 3000)

    bd = _pick_voted(bd_cands, 2000)
    pr = _pick_voted(pr_cands, 2000)
    mc = (bd or 0) + (pr or 0) if (bd is not None and pr is not None) else None

    cb_u = _uniq_voted(cb_cands, 2000)
    cb = None
    for cb_v in cb_u:
        if mc is None or cb_v <= mc:
            cb = cb_v
            break
    if cb is None:
        cb = _pick_voted(cb_cands, 2000)

    # Clear lamp & USE OPTION bar from aligned 1920x1080 Result panel
    displayed_lamp = rd.result_cleartype(warped)
    opt_text = ""
    has_ascr = None
    try:
        oy1, oy2, ox1, ox2 = ALIGNED_USE_OPTION_ROI
        opt_crop = warped[oy1:oy2, ox1:ox2]
        if opt_crop is not None and opt_crop.size > 0:
            opt_up = cv2.resize(opt_crop, (0, 0), fx=2.0, fy=2.0, interpolation=cv2.INTER_CUBIC)
            opt_lines = run_ocr_lines(opt_up, langs=["en-US"], level=0)
            opt_text = " ".join(opt_lines).upper()
            if opt_text:
                opt_alnum = re.sub(r"[^A-Z0-9]", "", opt_text)
                has_ascr = ("ASCR" in opt_alnum) or ("AUTOSCR" in opt_alnum) or ("A5CR" in opt_alnum)
    except Exception:
        pass

    return {
        "title": result_songtitle(warped),
        "difficulty": result_difficulty(warped),
        "ex_score": ex,
        "pgreat": pg,
        "great": gr,
        "good": gd,
        "bad": bd,
        "poor": pr,
        "miss_count": mc,
        "combo_break": cb,
        "fast": fa,
        "slow": sl,
        "ex_exact": ex_exact,
        "fs_exact": fs_exact,
        "displayed_lamp": displayed_lamp,
        "option_text": opt_text,
        "has_ascr": has_ascr,
    }
