#!/usr/bin/env node

/**
 * Chrome DevTools MCP Integration
 * Connects to Chrome DevTools MCP server and collects console observations
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { spawn } from 'child_process';

/**
 * Start Chrome DevTools MCP server and create client connection
 */
export async function createChromeDevToolsClient() {
  console.log('Starting Chrome DevTools MCP server...');

  // Check if Chrome is running with remote debugging port; if so, connect to it.
  // Otherwise fall back to letting chrome-devtools-mcp spawn its own Chrome.
  let extraArgs = [];
  try {
    const res = await fetch('http://127.0.0.1:9222/json/version', { signal: AbortSignal.timeout(500) });
    if (res.ok) extraArgs = ['--browserUrl', 'http://127.0.0.1:9222'];
  } catch { /* port not open, use default */ }

  const mcpArgs = ['-y', 'chrome-devtools-mcp@latest', ...extraArgs];

  // StdioClientTransport manages the subprocess internally.
  const transport = new StdioClientTransport({
    command: 'npx',
    args: mcpArgs,
  });

  const client = new Client({
    name: 'chrome-devtools-pattern-detector',
    version: '1.0.0',
  }, {
    capabilities: {}
  });

  await client.connect(transport);

  console.log('✅ Connected to Chrome DevTools MCP server\n');

  // transport IS the subprocess; no separate serverProcess needed.
  return { client, serverProcess: null, transport };
}

/**
 * Collect console message observations from Chrome DevTools MCP
 */
export async function collectConsoleObservations(client) {
  console.log('Fetching console messages from Chrome DevTools MCP...');
  
  try {
    // Call the list_console_messages tool
    const result = await client.callTool({
      name: 'list_console_messages',
      arguments: {
        types: ['error'], // Only collect error messages
        includePreservedMessages: true // Get messages from last 3 navigations
      }
    });
    
    // Parse the response
    const observations = parseConsoleMessages(result);
    
    console.log(`Collected ${observations.length} console error observations\n`);
    
    return observations;
    
  } catch (error) {
    console.error('Error collecting console observations:', error.message);
    
    // Check if it's a tool not available error
    if (error.message.includes('Tool not found') || error.message.includes('list_console_messages')) {
      console.log('\n⚠️  The list_console_messages tool is not available.');
      console.log('This likely means:');
      console.log('  1. Chrome DevTools MCP server is running but no browser page is selected');
      console.log('  2. The server needs a browser instance to inspect');
      console.log('\nTo use this integration:');
      console.log('  1. Start Chrome DevTools MCP in another terminal: npx -y chrome-devtools-mcp@latest');
      console.log('  2. Open a browser page (the server will launch Chrome)');
      console.log('  3. Run this detector again to collect real console messages');
      console.log('\nFalling back to sample data for now...\n');
    }
    
    return null;
  }
}

/**
 * Parse MCP tool response into observation format
 */
function parseConsoleMessages(result) {
  const observations = [];
  
  // The result structure depends on Chrome DevTools MCP's response format
  // This is a placeholder - we'll need to inspect the actual response
  if (result.content && Array.isArray(result.content)) {
    for (const content of result.content) {
      if (content.type === 'text') {
        // Parse the text content for console messages
        // Format will depend on how Chrome DevTools MCP structures the response
        try {
          const messages = JSON.parse(content.text);
          
          if (Array.isArray(messages)) {
            for (const msg of messages) {
              observations.push({
                type: 'console_error',
                message: msg.text || msg.message || String(msg),
                timestamp: new Date().toISOString(),
                url: msg.url || msg.source || 'unknown'
              });
            }
          }
        } catch (e) {
          // If it's not JSON, treat the whole text as a message description
          console.log('Note: Response is not JSON format, treating as text');
        }
      }
    }
  }
  
  return observations;
}

/**
 * Collect network request observations from Chrome DevTools MCP.
 *
 * Strategy: use evaluate_script to pull Resource Timing API data directly
 * from inside the page. This gives real duration values that list_network_requests
 * does not expose (NetworkRequestConcise has no timing field).
 */
