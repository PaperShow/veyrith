import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { LogoMark } from "../components/ui";
import { isDemo } from "../lib/supabase";

const ENTER = isDemo ? "/markets" : "/login";
const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const SYMBOLS = [
  "RELIANCE", "HDFCBANK", "TCS", "INFY", "ICICIBANK", "BHARTIARTL", "SBIN", "ITC", "LT", "HINDUNILVR",
  "KOTAKBANK", "AXISBANK", "BAJFINANCE", "MARUTI", "SUNPHARMA", "TITAN", "ULTRACEMCO", "NTPC", "TATASTEEL", "M&M",
];

/* ---------------------------------------------------------------- hooks */

function useInView<T extends Element>(threshold = 0.3) {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && (setSeen(true), io.disconnect()), { threshold });
    io.observe(el);
    return () => io.disconnect();
  }, [threshold]);
  return [ref, seen] as const;
}

function useCountUp(target: number, run: boolean, ms = 1600) {
  const [v, setV] = useState(0);
  useEffect(() => {
    if (!run) return;
    if (reduced()) return setV(target);
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - t0) / ms);
      setV(Math.round(target * (1 - Math.pow(1 - p, 4))));
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [run, target, ms]);
  return v;
}

/* ---------------------------------------------------------------- hero canvas: a living market */

