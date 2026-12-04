import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Label, LogoMark } from "../components/ui";
import { supabase } from "../lib/supabase";

export function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [usePassword, setUsePassword] = useState(true);
  const [status, setStatus] = useState<{ kind: "idle" | "busy" | "sent" | "error"; msg?: string }>({ kind: "idle" });

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!supabase) return;
    setStatus({ kind: "busy" });
    const { error } = usePassword
      ? await supabase.auth.signInWithPassword({ email, password })
      : await supabase.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: false, emailRedirectTo: window.location.origin },
        });
    if (error) setStatus({ kind: "error", msg: error.message });
    else setStatus(usePassword ? { kind: "idle" } : { kind: "sent" });
  }

  const field = "h-11 w-full rounded-[11px] border border-line-2 bg-[#0E1115] px-3.5 text-[14px] text-fg outline-none focus:border-[#2E5C4E]";

  return (
    <div className="lp-hero relative grid min-h-screen place-items-center px-4">
      <div className="lp-grid pointer-events-none absolute inset-0" aria-hidden="true" />
      <div className="lp-fade-up card relative flex w-full max-w-[400px] flex-col gap-6 p-7">
        <div className="flex items-center justify-between gap-2.5">
          <Link to="/" className="flex items-center gap-2.5" aria-label="Back to the Veyrith home page">
            <LogoMark />
            <span className="text-lg font-semibold">Veyrith</span>
          </Link>
          <Link to="/" className="text-xs text-muted hover:text-fg">← Back</Link>
        </div>
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold">Sign in</h1>
          <p className="text-[13px] text-muted">Access is by invitation. Ask your admin for an invite if you don't have an account.</p>
        </div>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <label className="flex flex-col gap-1.5">
            <Label>Email</Label>
            <input type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className={field} />
          </label>
          {usePassword && (
            <label className="flex flex-col gap-1.5">
              <Label>Password</Label>
              <input type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={field} />
            </label>
          )}
          {status.kind === "error" && <p role="alert" className="text-[13px] text-down-soft">{status.msg}</p>}
          {status.kind === "sent" && <p role="status" className="text-[13px] text-mint-soft">Check your inbox for a sign-in link.</p>}
          <button
            type="submit"
            disabled={status.kind === "busy"}
            className="h-11 cursor-pointer rounded-[11px] bg-fg font-semibold text-bg disabled:opacity-50"
          >
            {status.kind === "busy" ? "Signing in…" : usePassword ? "Sign in" : "Email me a link"}
          </button>
          <button
            type="button"
            onClick={() => { setUsePassword((v) => !v); setStatus({ kind: "idle" }); }}
            className="cursor-pointer text-[13px] text-muted underline-offset-4 hover:text-fg hover:underline"
          >
            {usePassword ? "Use a magic link instead" : "Use a password instead"}
          </button>
        </form>
      </div>
    </div>
  );
}
