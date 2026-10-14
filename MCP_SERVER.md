> Historical 1.0.x document. For the current release candidate, use [README.md](README.md) and [CHANGELOG.md](CHANGELOG.md).

# MCP Server Configuration

This directory contains a working MCP server that exposes pattern detection intelligence to any MCP client.

## Installation for VS Code / Cursor / Claude Desktop

### For VS Code (with GitHub Copilot)

Add to your VS Code settings (`~/Library/Application Support/Code/User/settings.json` on macOS):

```json
{
  "github.copilot.chat.mcp": {
    "servers": {
      "chrome-devtools-pattern-detector": {
        "command": "node",
        "args": [
          "/Users/dustinbraun/Career/chrome-devtools-pattern-detector/mcp-server.js"
        ]
      }
    }
  }
}
```

### For Cursor

Add to Cursor settings (`~/Library/Application Support/Cursor/User/settings.json`):

```json
{
  "cursor.mcp.servers": {
    "chrome-devtools-pattern-detector": {
      "command": "node",
      "args": [
        "/Users/dustinbraun/Career/chrome-devtools-pattern-detector/mcp-server.js"
      ]
    }
  }
}
```

### For Claude Desktop

Add to Claude Desktop config (`~/Library/Application Support/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "chrome-devtools-pattern-detector": {
      "command": "node",
      "args": [
        "/Users/dustinbraun/Career/chrome-devtools-pattern-detector/mcp-server.js"
      ]
    }
  }
}
```

**Note:** Update the path if you cloned the repo to a different location.

## Available Tools

### `detect_console_patterns`

Detect repeated console error patterns from Chrome DevTools.

**Parameters:**
- `threshold` (number, default: 3) - Minimum occurrences to flag as pattern
- `format` (string, default: 'text') - Output format: 'text' or 'json'
- `collect_fresh` (boolean, default: true) - Whether to collect new observations from Chrome DevTools MCP

**Usage in Copilot Chat:**
```
@workspace /detect_console_patterns threshold=2 format=text
```

**Example:**
```
User: "Analyze console errors for patterns"
Copilot: [calls detect_console_patterns]

Result:
⚠️  DETECTED ERROR PATTERNS
═══════════════════════════════════════════════════

Pattern 1: Repeated Console Error
─────────────────────────────────────────────────
Message: TypeError: Cannot read property 'id' of undefined
Count: 5 occurrences
...
💡 Suggestion: Consider adding null check before accessing .id property
```

### `get_pattern_history`

Retrieve historical pattern detection results.

**Parameters:**
- `format` (string, default: 'text') - Output format: 'text' or 'json'

**Usage:**
```
User: "Show me the last pattern detection results"
Copilot: [calls get_pattern_history]
```

## How It Works

1. **MCP Client** (VS Code/Cursor/Claude) calls `detect_console_patterns`
2. **Pattern Detector Server** connects to Chrome DevTools MCP
3. **Chrome DevTools MCP** returns console messages from browser
4. **Pattern Detector** analyzes for repeated errors
5. **Intelligence** surfaces patterns with actionable suggestions
6. **MCP Client** receives formatted report

## Testing the Server

### Test with MCP Inspector

```bash
# Install MCP Inspector
npm install -g @modelcontextprotocol/inspector

# Run inspector
mcp-inspector node mcp-server.js
```

### Test Manually

```bash
# Start server (runs as stdio server)
node mcp-server.js

# Server will wait for JSON-RPC requests on stdin
# Send tool list request:
{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}

# Call detect_console_patterns:
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"detect_console_patterns","arguments":{"threshold":3}}}
```

## Prerequisites

1. **Chrome DevTools MCP** must be accessible
   - Either running separately: `npx -y chrome-devtools-mcp@latest`
   - Or pattern detector will spawn it as subprocess

2. **Browser page** must be open with console errors
   - Use `test-page.html` for testing
   - Or any real web application

3. **Node.js** v20.19+ installed

## Architecture

```
MCP Client (VS Code/Cursor/Claude)
  ↓ calls detect_console_patterns
Pattern Detector MCP Server (this server)
  ↓ connects to
Chrome DevTools MCP Server
  ↓ inspects
Chrome Browser (active page)
  ↓ returns console messages
Pattern Detector
  ↓ analyzes & surfaces
Intelligence (patterns + suggestions)
  ↓ returns to
MCP Client
```

## Data Files

- `observations-mcp-server.json` - Observation history
- `patterns-mcp-server.json` - Detected pattern history

## Troubleshooting

**"Tool not found"**
- Restart VS Code/Cursor after adding MCP config
- Check MCP server path is correct in settings
- Verify Node.js is in system PATH

**"No patterns detected"**
- Make sure Chrome DevTools MCP is running
- Open browser page with console errors (use test-page.html)
- Try lowering threshold: `threshold=2`

**"Connection timeout"**
- Pattern detector may fail to connect to Chrome DevTools MCP
- Run Chrome DevTools MCP separately in another terminal
- Check no other process is using MCP stdio transport