function MarketField() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current!;
    const ctx = c.getContext("2d")!;
    let w = 0, h = 0, raf = 0;
    const mouse = { x: -1e4, y: 0, tx: -1e4 };
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    const resize = () => {
      w = c.clientWidth; h = c.clientHeight;
      c.width = w * dpr; c.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(c);
    const move = (e: PointerEvent) => {
      const r = c.getBoundingClientRect();
      mouse.tx = e.clientX - r.left;
      mouse.y = e.clientY - r.top;
    };
    window.addEventListener("pointermove", move);

    // A smoothed random walk: the "price" that draws itself across the field, then starts again.
    let walk: number[] = [];
    const newWalk = () => {
      const n = 220;
      let v = 0, drift = 0;
      walk = Array.from({ length: n }, () => {
        drift = drift * 0.92 + (Math.random() - 0.48) * 0.9;
        v += drift;
        return v;
      });
      const lo = Math.min(...walk), hi = Math.max(...walk);
      walk = walk.map((x) => (x - lo) / (hi - lo || 1));
    };
    newWalk();
    let cycleStart = performance.now();
    const CYCLE = 9000;

    const LINES = 14;
    const draw = (now: number) => {
      const t = now / 1000;
      mouse.x += (mouse.tx - mouse.x) * 0.06;
      ctx.clearRect(0, 0, w, h);

      // Ridge lines
      const base = h * 0.58;
      for (let i = 0; i < LINES; i++) {
        const k = i / (LINES - 1);
        const g = ctx.createLinearGradient(0, 0, w, 0);
        const a = 0.05 + 0.22 * Math.pow(1 - Math.abs(k - 0.45), 3);
        g.addColorStop(0, `rgba(185,174,255,0)`);
        g.addColorStop(0.25, `rgba(185,174,255,${a})`);
        g.addColorStop(0.75, `rgba(124,240,200,${a})`);
        g.addColorStop(1, `rgba(124,240,200,0)`);
        ctx.strokeStyle = g;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let x = 0; x <= w; x += 6) {
          const nx = x / w;
          const bulge = Math.exp(-Math.pow((x - mouse.x) / 160, 2)) * 38 * (1 - k * 0.6);
          const y = base + (i - LINES / 2) * 15
            + Math.sin(nx * 5.2 + t * 0.45 + i * 0.32) * 26
            + Math.sin(nx * 11.7 - t * 0.7 + i * 0.18) * 9
            + Math.sin(nx * 2.1 + t * 0.2) * 34
            - bulge;
          x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        }
        ctx.stroke();
      }

      // The price line
      const p = Math.min(1, (now - cycleStart) / CYCLE);
      const fade = p > 0.85 ? 1 - (p - 0.85) / 0.15 : 1;
      const count = Math.max(2, Math.floor(walk.length * Math.min(1, p / 0.8)));
      const top = h * 0.3, span = h * 0.34;
      const px = (j: number) => (j / (walk.length - 1)) * w;
      const py = (j: number) => top + (1 - walk[j]) * span;
      const grad = ctx.createLinearGradient(0, 0, w, 0);
      grad.addColorStop(0, "rgba(124,240,200,0)");
      grad.addColorStop(0.3, `rgba(124,240,200,${0.55 * fade})`);
      grad.addColorStop(1, `rgba(236,238,241,${0.95 * fade})`);
      ctx.strokeStyle = grad;
      ctx.lineWidth = 1.6;
      ctx.shadowColor = "rgba(124,240,200,0.6)";
      ctx.shadowBlur = 12;
      ctx.beginPath();
      for (let j = 0; j < count; j++) (j ? ctx.lineTo(px(j), py(j)) : ctx.moveTo(px(j), py(j)));
      ctx.stroke();
      // area under the line
      ctx.shadowBlur = 0;
      const area = ctx.createLinearGradient(0, top, 0, top + span + 60);
      area.addColorStop(0, `rgba(124,240,200,${0.1 * fade})`);
      area.addColorStop(1, "rgba(124,240,200,0)");
      ctx.lineTo(px(count - 1), top + span + 60);
      ctx.lineTo(0, top + span + 60);
      ctx.closePath();
      ctx.fillStyle = area;
      ctx.fill();
      // glowing head
      const hx = px(count - 1), hy = py(count - 1);
      const pulse = 1 + Math.sin(t * 4) * 0.25;
      const halo = ctx.createRadialGradient(hx, hy, 0, hx, hy, 22 * pulse);
      halo.addColorStop(0, `rgba(124,240,200,${0.55 * fade})`);
      halo.addColorStop(1, "rgba(124,240,200,0)");
      ctx.fillStyle = halo;
      ctx.beginPath(); ctx.arc(hx, hy, 22 * pulse, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(236,238,241,${fade})`;
      ctx.beginPath(); ctx.arc(hx, hy, 2.6, 0, Math.PI * 2); ctx.fill();

      if (p >= 1) { newWalk(); cycleStart = now; }
      if (!reduced()) raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      window.removeEventListener("pointermove", move);
    };
  }, []);
  return <canvas ref={canvas} aria-hidden="true" className="absolute inset-0 h-full w-full" />;
}

/* ---------------------------------------------------------------- small pieces */

function Letters({ text, delay = 0, className = "" }: { text: string; delay?: number; className?: string }) {
  return (
    <span className={className} aria-label={text}>
      {[...text].map((ch, i) => (
        ch === " " ? <span key={i} aria-hidden="true" className="inline-block w-[0.26em]" /> : (
          <span key={i} aria-hidden="true" className="lp-letter" style={{ animationDelay: `${delay + i * 38}ms` }}>{ch}</span>
        )
      ))}
    </span>
  );
}

function Rotator({ words }: { words: string[] }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (reduced()) return;
    const id = setInterval(() => setI((n) => (n + 1) % words.length), 2200);
    return () => clearInterval(id);
  }, [words.length]);
  return (
    <span className="relative inline-grid h-[1.3em] overflow-hidden align-bottom">
      {words.map((w, k) => (
        <span key={w} className="lp-rot col-start-1 row-start-1" data-state={k === i ? "in" : k === (i - 1 + words.length) % words.length ? "out" : "wait"}>
          {w}
        </span>
      ))}
    </span>
  );
}

function Magnetic({ to, children, variant = "solid" }: { to: string; children: ReactNode; variant?: "solid" | "ghost" }) {
  const ref = useRef<HTMLAnchorElement>(null);
  const onMove = (e: MouseEvent) => {
    if (reduced() || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    ref.current.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * 0.22}px, ${(e.clientY - r.top - r.height / 2) * 0.3}px)`;
  };
  const reset = () => ref.current && (ref.current.style.transform = "");
  return (
    <Link ref={ref} to={to} onMouseMove={onMove} onMouseLeave={reset}
      className={`lp-magnetic group relative inline-flex h-12 items-center gap-2.5 rounded-full px-7 text-[14px] font-semibold ${
        variant === "solid" ? "lp-shine bg-fg text-bg" : "border border-line-2 bg-white/[0.02] text-soft backdrop-blur hover:text-fg"
      }`}>
      {children}
      <span aria-hidden="true" className="transition-transform duration-300 group-hover:translate-x-1">→</span>
    </Link>
  );
}