export async function collectNetworkObservations(client) {
  console.log('Collecting network timing via Resource Timing API (evaluate)...');

  // Select the most relevant page (last non-blank page).
  // chrome-devtools-mcp defaults to about:blank when connected via --browserUrl;
  // we must explicitly select the target page before evaluate_script runs.
  try {
    const pagesResult = await client.callTool({ name: 'list_pages', arguments: {} });
    const pagesText = pagesResult?.content?.[0]?.text ?? '';
    // Parse lines like "2: file:///…/test-page.html [selected]"
    const pageLines = pagesText.split('\n').map(l => l.trim()).filter(l => /^\d+:/.test(l));
    const nonBlank = pageLines.filter(l => !l.includes('about:blank'));
    if (nonBlank.length > 0) {
      const idMatch = nonBlank[nonBlank.length - 1].match(/^(\d+):/);
      if (idMatch) {
        await client.callTool({ name: 'select_page', arguments: { pageId: Number(idMatch[1]) } });
      }
    }
  } catch {
    // If list_pages/select_page fail, continue anyway — may already be on right page
  }

  // Attempt 1: Resource Timing API via evaluate_script
  // evaluate_script auto-serializes the return value as JSON — no JSON.stringify needed.
  try {
    const result = await client.callTool({
      name: 'evaluate_script',
      arguments: {
        function: `() => performance.getEntriesByType('resource').map(e => ({
          url: e.name,
          duration: Math.round(e.duration),
          type: e.initiatorType,
          startTime: Math.round(e.startTime),
        }))`,
      },
    });

    const observations = parseResourceTimingResult(result);
    if (observations && observations.length > 0) {
      console.log(`Collected ${observations.length} network timing observations\n`);
      return observations;
    }
    console.log('No resource timing entries returned from page.\n');
    return [];
  } catch (evaluateError) {
    // evaluate_script not available — fall back to list_network_requests
    console.log(`evaluate_script unavailable (${evaluateError.message}), falling back to list_network_requests...`);
  }

  // Attempt 2: list_network_requests fallback (no duration, detection stays quiet)
  try {
    const result = await client.callTool({
      name: 'list_network_requests',
      arguments: {},
    });
    const observations = parseNetworkRequests(result);
    console.log(`Collected ${observations.length} network request observations (no timing data)\n`);
    return observations;
  } catch (error) {
    if (error.message.includes('Tool not found') || error.message.includes('list_network_requests')) {
      console.log('\n⚠️  No network tools available — Chrome DevTools MCP needs a browser instance.');
      console.log('Open test-page.html in Chrome, then run again.\n');
    } else {
      console.error('Error collecting network observations:', error.message);
    }
    return null;
  }
}

/**
 * Parse Resource Timing API result from evaluate_script response.
 * evaluate_script auto-serializes the return value, so content.text may be
 * a JSON array directly or a JSON string (double-encoded). Handle both.
 */
function parseResourceTimingResult(result) {
  const observations = [];

  if (!result?.content || !Array.isArray(result.content)) return observations;

  for (const content of result.content) {
    if (content.type !== 'text') continue;
    try {
      // evaluate_script wraps the return value in a markdown code fence:
      // "Script ran on page and returned:\n```json\n[...]\n```"
      // Extract the JSON payload from inside the code fence.
      let text = content.text;
      const fenceMatch = text.match(/```(?:json)?\n([\s\S]*?)\n```/);
      if (fenceMatch) text = fenceMatch[1];

      let entries = JSON.parse(text);
      // Handle double-encoded case: if the result is a string, parse again
      if (typeof entries === 'string') entries = JSON.parse(entries);
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (typeof entry.url !== 'string' || typeof entry.duration !== 'number') continue;
        observations.push({
          type: 'network_request',
          method: 'GET',
          url: entry.url,
          status: '200', // Resource Timing API doesn't expose status; assume success
          duration: entry.duration,
          initiatorType: entry.type || 'other',
          startTime: entry.startTime || 0,
          timestamp: new Date().toISOString(),
        });
      }
    } catch {
      // non-JSON evaluate output — skip
    }
  }

  return observations;
}

/**
 * Parse network requests from list_network_requests MCP tool response.
 * Note: duration will be 0 for all requests (no timing data in response).
 */
