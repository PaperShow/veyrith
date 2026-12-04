import { FunctionsHttpError } from "@supabase/supabase-js";
import { useEffect, useRef, useState, type FormEvent } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { isDemo, supabase } from "../lib/supabase";
import { OutlinePill, SendIcon, SparkIcon } from "./ui";

interface ToolUse {
  name: string;
  input: Record<string, unknown>;
}

interface Turn {
  role: "user" | "assistant";
  text: string;
  tools?: ToolUse[];
  error?: boolean;
}

interface AnalystResponse {
  reply?: string;
  messages?: unknown[]; // Supabase function: full transcript to send back
  session_id?: string; // local analyst: Claude Code session to resume
  tools_used?: ToolUse[];
  error?: string;
}

/**
 * Where the Analyst runs. "local" = analyst-local/ via your Claude subscription (default in `npm run dev`);
 * "supabase" = the deployed Edge Function with an API key (default in production builds).
 */
const USE_LOCAL =
  ((import.meta.env.VITE_ANALYST as string | undefined) ?? (import.meta.env.DEV || isDemo ? "local" : "supabase")) === "local";

const LOCAL_NOT_RUNNING =
  "The local analyst isn't running. Start it in a terminal with `cd analyst-local && npm start`, then ask again.";

/** Local mode: Vite proxies /api to analyst-local/server.ts, which uses your Claude subscription. */
async function askLocal(prompt: string, sessionId: string | null, symbol?: string): Promise<AnalystResponse> {
  let res: Response;
  // Signed in: pass the session token so the paper-trading tools can read this user's own data (RLS).
  const token = supabase ? (await supabase.auth.getSession()).data.session?.access_token : undefined;
  try {
    res = await fetch("/api/analyst", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ prompt, session_id: sessionId, symbol }),
    });
  } catch {
    throw new Error(LOCAL_NOT_RUNNING);
  }
  const body = (await res.json().catch(() => null)) as AnalystResponse | null;
  if (!body) throw new Error(res.status >= 500 ? LOCAL_NOT_RUNNING : `Request failed (${res.status})`);
  if (!res.ok || body.error) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body;
}

function toolLabel(t: ToolUse): string {
  const i = t.input ?? {};
  switch (t.name) {
    case "get_stock_snapshot":
      return `Snapshot · ${i.symbol ?? ""}`;
    case "get_price_history":
      return `History · ${i.symbol ?? ""} ${i.days ?? 60}D`;
    case "screen_stocks":
      return "Screened Nifty 50";
    case "compare_stocks":
      return `Compared ${Array.isArray(i.symbols) ? i.symbols.join(", ") : ""}`;
    case "get_portfolio":
      return `Portfolio${i.deployment ? ` · ${i.deployment}` : ""}`;
    case "get_orders":
      return `Orders${i.deployment ? ` · ${i.deployment}` : ""}`;
    case "get_risk_events":
      return "Risk log";
    default:
      return t.name;
  }
}

function suggestions(symbol: string) {
  return [
    `Summarise the trend and key levels for ${symbol}`,
    `Compare ${symbol} with its sector peers`,
    `How has ${symbol} reacted near its support in the last 6 months?`,
    "Which Nifty 50 stocks are in an uptrend but not overbought?",
  ];
}

/** Extra data the Analyst should reason over (e.g. a backtest run). Sent once per distinct payload. */
export interface AnalystContext {
  pills: string[];
  suggestions: string[];
  payload: string;
  heading: string;
}

