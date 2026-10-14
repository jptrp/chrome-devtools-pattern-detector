#!/usr/bin/env node

/**
 * Chrome DevTools Pattern Detector MCP Server
 * Exposes pattern detection intelligence as MCP tools
 *
 * Usage: node mcp-server.js
 */

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import fs from "fs";
import os from "os";
import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import path from "path";
import {
  createChromeDevToolsClient as openChromeClient,
  scopePage,
  collectConsoleObservations,
  collectNetworkObservations,
  collectFailedRequestObservations,
  collectWebVitalsObservations,
  collectResourceLoadFailures,
  collectMemorySnapshots,
  closeChromeDevToolsClient as closeChromeClient,
} from "./mcp-integration.js";

const requestContext = new AsyncLocalStorage();
function stateDirectory() {
  const ctx = requestContext.getStore();
  const key = createHash("sha256")
    .update(ctx?.pageUrl || "offline-empty")
    .digest("hex");
  const dir = path.join(
    process.env.PATTERN_DETECTOR_STATE_DIR ||
      (process.platform === "darwin"
        ? path.join(
            os.homedir(),
            "Library",
            "Application Support",
            "chrome-devtools-pattern-detector",
          )
        : path.join(
            process.env.XDG_STATE_HOME ||
              path.join(os.homedir(), ".local", "state"),
            "chrome-devtools-pattern-detector",
          )),
    key,
  );
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
async function createChromeDevToolsClient() {
  return requestContext.getStore().connection;
}
async function closeChromeDevToolsClient() {} // The server owns the persistent upstream connection.

const OBSERVATIONS_FILE = () =>
  path.join(stateDirectory(), "observations-mcp-server.json");
const PATTERNS_FILE = () =>
  path.join(stateDirectory(), "patterns-mcp-server.json");
const NETWORK_OBSERVATIONS_FILE = () =>
  path.join(stateDirectory(), "network-observations-mcp-server.json");
const NETWORK_PATTERNS_FILE = () =>
  path.join(stateDirectory(), "network-patterns-mcp-server.json");
const FAILED_OBSERVATIONS_FILE = () =>
  path.join(stateDirectory(), "failed-observations-mcp-server.json");
const FAILED_PATTERNS_FILE = () =>
  path.join(stateDirectory(), "failed-patterns-mcp-server.json");
const VITALS_BASELINE_FILE = () =>
  path.join(stateDirectory(), "vitals-baseline-mcp-server.json");
const VITALS_CURRENT_FILE = () =>
  path.join(stateDirectory(), "vitals-current-mcp-server.json");
const RESOURCE_FAILURES_FILE = () =>
  path.join(stateDirectory(), "resource-failures-mcp-server.json");
const MEMORY_SNAPSHOTS_FILE = () =>
  path.join(stateDirectory(), "memory-snapshots-mcp-server.json");

/**
 * Pattern detection logic
 */
function generateSuggestion(errorMessage) {
  if (
    errorMessage.includes("Cannot read property") ||
    errorMessage.includes("Cannot read properties")
  ) {
    const match = errorMessage.match(/Cannot read propert(?:y|ies) '([^']+)'/);
    if (match) {
      return `Consider adding null check before accessing .${match[1]} property`;
    }
    return "Consider adding null/undefined checks";
  }

  if (
    errorMessage.includes("undefined is not") ||
    errorMessage.includes("null is not")
  ) {
    return "Add validation to ensure variables are defined before use";
  }

  if (errorMessage.includes("fetch") || errorMessage.includes("NetworkError")) {
    return "Consider adding retry logic or better error handling for network requests";
  }

  if (errorMessage.includes("timeout") || errorMessage.includes("Timeout")) {
    return "Increase timeout threshold or optimize slow operation";
  }

  return "Review error occurrence and add appropriate error handling";
}

function detectRepeatedErrors(observations, threshold) {
  const errorCounts = new Map();

  for (const obs of observations) {
    if (obs.type === "console_error") {
      if (!errorCounts.has(obs.message)) {
        errorCounts.set(obs.message, []);
      }
      errorCounts.get(obs.message).push(obs);
    }
  }

  const patterns = [];
  for (const [message, occurrences] of errorCounts) {
    if (occurrences.length >= threshold) {
      const sorted = occurrences.sort(
        (a, b) => new Date(a.timestamp) - new Date(b.timestamp),
      );

      patterns.push({
        type: "repeated_console_error",
        message,
        count: occurrences.length,
        first_seen: sorted[0].timestamp,
        last_seen: sorted[sorted.length - 1].timestamp,
        locations: [...new Set(occurrences.map((o) => o.url))],
        suggestion: generateSuggestion(message),
      });
    }
  }

  return patterns;
}

function formatPatternReport(patterns, format = "text") {
  if (format === "json") {
    return JSON.stringify(patterns, null, 2);
  }

  if (patterns.length === 0) {
    return "✅ No repeated error patterns detected.";
  }

  let report = "⚠️  DETECTED ERROR PATTERNS\n";
  report += "═══════════════════════════════════════════════════\n\n";

  patterns.forEach((pattern, idx) => {
    report += `Pattern ${idx + 1}: Repeated Console Error\n`;
    report += `─────────────────────────────────────────────────\n`;
    report += `Message: ${pattern.message}\n`;
    report += `Count: ${pattern.count} occurrences\n`;
    report += `First seen: ${pattern.first_seen}\n`;
    report += `Last seen: ${pattern.last_seen}\n`;
    report += `Locations:\n`;
    pattern.locations.forEach((loc) => {
      report += `  • ${loc}\n`;
    });
    report += `\n💡 Suggestion: ${pattern.suggestion}\n`;
    report += `\n`;
  });

  return report;
}

function loadObservations() {
  if (!fs.existsSync(OBSERVATIONS_FILE())) {
    return { observations: [] };
  }
  const data = fs.readFileSync(OBSERVATIONS_FILE(), "utf-8");
  return JSON.parse(data);
}

function saveObservations(observations) {
  fs.writeFileSync(
    OBSERVATIONS_FILE(),
    JSON.stringify({ observations }, null, 2),
  );
}

/**
 * Pattern #2: Slow Network Requests Detection
 */
function normalizeUrl(url) {
  try {
    const parsed = new URL(url);
    // Remove query params and hash for grouping
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return url;
  }
}

