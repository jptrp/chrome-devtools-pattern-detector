# Phase 7: Pattern Library Expansion

**Status:** Roadmap (Deferred)  
**Foundation:** Phase 5 MCP server complete and validated  
**Goal:** Expand from console errors to network, performance, and UX patterns

---

## Pattern #1: Repeated Console Errors ✅

**Status:** COMPLETE (Phase 3-5)

**Trigger:** Same error message appears ≥ threshold times  
**Data Source:** `list_console_messages` (Chrome DevTools MCP)  
**Signal:** "TypeError: Cannot read property 'id' of undefined (5 occurrences)"  
**Suggestion:** "Add null check before accessing .id property"

**Implementation:**
- `detectRepeatedErrors()` in mcp-server.js
- `generateSuggestion()` rule-based engine
- Threshold configurable (default: 3)

---

## Pattern #2: Slow Network Requests

**Status:** ROADMAP — timing gap identified, path forward chosen

**Trigger:** Same endpoint consistently takes >2s  
**Data Source:** Resource Timing API via page evaluation (see gap notes below)  
**Signal:** "API endpoint /api/users consistently slow: avg 3.2s over 8 requests"  
**Suggestion:** "Consider caching, optimization, or timeout handling"

**Timing Gap (discovered April 13, 2026):**  
`list_network_requests` returns `NetworkRequestConcise` — only `requestId`, `method`, `url`, `status`.  
No `duration` or `timing` field is included. `parseNetworkRequests()` reads `req.timing?.totalDuration`  
which is always `undefined` → silently 0 → slow-request detection is inert.

**Chosen Path: Resource Timing API (no upstream dependency)**  
Use `performance.getEntriesByType('resource')` injected into the page via `evaluate`.  
This gives `duration`, `startTime`, `initiatorType` per URL from the browser's own timing data.  
Avoids any changes to chrome-devtools-mcp.

**Implementation Plan:**

1. **Add `collect_fresh` via Resource Timing API in mcp-integration.js:**
   ```javascript
   const timings = await page.evaluate(() =>
     performance.getEntriesByType('resource').map(e => ({
       url: e.name,
       duration: Math.round(e.duration),
       type: e.initiatorType,
     }))
   );
   ```

2. **Map to `network_request` observations (duration now real):**
   ```javascript
   { type: 'network_request', url, duration, method: 'GET', ... }
   ```

3. **Existing detection already works** — `detectSlowNetworkPatterns()` in mcp-server.js  
   groups by URL, calculates avg, applies threshold (default 2000ms). No changes needed.

4. **Suggestion engine (already built):**
   - >5000ms → "Consider server-side optimization"
   - >2000ms → "Consider caching or CDN"

5. **Test page validation:**  
   `test-page.html` now has "Trigger Slow Requests" (4x httpbin /delay/2) and  
   "Show Resource Timings" (logs to console for manual inspection).

**Effort:** 1 hour  
**Dependencies:** None (chrome-devtools-mcp evaluate tool, or direct CDP evaluate)

---

## Pattern #3: Failed Network Requests

**Status:** ROADMAP

**Trigger:** Same endpoint returns 4xx/5xx status codes ≥2 times  
**Data Source:** `get_network_request` (Chrome DevTools MCP)  
**Signal:** "Endpoint /api/products failing: 3 failures (401 Unauthorized)"  
**Suggestion:** "Check auth token refresh, API availability"

**Implementation Plan:**

1. **Failure detection logic:**
   ```javascript
   function detectFailedRequests(observations) {
     // Group by URL + status code
     // Filter where status >= 400
     // Count failures per endpoint
     // Return patterns with status-specific suggestions
   }
   ```

2. **Suggestion engine (status-code aware):**
   - 401 → "Check authentication token, login state"
   - 403 → "Verify permissions, CORS configuration"
   - 404 → "Verify endpoint URL, API versioning"
   - 500 → "Check server logs, error monitoring"
   - 503 → "Service may be down, check availability"

3. **Pattern grouping:**
   - Group by endpoint (same URL, different errors)
   - Group by error type (same status, different URLs)
   - Identify cascading failures (sequential related endpoints)

**Effort:** 2-3 hours  
**Dependencies:** HTTP status code reference table

---

## Pattern #4: Performance Degradation

**Status:** ROADMAP

**Trigger:** Core Web Vitals increase >1s from baseline  
**Data Source:** `performance_analyze_insight` (Chrome DevTools MCP)  
**Signal:** "LCP degraded from 1.2s → 2.8s after recent changes"  
**Suggestion:** "Review recent commits, check for render-blocking resources"

**Implementation Plan:**

1. **Baseline tracking:**
   ```javascript
   // Store historical performance metrics
   {
     url: 'https://example.com',
     baseline: {
       lcp: 1200,
       cls: 0.05,
       inp: 100
     },
     current: {
       lcp: 2800,
       cls: 0.15,
       inp: 250
     }
   }
   ```

