// Local Analyst server for development: runs the Analyst through Claude Code
// (Claude Agent SDK), authenticated with your own Claude subscription login.
//
//   POST /api/analyst  { prompt, session_id?, symbol? }
//     -> { reply, session_id, tools_used, stop_reason }
//
// For personal use on your own machine only. The deployed app uses the
// Supabase `analyst` function with an API key.

import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { createSdkMcpServer, query } from "@anthropic-ai/claude-agent-sdk";
import { restClient } from "../supabase/functions/analyst/portfolio.ts";
import { SYSTEM_PROMPT } from "../supabase/functions/analyst/prompt.ts";
import { TOOL_NAMES, localTools, portfolioTools } from "./tools.ts";

const PORT = Number(process.env.ANALYST_PORT ?? 8787);
const MODEL = process.env.ANALYST_MODEL ?? "claude-opus-5-5";

const ALLOWED = TOOL_NAMES.map((n) => `mcp__veyrith__${n}`);

// Supabase URL and the public anon key, read from web/.env (never the service-role key, and never
// copied into the environment of the Claude Code child process). Paper-trading tools query as the
// signed-in user whose token the web app sends, so row-level security applies.
function webEnv(): Record<string, string> {
  try {
    const out: Record<string, string> = {};
    for (const line of readFileSync(join(import.meta.dirname, "..", "web", ".env"), "utf8").split("\n")) {
      const m = line.match(/^\s*(VITE_SUPABASE_URL|VITE_SUPABASE_ANON_KEY)\s*=\s*(.*?)\s*$/);
      if (m && m[2]) out[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
    return out;
  } catch {
    return {};
  }
}
const WEB = webEnv();

// Use the subscription login, not an API key that happens to be in the environment.
const childEnv: Record<string, string | undefined> = { ...process.env };
if (!process.env.ANALYST_USE_API_KEY) delete childEnv.ANTHROPIC_API_KEY;

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readBody(req: IncomingMessage): Promise<any> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 200_000) throw new Error("Body too large");
  }
  return JSON.parse(raw || "{}");
}

async function handle(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST" || req.url !== "/api/analyst") return send(res, 404, { error: "Not found" });

  let body: { prompt?: unknown; session_id?: unknown; symbol?: unknown };
  try {
    body = await readBody(req);
  } catch {
    return send(res, 400, { error: "Invalid JSON" });
  }
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > 40000) return send(res, 400, { error: "prompt must be 1–40000 characters" });
  const resume = typeof body.session_id === "string" && /^[0-9a-f-]{36}$/i.test(body.session_id) ? body.session_id : undefined;
  const symbol = typeof body.symbol === "string" && /^[A-Z0-9&-]{1,20}$/.test(body.symbol) ? body.symbol : null;
  const token = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "");
  const rest = token && WEB.VITE_SUPABASE_URL && WEB.VITE_SUPABASE_ANON_KEY
    ? restClient(WEB.VITE_SUPABASE_URL, WEB.VITE_SUPABASE_ANON_KEY, token)
    : null;
  const veyrith = createSdkMcpServer({ name: "veyrith", version: "0.1.0", tools: [...localTools, ...portfolioTools(rest)], alwaysLoad: true });

  const contextLine = `[Context: today is ${new Date().toISOString().slice(0, 10)}${symbol ? `; user is viewing ${symbol}` : ""}]`;
  const toolsUsed: { name: string; input: unknown }[] = [];
  let sessionId: string | undefined = resume;

  try {
    const run = query({
      prompt: `${contextLine}\n\n${prompt}`,
      options: {
        model: MODEL,
        effort: "medium",
        systemPrompt: SYSTEM_PROMPT,
        tools: [],                       // no built-in tools (no Bash, files, web)
        mcpServers: { veyrith },
        allowedTools: ALLOWED,
        permissionMode: "dontAsk",       // anything not allowed above is denied
        settingSources: [],              // ignore ~/.claude settings and CLAUDE.md
        maxTurns: 10,
        resume,
        cwd: import.meta.dirname,
        env: childEnv,
      },
    });

    for await (const msg of run) {
      if ("session_id" in msg && typeof msg.session_id === "string") sessionId = msg.session_id;
      if (msg.type === "assistant") {
        if (msg.error) {
          const hint = msg.error === "authentication_failed"
            ? " — sign in to Claude Code (see analyst-local/README.md)."
            : msg.error === "rate_limit" ? " — your plan's usage limit was reached; try again later." : "";
          return send(res, 502, { error: `Claude error: ${msg.error}${hint}`, session_id: sessionId });
        }
        for (const block of msg.message.content) {
          if (block.type === "tool_use") {
            toolsUsed.push({ name: block.name.replace(/^mcp__veyrith__/, ""), input: block.input });
          }
        }
      }
      if (msg.type === "result") {
        if (msg.subtype === "success") {
          return send(res, 200, { reply: msg.result, session_id: sessionId, tools_used: toolsUsed, stop_reason: msg.stop_reason });
        }
        return send(res, 422, {
          error: msg.subtype === "error_max_turns"
            ? "The analyst needed too many steps for this question. Try narrowing it down."
            : `Analyst run failed (${msg.subtype}).`,
          session_id: sessionId,
        });
      }
    }
    send(res, 500, { error: "Analyst ended without a result" });
  } catch (err) {
    console.error(err);
    send(res, 500, { error: err instanceof Error ? err.message : String(err) });
  }
}

createServer((req, res) => {
  handle(req, res).catch((e) => {
    console.error(e);
    if (!res.headersSent) send(res, 500, { error: "Unexpected error" });
  });
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Veyrith local analyst on http://127.0.0.1:${PORT}  (model ${MODEL}, Claude subscription login)`);
});