function detectSlowNetworkPatterns(
  observations,
  thresholdMs = 2000,
  minOccurrences = 3,
) {
  const urlGroups = new Map();

  // Group requests by normalized URL
  for (const obs of observations) {
    if (obs.type === "network_request" && obs.duration > 0) {
      const normalizedUrl = normalizeUrl(obs.url);

      if (!urlGroups.has(normalizedUrl)) {
        urlGroups.set(normalizedUrl, []);
      }
      urlGroups.get(normalizedUrl).push(obs);
    }
  }

  const patterns = [];

  for (const [url, requests] of urlGroups) {
    const slowRequests = requests.filter((req) => req.duration >= thresholdMs);

    if (slowRequests.length >= minOccurrences) {
      const durations = slowRequests.map((r) => r.duration);
      const avgDuration =
        durations.reduce((a, b) => a + b, 0) / durations.length;
      const maxDuration = Math.max(...durations);
      const minDuration = Math.min(...durations);

      const sorted = slowRequests.sort(
        (a, b) => new Date(a.timestamp) - new Date(b.timestamp),
      );

      patterns.push({
        type: "slow_network_request",
        url,
        count: slowRequests.length,
        totalRequests: requests.length,
        avgDuration: Math.round(avgDuration),
        maxDuration: Math.round(maxDuration),
        minDuration: Math.round(minDuration),
        first_seen: sorted[0].timestamp,
        last_seen: sorted[sorted.length - 1].timestamp,
        methods: [...new Set(slowRequests.map((r) => r.method))],
        suggestion: generateNetworkSuggestion(
          url,
          avgDuration,
          slowRequests.length,
          requests.length,
        ),
      });
    }
  }

  return patterns;
}

function generateNetworkSuggestion(url, avgDuration, slowCount, totalCount) {
  const suggestions = [];

  // Caching opportunity
  if (totalCount >= 5) {
    suggestions.push(
      `Endpoint requested ${totalCount} times - consider caching`,
    );
  }

  // Performance optimization
  if (avgDuration > 3000) {
    suggestions.push(
      `Average response time ${(avgDuration / 1000).toFixed(1)}s is high - review backend performance or add loading states`,
    );
  } else if (avgDuration > 2000) {
    suggestions.push(
      `Response time ${(avgDuration / 1000).toFixed(1)}s - consider optimization`,
    );
  }

  // Timeout handling
  if (avgDuration > 5000) {
    suggestions.push("Consider request timeout or circuit breaker pattern");
  }

  // Consistency check
  if (slowCount === totalCount) {
    suggestions.push(
      "All requests to this endpoint are slow - likely backend issue",
    );
  } else {
    const percentage = Math.round((slowCount / totalCount) * 100);
    suggestions.push(
      `${percentage}% of requests are slow - intermittent performance issue`,
    );
  }

  return suggestions.join(". ");
}

function formatNetworkPatternReport(patterns, format = "text") {
  if (format === "json") {
    return JSON.stringify(patterns, null, 2);
  }

  if (patterns.length === 0) {
    return "✅ No slow network request patterns detected.";
  }

  let report = "⚠️  DETECTED SLOW NETWORK PATTERNS\n";
  report += "═══════════════════════════════════════════════════\n\n";

  patterns.forEach((pattern, idx) => {
    report += `Pattern ${idx + 1}: Slow Network Request\n`;
    report += `─────────────────────────────────────────────────\n`;
    report += `URL: ${pattern.url}\n`;
    report += `Slow requests: ${pattern.count} of ${pattern.totalRequests} total\n`;
    report += `Average duration: ${pattern.avgDuration}ms\n`;
    report += `Range: ${pattern.minDuration}ms - ${pattern.maxDuration}ms\n`;
    report += `Methods: ${pattern.methods.join(", ")}\n`;
    report += `First seen: ${pattern.first_seen}\n`;
    report += `Last seen: ${pattern.last_seen}\n`;
    report += `\n💡 Suggestion: ${pattern.suggestion}\n`;
    report += `\n`;
  });

  return report;
}

function loadNetworkObservations() {
  if (!fs.existsSync(NETWORK_OBSERVATIONS_FILE())) {
    return { observations: [] };
  }
  const data = fs.readFileSync(NETWORK_OBSERVATIONS_FILE(), "utf-8");
  return JSON.parse(data);
}

function saveNetworkObservations(observations) {
  fs.writeFileSync(
    NETWORK_OBSERVATIONS_FILE(),
    JSON.stringify({ observations }, null, 2),
  );
}

/**
 * Pattern #3: Failed Network Requests Detection
 */
function generateFailedRequestSuggestion(status, url, count) {
  if (status === 0)
    return "Transport failure: inspect the network error, connectivity, and browser policy; no HTTP response status was received.";
  if (status === 0) {
    return `Network-level failure (CORS, DNS, or connection refused) — check browser console for details`;
  }
  if (status === 401) {
    return `Authentication required — ensure valid credentials or token are included in requests`;
  }
  if (status === 403) {
    return `Access forbidden — check permissions or CORS policy for this endpoint`;
  }
  if (status === 404) {
    return `Resource not found — verify the URL is correct and the resource exists`;
  }
  if (status === 429) {
    return `Rate limit exceeded — implement request throttling or exponential backoff`;
  }
  if (status >= 500) {
    return `Server error (${status}) — backend is returning errors, check server logs`;
  }
  return `HTTP ${status} — review server response and add appropriate error handling`;
}

