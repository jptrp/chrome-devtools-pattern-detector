# Claude Desktop Integration - Chrome DevTools Pattern Detector

## Installation

1. Locate your Claude Desktop config file:
   ```bash
   ~/Library/Application Support/Claude/claude_desktop_config.json
   ```

2. Open in text editor:
   ```bash
   open ~/Library/Application\ Support/Claude/claude_desktop_config.json
   ```

3. Add this configuration (create file if doesn't exist):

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

**If file already has other MCP servers**, add to the `mcpServers` object:

```json
{
  "mcpServers": {
    "existing-server": {
      ...
    },
    "chrome-devtools-pattern-detector": {
      "command": "node",
      "args": [
        "/Users/dustinbraun/Career/chrome-devtools-pattern-detector/mcp-server.js"
      ]
    }
  }
}
```

4. Restart Claude Desktop completely

## Testing

In Claude Desktop chat, try:

```
Use the chrome-devtools-pattern-detector to analyze browser console errors
```

or

```
Detect console error patterns
```

## Expected Behavior

Claude should:
1. Recognize the MCP server is available
2. Call the `detect_console_patterns` tool
3. Return pattern analysis with suggestions

Example response:
```
I'll analyze console error patterns using the Chrome DevTools Pattern Detector.

Pattern #1: Repeated Error (5 occurrences)
Message: Cannot read property 'id' of undefined
Location: http://localhost:3000/app.js:42
Suggestion: Consider adding null check before accessing .id property
```

## Verification

Check if server is loaded:
1. Open Claude Desktop
2. Look for indicators that MCP server connected (depends on Claude version)
3. Try asking Claude: "What MCP tools do you have available?"

## Troubleshooting

**Config file doesn't exist:**
Create it manually:
```bash
mkdir -p ~/Library/Application\ Support/Claude
echo '{"mcpServers":{}}' > ~/Library/Application\ Support/Claude/claude_desktop_config.json
```

Then add the chrome-devtools-pattern-detector configuration.

**Server not connecting:**
- Verify absolute path to mcp-server.js
- Ensure `npm install` was run in chrome-devtools-pattern-detector/
- Check Claude Desktop logs (if available in preferences)

**Tools not appearing:**
- Restart Claude Desktop completely (Cmd+Q, then relaunch)
- Check Claude Desktop version (MCP support may be in beta)
- Test server independently with MCP Inspector first
