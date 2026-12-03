# Local Analyst (Claude subscription)

For development on your own machine. This runs the Veyrith Analyst through Claude Code (the Claude Agent SDK) using your **Claude subscription login**, so no API key or API billing is involved.

```bash
cd analyst-local
npm install
npm start          # http://127.0.0.1:8787
```

Then run the web app (`cd web && npm run dev`). In local mode (no `VITE_SUPABASE_*` set), the Analyst panel calls `/api/analyst`, which Vite proxies to this server.

## Sign-in

It uses whatever Claude Code is signed in with on this machine. If you're signed in to Claude Code in VS Code or the terminal with your Pro/Max account, it works with no setup.

On a machine where Claude Code isn't signed in (for example a server you reach over SSH), create a long-lived token on a machine where you are signed in and export it on the server:

```bash
npx @anthropic-ai/claude-code setup-token        # prints a token for your subscription
export CLAUDE_CODE_OAUTH_TOKEN=...               # on the machine running this server
```

`ANTHROPIC_API_KEY` is deliberately ignored, so a stray key never gets billed. Set `ANALYST_USE_API_KEY=1` if you want to use a key instead.

## What it can do

- The same system prompt (`supabase/functions/analyst/prompt.ts`) and the same four read-only tools as the deployed function. It reads the worker's JSON in `web/public/demo/`.
- All built-in Claude Code tools (shell, files, web) are disabled, and anything outside the four tools is denied.
- Conversations continue through Claude Code sessions (`session_id`). "New" in the panel starts a fresh one.
- It listens on 127.0.0.1 only.

Usage counts against your plan's limits. Subscription logins are for your own personal use: don't expose this server to other people. The shared app should use the Supabase `analyst` function with an API key.

Options: `ANALYST_PORT` (default 8787), `ANALYST_MODEL` (default `claude-opus-5-5`).