function parseNetworkRequests(result) {
  const observations = [];

  if (!result?.content || !Array.isArray(result.content)) return observations;

  for (const content of result.content) {
    if (content.type !== 'text') continue;
    try {
      const data = JSON.parse(content.text);
      if (data.networkRequests && Array.isArray(data.networkRequests)) {
        for (const req of data.networkRequests) {
          observations.push({
            type: 'network_request',
            method: req.method || 'GET',
            url: req.url,
            status: req.status || 'unknown',
            duration: 0, // list_network_requests returns no timing data
            timestamp: new Date().toISOString(),
            requestId: req.requestId,
          });
        }
      }
    } catch {
      // non-JSON response — skip
    }
  }

  return observations;
}

/**
 * List available tools from Chrome DevTools MCP
 */
export async function listAvailableTools(client) {
  try {
    const tools = await client.listTools();
    
    console.log('Available Chrome DevTools MCP tools:');
    console.log('═══════════════════════════════════════\n');
    
    if (tools.tools && Array.isArray(tools.tools)) {
      tools.tools.forEach(tool => {
        console.log(`📦 ${tool.name}`);
        if (tool.description) {
          console.log(`   ${tool.description}`);
        }
        console.log();
      });
    }
    
    return tools.tools || [];
    
  } catch (error) {
    console.error('Error listing tools:', error.message);
    return [];
  }
}

/**
 * Collect failed network request observations from Chrome DevTools MCP.
 *
 * Reads window.__networkLog which is populated by the fetch interceptor
 * injected into the test page. Filters for responses with HTTP status ≥ 400.
 *
 * Strategy: evaluate_script → window.__networkLog (populated by page fetch interceptor)
 */
export async function collectFailedRequestObservations(client) {
  console.log('Collecting failed network requests via window.__networkLog (evaluate)...');

  // Select the most relevant page (same logic as Pattern #2)
  try {
    const pagesResult = await client.callTool({ name: 'list_pages', arguments: {} });
    const pagesText = pagesResult?.content?.[0]?.text ?? '';
    const pageLines = pagesText.split('\n').map(l => l.trim()).filter(l => /^\d+:/.test(l));
    const nonBlank = pageLines.filter(l => !l.includes('about:blank'));
    if (nonBlank.length > 0) {
      const idMatch = nonBlank[nonBlank.length - 1].match(/^(\d+):/);
      if (idMatch) {
        await client.callTool({ name: 'select_page', arguments: { pageId: Number(idMatch[1]) } });
      }
    }
  } catch {
    // Continue if page selection fails
  }

  try {
    const result = await client.callTool({
      name: 'evaluate_script',
      arguments: {
        function: `() => (window.__networkLog || []).filter(e => e.status >= 400 || e.status === 0)`,
      },
    });

    const observations = parseFailedRequestResult(result);
    if (observations && observations.length > 0) {
      console.log(`Collected ${observations.length} failed request observations\n`);
      return observations;
    }
    console.log('No failed request entries found in window.__networkLog.\n');
    return [];
  } catch (err) {
    console.error('Error collecting failed request observations:', err.message);
    return null;
  }
}

/**
 * Parse failed request results from evaluate_script response.
 * Extracts JSON from markdown code fence: "Script ran on page...\n```json\n[...]\n```"
 */
function parseFailedRequestResult(result) {
  const observations = [];

  if (!result?.content || !Array.isArray(result.content)) return observations;

  for (const content of result.content) {
    if (content.type !== 'text') continue;
    try {
      let text = content.text;
      const fenceMatch = text.match(/```(?:json)?\n([\s\S]*?)\n```/);
      if (fenceMatch) text = fenceMatch[1];

      let entries = JSON.parse(text);
      if (typeof entries === 'string') entries = JSON.parse(entries);
      if (!Array.isArray(entries)) continue;

      for (const entry of entries) {
        if (typeof entry.url !== 'string') continue;
        observations.push({
          type: 'failed_request',
          method: entry.method || 'GET',
          url: entry.url,
          status: entry.status ?? 0,
          duration: entry.duration || 0,
          error: entry.error || null,
          timestamp: entry.timestamp || new Date().toISOString(),
        });
      }
    } catch {
      // non-JSON output — skip
    }
  }

  return observations;
}

/**
 * Collect memory snapshots from the page via window.__memorySnapshots.
 *
 * Strategy: evaluate_script reads window.__memorySnapshots populated by
 * window.__recordMemorySnapshot() calls triggered by the user in test-page.html.
 * Returns array of { usedBytes, totalBytes, timestamp }.
 */
