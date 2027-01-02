# metrics-data

The quality-metrics history of this repository, written by .github/workflows/metrics.yml. Do not edit by hand:
every update replaces this branch with one new commit (force push), so the branch holds the current history only.

- records/ci/<day>/<run id>-<attempt>.json and records/chaos/...: one record per run attempt, kept 90 days
- rollups/<day>.json: one summary per day, kept 730 days
- meta.json: when it was last updated

What a record holds, and why: docs/metrics.md and docs/adr/0016-quality-metrics.md on main.
