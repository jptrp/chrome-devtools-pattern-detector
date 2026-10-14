#!/usr/bin/env node
/** Chrome DevTools adapter. Diagnostics belong on stderr, never MCP stdout. */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export async function createChromeDevToolsClient() {
  const browserUrl =
    process.env.PATTERN_DETECTOR_BROWSER_URL || "http://127.0.0.1:9222";
  const transport = new StdioClientTransport({
    command: "npx",
    args: [
      "-y",
      "chrome-devtools-mcp@1.10.1",
      "--browserUrl",
      browserUrl,
      "--no-usage-statistics",
      "--no-performance-crux",
    ],
  });
  const client = new Client(
    { name: "chrome-devtools-pattern-detector", version: "1.1.0" },
    { capabilities: {} },
  );
  try {
    await client.connect(transport);
    return { client, transport };
  } catch (error) {
    await transport.close();
    throw error;
  }
}
export async function closeChromeDevToolsClient({ client }) {
  await client.close();
}
export async function listAvailableTools(client) {
  return (await client.listTools()).tools;
}
export function responseText(result) {
  if (result?.isError)
    throw new Error(
      (result.content || [])
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n") || "DevTools tool failed",
    );
  const text = (result?.content || [])
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n");
  if (!text) throw new Error("DevTools returned no readable response");
  return text;
}
export function responseJSON(result) {
  const text = responseText(result);
  const fence = text.match(/```(?:json)?\s*\n([\s\S]*?)\n```/);
  try {
    let value = JSON.parse(fence ? fence[1] : text);
    if (typeof value === "string") value = JSON.parse(value);
    return value;
  } catch {
    throw new Error(
      "Unrecognized DevTools JSON response; inspection incomplete",
    );
  }
}
export async function scopePage(client, pageId, pageUrl) {
  const text = responseText(
    await client.callTool({ name: "list_pages", arguments: {} }),
  );
  const pages = text
    .split("\n")
    .map((line) => line.match(/^\s*(\d+):\s+(.+?)(\s+\[selected\])?\s*$/))
    .filter(Boolean)
    .map((m) => ({ id: Number(m[1]), url: m[2], selected: !!m[3] }));
  let urlMatches = [];
  if (pageUrl !== undefined) {
    for (const candidate of pages) {
      const meta = responseJSON(
        await client.callTool({
          name: "evaluate_script",
          arguments: {
            pageId: candidate.id,
            function:
              "() => ({url:location.href,timeOrigin:performance.timeOrigin})",
          },
        }),
      );
      if (meta.url === pageUrl) urlMatches.push(candidate);
    }
    if (pageId === undefined && urlMatches.length !== 1)
      throw new Error(
        "page_url must match exactly one open page; use page_id to disambiguate",
      );
  }
  const page =
    pageId !== undefined
      ? pages.find((p) => p.id === pageId)
      : pageUrl !== undefined
        ? urlMatches[0]
        : pages.find((p) => p.selected);
  if (!page)
    throw new Error(
      "No matching selected page. Supply page_id from Chrome DevTools list_pages.",
    );
  const scoped = {
    close: () => client.close(),
    callTool: async ({ name, arguments: args = {} }) => {
      const result = await client.callTool({
        name,
        arguments: { ...args, pageId: page.id },
      });
      if (scoped.context) {
        const current = responseJSON(
          await client.callTool({
            name: "evaluate_script",
            arguments: {
              pageId: page.id,
              function:
                "() => ({url:location.href,timeOrigin:performance.timeOrigin})",
            },
          }),
        );
        if (
          current.url !== scoped.context.url ||
          current.timeOrigin !== scoped.context.timeOrigin
        )
          throw new Error("Page navigated during collection; retry inspection");
      }
      return result;
    },
  };
  const meta = responseJSON(
    await scoped.callTool({
      name: "evaluate_script",
      arguments: {
        function:
          "() => ({url:location.href,timeOrigin:performance.timeOrigin})",
      },
    }),
  );
  if (pageUrl !== undefined && meta.url !== pageUrl)
    throw new Error("page_id does not match page_url");
  if (!meta?.url || !Number.isFinite(meta.timeOrigin))
    throw new Error("Cannot establish page identity");
  scoped.context = { pageId: page.id, ...meta };
  return scoped;
}
async function evaluate(client, fn) {
  return responseJSON(
    await client.callTool({
      name: "evaluate_script",
      arguments: { function: fn },
    }),
  );
}
function stamp(client, id) {
  return {
    id: `${client.context.timeOrigin}:${id}`,
    pageUrl: client.context.url,
    timestamp: new Date().toISOString(),
  };
}
async function listRows(client, name, args, parse) {
  const rows = [];
  for (let pageIdx = 0; pageIdx < 100; pageIdx++) {
    const text = responseText(
      await client.callTool({
        name,
        arguments: {
          ...args,
          pageIdx,
          pageSize: 100,
          ...(name === "list_console_messages"
            ? { includePreservedMessages: false }
            : { includePreservedRequests: false }),
        },
      }),
    );
    rows.push(...parse(text));
    const page = text.match(/Page\s+(\d+)\s+of\s+(\d+)/i);
    if (!page || Number(page[1]) >= Number(page[2])) return rows;
  }
  throw new Error("DevTools pagination limit exceeded; inspection incomplete");
}
export function parseConsole(text) {
  if (/No console messages/i.test(text)) return [];
  const rows = [];
  for (const line of text.split("\n")) {
    const m = line.match(
      /^msgid=(\d+)\s+\[(\w+)\]\s+([\s\S]*?)\s+\(\d+ args\)(?:\s+\[(\d+) times\])?$/,
    );
    if (m)
      rows.push({
        requestId: m[1],
        level: m[2],
        message: m[3],
        count: Number(m[4] || 1),
      });
    else if (/^msgid=/.test(line))
      throw new Error("Unrecognized console record");
  }
  if (!rows.length)
    throw new Error("Unrecognized console response; inspection incomplete");
  return rows;
}
export async function collectConsoleObservations(client) {
  const rows = await listRows(
    client,
    "list_console_messages",
    { types: ["error"] },
    parseConsole,
  );
  return rows
    .filter((r) => r.level === "error")
    .flatMap((r) => {
      if (r.count > 10000) throw new Error("Console repetition limit exceeded");
      return Array.from({ length: r.count }, (_, i) => ({
        type: "console_error",
        message: r.message,
        url: client.context.url,
        ...stamp(client, `${r.requestId}:${i}`),
      }));
    });
}
export function parseRequests(text) {
  if (/No requests|No network requests/i.test(text)) return [];
  const rows = [];
  for (const line of text.split("\n")) {
    const m = line.match(
      /^reqid=(\d+)\s+(\S+)\s+(\S+)\s+\[([^\]]+)\](?:\s+\[selected in the DevTools Network panel\])?$/,
    );
    if (m) {
      const code = m[4].match(/(?:^|code:\s*|status:\s*|-\s*)(\d{3})(?:$|\b)/i);
      rows.push({
        requestId: m[1],
        method: m[2],
        url: m[3],
        status: code
          ? Number(code[1])
          : /failed|net::ERR_/i.test(m[4])
            ? 0
            : null,
        error: code ? null : m[4],
      });
    } else if (/^reqid=/.test(line))
      throw new Error("Unrecognized network record");
  }
  if (!rows.length)
    throw new Error("Unrecognized network response; inspection incomplete");
  return rows;
}
export async function collectFailedRequestObservations(client) {
  const rows = await listRows(
    client,
    "list_network_requests",
    {},
    parseRequests,
  );
  return rows
    .filter((r) => r.status === 0 || r.status >= 400)
    .map((r) => ({
      ...r,
      type: "failed_request",
      ...stamp(client, r.requestId),
    }));
}
export async function collectNetworkObservations(client) {
  const rows = await evaluate(
    client,
    "() => performance.getEntriesByType('resource').map(e=>({url:e.name,duration:e.duration,startTime:e.startTime,initiatorType:e.initiatorType}))",
  );
  if (!Array.isArray(rows)) throw new Error("Resource timing unavailable");
  return rows.map((r, i) => {
    if (typeof r.url !== "string" || !Number.isFinite(r.duration))
      throw new Error("Invalid resource timing");
    return {
      ...r,
      type: "network_request",
      method: "unknown",
      status: null,
      ...stamp(client, `timing:${r.startTime}:${i}`),
    };
  });
}
export async function collectResourceLoadFailures(client) {
  // DevTools resource-type filter avoids guessing type from a file extension.
  const rows = await listRows(
    client,
    "list_network_requests",
    { resourceTypes: ["image", "stylesheet", "script"] },
    parseRequests,
  );
  return rows
    .filter((r) => r.status === 0 || r.status >= 400)
    .map((r) => ({
      ...r,
      type: "resource_failure",
      tagName: "RESOURCE",
      ...stamp(client, r.requestId),
    }));
}
export async function collectWebVitalsObservations(client) {
  const result = await evaluate(
    client,
    `() => {
    const key='__chromePatternDetectorVitalsV1';
    if(!window[key]) {
      if(typeof PerformanceObserver==='undefined')return {unsupported:true};
      const data={lcp:null,fcp:null,cls:null,ttfb:null,coverage:'Buffered entries plus observations since first inspection; earlier evicted entries may be missing.'};
      const supported=PerformanceObserver.supportedEntryTypes||[];
      const observers=[];let start=0,last=0,total=0;
      for(const type of ['largest-contentful-paint','layout-shift']) {
        if(!supported.includes(type))continue;
        if(type==='layout-shift')data.cls=0;
        const observer=new PerformanceObserver(list=>{for(const entry of list.getEntries()){
          if(type==='largest-contentful-paint')data.lcp=entry.startTime;
          else if(!entry.hadRecentInput){if(!start||entry.startTime-last>1000||entry.startTime-start>5000){start=entry.startTime;total=0;}last=entry.startTime;total+=entry.value;data.cls=Math.max(data.cls,total);}
        }});observer.observe({type,buffered:true});observers.push(observer);
      }
      window[key]={data,observers};
    }
    return new Promise(resolve=>setTimeout(()=>{
      const data=window[key].data;
      data.fcp=performance.getEntriesByName('first-contentful-paint')[0]?.startTime??null;
      const nav=performance.getEntriesByType('navigation')[0];data.ttfb=nav?nav.responseStart-nav.startTime:null;
      resolve({...data,url:location.href,timestamp:new Date().toISOString()});
    },50));
  }`,
  );
  if (
    result?.unsupported ||
    !result ||
    [result.lcp, result.fcp, result.cls].every((v) => v === null)
  )
    throw new Error("Performance metrics unavailable on this page");
  return result;
}
export async function collectMemorySnapshots(client) {
  const result = await evaluate(
    client,
    `() => {
    if(!performance.memory || !Number.isFinite(performance.memory.usedJSHeapSize))return null;
    return {type:'memory_snapshot',usedBytes:performance.memory.usedJSHeapSize,totalBytes:performance.memory.totalJSHeapSize,timestamp:new Date().toISOString(),timeOrigin:performance.timeOrigin};
  }`,
  );
  if (!result)
    throw new Error(
      "Heap sampling unsupported in this browser. No memory conclusion is available.",
    );
  return [{ ...result, pageUrl: client.context.url }];
}
