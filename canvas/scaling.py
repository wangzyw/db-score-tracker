"""
Resolution scaling and ROI projection module.

Reference Standard Resolution: 1920 x 1080 (16:9 Full HD).
Coordinate System:
- All bounding box constants are stored in [x, y, w, h] format.
- Origin (0, 0) is at the BOTTOM-LEFT corner (Acorn / macOS Cocoa convention):
    x: Horizontal distance from the left edge (0 -> 1920).
    y: Vertical distance from the bottom edge (0 -> 1080).
    w: Bounding box width.
    h: Bounding box height.

When processing frames of different resolutions (e.g. 1280x720) or player sides
(1P / 2P horizontal mirroring), this module dynamically scales and projects coordinates
to the standard OpenCV top-down image slice format [x1, y1, x2, y2].
"""

from typing import List, Sequence, Union
import numpy as np

# Standard reference frame size (Full HD 1080p)
BASE_WIDTH: int = 1920
BASE_HEIGHT: int = 1080


def xywh_to_topleft(
    box: Sequence[Union[int, float]],
    base_width: int = BASE_WIDTH,
    base_height: int = BASE_HEIGHT,
) -> List[int]:
    """
    Converts [x, y, w, h] (origin at bottom-left) to [x1, y1, x2, y2] (origin at top-left).

    Args:
        box: [x, y, w, h] where y is measured from the bottom.
        base_width: Canvas width.
        base_height: Canvas height.

    Returns:
        [x1, y1, x2, y2] pixel coordinates (x1=left, y1=top, x2=right, y2=bottom).
    """
    x, y, w, h = box
    x1 = max(0, min(base_width, int(round(x))))
    x2 = max(0, min(base_width, int(round(x + w))))
    y1 = max(0, min(base_height, int(round(base_height - (y + h)))))
    y2 = max(0, min(base_height, int(round(base_height - y))))
    return [x1, y1, x2, y2]


def topleft_to_xywh(
    box: Sequence[Union[int, float]],
    base_width: int = BASE_WIDTH,
    base_height: int = BASE_HEIGHT,
) -> List[int]:
    """
    Converts [x1, y1, x2, y2] (origin at top-left) to [x, y, w, h] (origin at bottom-left).
    """
    x1, y1, x2, y2 = box
    x = int(round(x1))
    w = int(round(x2 - x1))
    y = int(round(base_height - y2))
    h = int(round(y2 - y1))
    return [x, y, w, h]


def scale_box(
    box: Sequence[Union[int, float]],
    target_width: int,
    target_height: int,
    base_width: int = BASE_WIDTH,
    base_height: int = BASE_HEIGHT,
) -> List[int]:
    """
    Scales a reference bounding box [x, y, w, h] (bottom-left) to target image dimensions.

    Returns:
        [sx, sy, sw, sh] scaled in bottom-left coordinates.
    """
    x, y, w, h = box
    scale_x = target_width / base_width
    scale_y = target_height / base_height

    sx = max(0, int(round(x * scale_x)))
    sy = max(0, int(round(y * scale_y)))
    sw = max(0, min(target_width - sx, int(round(w * scale_x))))
    sh = max(0, min(target_height - sy, int(round(h * scale_y))))

    return [sx, sy, sw, sh]


def mirror_box_x(
    box: Sequence[Union[int, float]],
    base_width: int = BASE_WIDTH,
) -> List[int]:
    """
    Mirrors a bounding box [x, y, w, h] (bottom-left) horizontally across the center.
    Used for 2P (right-side) <-> 1P (left-side) coordinate conversion.

    Returns:
        [mirrored_x, y, w, h].
    """
    x, y, w, h = box
    mirrored_x = int(round(base_width - (x + w)))
    return [mirrored_x, int(round(y)), int(round(w)), int(round(h))]


def get_scaled_box(
    box: Sequence[Union[int, float]],
    img_width: int,
    img_height: int,
    side: str = "2P",
    reference_side: str = "2P",
    base_width: int = BASE_WIDTH,
    base_height: int = BASE_HEIGHT,
) -> List[int]:
    """
    Takes reference [x, y, w, h] (bottom-left origin), handles 1P/2P mirroring,
    scales to the image resolution, and returns [x1, y1, x2, y2] (top-left OpenCV slice coordinates).
    """
    target_box = list(box)
    if side.upper() != reference_side.upper():
        target_box = mirror_box_x(target_box, base_width=base_width)

    scaled_xywh = scale_box(
        target_box,
        target_width=img_width,
        target_height=img_height,
        base_width=base_width,
        base_height=base_height,
    )

    return xywh_to_topleft(scaled_xywh, base_width=img_width, base_height=img_height)


def crop_region(
    img: np.ndarray,
    box: Sequence[Union[int, float]],
    side: str = "2P",
    reference_side: str = "2P",
    base_width: int = BASE_WIDTH,
    base_height: int = BASE_HEIGHT,
) -> np.ndarray:
    """
    Crops an ROI from an image using reference coordinates [x, y, w, h] (bottom-left origin).
    Automatically handles resolution scaling and 1P/2P mirroring.
    """
    h, w = img.shape[:2]
    x1, y1, x2, y2 = get_scaled_box(
        box=box,
        img_width=w,
        img_height=h,
        side=side,
        reference_side=reference_side,
        base_width=base_width,
        base_height=base_height,
    )
    return img[y1:y2, x1:x2]


def box_intersection_ratio(box_a: Sequence[int], box_b: Sequence[int]) -> float:
    """
    Calculates the Intersection-over-Area of box_a with box_b (both top-left [x1, y1, x2, y2]).
    """
    ax1, ay1, ax2, ay2 = box_a
    bx1, by1, bx2, by2 = box_b

    ix1 = max(ax1, bx1)
    iy1 = max(ay1, by1)
    ix2 = min(ax2, bx2)
    iy2 = min(ay2, by2)

    iw = max(0, ix2 - ix1)
    ih = max(0, iy2 - iy1)
    inter_area = iw * ih

    area_a = max(1, (ax2 - ax1) * (ay2 - ay1))
    return inter_area / area_a