function detectFailedNetworkPatterns(observations, minOccurrences = 3) {
  // Group by normalized URL + status code
  const groups = new Map();

  for (const obs of observations) {
    if (obs.type !== "failed_request") continue;
    const key = `${obs.status}::${normalizeUrl(obs.url)}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(obs);
  }

  const patterns = [];

  for (const [key, requests] of groups) {
    if (requests.length < minOccurrences) continue;

    const [statusStr, url] = key.split("::");
    const status = Number(statusStr);
    const sorted = [...requests].sort(
      (a, b) => new Date(a.timestamp) - new Date(b.timestamp),
    );

    patterns.push({
      type: "failed_network_request",
      url,
      status,
      count: requests.length,
      methods: [...new Set(requests.map((r) => r.method))],
      first_seen: sorted[0].timestamp,
      last_seen: sorted[sorted.length - 1].timestamp,
      suggestion: generateFailedRequestSuggestion(status, url, requests.length),
    });
  }

  // Sort by count desc, then status desc (5xx before 4xx)
  return patterns.sort((a, b) => b.count - a.count || b.status - a.status);
}

function formatFailedRequestReport(patterns, format = "text") {
  if (format === "json") return JSON.stringify(patterns, null, 2);

  if (patterns.length === 0) {
    return "✅ No failed network request patterns detected.";
  }

  let report = "⚠️  DETECTED FAILED NETWORK REQUEST PATTERNS\n";
  report += "═══════════════════════════════════════════════════\n\n";

  patterns.forEach((pattern, idx) => {
    const statusLabel =
      pattern.status === 0 ? "Network Error" : `HTTP ${pattern.status}`;
    report += `Pattern ${idx + 1}: ${statusLabel} — ${pattern.url}\n`;
    report += `─────────────────────────────────────────────────\n`;
    report += `Status: ${pattern.status === 0 ? "Network Error (0)" : pattern.status}\n`;
    report += `URL: ${pattern.url}\n`;
    report += `Occurrences: ${pattern.count}\n`;
    report += `Methods: ${pattern.methods.join(", ")}\n`;
    report += `First seen: ${pattern.first_seen}\n`;
    report += `Last seen: ${pattern.last_seen}\n`;
    report += `\n💡 Suggestion: ${pattern.suggestion}\n`;
    report += `\n`;
  });

  return report;
}

function loadFailedObservations() {
  if (!fs.existsSync(FAILED_OBSERVATIONS_FILE())) return { observations: [] };
  return JSON.parse(fs.readFileSync(FAILED_OBSERVATIONS_FILE(), "utf-8"));
}

function saveFailedObservations(observations) {
  fs.writeFileSync(
    FAILED_OBSERVATIONS_FILE(),
    JSON.stringify({ observations }, null, 2),
  );
}

/**
 * Pattern #4: Performance Degradation (LCP, FCP, CLS)
 */
function detectPerformanceDegradation(current, baseline, thresholds) {
  const { lcp_ms = 1000, fcp_ms = 500, cls = 0.1 } = thresholds;
  const degradations = [];

  if (
    current.lcp !== null &&
    current.lcp !== undefined &&
    baseline.lcp !== null &&
    baseline.lcp !== undefined
  ) {
    const delta = current.lcp - baseline.lcp;
    if (delta > lcp_ms) {
      degradations.push({
        metric: "LCP",
        baseline: baseline.lcp,
        current: current.lcp,
        delta: Math.round(delta),
        threshold: lcp_ms,
      });
    }
  }
  if (
    current.fcp !== null &&
    current.fcp !== undefined &&
    baseline.fcp !== null &&
    baseline.fcp !== undefined
  ) {
    const delta = current.fcp - baseline.fcp;
    if (delta > fcp_ms) {
      degradations.push({
        metric: "FCP",
        baseline: baseline.fcp,
        current: current.fcp,
        delta: Math.round(delta),
        threshold: fcp_ms,
      });
    }
  }
  if (
    current.cls !== null &&
    current.cls !== undefined &&
    baseline.cls !== null &&
    baseline.cls !== undefined
  ) {
    const delta = current.cls - baseline.cls;
    if (delta > cls) {
      degradations.push({
        metric: "CLS",
        baseline: baseline.cls,
        current: current.cls,
        delta: Math.round(delta * 1000) / 1000,
        threshold: cls,
      });
    }
  }

  return degradations;
}

function generateVitalsSuggestion(metric, delta) {
  if (metric === "LCP") {
    if (delta > 3000)
      return "Critical LCP regression — check for new render-blocking resources, large images, or server-side slowdowns";
    if (delta > 1000)
      return "Significant LCP regression — review recent changes to above-the-fold content or image optimization";
    return "LCP degraded — check for new large content or slow resource loads";
  }
  if (metric === "FCP") {
    if (delta > 1000)
      return "Critical FCP regression — check for new render-blocking scripts or stylesheets in <head>";
    return "FCP degraded — review critical rendering path, inline critical CSS, defer non-essential scripts";
  }
  if (metric === "CLS") {
    if (delta > 0.25)
      return "Critical CLS regression — elements are shifting heavily; add explicit size attributes to images/embeds, avoid inserting content above existing content";
    return "CLS degraded — review layout shifts, add explicit width/height to images, avoid inserting content above existing content";
  }
  return `${metric} degraded — review recent changes that may affect page performance`;
}

function formatVitalsReport(current, baseline, degradations, format = "text") {
  if (format === "json") {
    return JSON.stringify({ baseline, current, degradations }, null, 2);
  }

  let report = "Performance Metrics — Current Reading\n";
  report += "═══════════════════════════════════════════════════\n";
  report += `LCP : ${current.lcp !== null && current.lcp !== undefined ? `${current.lcp}ms` : "not captured"}\n`;
  report += `FCP : ${current.fcp !== null && current.fcp !== undefined ? `${current.fcp}ms` : "not captured"}\n`;
  report += `CLS : ${current.cls !== null && current.cls !== undefined ? current.cls : "not captured"}\n`;
  report += `TTFB: ${current.ttfb !== null && current.ttfb !== undefined ? `${current.ttfb}ms` : "not captured"}\n\n`;

  if (baseline) {
    report += `Baseline (established ${baseline.established_at})\n`;
    report += `LCP : ${baseline.lcp !== null && baseline.lcp !== undefined ? `${baseline.lcp}ms` : "not captured"}\n`;
    report += `FCP : ${baseline.fcp !== null && baseline.fcp !== undefined ? `${baseline.fcp}ms` : "not captured"}\n`;
    report += `CLS : ${baseline.cls !== null && baseline.cls !== undefined ? baseline.cls : "not captured"}\n\n`;
  }

  if (degradations.length === 0) {
    report += "✅ No performance degradation detected.";
    return report;
  }

  report += "⚠️  DETECTED PERFORMANCE DEGRADATION\n";
  report += "═══════════════════════════════════════════════════\n\n";

  degradations.forEach((d, idx) => {
    const unit = d.metric === "CLS" ? "" : "ms";
    report += `Regression ${idx + 1}: ${d.metric}\n`;
    report += `─────────────────────────────────────────────────\n`;
    report += `Baseline : ${d.baseline}${unit}\n`;
    report += `Current  : ${d.current}${unit}\n`;
    report += `Delta    : +${d.delta}${unit} (threshold: ${d.threshold}${unit})\n`;
    report += `\n💡 Suggestion: ${generateVitalsSuggestion(d.metric, d.delta)}\n\n`;
  });

  return report;
}

function loadVitalsBaseline() {
  if (!fs.existsSync(VITALS_BASELINE_FILE())) return null;
  return JSON.parse(fs.readFileSync(VITALS_BASELINE_FILE(), "utf-8"));
}

function saveVitalsBaseline(vitals) {
  const baseline = { ...vitals, established_at: new Date().toISOString() };
  fs.writeFileSync(VITALS_BASELINE_FILE(), JSON.stringify(baseline, null, 2));
  return baseline;
}

/**
 * Pattern #5: Resource Loading Failures
 */
function generateResourceSuggestion(tagName) {
  if (tagName === "IMG")
    return "Verify image path; check deployment for missing assets; ensure filenames and case match exactly";
  if (tagName === "LINK")
    return "Verify CSS file path; check build output for missing stylesheets; broken CSS silently degrades styling";
  if (tagName === "SCRIPT")
    return "Verify JS file path; missing script may break functionality; check build output and deployment";
  return "Verify asset path and ensure the file is included in the deployment";
}

function detectResourceLoadPatterns(observations, minOccurrences = 2) {
  const groups = new Map();

  for (const obs of observations) {
    if (obs.type !== "resource_failure") continue;
    // Normalize URL: strip query params for grouping (same asset, different cache busters)
    const normalizedUrl = normalizeUrl(obs.url);
    const key = `${obs.tagName}::${normalizedUrl}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(obs);
  }

  const patterns = [];

  for (const [key, failures] of groups) {
    if (failures.length < minOccurrences) continue;
    const [tagName, url] = key.split("::");
    const sorted = [...failures].sort(
      (a, b) => new Date(a.timestamp) - new Date(b.timestamp),
    );
    patterns.push({
      type: "resource_load_failure",
      url,
      tagName,
      count: failures.length,
      first_seen: sorted[0].timestamp,
      last_seen: sorted[sorted.length - 1].timestamp,
      suggestion: generateResourceSuggestion(tagName),
    });
  }

  return patterns.sort((a, b) => b.count - a.count);
}