export function AnalystPanel({ symbol, context, className = "" }: { symbol?: string; context?: AnalystContext; className?: string }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [transcript, setTranscript] = useState<unknown[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const lastPayload = useRef<string | null>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
  }, [turns, busy]);

  async function ask(prompt: string) {
    if (!prompt.trim() || busy) return;
    setBusy(true);
    setInput("");
    setTurns((t) => [...t, { role: "user", text: prompt }]);
    // Attach the context (e.g. backtest results) only when it is new to this conversation.
    const attach = context && context.payload !== lastPayload.current;
    const sent = attach ? `${prompt}\n\n[${context!.heading}]\n${context!.payload}` : prompt;
    try {
      if (USE_LOCAL || !supabase) {
        const data = await askLocal(sent, sessionId, symbol);
        if (data.session_id) setSessionId(data.session_id);
        if (attach) lastPayload.current = context!.payload;
        setTurns((t) => [...t, { role: "assistant", text: data.reply || "_(no answer)_", tools: data.tools_used }]);
        return;
      }
      const { data, error } = await supabase.functions.invoke<AnalystResponse>("analyst", {
        body: { prompt: sent, messages: transcript, symbol },
      });
      if (error) {
        let message = error.message;
        if (error instanceof FunctionsHttpError) {
          const body = (await error.context.json().catch(() => null)) as AnalystResponse | null;
          if (body?.error) message = body.error;
        }
        throw new Error(message);
      }
      if (!data?.messages) throw new Error(data?.error ?? "Empty response");
      setTranscript(data.messages);
      if (attach) lastPayload.current = context!.payload;
      setTurns((t) => [...t, { role: "assistant", text: data.reply || "_(no answer)_", tools: data.tools_used }]);
    } catch (e) {
      setTurns((t) => [...t, { role: "assistant", text: e instanceof Error ? e.message : String(e), error: true }]);
    } finally {
      setBusy(false);
    }
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void ask(input);
  };

  const reset = () => {
    setTurns([]);
    setTranscript([]);
    setSessionId(null);
    lastPayload.current = null;
  };

  const pills = context?.pills ?? [symbol ?? "Nifty 50", "Snapshot", "Price history", "Nifty 50 screen"];
  const prompts = context?.suggestions ?? suggestions(symbol ?? "RELIANCE");

  return (
    <aside aria-label="AI Analyst" className={`card flex min-w-0 flex-col overflow-hidden ${className || "flex-[1_1_340px] lg:sticky lg:top-4 lg:max-h-[calc(100vh-2rem)]"}`}>
      <div className="flex items-center justify-between gap-2.5 border-b border-[#1C2128] px-[18px] py-4">
        <div className="flex items-center gap-2.5">
          <span className="grid size-8 place-items-center rounded-[9px] bg-[#211E3A] text-violet">
            <SparkIcon />
          </span>
          <div className="flex flex-col">
            <span className="font-semibold">Analyst</span>
            <span className="text-xs text-muted">
              {USE_LOCAL ? "Claude · your subscription (local)" : "Claude · grounded in computed data"}
            </span>
          </div>
        </div>
        {turns.length > 0 && (
          <button type="button" onClick={reset} className="h-[30px] cursor-pointer rounded-full border border-line-2 bg-panel-2 px-3 text-xs text-soft hover:text-fg">
            New
          </button>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 border-b border-[#1C2128] px-[18px] py-3">
        <span className="mr-1 text-xs text-muted">Context</span>
        {pills.map((p) => <OutlinePill key={p}>{p}</OutlinePill>)}
      </div>

      <div ref={scroller} className="flex min-h-[260px] flex-1 flex-col gap-4 overflow-y-auto p-[18px]" aria-live="polite">
        {turns.length === 0 ? (
          <div className="flex flex-col gap-3">
            <p className="text-[13px] leading-relaxed text-muted">
              Ask about price action, patterns, levels, fundamentals or strategy ideas. Every number comes from Veyrith's
              computed data.
            </p>
            <div className="flex flex-col gap-2">
              {prompts.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => void ask(s)}
                  className="cursor-pointer rounded-xl border border-line-2 bg-panel-2 px-3.5 py-2.5 text-left text-[13px] text-soft transition-colors hover:border-[#323944] hover:text-fg"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((t, i) =>
            t.role === "user" ? (
              <div key={i} className="max-w-[85%] self-end rounded-[14px_14px_4px_14px] border border-line-2 bg-panel-3 px-3.5 py-2.5 text-[#DDE1E7]">
                {t.text}
              </div>
            ) : (
              <div key={i} className="flex flex-col gap-2">
                {t.tools && t.tools.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {t.tools.map((tool, k) => (
                      <span key={k} className="inline-flex h-6 items-center rounded-full border border-line-2 bg-panel-2 px-2.5 text-[11px] text-muted">
                        {toolLabel(tool)}
                      </span>
                    ))}
                  </div>
                )}
                {t.error ? (
                  <p className="text-[13px] text-down-soft" role="alert">{t.text}</p>
                ) : (
                  <div className="prose-analyst text-[13.5px]">
                    <Markdown remarkPlugins={[remarkGfm]}>{t.text}</Markdown>
                  </div>
                )}
              </div>
            ),
          )
        )}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-muted">
            <span className="size-1.5 animate-pulse rounded-full bg-violet" />
            Reading the data…
          </div>
        )}
      </div>

      <form onSubmit={submit} className="flex flex-col gap-2.5 border-t border-[#1C2128] px-[18px] pb-[18px] pt-3.5">
        <div className="flex items-center gap-2 rounded-xl border border-[#2A3039] bg-[#0E1115] py-1.5 pl-3.5 pr-1.5">
          <label htmlFor="analyst-input" className="sr-only">Ask the analyst</label>
          <input
            id="analyst-input"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            disabled={busy}
            placeholder="Ask about price action, patterns, financials…"
            className="h-[34px] min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-muted disabled:cursor-not-allowed"
          />
          <button
            type="submit"
            aria-label="Send"
            disabled={busy || !input.trim()}
            className="grid size-9 cursor-pointer place-items-center rounded-[9px] bg-fg text-bg disabled:cursor-not-allowed disabled:opacity-40"
          >
            <SendIcon />
          </button>
        </div>
        <span className="text-[11px] text-muted">Analysis and education only. Veyrith does not give buy or sell recommendations.</span>
      </form>
    </aside>
  );
}
