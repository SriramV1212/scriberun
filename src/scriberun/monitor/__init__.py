"""Host-side run monitoring: per-prompt baselines, change detection, and hook handling.

Everything in this package is standard-library only (it runs inside short-lived hook processes)
and is read-only toward the monitored repository: all state lives under ``SCRIBERUN_HOME``.
"""