function formatResourceFailureReport(patterns, format = "text") {
  if (format === "json") return JSON.stringify(patterns, null, 2);

  if (patterns.length === 0)
    return "\u2705 No resource load failure patterns detected.";

  let report = "\u26a0\ufe0f  DETECTED RESOURCE LOAD FAILURES\n";
  report +=
    "\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\n\n";

  patterns.forEach((pattern, idx) => {
    report += `Pattern ${idx + 1}: ${pattern.tagName} load failure\n`;
    report += `\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\n`;
    report += `URL: ${pattern.url}\n`;
    report += `Type: ${pattern.tagName}\n`;
    report += `Occurrences: ${pattern.count}\n`;
    report += `First seen: ${pattern.first_seen}\n`;
    report += `Last seen: ${pattern.last_seen}\n`;
    report += `\n\ud83d\udca1 Suggestion: ${pattern.suggestion}\n\n`;
  });

  return report;
}

function loadResourceFailures() {
  if (!fs.existsSync(RESOURCE_FAILURES_FILE())) return { observations: [] };
  return JSON.parse(fs.readFileSync(RESOURCE_FAILURES_FILE(), "utf-8"));
}

function saveResourceFailures(observations) {
  fs.writeFileSync(
    RESOURCE_FAILURES_FILE(),
    JSON.stringify({ observations }, null, 2),
  );
}

/**
 * Pattern #6: Memory Leak Detection
 */
function generateMemoryLeakSuggestion(deltaMb, pct) {
  if (deltaMb > 50 || pct > 100) {
    return 'Severe heap growth — inspect for accumulating detached DOM nodes, unbounded caches, or large retained closures. Use DevTools Memory panel → "Take heap snapshot" to compare retainers.';
  }
  if (deltaMb > 20 || pct > 50) {
    return "Significant heap growth — check for event listeners not removed on teardown, growing arrays/maps, or detached DOM trees retained by closures.";
  }
  return "Heap is growing — review long-lived objects, ensure event listeners are removed on component unmount, and check for unintentional global references.";
}

function detectMemoryLeakPatterns(
  observations,
  growthThresholdMb = 10,
  growthThresholdPct = 20,
) {
  const valid = observations
    .filter(
      (o) =>
        o.type === "memory_snapshot" &&
        typeof o.usedBytes === "number" &&
        o.usedBytes >= 0,
    )
    .sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

  if (valid.length < 2) return [];

  const first = valid[0];
  const last = valid[valid.length - 1];

  // Browser heap usage is approximate and can grow without a leak.
  const usedDeltaBytes = last.usedBytes - first.usedBytes;
  const usedDeltaMb = usedDeltaBytes / (1024 * 1024);
  const effectiveDeltaMb = usedDeltaMb;
  const effectivePct =
    first.usedBytes > 0 ? (usedDeltaBytes / first.usedBytes) * 100 : 0;

  if (
    effectiveDeltaMb <= growthThresholdMb &&
    effectivePct <= growthThresholdPct
  )
    return [];

  const initial_mb = Math.round((first.usedBytes / (1024 * 1024)) * 10) / 10;
  const current_mb = Math.round((last.usedBytes / (1024 * 1024)) * 10) / 10;

  return [
    {
      type: "heap_growth",
      initial_mb,
      current_mb,
      delta_mb: Math.round(effectiveDeltaMb * 10) / 10,
      heap_delta_mb: Math.round(usedDeltaMb * 10) / 10,
      growth_pct: Math.round(effectivePct),
      snapshot_count: valid.length,
      first_seen: first.timestamp,
      last_seen: last.timestamp,
      suggestion: generateMemoryLeakSuggestion(effectiveDeltaMb, effectivePct),
    },
  ];
}

