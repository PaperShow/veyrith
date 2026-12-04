// Veyrith Analyst — Claude grounded in the worker's computed market data.
//
// POST { prompt: string, messages?: BetaMessageParam[], symbol?: string }
//  -> { reply, messages, tools_used, stop_reason }
//
// `messages` is the full transcript returned by the previous call. The client sends it back
// unchanged (append-only); thinking blocks must be passed back as-is.

import Anthropic from "npm:@anthropic-ai/sdk@1.16.0";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.120.0";
import { SYSTEM_PROMPT } from "./prompt.ts";
import { PORTFOLIO_TOOL_NAMES, PORTFOLIO_TOOLS, restClient, runPortfolioTool } from "./portfolio.ts";
import { runTool, TOOLS } from "./tools.ts";

type MessageParam = Anthropic.Beta.BetaMessageParam;

const MODEL = "claude-opus-5-5";
const MAX_TOOL_ROUNDS = 8;
const MAX_TRANSCRIPT_MESSAGES = 80;

const cors = {
  "Access-Control-Allow-Origin": Deno.env.get("ALLOWED_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY (set with `supabase secrets set`)

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Not signed in" }, 401);

  // Query as the calling user so row-level security applies.
  const db: SupabaseClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );
  const { data: userData, error: userErr } = await db.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
  if (userErr || !userData.user) return json({ error: "Not signed in" }, 401);
  const rest = restClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, authHeader.replace(/^Bearer\s+/i, ""));

  let body: { prompt?: unknown; messages?: unknown; symbol?: unknown };
  try {
    body = await req.json();
  } catch {
    return json({ error: "Invalid JSON" }, 400);
  }
  const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
  if (!prompt || prompt.length > 40000) return json({ error: "prompt must be 1–40000 characters" }, 400);
  const history = Array.isArray(body.messages) ? (body.messages as MessageParam[]) : [];
  if (history.length > MAX_TRANSCRIPT_MESSAGES) {
    return json({ error: "This conversation is long — start a new one to keep answers sharp." }, 413);
  }
  const symbol = typeof body.symbol === "string" && /^[A-Z0-9&-]{1,20}$/.test(body.symbol) ? body.symbol : null;

  // Volatile context goes in the user turn, never the system prompt, so the cached prefix stays stable.
  const contextLine = `[Context: today is ${new Date().toISOString().slice(0, 10)}${symbol ? `; user is viewing ${symbol}` : ""}]`;
  const messages: MessageParam[] = [...history, { role: "user", content: `${contextLine}\n\n${prompt}` }];
  const toolsUsed: { name: string; input: unknown }[] = [];

  try {
    for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
      const response = await anthropic.beta.messages.create({
        model: MODEL,
        max_tokens: 16000,
        system: [{ type: "text", text: SYSTEM_PROMPT, cache_control: { type: "ephemeral" } }],
        tools: [...TOOLS, ...PORTFOLIO_TOOLS] as Anthropic.Beta.BetaTool[],
        messages,
        output_config: { effort: "medium" },
        cache_control: { type: "ephemeral" },
        // If a safety classifier declines, the API retries on a fallback model in the same call.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });

      messages.push({ role: "assistant", content: response.content });

      if (response.stop_reason === "refusal") {
        return json({ reply: "I can't help with that request.", messages, tools_used: toolsUsed, stop_reason: "refusal" });
      }
      if (response.stop_reason === "pause_turn") continue;

      const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || toolUses.length === 0) {
        const reply = response.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join("\n")
          .trim();
        return json({ reply, messages, tools_used: toolsUsed, stop_reason: response.stop_reason });
      }

      // Run all tool calls from this turn, then return every result in one user message.
      const results = await Promise.all(
        toolUses.map(async (t): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
          toolsUsed.push({ name: t.name, input: t.input });
          try {
            const out = PORTFOLIO_TOOL_NAMES.includes(t.name)
              ? await runPortfolioTool(rest, t.name, (t.input ?? {}) as Record<string, unknown>)
              : await runTool(db, t.name, t.input);
            return { type: "tool_result", tool_use_id: t.id, content: JSON.stringify(out) };
          } catch (e) {
            return { type: "tool_result", tool_use_id: t.id, is_error: true, content: String((e as Error).message ?? e) };
          }
        }),
      );
      messages.push({ role: "user", content: results });
    }
    return json({ error: "The analyst needed too many steps for this question. Try narrowing it down." }, 422);
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return json({ error: "Rate limited by the AI provider — try again shortly." }, 429);
    if (err instanceof Anthropic.AuthenticationError) return json({ error: "ANTHROPIC_API_KEY is missing or invalid." }, 500);
    if (err instanceof Anthropic.BadRequestError) return json({ error: `Bad request: ${err.message}` }, 400);
    if (err instanceof Anthropic.APIError) return json({ error: `AI provider error (${err.status})` }, 502);
    console.error(err);
    return json({ error: "Unexpected error" }, 500);
  }
});
