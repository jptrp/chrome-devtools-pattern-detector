#!/usr/bin/env node

import { spawn } from "child_process";
import path from "path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function send(server, obj) {
  server.stdin.write(JSON.stringify(obj) + "\n");
}

function isTextToolResult(response) {
  if (
    !response ||
    response.error ||
    !response.result ||
    response.result.isError
  )
    return false;
  const content = response.result.content;
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content[0] &&
    content[0].type === "text" &&
    typeof content[0].text === "string"
  );
}

function hasAnyPhrase(text, phrases) {
  const lower = text.toLowerCase();
  return phrases.some((p) => lower.includes(p.toLowerCase()));
}

async function main() {
  const state = mkdtempSync(path.join(tmpdir(), "pattern-smoke-"));
  process.on("exit", () => rmSync(state, { recursive: true, force: true }));
  const serverPath = path.join(__dirname, "mcp-server.js");
  const server = spawn(process.execPath, [serverPath], {
    cwd: __dirname,
    env: { ...process.env, PATTERN_DETECTOR_STATE_DIR: state },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = [];
  let buffer = "";

  server.stdout.on("data", (chunk) => {
    buffer += chunk.toString();
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        responses.push(JSON.parse(trimmed));
      } catch {
        throw new Error("Non-JSON output on MCP stdout: " + trimmed);
      }
    }
  });

  server.stderr.on("data", () => {
    // ignore server logs
  });

  // MCP initialize
  send(server, {
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "smoke-test", version: "1.0.0" },
    },
  });

  // list tools
  send(server, {
    jsonrpc: "2.0",
    id: 2,
    method: "tools/list",
    params: {},
  });

  // call detect_console_patterns
  send(server, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: {
      name: "detect_console_patterns",
      arguments: {
        threshold: 3,
        format: "text",
        collect_fresh: false,
        page_url: "https://offline.test/",
      },
    },
  });

  // call detect_network_patterns
  send(server, {
    jsonrpc: "2.0",
    id: 4,
    method: "tools/call",
    params: {
      name: "detect_network_patterns",
      arguments: {
        threshold_ms: 2000,
        min_occurrences: 3,
        format: "text",
        collect_fresh: false,
        page_url: "https://offline.test/",
      },
    },
  });

  // call history
  send(server, {
    jsonrpc: "2.0",
    id: 5,
    method: "tools/call",
    params: {
      name: "get_pattern_history",
      arguments: { format: "text", page_url: "https://offline.test/" },
    },
  });

  // call detect_failed_requests
  send(server, {
    jsonrpc: "2.0",
    id: 6,
    method: "tools/call",
    params: {
      name: "detect_failed_requests",
      arguments: {
        min_occurrences: 2,
        format: "text",
        collect_fresh: false,
        page_url: "https://offline.test/",
      },
    },
  });

  // call detect_performance_degradation
  send(server, {
    jsonrpc: "2.0",
    id: 7,
    method: "tools/call",
    params: {
      name: "detect_performance_degradation",
      arguments: {
        format: "text",
        collect_fresh: false,
        page_url: "https://offline.test/",
      },
    },
  });

  // call detect_resource_failures
  send(server, {
    jsonrpc: "2.0",
    id: 8,
    method: "tools/call",
    params: {
      name: "detect_resource_failures",
      arguments: {
        min_occurrences: 2,
        format: "text",
        collect_fresh: false,
        page_url: "https://offline.test/",
      },
    },
  });

  // call detect_memory_leaks
  send(server, {
    jsonrpc: "2.0",
    id: 9,
    method: "tools/call",
    params: {
      name: "detect_memory_leaks",
      arguments: {
        growth_threshold_mb: 10,
        growth_threshold_pct: 20,
        format: "text",
        collect_fresh: false,
        page_url: "https://offline.test/",
      },
    },
  });

  await new Promise((r) => setTimeout(r, 1800));

  const byId = new Map(responses.filter((r) => r.id).map((r) => [r.id, r]));
  const failures = [];

  console.log("🧪 RPC Smoke Test Results");
  console.log("=========================");

  const init = byId.get(1);
  if (init?.result) {
    console.log("✅ initialize");
  } else {
    console.log("❌ initialize");
    failures.push("initialize failed or missing result");
  }

  const list = byId.get(2);
  if (list?.result?.tools) {
    const names = list.result.tools.map((t) => t.name);
    console.log(`✅ tools/list (${names.length} tools)`);
    console.log("   " + names.join(", "));

    const requiredTools = [
      "detect_console_patterns",
      "get_pattern_history",
      "detect_network_patterns",
      "detect_failed_requests",
      "detect_performance_degradation",
      "detect_resource_failures",
      "detect_memory_leaks",
    ];
    const missing = requiredTools.filter((tool) => !names.includes(tool));
    if (missing.length > 0) {
      failures.push(`tools/list missing required tools: ${missing.join(", ")}`);
    }
  } else {
    console.log("❌ tools/list");
    failures.push("tools/list failed or missing tools array");
  }

  const c1 = byId.get(3);
  if (isTextToolResult(c1)) {
    const text = c1.result.content[0].text;
    const looksValid = hasAnyPhrase(text, [
      "No observations available",
      "No repeated errors found",
      "repeated error patterns detected",
      "Pattern Detection Results",
    ]);
    if (looksValid) {
      console.log("✅ detect_console_patterns");
    } else {
      console.log("❌ detect_console_patterns unexpected response content");
      failures.push("detect_console_patterns returned unexpected text payload");
    }
  } else {
    console.log(`❌ detect_console_patterns ${c1?.error?.message || ""}`);
    failures.push(
      `detect_console_patterns failed: ${c1?.error?.message || "missing result"}`,
    );
  }

  const c2 = byId.get(4);
  if (isTextToolResult(c2)) {
    const text = c2.result.content[0].text;
    const looksValid = hasAnyPhrase(text, [
      "No network observations available",
      "No slow network request patterns detected",
      "slow network pattern",
      "DETECTED SLOW NETWORK PATTERNS",
    ]);
    if (looksValid) {
      console.log("✅ detect_network_patterns");
    } else {
      console.log("❌ detect_network_patterns unexpected response content");
      failures.push("detect_network_patterns returned unexpected text payload");
    }
  } else {
    console.log(`❌ detect_network_patterns ${c2?.error?.message || ""}`);
    failures.push(
      `detect_network_patterns failed: ${c2?.error?.message || "missing result"}`,
    );
  }

  const c3 = byId.get(5);
  if (isTextToolResult(c3)) {
    const text = c3.result.content[0].text;
    const looksValid = hasAnyPhrase(text, [
      "No pattern history available",
      "Last detection:",
    ]);
    if (looksValid) {
      console.log("✅ get_pattern_history");
    } else {
      console.log("❌ get_pattern_history unexpected response content");
      failures.push("get_pattern_history returned unexpected text payload");
    }
  } else {
    console.log(`❌ get_pattern_history ${c3?.error?.message || ""}`);
    failures.push(
      `get_pattern_history failed: ${c3?.error?.message || "missing result"}`,
    );
  }

  const c4 = byId.get(6);
  if (isTextToolResult(c4)) {
    const text = c4.result.content[0].text;
    const looksValid = hasAnyPhrase(text, [
      "No failed network request patterns detected",
      "DETECTED FAILED NETWORK REQUEST PATTERNS",
    ]);
    if (looksValid) {
      console.log("✅ detect_failed_requests");
    } else {
      console.log("❌ detect_failed_requests unexpected response content");
      failures.push("detect_failed_requests returned unexpected text payload");
    }
  } else {
    console.log(`❌ detect_failed_requests ${c4?.error?.message || ""}`);
    failures.push(
      `detect_failed_requests failed: ${c4?.error?.message || "missing result"}`,
    );
  }
  const c5 = byId.get(7);
  if (isTextToolResult(c5)) {
    const text = c5.result.content[0].text;
    const looksValid = hasAnyPhrase(text, [
      "No vitals data available",
      "No cached vitals data available",
      "Baseline established",
      "Baseline reset",
      "No performance degradation detected",
      "DETECTED PERFORMANCE DEGRADATION",
    ]);
    if (looksValid) {
      console.log("\u2705 detect_performance_degradation");
    } else {
      console.log(
        "\u274c detect_performance_degradation unexpected response content",
      );
      failures.push(
        "detect_performance_degradation returned unexpected text payload",
      );
    }
  } else {
    console.log(
      `\u274c detect_performance_degradation ${c5?.error?.message || ""}`,
    );
    failures.push(
      `detect_performance_degradation failed: ${c5?.error?.message || "missing result"}`,
    );
  }

  const c6 = byId.get(8);
  if (isTextToolResult(c6)) {
    const text = c6.result.content[0].text;
    const looksValid = hasAnyPhrase(text, [
      "No resource load failure patterns detected",
      "DETECTED RESOURCE LOAD FAILURES",
    ]);
    if (looksValid) {
      console.log("\u2705 detect_resource_failures");
    } else {
      console.log(
        "\u274c detect_resource_failures unexpected response content",
      );
      failures.push(
        "detect_resource_failures returned unexpected text payload",
      );
    }
  } else {
    console.log(`\u274c detect_resource_failures ${c6?.error?.message || ""}`);
    failures.push(
      `detect_resource_failures failed: ${c6?.error?.message || "missing result"}`,
    );
  }

  const c7 = byId.get(9);
  if (isTextToolResult(c7)) {
    const text = c7.result.content[0].text;
    const looksValid = hasAnyPhrase(text, [
      "No snapshots recorded yet",
      "No heap growth patterns detected",
      "DETECTED HEAP GROWTH",
    ]);
    if (looksValid) {
      console.log("\u2705 detect_memory_leaks");
    } else {
      console.log("\u274c detect_memory_leaks unexpected response content");
      failures.push("detect_memory_leaks returned unexpected text payload");
    }
  } else {
    console.log(`\u274c detect_memory_leaks ${c7?.error?.message || ""}`);
    failures.push(
      `detect_memory_leaks failed: ${c7?.error?.message || "missing result"}`,
    );
  }
  console.log("\nSummary");
  console.log("-------");
  if (failures.length === 0) {
    console.log("✅ All smoke checks passed");
  } else {
    console.log(`❌ ${failures.length} check(s) failed`);
    for (const failure of failures) {
      console.log(`   - ${failure}`);
    }
  }

  server.kill();

  if (failures.length > 0) {
    process.exit(1);
  }
}

main().catch((e) => {
  console.error("❌ Smoke test failed:", e.message);
  process.exit(1);
});