function formatMemoryLeakReport(snapshots, patterns, format = "text") {
  if (format === "json")
    return JSON.stringify({ snapshots, patterns }, null, 2);

  let report = "JS Heap Snapshots\n";
  report += "═══════════════════════════════════════════════════\n";
  if (snapshots.length === 0) {
    report += "No snapshots recorded yet.\n";
    report +=
      "Run a fresh inspection before and after the activity you want to measure.\n\n";
  } else {
    snapshots.forEach((s, i) => {
      const mb = (s.usedBytes / (1024 * 1024)).toFixed(1);
      const alloc =
        typeof s.allocatedMb === "number"
          ? ` | tracked alloc ${s.allocatedMb}MB`
          : "";
      report += `Snapshot ${i + 1} [${s.timestamp}]: ${mb}MB heap${alloc}\n`;
    });
    report += "\n";
  }

  if (patterns.length === 0) {
    report +=
      snapshots.length < 2
        ? "Insufficient samples: at least two inspections on the same navigation are required."
        : "No heap growth above the configured thresholds in these samples. This does not rule out a leak.";
    return report;
  }

  report += "⚠️  DETECTED HEAP GROWTH\n";
  report += "═══════════════════════════════════════════════════\n\n";

  patterns.forEach((p, idx) => {
    report += `Pattern ${idx + 1}: JS Heap Growth\n`;
    report += "────────────────────────────═────────────────────\n";
    report += `Heap delta    : +${p.heap_delta_mb}MB (performance.memory, coarse)\n`;
    report += `Effective     : +${p.delta_mb}MB (+${p.growth_pct}%)\n`;
    report += `JS heap start : ${p.initial_mb}MB\n`;
    report += `JS heap end   : ${p.current_mb}MB\n`;
    report += `Snapshots     : ${p.snapshot_count}\n`;
    report += `First         : ${p.first_seen}\n`;
    report += `Last          : ${p.last_seen}\n`;
    report += `\n💡 Suggestion: ${p.suggestion}\n\n`;
  });

  return report;
}

function loadMemorySnapshots() {
  if (!fs.existsSync(MEMORY_SNAPSHOTS_FILE())) return { observations: [] };
  return JSON.parse(fs.readFileSync(MEMORY_SNAPSHOTS_FILE(), "utf-8"));
}

function saveMemorySnapshots(observations) {
  fs.writeFileSync(
    MEMORY_SNAPSHOTS_FILE(),
    JSON.stringify({ observations }, null, 2),
  );
}

/**
 * Create and configure MCP server
 */
