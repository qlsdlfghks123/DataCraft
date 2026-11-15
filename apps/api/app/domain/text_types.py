"""Fixed patterns that decide whether a text value reads as a typed value.

The importer types a text column only when every value matches one of these
(``app.services.parsing.infer_text_column``). The quality report counts the
values of text columns that match them, to find columns that a few values kept
from being typed (ADR-013). Both use exactly these patterns, which are
anchored and valid both for Polars (Rust regex) and for DuckDB (RE2).
"""

from __future__ import annotations

INTEGER_PATTERN = r"^[+-]?[0-9]+$"
FLOAT_PATTERN = r"^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$"
#: "007" or "-01.5": identifiers such as postal codes must stay text.
LEADING_ZERO_PATTERN = r"^[+-]?0[0-9]"
BOOLEAN_PATTERN = r"^(?i:true|false)$"
DATE_PATTERN = r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"
DATETIME_PATTERN = (
    r"^[0-9]{4}-[0-9]{2}-[0-9]{2}[ T][0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]{1,6})?)?$"
)

#: Mutually exclusive classes of a text value, tested in this order. A value
#: that matches none is plain text. ``number`` is a number that is not an
#: integer (an integer also matches the number pattern, so it is tested first).
TEXT_CLASS_PATTERNS: dict[str, str] = {
    "integer": INTEGER_PATTERN,
    "number": FLOAT_PATTERN,
    "boolean": BOOLEAN_PATTERN,
    "date": DATE_PATTERN,
    "datetime": DATETIME_PATTERN,
}