export async function collectMemorySnapshots(client) {
  console.log('Collecting memory snapshots via window.__memorySnapshots (evaluate)...');

  // Select the most relevant page (same logic as other collectors)
  try {
    const pagesResult = await client.callTool({ name: 'list_pages', arguments: {} });
    const pagesText = pagesResult?.content?.[0]?.text ?? '';
    const pageLines = pagesText.split('\n').map(l => l.trim()).filter(l => /^\d+:/.test(l));
    const nonBlank = pageLines.filter(l => !l.includes('about:blank'));
    if (nonBlank.length > 0) {
      const idMatch = nonBlank[nonBlank.length - 1].match(/^(\d+):/);
      if (idMatch) {
        await client.callTool({ name: 'select_page', arguments: { pageId: Number(idMatch[1]) } });
      }
    }
  } catch {
    // Continue if page selection fails
  }

  try {
    const result = await client.callTool({
      name: 'evaluate_script',
      arguments: {
        function: `() => (window.__memorySnapshots || [])`,
      },
    });

    const observations = parseMemorySnapshotResult(result);
    if (observations && observations.length > 0) {
      console.log(`Collected ${observations.length} memory snapshot observations\n`);
    } else {
      console.log('No memory snapshots found in window.__memorySnapshots.\n');
    }
    return observations;
  } catch (err) {
    console.error('Error collecting memory snapshots:', err.message);
    return null;
  }
}

/**
 * Parse memory snapshot results from evaluate_script response.
 */
function parseMemorySnapshotResult(result) {
  const observations = [];

  if (!result?.content || !Array.isArray(result.content)) return observations;

  for (const content of result.content) {
    if (content.type !== 'text') continue;
    try {
      let text = content.text;
      const fenceMatch = text.match(/```(?:json)?\n([\s\S]*?)\n```/);
      if (fenceMatch) text = fenceMatch[1];
      let entries = JSON.parse(text);
      if (typeof entries === 'string') entries = JSON.parse(entries);
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (typeof entry.usedBytes !== 'number') continue;
        observations.push({
          type: 'memory_snapshot',
          usedBytes: entry.usedBytes,
          totalBytes: entry.totalBytes || 0,
          allocatedMb: typeof entry.allocatedMb === 'number' ? entry.allocatedMb : 0,
          timestamp: entry.timestamp || new Date().toISOString(),
        });
      }
    } catch {
      // non-JSON — skip
    }
  }

  return observations;
}

/**
 * Collect resource load failures from the page via window.__resourceErrors.
 *
 * Strategy: evaluate_script reads window.__resourceErrors populated by a
 * capturing-phase 'error' event listener installed at page load. Catches
 * failed <img>, <link rel="stylesheet">, and <script> loads.
 */
export async function collectResourceLoadFailures(client) {
  console.log('Collecting resource load failures via window.__resourceErrors (evaluate)...');

  // Select the most relevant page (same logic as other collectors)
  try {
    const pagesResult = await client.callTool({ name: 'list_pages', arguments: {} });
    const pagesText = pagesResult?.content?.[0]?.text ?? '';
    const pageLines = pagesText.split('\n').map(l => l.trim()).filter(l => /^\d+:/.test(l));
    const nonBlank = pageLines.filter(l => !l.includes('about:blank'));
    if (nonBlank.length > 0) {
      const idMatch = nonBlank[nonBlank.length - 1].match(/^(\d+):/);
      if (idMatch) {
        await client.callTool({ name: 'select_page', arguments: { pageId: Number(idMatch[1]) } });
      }
    }
  } catch {
    // Continue if page selection fails
  }

  try {
    const result = await client.callTool({
      name: 'evaluate_script',
      arguments: {
        function: `() => (window.__resourceErrors || [])`,
      },
    });

    const observations = parseResourceFailureResult(result);
    if (observations && observations.length > 0) {
      console.log(`Collected ${observations.length} resource failure observations\n`);
    } else {
      console.log('No resource failure entries found in window.__resourceErrors.\n');
    }
    return observations;
  } catch (err) {
    console.error('Error collecting resource load failures:', err.message);
    return null;
  }
}

/**
 * Parse resource failure results from evaluate_script response.
 */
