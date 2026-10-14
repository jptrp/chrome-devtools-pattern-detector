import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  createChromeDevToolsClient,
  scopePage,
  collectConsoleObservations,
  collectFailedRequestObservations,
  collectResourceLoadFailures,
  collectNetworkObservations,
} from "../mcp-integration.js";
const temp = mkdtempSync(path.join(tmpdir(), "pattern-live-"));
let browser, chrome, detector;
const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.url.startsWith("/missing")) {
    res.writeHead(404);
    res.end("missing");
    return;
  }
  res.setHeader("Content-Type", "text/html");
  res.end(
    "<!doctype html><title>Ordinary fixture</title><h1>Ordinary local website</h1><p>No detector globals or instrumentation.</p>",
  );
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const binary =
    process.env.CHROME_PATH ||
    (process.platform === "darwin"
      ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
      : "google-chrome");
  browser = spawn(
    binary,
    [
      "--headless=new",
      "--remote-debugging-port=0",
      `--user-data-dir=${temp}/chrome`,
      "--no-first-run",
      "--no-default-browser-check",
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  browser.on("error", (e) => console.error(e));
  for (
    let i = 0;
    i < 200 && !existsSync(temp + "/chrome/DevToolsActivePort");
    i++
  )
    await delay(100);
  const port = readFileSync(temp + "/chrome/DevToolsActivePort", "utf8").split(
    "\n",
  )[0];
  process.env.PATTERN_DETECTOR_BROWSER_URL = `http://127.0.0.1:${port}`;
  chrome = await createChromeDevToolsClient();
  const opened = await chrome.client.callTool({
    name: "new_page",
    arguments: { url: url + "/a" },
  });
  console.error("Opened fixture:", JSON.stringify(opened));
  let page = await scopePage(chrome.client);
  await page.callTool({
    name: "evaluate_script",
    arguments: {
      function: `async () => {
   for(let i=0;i<3;i++)console.error('fixture repeated failure');
   for(let i=0;i<3;i++)await fetch('/missing-api');
   for(let i=0;i<2;i++)await new Promise(resolve=>{const el=document.createElement('script');el.src='/missing.js';el.onerror=resolve;document.body.append(el);});
   return true;
 }`,
    },
  });
  const consoleObs = await collectConsoleObservations(page);
  const failed = await collectFailedRequestObservations(page);
  const resources = await collectResourceLoadFailures(page);
  const timing = await collectNetworkObservations(page);
  assert.equal(
    consoleObs.filter((r) => r.message === "fixture repeated failure").length,
    3,
  );
  assert.equal(
    failed.filter((r) => r.url.endsWith("/missing-api") && r.status === 404)
      .length,
    3,
  );
  assert.equal(
    resources.filter((r) => r.url.endsWith("/missing.js")).length,
    2,
  );
  assert.ok(timing.length > 0);
  console.log(
    "PASS native console, failed requests, broken scripts and resource timing on ordinary website",
  );
  detector = new Client({ name: "release-live-test", version: "1" });
  await detector.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["mcp-server.js"],
      env: { ...process.env, PATTERN_DETECTOR_STATE_DIR: temp + "/state" },
    }),
  );
  const call = async (name, args = {}) => {
    const r = await detector.callTool({
      name,
      arguments: { page_url: url + "/a", ...args },
    });
    assert.ok(!r.isError, JSON.stringify(r));
    return r;
  };
  await call("detect_console_patterns", { format: "json" });
  await page.callTool({
    name: "evaluate_script",
    arguments: {
      function: `async () => {
   for(let i=0;i<3;i++)console.error('fixture repeated failure');
   for(let i=0;i<3;i++)await fetch('/missing-api');
   for(let i=0;i<2;i++)await new Promise(resolve=>{const el=document.createElement('script');el.src='/missing.js';el.onerror=resolve;document.body.append(el);});
   return true;
 }`,
    },
  });
  await delay(250); // Allow asynchronous CDP event delivery before inspecting.
  const first = await call("detect_console_patterns", { format: "json" });
  const second = await call("detect_console_patterns", { format: "json" });
  assert.deepEqual(
    JSON.parse(first.content[0].text).map((p) => p.count),
    JSON.parse(second.content[0].text).map((p) => p.count),
  );
  assert.ok(JSON.parse(first.content[0].text).some((p) => p.count === 3));
  const network = await call("detect_network_patterns", {
    threshold_ms: 0,
    min_occurrences: 1,
    format: "json",
  });
  assert.ok(JSON.parse(network.content[0].text).length > 0);
  assert.match((await call("detect_failed_requests")).content[0].text, /404/);
  assert.match(
    (await call("detect_resource_failures")).content[0].text,
    /missing.js/,
  );
  assert.match(
    (await call("detect_performance_degradation")).content[0].text,
    /Baseline established/,
  );
  assert.match(
    (await call("detect_performance_degradation")).content[0].text,
    /Baseline|performance/,
  );
  const initialHeap = JSON.parse(
    (await call("detect_memory_leaks", { format: "json" })).content[0].text,
  );
  assert.equal(initialHeap.snapshots.length, 1);
  const laterHeap = JSON.parse(
    (await call("detect_memory_leaks", { format: "json" })).content[0].text,
  );
  assert.equal(laterHeap.snapshots.length, 2);
  const history = await call("get_pattern_history");
  assert.match(history.content[0].text, /Last detection/);
  assert.ok(
    JSON.parse(
      (await call("get_pattern_history", { format: "json" })).content[0].text,
    ).patterns.length > 0,
  );
  const reset = await call("detect_performance_degradation", {
    reset_baseline: true,
    format: "json",
  });
  assert.equal(JSON.parse(reset.content[0].text).action, "Baseline reset");
  const cached = await call("detect_console_patterns", {
    collect_fresh: false,
    page_url: url + "/a",
  });
  assert.match(cached.content[0].text, /Cached observations/);
  const unscoped = await detector.callTool({
    name: "detect_console_patterns",
    arguments: { collect_fresh: false },
  });
  assert.equal(unscoped.isError, true);
  const invalid = await detector.callTool({
    name: "detect_console_patterns",
    arguments: { threshold: -1 },
  });
  assert.equal(invalid.isError, true);
  const missing = await detector.callTool({
    name: "detect_console_patterns",
    arguments: { page_id: 99999 },
  });
  assert.equal(missing.isError, true);
  await chrome.client.callTool({
    name: "navigate_page",
    arguments: { pageId: page.context.pageId, url: url + "/b" },
  });
  assert.match(
    (await call("detect_performance_degradation", { page_url: url + "/b" }))
      .content[0].text,
    /Baseline established/,
  );
  const resetHeap = JSON.parse(
    (
      await call("detect_memory_leaks", {
        page_url: url + "/b",
        format: "json",
      })
    ).content[0].text,
  );
  assert.equal(resetHeap.snapshots.length, 1);
  const cleared = await call("detect_console_patterns", {
    format: "json",
    page_url: url + "/b",
  });
  assert.deepEqual(JSON.parse(cleared.content[0].text), []);
  console.log(
    "PASS MCP fresh inspection, stable counts, page-isolated baselines, cache labeling, missing-page errors and navigation clearing",
  );
} finally {
  if (detector) await detector.close();
  if (chrome) await chrome.client.close();
  if (browser) {
    browser.kill();
    await new Promise((resolve) => {
      browser.once("exit", resolve);
      setTimeout(resolve, 3000);
    });
  }
  await new Promise((resolve) => server.close(resolve));
  rmSync(temp, { recursive: true, force: true });
}
