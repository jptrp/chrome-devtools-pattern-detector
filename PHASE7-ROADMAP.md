# Pattern library status

Updated for the 1.1.0 release candidate. The original Phase 7 roadmap predated the implemented detectors and no longer described the code accurately.

Implemented: repeated console errors, slow resource timings, failed requests, failed assets, per-URL LCP/FCP/CLS baseline comparisons, approximate heap-growth sampling, and last-result console history. Version 1.1.0 adds ordinary-page collection and explicit error/coverage handling; see README and CHANGELOG.

Potential follow-up work, not release claims:

- INP and a more complete performance measurement lifecycle.
- Heap-profiler evidence and garbage-collection-aware analysis.
- Cross-pattern correlation and richer source locations.
- Append-only history, cache retention controls, and explicit session selection.
- Additional browser/platform acceptance coverage and structured upstream responses when available.

Keep suggestions separate from verified causes, and expand only with reproducible browser tests.