function parseResourceFailureResult(result) {
  const observations = [];

  if (!result?.content || !Array.isArray(result.content)) return observations;

  for (const content of result.content) {
    if (content.type !== 'text') continue;
    try {
      let text = content.text;
      const fenceMatch = text.match(/```(?:json)?\n([\s\S]*?)\n```/);
      if (fenceMatch) text = fenceMatch[1];
      let entries = JSON.parse(text);
      if (typeof entries === 'string') entries = JSON.parse(entries);
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (typeof entry.url !== 'string') continue;
        observations.push({
          type: 'resource_failure',
          url: entry.url,
          tagName: entry.tagName || 'UNKNOWN',
          timestamp: entry.timestamp || new Date().toISOString(),
        });
      }
    } catch {
      // non-JSON — skip
    }
  }

  return observations;
}

/**
 * Collect Core Web Vitals from the page via window.__webVitals.
 *
 * Strategy: evaluate_script reads window.__webVitals which is populated by
 * PerformanceObserver instances injected at page load in the test page.
 * Returns { lcp, fcp, cls, ttfb, timestamp } or null if not available.
 */
export async function collectWebVitalsObservations(client) {
  console.log('Collecting Core Web Vitals via window.__webVitals (evaluate)...');

  // Select the most relevant page (same logic as other collectors)
  try {
    const pagesResult = await client.callTool({ name: 'list_pages', arguments: {} });
    const pagesText = pagesResult?.content?.[0]?.text ?? '';
    const pageLines = pagesText.split('\n').map(l => l.trim()).filter(l => /^\d+:/.test(l));
    const nonBlank = pageLines.filter(l => !l.includes('about:blank'));
    if (nonBlank.length > 0) {
      const idMatch = nonBlank[nonBlank.length - 1].match(/^(\d+):/);
      if (idMatch) {
        await client.callTool({ name: 'select_page', arguments: { pageId: Number(idMatch[1]) } });
      }
    }
  } catch {
    // Continue if page selection fails
  }

  try {
    const result = await client.callTool({
      name: 'evaluate_script',
      arguments: {
        function: `() => window.__webVitals || null`,
      },
    });

    const vitals = parseWebVitalsResult(result);
    if (vitals) {
      console.log(`Collected web vitals: LCP=${vitals.lcp}ms, FCP=${vitals.fcp}ms, CLS=${vitals.cls}\n`);
    } else {
      console.log('No web vitals data found in window.__webVitals.\n');
    }
    return vitals;
  } catch (err) {
    console.error('Error collecting web vitals:', err.message);
    return null;
  }
}

/**
 * Parse web vitals object from evaluate_script response.
 * Returns { lcp, fcp, cls, ttfb, timestamp } or null.
 */
function parseWebVitalsResult(result) {
  if (!result?.content || !Array.isArray(result.content)) return null;

  for (const content of result.content) {
    if (content.type !== 'text') continue;
    try {
      let text = content.text;
      const fenceMatch = text.match(/```(?:json)?\n([\s\S]*?)\n```/);
      if (fenceMatch) text = fenceMatch[1];
      let data = JSON.parse(text);
      if (typeof data === 'string') data = JSON.parse(data);
      if (data && typeof data === 'object' && !Array.isArray(data)) return data;
    } catch {
      // non-JSON — skip
    }
  }

  return null;
}

/**
 * Close MCP client connection
 */
export async function closeChromeDevToolsClient({ client, serverProcess, transport }) {
  try {
    await client.close();
    if (transport && typeof transport.close === 'function') {
      await transport.close();
    }
    if (serverProcess) {
      serverProcess.kill();
    }
    console.log('\n✅ Disconnected from Chrome DevTools MCP\n');
  } catch (error) {
    console.error('Error closing connection:', error.message);
  }
}

// Test the connection if run directly
if (import.meta.url === `file://${process.argv[1]}`) {
  console.log('Testing Chrome DevTools MCP Integration...\n');
  
  (async () => {
    let connection;
    
    try {
      connection = await createChromeDevToolsClient();
      
      // List available tools
      await listAvailableTools(connection.client);
      
      // Try to collect console observations
      const observations = await collectConsoleObservations(connection.client);
      
      if (observations && observations.length > 0) {
        console.log('Sample observations:');
        console.log(JSON.stringify(observations.slice(0, 3), null, 2));
      }
      
    } catch (error) {
      console.error('Integration test failed:', error);
    } finally {
      if (connection) {
        await closeChromeDevToolsClient(connection);
      }
    }
  })();
}
