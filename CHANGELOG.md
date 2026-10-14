# Changelog

## 1.1.0 — 2026-10-14

Reliability update for inspection of ordinary websites.

- Parse the current Chrome DevTools MCP text responses, including pagination, repeated console messages, HTTP and transport failures.
- Pin the upstream adapter to 1.10.1 and keep one recording connection open between inspections.
- Support exact URL and explicit page targeting; reject missing/ambiguous pages and navigation during collection.
- Use native network records, Resource Timing, buffered performance observers and approximate heap samples without requiring demo globals.
- Return collection failures explicitly; label cached reads and include coverage metadata.
- Replace repeated console/network snapshots instead of inflating counts; isolate caches and baselines by full URL, and heap samples by navigation.
- Keep runtime state outside the installed package and diagnostics off MCP stdout.
- Refresh dependency lockfile and add unit, protocol and ordinary-site browser coverage.

### Compatibility notes

- Node requirement now matches the pinned upstream: `^20.19.0 || ^22.12.0 || >=23`.
- A running localhost Chrome debugging endpoint is required. The adapter does not launch an unrelated browser automatically.
- Cached reads and history now require `page_url`. Legacy unscoped cache files are not migrated.
- `detect_memory_leaks` retains its tool name; findings now identify `heap_growth`, not proven leaks.
- Console/network recording begins when the detector first connects. Reproduce activity after that first inspection.
- Exact-URL targeting is recommended; the upstream session's selection can differ from the foreground browser tab.

## 1.0.4

Previously published baseline. See repository history for the original phase documents and demo-based validation.