2. **Degradation detection:**
   ```javascript
   function detectPerformanceDegradation(baseline, current) {
     const lcpDelta = current.lcp - baseline.lcp;
     const clsDelta = current.cls - baseline.cls;
     const inpDelta = current.inp - baseline.inp;
     
     // Flag if any metric increased >threshold
     return patterns;
   }
   ```

3. **Suggestion engine:**
   - LCP degraded → "Check for new large images, render-blocking scripts"
   - CLS degraded → "Review layout shifts, dynamic content insertion"
   - INP degraded → "Review JavaScript execution time, long tasks"

**Effort:** 3-4 hours  
**Dependencies:** Core Web Vitals understanding, baseline storage strategy

---

## Pattern #5: Resource Loading Failures (Future)

**Trigger:** Missing assets (404 for CSS/JS/images)  
**Signal:** "3 failed resource loads: missing logo.png, broken.js, old-styles.css"  
**Suggestion:** "Check asset paths, verify deployment"

---

## Pattern #6: Memory Leaks (Future)

**Trigger:** Heap size growing over time  
**Data Source:** `take_memory_snapshot` (Chrome DevTools MCP)  
**Signal:** "Memory usage increased from 50MB → 180MB over 5 minutes"  
**Suggestion:** "Inspect for detached DOM nodes, event listener cleanup"

---

## Architecture Evolution

### Current (Pattern #1 Only)
```
MCP Server
  ├─ detect_console_patterns (console errors only)
  └─ get_pattern_history (single type)
```

### Phase 7 Target (Multi-Pattern)
```
MCP Server
  ├─ detect_patterns (unified, multi-type)
  │   ├─ Console errors (Pattern #1) ✓
  │   ├─ Network slow (Pattern #2)
  │   ├─ Network failures (Pattern #3)
  │   └─ Performance (Pattern #4)
  │
  ├─ detect_console_patterns (backward compat)
  ├─ detect_network_patterns (new)
  ├─ detect_performance_patterns (new)
  └─ get_pattern_history (all types)
```

### Multi-Pattern Detection Flow
```javascript
async function detectPatterns(options = {}) {
  const {
    includeConsole = true,
    includeNetwork = false,
    includePerformance = false,
    threshold = 3
  } = options;

  const patterns = [];

  if (includeConsole) {
    const consoleObs = await collectConsoleObservations(client);
    patterns.push(...detectRepeatedErrors(consoleObs, threshold));
  }

  if (includeNetwork) {
    const networkObs = await collectNetworkObservations(client);
    patterns.push(...detectSlowRequests(networkObs));
    patterns.push(...detectFailedRequests(networkObs));
  }

  if (includePerformance) {
    const perfData = await collectPerformanceData(client);
    patterns.push(...detectPerformanceDegradation(perfData));
  }

  return formatPatternReport(patterns);
}
```

---

## Implementation Priority

**High Priority (Phase 7A):**
1. Pattern #2: Slow network requests (common pain point)
2. Pattern #3: Failed network requests (debugging value)

**Medium Priority (Phase 7B):**
3. Pattern #4: Performance degradation (UX impact)

**Low Priority (Phase 7C):**
4. Pattern #5: Resource loading failures
5. Pattern #6: Memory leaks

**Decision Point:** After Pattern #2-3, validate with real usage before continuing to #4+

---

## Testing Strategy

**For each new pattern:**
1. Create test page with pattern generator
2. Validate detection with MCP Inspector
3. Test suggestion quality with real scenarios
4. Document in TESTING.md

**Example test page for Pattern #2:**
```html
<button onclick="slowRequest()">Trigger Slow Request (3s)</button>
<script>
  async function slowRequest() {
    await fetch('/slow-endpoint?delay=3000');
  }
</script>
```

---

## Success Metrics

**Pattern #2-3 Complete When:**
- [ ] Network observation collection working
- [ ] Slow request detection accurate (>2s threshold)
- [ ] Failure detection covers all 4xx/5xx codes
- [ ] Status-code specific suggestions generated
- [ ] MCP Inspector validation passed
- [ ] Documentation updated

**Pattern #4 Complete When:**
- [ ] Baseline storage implemented
- [ ] LCP/CLS/INP delta calculation working
- [ ] Degradation threshold tuned (>1s or >20% increase)
- [ ] Metric-specific suggestions generated
- [ ] Real website validation completed

---

## Next Steps (Optional)

1. **Immediate:** Test Cursor/Claude Desktop integration (Phase 6 validation)
2. **Short-term:** Implement Pattern #2-3 (network patterns)
3. **Medium-term:** Implement Pattern #4 (performance)
4. **Long-term:** Patterns #5-6 (resources, memory)

**Current State:** Pattern #1 production-ready, proven in MCP Inspector, ready for expansion when needed.