async function createServer() {
  const server = new Server(
    {
      name: "chrome-devtools-pattern-detector",
      version: "1.1.0",
    },
    {
      capabilities: {
        tools: {},
      },
    },
  );

  // List available tools
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: "detect_console_patterns",
          description:
            "Detect repeated console error patterns from Chrome DevTools. " +
            "Connects to Chrome DevTools MCP to collect console errors and identifies patterns " +
            "that appear multiple times, surfacing actionable insights and suggestions.",
          inputSchema: {
            type: "object",
            properties: {
              threshold: {
                type: "number",
                description:
                  "Minimum number of occurrences to flag as a pattern (default: 3)",
                default: 3,
              },
              format: {
                type: "string",
                enum: ["text", "json"],
                description:
                  "Output format: text (human-readable) or json (structured data)",
                default: "text",
              },
              page_id: {
                type: "integer",
                minimum: 0,
                description:
                  "Chrome DevTools page ID. Defaults to the selected page; never chooses another tab.",
              },
              page_url: {
                type: "string",
                description:
                  "Exact page URL to inspect, or cache URL when collect_fresh=false. Must uniquely identify an open tab unless page_id is supplied.",
              },
              collect_fresh: {
                type: "boolean",
                description:
                  "Whether to collect fresh observations from Chrome DevTools MCP (default: true)",
                default: true,
              },
            },
          },
        },
        {
          name: "get_pattern_history",
          description:
            "Retrieve historical pattern detection results from previous runs. " +
            "Returns stored patterns without collecting new observations.",
          inputSchema: {
            type: "object",
            properties: {
              page_url: {
                type: "string",
                description: "Exact URL whose saved console history to read.",
              },
              format: {
                type: "string",
                enum: ["text", "json"],
                description: "Output format: text or json",
                default: "text",
              },
            },
          },
        },
        {
          name: "detect_network_patterns",
          description:
            "Detect slow network request patterns from Chrome DevTools. " +
            "Connects to Chrome DevTools MCP to collect network requests and identifies endpoints " +
            "that consistently take longer than threshold to respond, surfacing performance insights.",
          inputSchema: {
            type: "object",
            properties: {
              threshold_ms: {
                type: "number",
                description:
                  "Duration threshold in milliseconds to flag as slow (default: 2000)",
                default: 2000,
              },
              min_occurrences: {
                type: "number",
                description:
                  "Minimum number of slow requests to flag as a pattern (default: 3)",
                default: 3,
              },
              format: {
                type: "string",
                enum: ["text", "json"],
                description:
                  "Output format: text (human-readable) or json (structured data)",
                default: "text",
              },
              page_id: {
                type: "integer",
                minimum: 0,
                description:
                  "Chrome DevTools page ID. Defaults to the selected page; never chooses another tab.",
              },
              page_url: {
                type: "string",
                description:
                  "Exact page URL to inspect, or cache URL when collect_fresh=false. Must uniquely identify an open tab unless page_id is supplied.",
              },
              collect_fresh: {
                type: "boolean",
                description:
                  "Whether to collect fresh network observations from Chrome DevTools MCP (default: true)",
                default: true,
              },
            },
          },
        },
        {
          name: "detect_failed_requests",
          description:
            "Detect failed network request patterns (4xx/5xx) from Chrome DevTools. " +
            "Reads DevTools network records (populated by the page fetch interceptor) via evaluate_script, " +
            "groups by URL and status code, and flags endpoints with repeated failures.",
          inputSchema: {
            type: "object",
            properties: {
              min_occurrences: {
                type: "number",
                description:
                  "Minimum number of failures to flag as a pattern (default: 2)",
                default: 2,
              },
              format: {
                type: "string",
                enum: ["text", "json"],
                description:
                  "Output format: text (human-readable) or json (structured data)",
                default: "text",
              },
              page_id: {
                type: "integer",
                minimum: 0,
                description:
                  "Chrome DevTools page ID. Defaults to the selected page; never chooses another tab.",
              },
              page_url: {
                type: "string",
                description:
                  "Exact page URL to inspect, or cache URL when collect_fresh=false. Must uniquely identify an open tab unless page_id is supplied.",
              },
              collect_fresh: {
                type: "boolean",
                description:
                  "Whether to collect fresh observations from Chrome DevTools MCP (default: true)",
                default: true,
              },
            },
          },
        },
        {
          name: "detect_performance_degradation",
          description:
            "Detect performance metric (LCP, FCP, CLS) regression vs a stored baseline. " +
            "On first run, saves current vitals as baseline. Subsequent runs compare and flag regressions. " +
            "Reads buffered browser performance entries and installs a namespaced observer for subsequent inspections.",
          inputSchema: {
            type: "object",
            properties: {
              lcp_threshold_ms: {
                type: "number",
                description: "LCP regression threshold in ms (default: 1000)",
                default: 1000,
              },
              fcp_threshold_ms: {
                type: "number",
                description: "FCP regression threshold in ms (default: 500)",
                default: 500,
              },
              cls_threshold: {
                type: "number",
                description: "CLS regression threshold (default: 0.1)",
                default: 0.1,
              },
              reset_baseline: {
                type: "boolean",
                description:
                  "If true, overwrites stored baseline with current vitals (default: false)",
                default: false,
              },
              format: {
                type: "string",
                enum: ["text", "json"],
                description:
                  "Output format: text (human-readable) or json (structured data)",
                default: "text",
              },
              page_id: {
                type: "integer",
                minimum: 0,
                description:
                  "Chrome DevTools page ID. Defaults to the selected page; never chooses another tab.",
              },
              page_url: {
                type: "string",
                description:
                  "Exact page URL to inspect, or cache URL when collect_fresh=false. Must uniquely identify an open tab unless page_id is supplied.",
              },
              collect_fresh: {
                type: "boolean",
                description:
                  "Whether to collect fresh vitals from Chrome DevTools MCP (default: true)",
                default: true,
              },
            },
          },
        },
        {
          name: "detect_memory_leaks",
          description:
            "Detect heap growth by comparing approximate samples across inspections. " +
            "Samples approximate browser heap usage across inspections. Growth is not proof of a leak. " +
            "Flags heap growth exceeding configurable MB or percentage thresholds.",
          inputSchema: {
            type: "object",
            properties: {
              growth_threshold_mb: {
                type: "number",
                description:
                  "Heap growth threshold in MB to flag as heap growth (default: 10)",
                default: 10,
              },
              growth_threshold_pct: {
                type: "number",
                description:
                  "Heap growth percentage threshold to flag as heap growth (default: 20)",
                default: 20,
              },
              format: {
                type: "string",
                enum: ["text", "json"],
                description:
                  "Output format: text (human-readable) or json (structured data)",
                default: "text",
              },
              page_id: {
                type: "integer",
                minimum: 0,
                description:
                  "Chrome DevTools page ID. Defaults to the selected page; never chooses another tab.",
              },
              page_url: {
                type: "string",
                description:
                  "Exact page URL to inspect, or cache URL when collect_fresh=false. Must uniquely identify an open tab unless page_id is supplied.",
              },
              collect_fresh: {
                type: "boolean",
                description:
                  "Whether to collect fresh snapshots from Chrome DevTools MCP (default: true)",
                default: true,
              },
            },
          },
        },
        {
          name: "detect_resource_failures",
          description:
            "Detect failed resource load patterns (broken images, CSS, JS) from Chrome DevTools. " +
            "Reads current DevTools image, stylesheet, and script requests, " +
            "groups by URL and element type, and flags assets with repeated load failures.",
          inputSchema: {
            type: "object",
            properties: {
              min_occurrences: {
                type: "number",
                description:
                  "Minimum number of failures to flag as a pattern (default: 2)",
                default: 2,
              },
              format: {
                type: "string",
                enum: ["text", "json"],
                description:
                  "Output format: text (human-readable) or json (structured data)",
                default: "text",
              },
              page_id: {
                type: "integer",
                minimum: 0,
                description:
                  "Chrome DevTools page ID. Defaults to the selected page; never chooses another tab.",
              },
              page_url: {
                type: "string",
                description:
                  "Exact page URL to inspect, or cache URL when collect_fresh=false. Must uniquely identify an open tab unless page_id is supplied.",
              },
              collect_fresh: {
                type: "boolean",
                description:
                  "Whether to collect fresh observations from Chrome DevTools MCP (default: true)",
                default: true,
              },
            },
          },
        },
      ],
    };
  });

  // Keep upstream recording between inspections; serialize requests to protect baselines.
  let upstream;
  let queue = Promise.resolve();
  const cleanup = async () => {
    if (upstream) {
      const old = upstream;
      upstream = null;
      await closeChromeClient(old).catch(() => {});
    }
  };
  server.onclose = cleanup;
  process.once("SIGTERM", async () => {
    await cleanup();
    process.exit(0);
  });
  process.once("SIGINT", async () => {
    await cleanup();
    process.exit(0);
  });
  // Handle tool calls
  server.setRequestHandler(CallToolRequestSchema, (request) => {
    const result = queue.then(() => inspect(request));
    queue = result.catch(() => {});
    return result;
  });
  async function inspect(request) {
    let connection;
    try {
      const args = request.params.arguments || {};
      const fresh =
        request.params.name !== "get_pattern_history" &&
        args.collect_fresh !== false;
      for (const [key, value] of Object.entries(args)) {
        if (key === "page_id" && (!Number.isInteger(value) || value < 0))
          throw new Error("page_id must be a nonnegative integer");
        if (
          (key.includes("threshold") || key === "min_occurrences") &&
          (!Number.isFinite(value) || value < 0)
        )
          throw new Error(key + " must be a nonnegative number");
      }
      if (
        args.page_url !== undefined &&
        (typeof args.page_url !== "string" || !args.page_url)
      )
        throw new Error("page_url must be a nonempty string");
      if (args.format !== undefined && !["text", "json"].includes(args.format))
        throw new Error("format must be text or json");
      for (const key of ["collect_fresh", "reset_baseline"])
        if (args[key] !== undefined && typeof args[key] !== "boolean")
          throw new Error(key + " must be boolean");
      let pageUrl = args.page_url;
      if (!fresh && !pageUrl)
        throw new Error(
          "Cached inspection requires page_url; no live inspection was performed.",
        );
      if (fresh) {
        upstream ||= await openChromeClient();
        connection = {
          client: await scopePage(upstream.client, args.page_id, args.page_url),
        };
        pageUrl = connection.client.context.url;
      }
      const result = await requestContext.run({ connection, pageUrl }, () =>
        handleTool(request),
      );
      result._meta = {
        pageUrl,
        ...(connection ? { pageId: connection.client.context.pageId } : {}),
        collection: fresh ? "fresh" : "cached",
        coverage:
          "Console/network: retained records since this detector connected; earlier activity may be missing. Timing: current resource buffer. Vitals: buffered entries and ongoing observation. Heap: approximate browser samples, not proof of a leak.",
      };
      if (!result.isError && args.format !== "json")
        result.content[0].text =
          `${fresh ? "Fresh inspection" : "Cached observations (not a live inspection)"}: ${pageUrl}\n\n` +
          result.content[0].text;
      return result;
    } catch (error) {
      return {
        isError: true,
        content: [
          { type: "text", text: "Inspection unavailable: " + error.message },
        ],
      };
    }
  }
  async function handleTool(request) {
    const { name, arguments: args } = request.params;

    if (name === "detect_console_patterns") {
      const threshold = args?.threshold ?? 3;
      const format = args?.format || "text";
      const collectFresh = args?.collect_fresh !== false;

      let observations = [];
      let connection;

      try {
        // Load existing observations
        const existingData = loadObservations();
        observations = existingData.observations || [];

        // Optionally collect fresh observations
        if (collectFresh) {
          try {
            connection = await createChromeDevToolsClient();
            const newObservations = await collectConsoleObservations(
              connection.client,
            );

            if (Array.isArray(newObservations)) {
              observations = newObservations;
              saveObservations(observations);
            }
          } catch (error) {
            throw error;
          } finally {
            if (connection) {
              await closeChromeDevToolsClient(connection);
            }
          }
        }

        // Detect patterns
        const patterns = detectRepeatedErrors(observations, threshold);

        // Save patterns
        const patternData = {
          detected_at: new Date().toISOString(),
          threshold,
          observation_count: observations.length,
          patterns,
        };
        fs.writeFileSync(PATTERNS_FILE(), JSON.stringify(patternData, null, 2));

        // Format response
        const report = formatPatternReport(patterns, format);

        return {
          content: [
            {
              type: "text",
              text: report,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error detecting patterns: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    }

    if (name === "get_pattern_history") {
      const format = args?.format || "text";

      try {
        if (!fs.existsSync(PATTERNS_FILE())) {
          return {
            content: [
              {
                type: "text",
                text: "No pattern history available. Run detect_console_patterns first.",
              },
            ],
          };
        }

        const patternData = JSON.parse(
          fs.readFileSync(PATTERNS_FILE(), "utf-8"),
        );
        const report = formatPatternReport(patternData.patterns, format);

        return {
          content: [
            {
              type: "text",
              text:
                format === "json"
                  ? JSON.stringify(patternData, null, 2)
                  : `Last detection: ${patternData.detected_at}\n` +
                    `Observations analyzed: ${patternData.observation_count}\n` +
                    `Threshold: ${patternData.threshold}\n\n${report}`,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error retrieving pattern history: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    }

    if (name === "detect_network_patterns") {
      const thresholdMs = args?.threshold_ms ?? 2000;
      const minOccurrences = args?.min_occurrences ?? 3;
      const format = args?.format || "text";
      const collectFresh = args?.collect_fresh !== false;

      let observations = [];
      let connection;

      try {
        // Load existing observations
        const existingData = loadNetworkObservations();
        observations = existingData.observations || [];

        // Optionally collect fresh observations
        if (collectFresh) {
          try {
            connection = await createChromeDevToolsClient();
            const newObservations = await collectNetworkObservations(
              connection.client,
            );

            if (Array.isArray(newObservations)) {
              observations = newObservations;
              saveNetworkObservations(observations);
            }
          } catch (error) {
            throw error;
          } finally {
            if (connection) {
              await closeChromeDevToolsClient(connection);
            }
          }
        }

        // Detect patterns
        const patterns = detectSlowNetworkPatterns(
          observations,
          thresholdMs,
          minOccurrences,
        );

        // Save patterns
        const patternData = {
          detected_at: new Date().toISOString(),
          threshold_ms: thresholdMs,
          min_occurrences: minOccurrences,
          observation_count: observations.length,
          patterns,
        };
        fs.writeFileSync(
          NETWORK_PATTERNS_FILE(),
          JSON.stringify(patternData, null, 2),
        );

        // Format response
        const report = formatNetworkPatternReport(patterns, format);

        return {
          content: [
            {
              type: "text",
              text: report,
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error detecting network patterns: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    }

    if (name === "detect_failed_requests") {
      const minOccurrences = args?.min_occurrences ?? 2;
      const format = args?.format || "text";
      const collectFresh = args?.collect_fresh !== false;

      let observations = [];
      let connection;

      try {
        const existingData = loadFailedObservations();
        observations = existingData.observations || [];

        if (collectFresh) {
          try {
            connection = await createChromeDevToolsClient();
            const newObservations = await collectFailedRequestObservations(
              connection.client,
            );

            if (Array.isArray(newObservations)) {
              observations = newObservations;
              saveFailedObservations(observations);
            }
          } catch (error) {
            throw error;
          } finally {
            if (connection) await closeChromeDevToolsClient(connection);
          }
        }

        const patterns = detectFailedNetworkPatterns(
          observations,
          minOccurrences,
        );

        const patternData = {
          detected_at: new Date().toISOString(),
          min_occurrences: minOccurrences,
          observation_count: observations.length,
          patterns,
        };
        fs.writeFileSync(
          FAILED_PATTERNS_FILE(),
          JSON.stringify(patternData, null, 2),
        );

        return {
          content: [
            { type: "text", text: formatFailedRequestReport(patterns, format) },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error detecting failed requests: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    }

    if (name === "detect_performance_degradation") {
      const lcpThresholdMs = args?.lcp_threshold_ms ?? 1000;
      const fcpThresholdMs = args?.fcp_threshold_ms ?? 500;
      const clsThreshold = args?.cls_threshold ?? 0.1;
      const resetBaseline = args?.reset_baseline === true;
      const format = args?.format || "text";
      const collectFresh = args?.collect_fresh !== false;

      let current = null;
      let connection;

      try {
        if (collectFresh) {
          try {
            connection = await createChromeDevToolsClient();
            current = await collectWebVitalsObservations(connection.client);
          } catch (error) {
            throw error;
          } finally {
            if (connection) await closeChromeDevToolsClient(connection);
          }
        }

        if (!collectFresh && fs.existsSync(VITALS_CURRENT_FILE()))
          current = JSON.parse(fs.readFileSync(VITALS_CURRENT_FILE(), "utf8"));
        if (!current) {
          return {
            content: [
              {
                type: "text",
                text: "No cached vitals data available. Run a fresh inspection first.",
              },
            ],
          };
        }

        // Save current reading
        fs.writeFileSync(
          VITALS_CURRENT_FILE(),
          JSON.stringify(
            { ...current, captured_at: new Date().toISOString() },
            null,
            2,
          ),
        );

        let baseline = loadVitalsBaseline();

        // First run OR reset requested: save current as baseline
        if (!baseline || resetBaseline) {
          baseline = saveVitalsBaseline(current);
          const action = resetBaseline
            ? "Baseline reset"
            : "Baseline established";
          return {
            content: [
              {
                type: "text",
                text:
                  format === "json"
                    ? JSON.stringify(
                        { action, baseline, current, degradations: [] },
                        null,
                        2,
                      )
                    : `${action}:\n` +
                      `LCP : ${current.lcp !== null && current.lcp !== undefined ? `${current.lcp}ms` : "not captured"}\n` +
                      `FCP : ${current.fcp !== null && current.fcp !== undefined ? `${current.fcp}ms` : "not captured"}\n` +
                      `CLS : ${current.cls !== null && current.cls !== undefined ? current.cls : "not captured"}\n` +
                      `TTFB: ${current.ttfb !== null && current.ttfb !== undefined ? `${current.ttfb}ms` : "not captured"}\n\n` +
                      `Run detect_performance_degradation again after simulating or observing a regression.`,
              },
            ],
          };
        }

        // Compare current vs baseline
        const thresholds = {
          lcp_ms: lcpThresholdMs,
          fcp_ms: fcpThresholdMs,
          cls: clsThreshold,
        };
        const degradations = detectPerformanceDegradation(
          current,
          baseline,
          thresholds,
        );
        const report = formatVitalsReport(
          current,
          baseline,
          degradations,
          format,
        );

        return {
          content: [{ type: "text", text: report }],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error detecting performance degradation: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    }

    if (name === "detect_memory_leaks") {
      const growthThresholdMb = args?.growth_threshold_mb ?? 10;
      const growthThresholdPct = args?.growth_threshold_pct ?? 20;
      const format = args?.format || "text";
      const collectFresh = args?.collect_fresh !== false;

      let observations = [];
      let connection;

      try {
        if (collectFresh) {
          try {
            connection = await createChromeDevToolsClient();
            const freshObs = await collectMemorySnapshots(connection.client);
            if (freshObs && freshObs.length > 0) {
              observations = [
                ...(loadMemorySnapshots().observations || []).filter(
                  (o) => o.timeOrigin === freshObs[0].timeOrigin,
                ),
                ...freshObs,
              ].slice(-120);
              saveMemorySnapshots(observations);
            } else {
              const existingData = loadMemorySnapshots();
              observations = existingData.observations || [];
            }
          } catch (error) {
            throw error;
          } finally {
            if (connection) await closeChromeDevToolsClient(connection);
          }
        } else {
          const existingData = loadMemorySnapshots();
          observations = existingData.observations || [];
        }

        const patterns = detectMemoryLeakPatterns(
          observations,
          growthThresholdMb,
          growthThresholdPct,
        );

        const patternData = {
          detected_at: new Date().toISOString(),
          growth_threshold_mb: growthThresholdMb,
          growth_threshold_pct: growthThresholdPct,
          snapshot_count: observations.length,
          patterns,
        };
        fs.writeFileSync(
          path.join(stateDirectory(), "memory-patterns-mcp-server.json"),
          JSON.stringify(patternData, null, 2),
        );

        const validSnaps = observations.filter(
          (o) => o.type === "memory_snapshot" && o.usedBytes > 0,
        );
        return {
          content: [
            {
              type: "text",
              text: formatMemoryLeakReport(validSnaps, patterns, format),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error detecting memory leaks: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    }

    if (name === "detect_resource_failures") {
      const minOccurrences = args?.min_occurrences ?? 2;
      const format = args?.format || "text";
      const collectFresh = args?.collect_fresh !== false;

      let observations = [];
      let connection;

      try {
        const existingData = loadResourceFailures();
        observations = existingData.observations || [];

        if (collectFresh) {
          try {
            connection = await createChromeDevToolsClient();
            const newObservations = await collectResourceLoadFailures(
              connection.client,
            );
            if (Array.isArray(newObservations)) {
              observations = newObservations;
              saveResourceFailures(observations);
            }
          } catch (error) {
            throw error;
          } finally {
            if (connection) await closeChromeDevToolsClient(connection);
          }
        }

        const patterns = detectResourceLoadPatterns(
          observations,
          minOccurrences,
        );

        const patternData = {
          detected_at: new Date().toISOString(),
          min_occurrences: minOccurrences,
          observation_count: observations.length,
          patterns,
        };
        fs.writeFileSync(
          path.join(stateDirectory(), "resource-patterns-mcp-server.json"),
          JSON.stringify(patternData, null, 2),
        );

        return {
          content: [
            {
              type: "text",
              text: formatResourceFailureReport(patterns, format),
            },
          ],
        };
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Error detecting resource failures: ${error.message}`,
            },
          ],
          isError: true,
        };
      }
    }

    return {
      content: [
        {
          type: "text",
          text: `Unknown tool: ${name}`,
        },
      ],
      isError: true,
    };
  }

  return server;
}

/**
 * Start the MCP server
 */
async function main() {
  const server = await createServer();
  const transport = new StdioServerTransport();

  await server.connect(transport);

  console.error("Chrome DevTools Pattern Detector MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Server error:", error);
  process.exit(1);
});