function Tilt({ children, className = "", style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const onMove = (e: MouseEvent) => {
    if (reduced() || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
    ref.current.style.transform = `perspective(900px) rotateX(${-y * 7}deg) rotateY(${x * 9}deg) translateY(-4px)`;
    ref.current.style.setProperty("--mx", `${(x + 0.5) * 100}%`);
    ref.current.style.setProperty("--my", `${(y + 0.5) * 100}%`);
  };
  const reset = () => ref.current && (ref.current.style.transform = "");
  return <div ref={ref} onMouseMove={onMove} onMouseLeave={reset} className={`lp-tilt ${className}`} style={style}>{children}</div>;
}

/* ---------------------------------------------------------------- feature visuals */

const CANDLES = [[40, 62], [55, 48], [46, 70], [64, 52], [58, 80], [74, 66], [69, 90], [84, 76], [80, 100], [96, 88], [90, 112], [104, 120]];

function CandlesViz({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 240 140" className="h-full w-full" aria-hidden="true">
      {CANDLES.map(([o, c], i) => {
        const up = c > o, x = 14 + i * 18, top = 140 - Math.max(o, c) - 8, hgt = Math.abs(c - o);
        return (
          <g key={i} className="lp-candle" style={{ animationDelay: `${i * 70}ms`, animationPlayState: on ? "running" : "paused" }}>
            <line x1={x + 4} x2={x + 4} y1={top - 8} y2={top + hgt + 8} stroke={up ? "#5BE3B0" : "#FF8A5B"} strokeWidth="1" opacity=".6" />
            <rect x={x} y={top} width="8" height={hgt} rx="1.5" fill={up ? "#5BE3B0" : "#FF8A5B"} />
          </g>
        );
      })}
      <path d="M10 92 C 50 86, 70 80, 110 66 S 180 40, 232 22" fill="none" stroke="#B9AEFF" strokeWidth="1.6"
        pathLength={1} className="lp-draw" style={{ animationPlayState: on ? "running" : "paused" }} />
    </svg>
  );
}

const WINDOWS = [0.55, 0.8, -0.3, 0.65, 0.9, 0.4, -0.2, 0.75];

function WalkForwardViz({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 240 140" className="h-full w-full" aria-hidden="true">
      <line x1="8" x2="232" y1="86" y2="86" stroke="#262C35" />
      {WINDOWS.map((v, i) => {
        const x = 16 + i * 27, hgt = Math.abs(v) * 62, pass = v > 0;
        return (
          <g key={i}>
            <rect x={x} y={pass ? 86 - hgt : 86} width="16" height={hgt} rx="3" fill={pass ? "#5BE3B0" : "#FF8A5B"} opacity={pass ? 0.85 : 0.7}
              className="lp-bar" style={{ transformOrigin: `${x + 8}px 86px`, animationDelay: `${i * 110}ms`, animationPlayState: on ? "running" : "paused" }} />
            <circle cx={x + 8} cy="122" r="3.2" fill={pass ? "#5BE3B0" : "#FF8A5B"} className="lp-pop"
              style={{ animationDelay: `${900 + i * 110}ms`, animationPlayState: on ? "running" : "paused" }} />
          </g>
        );
      })}
    </svg>
  );
}

function RiskViz({ on }: { on: boolean }) {
  const rings = [{ r: 52, p: 0.72, c: "#5BE3B0" }, { r: 40, p: 0.45, c: "#B9AEFF" }, { r: 28, p: 0.88, c: "#F2CF7A" }];
  return (
    <svg viewBox="0 0 240 140" className="h-full w-full" aria-hidden="true">
      {rings.map(({ r, p, c }, i) => (
        <g key={r} transform="rotate(-90 120 70)">
          <circle cx="120" cy="70" r={r} fill="none" stroke="#1A1F27" strokeWidth="7" />
          <circle cx="120" cy="70" r={r} fill="none" stroke={c} strokeWidth="7" strokeLinecap="round" pathLength={1}
            strokeDasharray={`${p} 1`} className="lp-ring" style={{ strokeDashoffset: p, animationDelay: `${i * 180}ms`, animationPlayState: on ? "running" : "paused" }} />
        </g>
      ))}
      <path d="M120 58 l9 4 v7 c0 6 -4 10 -9 12 c-5 -2 -9 -6 -9 -12 v-7 z" fill="none" stroke="#ECEEF1" strokeWidth="1.6" strokeLinejoin="round" className="lp-breathe" />
    </svg>
  );
}

function Feature({ n, title, line, children, delay }: { n: string; title: string; line: string; children: (on: boolean) => ReactNode; delay: number }) {
  const [ref, on] = useInView<HTMLDivElement>(0.35);
  return (
    <div ref={ref} className={`lp-reveal ${on ? "is-in" : ""}`} style={{ transitionDelay: `${delay}ms` }}>
      <Tilt className="card relative flex h-full flex-col gap-5 overflow-hidden p-6">
        <div className="lp-spot" aria-hidden="true" />
        <div className="h-[150px] rounded-xl border border-line-soft bg-[#0D1014] p-3">{children(on)}</div>
        <div className="flex items-baseline gap-3">
          <span className="num text-xs text-muted">{n}</span>
          <h3 className="text-[19px] font-semibold tracking-[-0.01em]">{title}</h3>
        </div>
        <p className="-mt-3 text-[13.5px] text-muted">{line}</p>
      </Tilt>
    </div>
  );
}

function Stat({ value, prefix = "", suffix = "", label, on, delay }: { value: number; prefix?: string; suffix?: string; label: string; on: boolean; delay: number }) {
  const v = useCountUp(value, on);
  return (
    <div className={`lp-reveal flex flex-col items-center gap-1.5 ${on ? "is-in" : ""}`} style={{ transitionDelay: `${delay}ms` }}>
      <span className="num text-[44px] font-medium leading-none tracking-[-0.03em] sm:text-[56px]">{prefix}{v}{suffix}</span>
      <span className="text-xs uppercase tracking-[0.14em] text-muted">{label}</span>
    </div>
  );
}

/* ---------------------------------------------------------------- page */

export function LandingPage() {
  const hero = useRef<HTMLElement>(null);
  const [statsRef, statsOn] = useInView<HTMLDivElement>(0.4);
  const [endRef, endOn] = useInView<HTMLDivElement>(0.3);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 24);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const spotlight = (e: MouseEvent) => {
    const r = hero.current?.getBoundingClientRect();
    if (!r) return;
    hero.current!.style.setProperty("--sx", `${e.clientX - r.left}px`);
    hero.current!.style.setProperty("--sy", `${e.clientY - r.top}px`);
  };

  return (
    <div className="lp min-h-screen overflow-x-hidden">
      <header className={`fixed inset-x-0 top-0 z-40 transition-all duration-500 ${scrolled ? "border-b border-white/[0.06] bg-[#0A0C0F]/70 backdrop-blur-xl" : ""}`}>
        <div className="lp-fade-down mx-auto flex max-w-[1200px] items-center justify-between px-6 py-4">
          <Link to="/" className="flex items-center gap-2.5" aria-label="Veyrith home">
            <LogoMark />
            <span className="text-lg font-semibold tracking-[-0.01em]">Veyrith</span>
          </Link>
          <Link to={ENTER} className="rounded-full border border-line-2 bg-white/[0.03] px-4 py-2 text-[13px] text-soft backdrop-blur transition-colors hover:border-[#2E5C4E] hover:text-fg">
            {isDemo ? "Open app" : "Sign in"}
          </Link>
        </div>
      </header>

      {/* Hero */}
      <section ref={hero} onMouseMove={spotlight} className="lp-hero relative flex min-h-[100svh] flex-col items-center justify-center overflow-hidden px-6 text-center">
        <MarketField />
        <div className="lp-grid pointer-events-none absolute inset-0" aria-hidden="true" />
        <div className="relative z-10 flex flex-col items-center gap-7 pt-10">
          <span className="lp-fade-up inline-flex items-center gap-2 rounded-full border border-line-2 bg-white/[0.03] px-3.5 py-1.5 text-xs text-soft backdrop-blur" style={{ animationDelay: "100ms" }}>
            <span className="relative flex size-2"><span className="absolute inset-0 animate-ping rounded-full bg-mint opacity-60" /><span className="relative size-2 rounded-full bg-mint" /></span>
            Indian equities · NSE
          </span>
          <h1 className="text-[clamp(44px,8.5vw,112px)] font-semibold leading-[0.95] tracking-[-0.045em]">
            <Letters text="Ideas in." delay={250} className="block" />
            <span className="lp-gradient-text lp-wipe block pb-[0.08em]">Evidence out.</span>
          </h1>
          <p className="lp-fade-up text-[clamp(15px,1.6vw,18px)] text-muted" style={{ animationDelay: "1300ms" }}>
            <Rotator words={["Analyse the chart.", "Backtest the rule.", "Paper-trade the plan.", "Guard every order."]} />
          </p>
          <div className="lp-fade-up flex flex-wrap items-center justify-center gap-3" style={{ animationDelay: "1550ms" }}>
            <Magnetic to={ENTER}>Enter Veyrith</Magnetic>
          </div>
        </div>
        <a href="#how" aria-label="Scroll down" className="lp-fade-up absolute bottom-8 z-10 flex flex-col items-center gap-2 text-[11px] uppercase tracking-[0.2em] text-muted" style={{ animationDelay: "2000ms" }}>
          <span className="lp-scroll-dot relative h-9 w-[22px] rounded-full border border-line-2" />
        </a>
      </section>

      {/* Marquee */}
      <div className="lp-marquee relative border-y border-white/[0.05] py-5" aria-hidden="true">
        <div className="lp-marquee-track flex w-max gap-12">
          {[...SYMBOLS, ...SYMBOLS].map((s, i) => (
            <span key={i} className="num flex items-center gap-12 text-[13px] tracking-[0.12em] text-[#5F6876]">
              {s}<span className="size-1 rounded-full bg-[#2A3039]" />
            </span>
          ))}
        </div>
      </div>

      {/* Three steps */}
      <section id="how" className="mx-auto grid max-w-[1200px] grid-cols-1 gap-5 px-6 py-28 md:grid-cols-3">
        <Feature n="01" title="Analyse" line="Trend, levels, patterns, news." delay={0}>{(on) => <CandlesViz on={on} />}</Feature>
        <Feature n="02" title="Validate" line="Walk-forward. Real costs." delay={120}>{(on) => <WalkForwardViz on={on} />}</Feature>
        <Feature n="03" title="Protect" line="Every order risk-checked." delay={240}>{(on) => <RiskViz on={on} />}</Feature>
      </section>

      {/* Numbers */}
      <section ref={statsRef} className="mx-auto grid max-w-[1000px] grid-cols-2 gap-y-12 px-6 pb-28 md:grid-cols-4">
        <Stat value={50} label="Stocks" on={statsOn} delay={0} />
        <Stat value={12} suffix="y" label="History" on={statsOn} delay={100} />
        <Stat value={13} label="Risk checks" on={statsOn} delay={200} />
        <Stat value={0} prefix="₹" label="Real money at risk" on={statsOn} delay={300} />
      </section>

      {/* Finale */}
      <section className="relative overflow-hidden px-6 pb-24 pt-10">
        <div ref={endRef} className={`lp-reveal mx-auto flex max-w-[720px] flex-col items-center gap-9 text-center ${endOn ? "is-in" : ""}`}>
          <div className="relative grid size-[220px] place-items-center" aria-hidden="true">
            <div className="lp-orbit absolute inset-0 rounded-full border border-white/[0.06]"><span className="absolute -top-1 left-1/2 size-2 rounded-full bg-mint shadow-[0_0_16px_#7CF0C8]" /></div>
            <div className="lp-orbit-rev absolute inset-7 rounded-full border border-white/[0.05]"><span className="absolute -bottom-1 left-1/2 size-1.5 rounded-full bg-violet shadow-[0_0_14px_#B9AEFF]" /></div>
            <div className="lp-orbit-slow absolute inset-14 rounded-full border border-dashed border-white/[0.07]"><span className="absolute left-0 top-1/2 size-1.5 rounded-full bg-amber" /></div>
            <div className="lp-breathe-soft scale-[1.6]"><LogoMark /></div>
          </div>
          <h2 className="text-[clamp(30px,4.6vw,54px)] font-semibold leading-[1.05] tracking-[-0.035em]">
            Trade the plan,<br /><span className="lp-gradient-text">not the noise.</span>
          </h2>
          <Magnetic to={ENTER}>{isDemo ? "Open the workspace" : "Sign in"}</Magnetic>
        </div>
      </section>

      <footer className="border-t border-white/[0.05] px-6 py-7 text-center text-[11px] text-[#5F6876]">
        Analysis and education only · not investment advice · access by invitation
      </footer>
    </div>
  );
}
