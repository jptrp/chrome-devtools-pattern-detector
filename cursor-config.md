# Cursor Integration - Chrome DevTools Pattern Detector

## Installation

1. Open Cursor Settings (Cmd+,)
2. Search for "mcp" or navigate to Extensions → MCP
3. Click "Edit in settings.json"
4. Add this configuration:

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

5. Restart Cursor

## Testing

Open Cursor AI chat and try:

```
Detect console error patterns from Chrome DevTools
```

or

```
Use chrome-devtools-pattern-detector to analyze browser console
```

## Expected Response

Cursor should call the `detect_console_patterns` tool and return a pattern report like:

```
Pattern #1: Repeated Console Error
Message: "Cannot read property 'id' of undefined"
Count: 5 occurrences
Suggestion: Add null check before accessing .id property
```

## Troubleshooting

**If tools don't appear:**
- Check Cursor version supports MCP (may require latest version)
- Restart Cursor completely
- Check MCP server logs in Cursor output panel

**If connection fails:**
- Verify path to mcp-server.js is correct (absolute path)
- Ensure npm dependencies installed (`npm install`)
- Test server independently with MCP Inspector first
