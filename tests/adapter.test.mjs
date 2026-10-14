import test from "node:test";
import assert from "node:assert/strict";
import {
  responseJSON,
  responseText,
  parseConsole,
  parseRequests,
  scopePage,
  collectConsoleObservations,
  collectFailedRequestObservations,
  collectNetworkObservations,
  collectResourceLoadFailures,
  collectWebVitalsObservations,
  collectMemorySnapshots,
} from "../mcp-integration.js";
const text = (t) => ({ content: [{ type: "text", text: t }] });
const json = (x) =>
  text(
    "Script ran on page and returned:\n```json\n" + JSON.stringify(x) + "\n```",
  );
const context = { url: "https://test.local/", pageId: 3, timeOrigin: 123 };
const client = (fn) => ({ context, callTool: fn });
test("parses current text, repetitions and multiline stack without interpreting stack as an error", () => {
  assert.deepEqual(
    parseConsole(
      "## Console messages\nmsgid=7 [error] same (1 args) [3 times]\n  at doThing (app.js:1)",
    ),
    [{ requestId: "7", level: "error", message: "same", count: 3 }],
  );
  assert.deepEqual(parseConsole("No console messages found."), []);
  assert.throws(() => parseConsole("New unknown format"), /incomplete/);
});
test("MCP error and malformed JSON are never empty successes", () => {
  assert.throws(
    () => responseJSON({ isError: true, ...text("missing pageId") }),
    /missing pageId/,
  );
  assert.throws(() => responseJSON(text("not JSON")), /incomplete/);
  assert.throws(() => responseText({ content: [] }), /no readable/);
});
test("selected page stays selected even when another tab comes later; explicit page wins", async () => {
  const calls = [];
  const raw = {
    callTool: async (q) => {
      calls.push(q);
      return q.name === "list_pages"
        ? text("1: https://first.test/ [selected]\n2: https://other.test/")
        : json({
            url:
              q.arguments.pageId === 1
                ? "https://first.test/"
                : "https://other.test/",
            timeOrigin: 1,
          });
    },
  };
  assert.equal((await scopePage(raw)).context.pageId, 1);
  assert.equal((await scopePage(raw, 2)).context.pageId, 2);
  await assert.rejects(() => scopePage(raw, 99), /matching/);
  assert.ok(!calls.some((q) => q.name === "select_page"));
});
test("navigation during collection rejects the observation", async () => {
  let checks = 0;
  const raw = {
    callTool: async (q) =>
      q.name === "list_pages"
        ? text("3: https://test.local/ [selected]")
        : q.name === "evaluate_script"
          ? json({
              url: ++checks === 1 ? context.url : "https://changed.test/",
              timeOrigin: checks,
            })
          : text("No console messages found."),
  };
  const scoped = await scopePage(raw);
  await assert.rejects(() => collectConsoleObservations(scoped), /navigated/);
});
test("paginated console records and stable IDs do not invent repeated observations", async () => {
  const c = client(async (q) =>
    text(
      `Showing 1-1 of 2 (Page ${q.arguments.pageIdx + 1} of 2).\nmsgid=${q.arguments.pageIdx + 1} [error] repeated (1 args)`,
    ),
  );
  const a = await collectConsoleObservations(c),
    b = await collectConsoleObservations(c);
  assert.equal(a.length, 2);
  assert.deepEqual(
    a.map((r) => r.id),
    b.map((r) => r.id),
  );
});
test("network records distinguish HTTP, transport failure, success and pending", () => {
  const rows = parseRequests(
    "reqid=1 GET https://x.test/ [failed - 404]\nreqid=2 POST https://x.test/a [failed - net::ERR_FAILED]\nreqid=3 GET https://x.test/b [success - 200]\nreqid=4 GET https://x.test/c [pending]",
  );
  assert.deepEqual(
    rows.map((r) => r.status),
    [404, 0, 200, null],
  );
  assert.equal(
    parseRequests(
      "reqid=5 GET https://x.test/ [503] [selected in the DevTools Network panel]",
    )[0].status,
    503,
  );
  assert.equal(
    parseRequests("reqid=6 GET https://x.test/ [net::ERR_FAILED]")[0].status,
    0,
  );
});
test("failures and resource checks use native records on pages with no injected globals", async () => {
  let args;
  const c = client(async (q) => {
    args = q.arguments;
    return text("reqid=1 GET https://x.test/missing [failed - Status: 404]");
  });
  assert.equal((await collectFailedRequestObservations(c))[0].status, 404);
  assert.equal(
    (await collectResourceLoadFailures(c))[0].type,
    "resource_failure",
  );
  assert.deepEqual(args.resourceTypes, ["image", "stylesheet", "script"]);
});
test("timing never invents an HTTP status or method", async () => {
  const rows = await collectNetworkObservations(
    client(async () =>
      json([
        {
          url: "https://x.test",
          duration: 3000,
          startTime: 1,
          initiatorType: "fetch",
        },
      ]),
    ),
  );
  assert.equal(rows[0].status, null);
  assert.equal(rows[0].method, "unknown");
});
test("unsupported memory and vitals are explicit errors", async () => {
  await assert.rejects(
    () => collectMemorySnapshots(client(async () => json(null))),
    /unsupported/,
  );
  await assert.rejects(
    () =>
      collectWebVitalsObservations(
        client(async () => json({ unsupported: true })),
      ),
    /unavailable/,
  );
});

test("exact URL selects a unique page and refuses ambiguity or mismatched IDs", async () => {
  const raw = {
    callTool: async (q) =>
      q.name === "list_pages"
        ? text(
            "1: Blank (about:blank) [selected]\n2: Site (https://site.test/)",
          )
        : json({
            url:
              q.arguments.pageId === 1 ? "about:blank" : "https://site.test/",
            timeOrigin: 1,
          }),
  };
  assert.equal(
    (await scopePage(raw, undefined, "https://site.test/")).context.pageId,
    2,
  );
  await assert.rejects(
    () => scopePage(raw, undefined, "https://missing.test/"),
    /exactly one/,
  );
  await assert.rejects(
    () => scopePage(raw, 1, "https://site.test/"),
    /does not match/,
  );
  const duplicates = {
    callTool: async (q) =>
      q.name === "list_pages"
        ? text("1: Site [selected]\n2: Site")
        : json({ url: "https://site.test/", timeOrigin: 1 }),
  };
  await assert.rejects(
    () => scopePage(duplicates, undefined, "https://site.test/"),
    /exactly one/,
  );
});
test("native list tools use their own preserved-record argument names", async () => {
  const c = client(async (q) => {
    if (q.name === "list_console_messages") {
      assert.equal(q.arguments.includePreservedMessages, false);
      assert.ok(!("includePreservedRequests" in q.arguments));
      return text("No console messages found.");
    }
    assert.equal(q.arguments.includePreservedRequests, false);
    assert.ok(!("includePreservedMessages" in q.arguments));
    return text("No requests found.");
  });
  await collectConsoleObservations(c);
  await collectFailedRequestObservations(c);
});
