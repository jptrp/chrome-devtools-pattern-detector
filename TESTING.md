# Testing the Live MCP Integration

## Quick Test Instructions

### 1. Start Chrome DevTools MCP Server (Terminal 1)

```bash
cd ~/Career/chrome-devtools-pattern-detector
npx -y chrome-devtools-mcp@latest
```

This will:
- Launch Chrome browser automatically
- Start the MCP server
- Wait for connections

### 2. Open Test Page

In the launched Chrome browser:
- File → Open File → Navigate to `test-page.html`
- Or drag `test-page.html` into the browser window

### 3. Generate Test Errors

On the test page:
1. Click "Trigger Null Property Error (5x)" - generates 5 identical errors
2. Click "Trigger Undefined Error (3x)" - generates 3 identical errors
3. Click "Trigger Network Error (4x)" - generates 4 identical errors
4. Optional: Click "Trigger Timeout Error (2x)" - only 2, below threshold

### 4. Run Pattern Detector (Terminal 2)

```bash
cd ~/Career/chrome-devtools-pattern-detector
npm run detect:live
```

Expected output:
```
⚠️  DETECTED ERROR PATTERNS
═══════════════════════════════════════════════════

Pattern 1: Repeated Console Error
─────────────────────────────────────────────────
Message: Cannot read properties of null (reading 'id')
Count: 5 occurrences
...
💡 Suggestion: Consider adding null check before accessing .id property

Pattern 2: Repeated Console Error
─────────────────────────────────────────────────
Message: ReferenceError: nonExistentVar is not defined
Count: 3 occurrences
...
💡 Suggestion: Add validation to ensure variables are defined before use
```

## Alternative: Standalone Mode Test

Don't want to run Chrome DevTools MCP? Use standalone mode with sample data:

```bash
npm run detect
```

## Troubleshooting

**"Tool not found: list_console_messages"**
- Make sure Chrome DevTools MCP server is running in Terminal 1
- Make sure a browser page is open/selected
- The server needs an active page to inspect

**No patterns detected**
- Click the error-generating buttons on test-page.html
- Open Chrome DevTools Console (Cmd+Option+J) to verify errors appear
- Try regenerating errors before running detector again

**Connection timeout**
- Stop and restart Chrome DevTools MCP server
- Make sure only one instance is running
- Check that port 3000 (or default MCP port) isn't blocked

## Files Generated

After running `detect:live`:
- `observations-live.json` - All collected console errors
- `patterns-live.json` - Detected repeated error patterns
