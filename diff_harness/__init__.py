"""Differential simulator-vs-real-board test harness for Pimoroni Keybow 2040."""

from diff_harness.schema import (
    CALIBRATION_SCHEMA_VERSION,
    REPORT_FORMAT,
    REPORT_SCHEMA_VERSION,
    TRACE_FORMAT,
    TRACE_SCHEMA_VERSION,
    TraceValidationError,
    export_trace,
    fnv1a_32_hex,
    hw_index_to_ui_index,
    import_trace,
    load_tolerances,
    rotation_for_top_left_hw_key,
    ui_index_to_hw_index,
    validate_trace,
)

__all__ = [
    "CALIBRATION_SCHEMA_VERSION",
    "REPORT_FORMAT",
    "REPORT_SCHEMA_VERSION",
    "TRACE_FORMAT",
    "TRACE_SCHEMA_VERSION",
    "TraceValidationError",
    "export_trace",
    "fnv1a_32_hex",
    "hw_index_to_ui_index",
    "import_trace",
    "load_tolerances",
    "rotation_for_top_left_hw_key",
    "ui_index_to_hw_index",
    "validate_trace",
]
