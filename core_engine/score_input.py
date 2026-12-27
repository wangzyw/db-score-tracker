"""Shared input mapping for submitted and recognized scores."""
from typing import Any, Mapping


_JUDGMENT_FIELDS = (
    "miss_count", "pgreat", "great", "good", "bad", "poor",
    "fast", "slow", "combo_break",
)


def judgment_fields(record: Mapping[str, Any]) -> dict:
    """Keep measured zeroes distinct from missing counts, ignoring unrelated fields."""
    return {field: record.get(field) for field in _JUDGMENT_FIELDS}


def scanned_score_fields(record: Mapping[str, Any]) -> dict:
    """Map legacy live and VOD readings. Neither can prove negative A-SCR."""
    return {
        **judgment_fields(record),
        "style": "DP",
        "difficulty": record.get("difficulty", "ANOTHER"),
        "has_ascr": None,
        "score": record.get("ex_score", 0),
        "source": "streaming",
    }
