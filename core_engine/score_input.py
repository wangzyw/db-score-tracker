"""Shared input mapping for submitted scores."""
from typing import Any, Mapping


_JUDGMENT_FIELDS = (
    "miss_count", "pgreat", "great", "good", "bad", "poor",
    "fast", "slow", "combo_break",
)


def judgment_fields(record: Mapping[str, Any]) -> dict:
    """Keep measured zeroes distinct from missing counts, ignoring unrelated fields."""
    return {field: record.get(field) for field in _JUDGMENT_FIELDS}
