#!/usr/bin/env node
/**
 * Live test: detect_performance_degradation (Pattern #4)
 * Run: node live-test-p4.mjs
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

send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'live-test-p4', version: '1.0.0' } } });
send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'detect_performance_degradation', arguments: { format: 'text', collect_fresh: true } } });

console.log('⏳ Collecting vitals from page (up to 20s)...');
await new Promise((r) => setTimeout(r, 20000));

server.kill();

const byId = new Map(responses.filter((r) => r.id).map((r) => [r.id, r]));
const result = byId.get(2);
if (result?.result?.content?.[0]?.text) {
  console.log('\n' + result.result.content[0].text);
} else {
  console.log('No result:', JSON.stringify(result, null, 2));
}
