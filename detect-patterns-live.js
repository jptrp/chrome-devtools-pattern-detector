#!/usr/bin/env node

/**
 * Chrome DevTools Pattern Detector - MCP Integration Version
 * Connects to Chrome DevTools MCP and detects patterns from real browser console
 * 
 * Usage: node detect-patterns-live.js [--threshold=3]
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  createChromeDevToolsClient,
  collectConsoleObservations,
  listAvailableTools,
  closeChromeDevToolsClient
} from './mcp-integration.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const OBSERVATIONS_FILE = path.join(__dirname, 'observations-live.json');
const PATTERNS_FILE = path.join(__dirname, 'patterns-live.json');

// Parse CLI arguments
const args = process.argv.slice(2);
const thresholdArg = args.find(arg => arg.startsWith('--threshold='));
const threshold = thresholdArg ? parseInt(thresholdArg.split('=')[1]) : 3;
const listToolsOnly = args.includes('--list-tools');

/**
 * Load observations from file
 */
function loadObservations() {
  if (!fs.existsSync(OBSERVATIONS_FILE)) {
    return {
      session_id: generateSessionId(),
      observations: []
    };
  }
  
  const data = fs.readFileSync(OBSERVATIONS_FILE, 'utf-8');
  return JSON.parse(data);
}

/**
 * Save observations to file
 */
function saveObservations(data) {
  fs.writeFileSync(OBSERVATIONS_FILE, JSON.stringify(data, null, 2));
}

/**
 * Generate session ID
 */
function generateSessionId() {
  const now = new Date();
  const date = now.toISOString().split('T')[0];
  const sequence = String(Math.floor(Math.random() * 1000)).padStart(3, '0');
  return `${date}-${sequence}`;
}

/**
 * Generate suggestion for error message
 */
function generateSuggestion(errorMessage) {
  if (errorMessage.includes('Cannot read property') || errorMessage.includes('Cannot read properties')) {
    const match = errorMessage.match(/Cannot read propert(?:y|ies) '([^']+)'/);
    if (match) {
      return `Consider adding null check before accessing .${match[1]} property`;
    }
    return 'Consider adding null/undefined checks';
  }
  
  if (errorMessage.includes('undefined is not') || errorMessage.includes('null is not')) {
    return 'Add validation to ensure variables are defined before use';
  }
  
  if (errorMessage.includes('fetch') || errorMessage.includes('NetworkError')) {
    return 'Consider adding retry logic or better error handling for network requests';
  }
  
  if (errorMessage.includes('timeout') || errorMessage.includes('Timeout')) {
    return 'Increase timeout threshold or optimize slow operation';
  }
  
  return 'Review error occurrence and add appropriate error handling';
}

/**
 * Detect repeated error patterns
 */
function detectRepeatedErrors(observations, threshold) {
  const errorCounts = new Map();
  
  for (const obs of observations) {
    if (obs.type === 'console_error') {
      if (!errorCounts.has(obs.message)) {
        errorCounts.set(obs.message, []);
      }
      errorCounts.get(obs.message).push(obs);
    }
  }
  
  const patterns = [];
  for (const [message, occurrences] of errorCounts) {
    if (occurrences.length >= threshold) {
      const sorted = occurrences.sort((a, b) => 
        new Date(a.timestamp) - new Date(b.timestamp)
      );
      
      patterns.push({
        type: 'repeated_console_error',
        message,
        count: occurrences.length,
        first_seen: sorted[0].timestamp,
        last_seen: sorted[sorted.length - 1].timestamp,
        locations: [...new Set(occurrences.map(o => o.url))],
        suggestion: generateSuggestion(message)
      });
    }
  }
  
  return patterns;
}

/**
 * Format pattern report
 */
function formatPatternReport(patterns) {
  if (patterns.length === 0) {
    return '\n✅ No repeated error patterns detected.\n';
  }
  
  let report = '\n⚠️  DETECTED ERROR PATTERNS\n';
  report += '═══════════════════════════════════════════════════\n\n';
  
  patterns.forEach((pattern, idx) => {
    report += `Pattern ${idx + 1}: Repeated Console Error\n`;
    report += `─────────────────────────────────────────────────\n`;
    report += `Message: ${pattern.message}\n`;
    report += `Count: ${pattern.count} occurrences\n`;
    report += `First seen: ${pattern.first_seen}\n`;
    report += `Last seen: ${pattern.last_seen}\n`;
    report += `Locations:\n`;
    pattern.locations.forEach(loc => {
      report += `  • ${loc}\n`;
    });
    report += `\n💡 Suggestion: ${pattern.suggestion}\n`;
    report += `\n`;
  });
  
  return report;
}

/**
 * Main execution
 */
async function main() {
  console.log('Chrome DevTools Pattern Detector - Live MCP Integration');
  console.log(`Threshold: ${threshold} occurrences\n`);
  
  let connection;
  
  try {
    // Connect to Chrome DevTools MCP
    connection = await createChromeDevToolsClient();
    
    // If --list-tools flag, just show available tools and exit
    if (listToolsOnly) {
      await listAvailableTools(connection.client);
      return;
    }
    
    // Load existing observations
    let data = loadObservations();
    console.log(`Session: ${data.session_id}`);
    console.log(`Loaded ${data.observations.length} existing observations\n`);
    
    // Collect new observations from Chrome DevTools MCP
    const newObservations = await collectConsoleObservations(connection.client);
    
    if (newObservations && newObservations.length > 0) {
      // Merge with existing observations
      data.observations.push(...newObservations);
      console.log(`Added ${newObservations.length} new observations from Chrome DevTools MCP`);
    } else {
      console.log('⚠️  No console observations available from Chrome DevTools MCP');
      console.log('This could mean:');
      console.log('  - No browser page is currently open/selected');
      console.log('  - The page has no console errors');
      console.log('  - Chrome DevTools MCP needs to be configured\n');
      
      // Continue with existing observations if any
      if (data.observations.length === 0) {
        console.log('No observations to analyze. Exiting.\n');
        return;
      }
    }
    
    // Save observations
    saveObservations(data);
    console.log(`Total observations: ${data.observations.length}\n`);
    
    // Detect patterns
    const patterns = detectRepeatedErrors(data.observations, threshold);
    
    // Save patterns
    const patternData = {
      session_id: data.session_id,
      detected_at: new Date().toISOString(),
      threshold,
      patterns
    };
    fs.writeFileSync(PATTERNS_FILE, JSON.stringify(patternData, null, 2));
    
    // Display report
    console.log(formatPatternReport(patterns));
    
    console.log(`Results saved to:`);
    console.log(`  Observations: ${OBSERVATIONS_FILE}`);
    console.log(`  Patterns: ${PATTERNS_FILE}\n`);
    
  } catch (error) {
    console.error('\n❌ Error:', error.message);
    console.error(error.stack);
  } finally {
    // Close connection
    if (connection) {
      await closeChromeDevToolsClient(connection);
    }
  }
}

main();
