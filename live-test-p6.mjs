#!/usr/bin/env node
/**
 * Live test: detect_memory_leaks (Pattern #6)
 * Run: node live-test-p6.mjs
 *
 * Prerequisites:
 *   1. test-page.html open in Chrome (port 9222)
 *   2. Snapshot #1 taken (baseline)
 *   3. "Simulate Memory Leak" clicked 1+ times
 *   4. Snapshot #2 taken
 */
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const dir = path.dirname(fileURLToPath(import.meta.url));

const server = spawn(process.execPath, [path.join(dir, 'mcp-server.js')], {
  cwd: dir,
  stdio: ['pipe', 'pipe', 'pipe'],
});

const responses = [];
let buffer = '';
server.stdout.on('data', (chunk) => {
  buffer += chunk.toString();
  const lines = buffer.split('\n');
  buffer = lines.pop() || '';
  for (const line of lines) {
    const t = line.trim();
    if (t) try { responses.push(JSON.parse(t)); } catch {}
  }
});
server.stderr.on('data', () => {}); // suppress server logs

const send = (obj) => server.stdin.write(JSON.stringify(obj) + '\n');

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'live-test-p6', version: '1.0.0' } } });
send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'detect_memory_leaks', arguments: { growth_threshold_mb: 5, growth_threshold_pct: 10, format: 'text', collect_fresh: true } } });

console.log('⏳ Collecting memory snapshots from page (up to 20s)...');
await new Promise((r) => setTimeout(r, 20000));

server.kill();

const byId = new Map(responses.filter((r) => r.id).map((r) => [r.id, r]));
const result = byId.get(2);
if (result?.result?.content?.[0]?.text) {
  console.log('\n' + result.result.content[0].text);
} else {
  console.log('No result:', JSON.stringify(result, null, 2));
}
