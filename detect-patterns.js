#!/usr/bin/env node

/**
 * Chrome DevTools Pattern Detector - MVP
 * Detects Pattern 1: Repeated Console Errors
 * 
 * Usage: node detect-patterns.js [--threshold=3]
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const OBSERVATIONS_FILE = path.join(__dirname, 'observations.json');
const PATTERNS_FILE = path.join(__dirname, 'patterns.json');
const DEFAULT_THRESHOLD = 3;

// Parse CLI arguments
const args = process.argv.slice(2);
const thresholdArg = args.find(arg => arg.startsWith('--threshold='));
const threshold = thresholdArg 
  ? parseInt(thresholdArg.split('=')[1]) 
  : DEFAULT_THRESHOLD;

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
  // Simple rule-based suggestions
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
  
  // Group observations by error message
  for (const obs of observations) {
    if (obs.type === 'console_error') {
      if (!errorCounts.has(obs.message)) {
        errorCounts.set(obs.message, []);
      }
      errorCounts.get(obs.message).push(obs);
    }
  }
  
  // Find patterns that exceed threshold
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
 * Format pattern report for display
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
 * Add sample observations for testing
 * TODO: Replace with actual Chrome DevTools MCP integration
 */
function addSampleObservations(data) {
  const now = new Date();
  
  // Simulate repeated error pattern
  const sampleErrors = [
    {
      type: 'console_error',
      message: "TypeError: Cannot read property 'id' of undefined",
      timestamp: new Date(now - 10 * 60000).toISOString(), // 10 min ago
      url: 'http://localhost:3000/app.js:42'
    },
    {
      type: 'console_error',
      message: "TypeError: Cannot read property 'id' of undefined",
      timestamp: new Date(now - 8 * 60000).toISOString(), // 8 min ago
      url: 'http://localhost:3000/app.js:42'
    },
    {
      type: 'console_error',
      message: 'NetworkError: Failed to fetch user data',
      timestamp: new Date(now - 7 * 60000).toISOString(), // 7 min ago
      url: 'http://localhost:3000/api.js:15'
    },
    {
      type: 'console_error',
      message: "TypeError: Cannot read property 'id' of undefined",
      timestamp: new Date(now - 5 * 60000).toISOString(), // 5 min ago
      url: 'http://localhost:3000/app.js:42'
    },
    {
      type: 'console_error',
      message: "TypeError: Cannot read property 'id' of undefined",
      timestamp: new Date(now - 3 * 60000).toISOString(), // 3 min ago
      url: 'http://localhost:3000/app.js:42'
    },
    {
      type: 'console_error',
      message: "TypeError: Cannot read property 'id' of undefined",
      timestamp: new Date(now - 1 * 60000).toISOString(), // 1 min ago
      url: 'http://localhost:3000/app.js:42'
    }
  ];
  
  data.observations.push(...sampleErrors);
  return data;
}

/**
 * Main execution
 */
function main() {
  console.log('Chrome DevTools Pattern Detector - MVP');
  console.log(`Threshold: ${threshold} occurrences\n`);
  
  // Load existing observations
  let data = loadObservations();
  console.log(`Session: ${data.session_id}`);
  console.log(`Loaded ${data.observations.length} existing observations\n`);
  
  // TODO: Get fresh observations from Chrome DevTools MCP
  // For now, add sample data if file is empty
  if (data.observations.length === 0) {
    console.log('Adding sample observations for demo...\n');
    data = addSampleObservations(data);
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
}

main();
