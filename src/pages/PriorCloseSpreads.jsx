import { useState, useMemo, useEffect } from 'react';
import { apiFetch } from '../lib/api';
import PageGuide from '../components/PageGuide';
import { useAuth } from '../context/AuthContext';

// Prior Close Spreads — how often a 0DTE credit spread placed at (or 5 / 10 pts
// beyond) the prior day's close expired worthless. Puts on gap-up days, calls
// on gap-down days. Backend: GET /historical/prior-close-spreads (ohlc_fetcher).

const OFFSETS = ['0', '5', '10'];
const OFFSET_LABEL = { '0': 'At Prior Close', '5': '5 Pts Away', '10': '10 Pts Away' };
const OFFSET_SHORT = { '0': 'PC', '5': '±5', '10': '±10' };

const FILTERS = [
  { v: 'all',      l: 'All Gaps' },
  { v: 'gap_up',   l: 'Gap Up' },
  { v: 'gap_down', l: 'Gap Down' },
  { v: 'edge',     l: 'Edge Setup' },
];
const FILTER_TEXT = {
  all:      'Every day that opened above or below the prior close',
  gap_up:   'Only days that opened above the prior close (put spreads)',
  gap_down: 'Only days that opened below the prior close (call spreads)',
  edge:     'Gap of at least ¼ of the 14-day average range AND an open beyond the prior day’s high (gap up) or low (gap down)',
};

function threeYearsAgo() {
  const d = new Date();
  d.setFullYear(d.getFullYear() - 3);
  return d.toISOString().slice(0, 10);
}

const ENTRY_RULES = [
  { v: '0',    l: 'At Open' },
  { v: '1.00', l: '≥ $1.00' },
  { v: '1.25', l: '≥ $1.25' },
  { v: '1.50', l: '≥ $1.50' },
];
const entryText = mc => (Number(mc) > 0
  ? `Sell only once the spread is worth at least $${Number(mc).toFixed(2)}, any time up to 10:30 AM ET. If it never gets there, skip the day.`
  : 'Sell at the open (average price 9:31–9:35 ET) every day.');

const DEFAULTS = {
  start_date:    threeYearsAgo(),
  end_date:      new Date().toISOString().slice(0, 10),
  day_filter:    'edge',
  spread_width:  '5',
  round_strikes: true,
  min_credit:    '1.00',
};

// ── Small UI pieces (same look as Historical Performance) ───────────────────

function MetricCard({ label, value, sub, sub2, color = 'text-[var(--c-text-primary)]', tooltip }) {
  return (
    <div className="group relative rounded-xl border border-[var(--c-border)] bg-[var(--c-bg-panel)] p-3 cursor-default">
      {tooltip && (
        <div className="pointer-events-none absolute bottom-[calc(100%+8px)] left-1/2 z-50 w-60 -translate-x-1/2 rounded-xl border border-[var(--c-border)] bg-[var(--c-bg-dropdown)] p-3 opacity-0 shadow-2xl transition-opacity duration-150 group-hover:opacity-100">
          {tooltip.map((line, i) => (
            <p key={i} className={i === 0 ? 'text-[11px] font-semibold text-[var(--c-text-primary)]' : 'mt-1 text-[10px] text-[var(--c-text-muted)]'}>
              {line}
            </p>
          ))}
        </div>
      )}
      <p className="text-[10px] font-semibold uppercase tracking-widest text-[var(--c-text-dimmed)]">{label}</p>
      <p className={`mt-1 text-xl font-bold leading-none ${color}`}>{value}</p>
      {sub !== undefined && <p className="mt-0.5 text-[10px] text-[var(--c-text-dimmed)]">{sub}</p>}
      {sub2 !== undefined && <p className="mt-0.5 text-[10px] text-[var(--c-text-faint)]">{sub2}</p>}
    </div>
  );
}

function Seg({ options, value, onChange }) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map(o => (
        <button key={o.v} type="button" onClick={() => onChange(o.v)}
          className={`flex-1 whitespace-nowrap rounded-lg border px-1.5 py-1.5 text-xs font-medium transition ${
            value === o.v
              ? 'border-cyan-500/50 bg-cyan-500/15 text-[var(--c-cyan)]'
              : 'border-[var(--c-border)] bg-[var(--c-hover)] text-[var(--c-text-muted)] hover:border-white/20'
          }`}>
          {o.l ?? o.v}
        </button>
      ))}
    </div>
  );
}

const inputCls = 'w-full rounded-lg border border-[var(--c-border)] bg-[var(--c-bg-page)] px-2 py-1.5 text-sm text-[var(--c-text-primary)] outline-none focus:border-cyan-500/50';
const Lbl = ({ children }) => (
  <label className="mb-1 block text-[10px] font-semibold uppercase tracking-wider text-[var(--c-text-dimmed)]">{children}</label>
);

const RESULT_BADGE = {
  win:     { cls: 'bg-emerald-500/20 text-[var(--c-emerald-strong)]', label: 'WIN' },
  partial: { cls: 'bg-amber-500/20 text-[var(--c-amber)]',            label: 'PART' },
  loss:    { cls: 'bg-rose-500/20 text-[var(--c-rose-strong)]',       label: 'LOSS' },
};

const money = v => (v == null ? '—' : `${v >= 0 ? '+' : '-'}$${Math.abs(v).toFixed(0)}`);
const winColor = pct =>
  pct >= 90 ? 'text-[var(--c-emerald-strong)]' : pct >= 80 ? 'text-[var(--c-emerald)]' : pct >= 70 ? 'text-[var(--c-amber)]' : 'text-[var(--c-rose)]';

// ── Row of three offset cards for one spread type ───────────────────────────

function SpreadRow({ title, subtitle, accent, stats, side, canSeePnl, width }) {
  const A = {
    emerald: 'border-emerald-500/30 bg-emerald-500/[0.05] text-[var(--c-emerald)]',
    rose:    'border-rose-500/30 bg-rose-500/[0.05] text-[var(--c-rose)]',
    cyan:    'border-cyan-500/30 bg-cyan-500/[0.05] text-[var(--c-cyan)]',
  }[accent];
  if (!stats) return null;
  const dir = side === 'put' ? 'below' : side === 'call' ? 'above' : 'beyond';
  return (
    <div className={`rounded-2xl border p-3 ${A.split(' ').slice(0, 2).join(' ')}`}>
      <div className="mb-2 flex items-baseline gap-2 px-1">
        <p className={`text-xs font-bold ${A.split(' ')[2]}`}>{title}</p>
        <p className="text-[10px] text-[var(--c-text-dimmed)]">{subtitle}</p>
      </div>
      <div className="grid grid-cols-3 gap-3">
        {OFFSETS.map(o => {
          const s = stats[o];
          const pts = o === '0' ? 'at the prior close' : `${o} pts ${dir} the prior close`;
          return (
            <MetricCard key={o}
              label={OFFSET_LABEL[o]}
              value={`${s.win_pct}%`}
              color={winColor(s.win_pct)}
              sub={`${s.wins} W · ${s.partials} P · ${s.losses} L  of ${s.days}${s.skipped ? ` · ${s.skipped} skipped` : ''}`}
              sub2={canSeePnl && s.total_pnl != null
                ? `Never touched ${s.untouched_pct}% · P&L ${money(s.total_pnl)}`
                : `Never touched ${s.untouched_pct}%`}
              tooltip={[
                `${s.wins} of ${s.days} days (${s.win_pct}%) expired worthless`,
                `Short strike ${pts}, long strike ${width} pts further out.`,
                `Win = SPX closed on the safe side of the short strike. Partial = closed between the two strikes. Loss = closed past the long strike.`,
                `Never touched = SPX did not trade through the short strike at any point that day (${s.untouched} days).`,
                ...(canSeePnl && s.total_pnl != null
                  ? [`P&L sells one spread each day at the opening credit (avg $${s.avg_credit}) and holds to the close. Credits are actual traded prices from 9:31–9:35 ET where recorded (Dec 2024 on), a model estimate before that.`]
                  : []),
              ]}
            />
          );
        })}
      </div>
    </div>
  );
}

// ── Today's setup card (top of page) ────────────────────────────────────────

function fmtDay(iso) {
  return new Date(`${iso}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}

function Check({ ok, children }) {
  return (
    <div className="flex items-start gap-2 text-xs">
      <span className={`mt-px font-bold ${ok ? 'text-[var(--c-emerald-strong)]' : 'text-[var(--c-rose-strong)]'}`}>{ok ? '✓' : '✗'}</span>
      <span className="text-[var(--c-text-secondary)]">{children}</span>
    </div>
  );
}

const LIVE_STATUS = {
  win:     { cls: 'bg-emerald-500/20 text-[var(--c-emerald-strong)]', label: 'SAFE NOW' },
  partial: { cls: 'bg-amber-500/20 text-[var(--c-amber)]',            label: 'BETWEEN STRIKES' },
  loss:    { cls: 'bg-rose-500/20 text-[var(--c-rose-strong)]',       label: 'PAST LONG STRIKE' },
};

// ── Admin: spread value through the day (Massive minute bars) ────────────────

const toMin = hhmm => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
const fmtTime = hhmm => { const [h, m] = hhmm.split(':').map(Number); return `${h > 12 ? h - 12 : h}:${String(m).padStart(2, '0')}`; };

function SpreadValueChart({ series, width, model, best, spx = [], priorClose, shortStrike, side }) {
  const [hoverMin, setHoverMin] = useState(null);
  const W = 640, L = 44, R = 10;
  const x0 = toMin('09:31'), x1 = toMin('16:00');
  const X = m => L + ((m - x0) / (x1 - x0)) * (W - L - R);
  const xTicks = ['10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'];

  // Top panel: spread value
  const H1 = 150, T1 = 10, B1 = 6;
  const yMax = Math.max(width, ...series.map(p => p.v));
  const Y1 = v => T1 + (1 - v / yMax) * (H1 - T1 - B1);
  const path1 = series.map((p, i) => `${i ? 'L' : 'M'}${X(toMin(p.t)).toFixed(1)},${Y1(p.v).toFixed(1)}`).join('');

  // Bottom panel: SPX price, with the prior close and short strike as reference lines
  const H2 = 120, T2 = 8, B2 = 20;
  const prices = spx.map(p => p.p);
  const refs = [priorClose, shortStrike].filter(v => v != null);
  const lo0 = Math.min(...prices, ...refs), hi0 = Math.max(...prices, ...refs);
  const pad = Math.max(2, (hi0 - lo0) * 0.08);
  const lo = lo0 - pad, hi = hi0 + pad;
  const Y2 = v => T2 + (1 - (v - lo) / (hi - lo)) * (H2 - T2 - B2);
  const path2 = spx.map((p, i) => `${i ? 'L' : 'M'}${X(toMin(p.t)).toFixed(1)},${Y2(p.p).toFixed(1)}`).join('');

  const nearest = (arr, m) => {
    let best_ = null, d = Infinity;
    for (const p of arr) { const dd = Math.abs(toMin(p.t) - m); if (dd < d) { d = dd; best_ = p; } }
    return best_;
  };
  const hv = hoverMin != null ? nearest(series, hoverMin) : null;
  const hp = hoverMin != null && spx.length ? nearest(spx, hoverMin) : null;
  const hx = hoverMin != null ? X(Math.min(x1, Math.max(x0, hoverMin))) : null;

  function onMove(e) {
    const r = e.currentTarget.getBoundingClientRect();
    const m = x0 + ((e.clientX - r.left) / r.width * W - L) / (W - L - R) * (x1 - x0);
    setHoverMin(Math.round(m));
  }

  const room = hp && shortStrike != null ? (side === 'put' ? hp.p - shortStrike : shortStrike - hp.p) : null;

  return (
    <div className="relative" onMouseMove={onMove} onMouseLeave={() => setHoverMin(null)}>
      <p className="text-[9px] uppercase tracking-wider text-[var(--c-text-dimmed)]">Spread value</p>
      <svg viewBox={`0 0 ${W} ${H1}`} className="w-full">
        {[0, yMax / 2, yMax].map(v => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={Y1(v)} y2={Y1(v)} stroke="var(--c-border-subtle)" strokeWidth="1" />
            <text x={L - 5} y={Y1(v) + 3} textAnchor="end" fontSize="9" fill="var(--c-text-faint)">${v.toFixed(2)}</text>
          </g>
        ))}
        {model != null && (
          <g>
            <line x1={L} x2={W - R} y1={Y1(model)} y2={Y1(model)} stroke="var(--c-text-dimmed)" strokeWidth="1" strokeDasharray="4 3" />
            <text x={W - R} y={Y1(model) - 4} textAnchor="end" fontSize="9" fill="var(--c-text-dimmed)">Model estimate ${model.toFixed(2)}</text>
          </g>
        )}
        <path d={path1} fill="none" stroke="var(--c-cyan)" strokeWidth="2" strokeLinejoin="round" />
        {best && (
          <g>
            <circle cx={X(toMin(best.t))} cy={Y1(best.v)} r="4.5" fill="var(--c-cyan)" stroke="var(--c-bg-panel)" strokeWidth="2" />
            <text x={X(toMin(best.t))} y={Math.max(T1 + 8, Y1(best.v) - 8)}
              textAnchor={X(toMin(best.t)) > W - 90 ? 'end' : X(toMin(best.t)) < L + 60 ? 'start' : 'middle'}
              fontSize="9" fontWeight="600" fill="var(--c-text-primary)">
              Best ${best.v.toFixed(2)} at {fmtTime(best.t)}
            </text>
          </g>
        )}
        {hx != null && (
          <g pointerEvents="none">
            <line x1={hx} x2={hx} y1={T1} y2={H1 - B1} stroke="var(--c-text-faint)" strokeWidth="1" />
            {hv && <circle cx={X(toMin(hv.t))} cy={Y1(hv.v)} r="4" fill="var(--c-cyan)" stroke="var(--c-bg-panel)" strokeWidth="2" />}
          </g>
        )}
      </svg>

      {spx.length > 0 && (
        <>
          <p className="mt-1 text-[9px] uppercase tracking-wider text-[var(--c-text-dimmed)]">SPX price</p>
          <svg viewBox={`0 0 ${W} ${H2}`} className="w-full">
            {[lo + pad, (lo + hi) / 2, hi - pad].map(v => (
              <g key={v}>
                <line x1={L} x2={W - R} y1={Y2(v)} y2={Y2(v)} stroke="var(--c-border-subtle)" strokeWidth="1" />
                <text x={L - 5} y={Y2(v) + 3} textAnchor="end" fontSize="9" fill="var(--c-text-faint)">{v.toFixed(0)}</text>
              </g>
            ))}
            {priorClose != null && (
              <g>
                <line x1={L} x2={W - R} y1={Y2(priorClose)} y2={Y2(priorClose)} stroke="var(--c-text-dimmed)" strokeWidth="1" strokeDasharray="4 3" />
                <text x={L + 4} y={Y2(priorClose) - 3} fontSize="9" fill="var(--c-text-dimmed)">Prior close {priorClose}</text>
              </g>
            )}
            {shortStrike != null && (
              <g>
                <line x1={L} x2={W - R} y1={Y2(shortStrike)} y2={Y2(shortStrike)} stroke="var(--c-text-secondary)" strokeWidth="1" strokeDasharray="2 2" />
                <text x={W - R} y={Y2(shortStrike) + (side === 'put' ? 10 : -3)} textAnchor="end" fontSize="9" fill="var(--c-text-secondary)">Short strike {shortStrike}</text>
              </g>
            )}
            <path d={path2} fill="none" stroke="var(--c-violet-strong)" strokeWidth="2" strokeLinejoin="round" />
            {xTicks.map(tk => (
              <text key={tk} x={X(toMin(tk))} y={H2 - 6} textAnchor="middle" fontSize="9" fill="var(--c-text-faint)">{fmtTime(tk)}</text>
            ))}
            {hx != null && (
              <g pointerEvents="none">
                <line x1={hx} x2={hx} y1={T2} y2={H2 - B2} stroke="var(--c-text-faint)" strokeWidth="1" />
                {hp && <circle cx={X(toMin(hp.t))} cy={Y2(hp.p)} r="4" fill="var(--c-violet-strong)" stroke="var(--c-bg-panel)" strokeWidth="2" />}
              </g>
            )}
          </svg>
        </>
      )}

      {hx != null && (hv || hp) && (
        <div className="pointer-events-none absolute top-4 whitespace-nowrap rounded-lg border border-[var(--c-border)] bg-[var(--c-bg-dropdown)] px-2 py-1 text-[10px] shadow-xl"
          style={{ left: `${(hx / W) * 100}%`, transform: hx > W / 2 ? 'translateX(calc(-100% - 8px))' : 'translateX(8px)' }}>
          <p className="font-semibold text-[var(--c-text-primary)]">{fmtTime((hv ?? hp).t)} ET</p>
          {hv && <p className="text-[var(--c-text-secondary)]">Spread value ${hv.v.toFixed(2)} (${(hv.v * 100).toFixed(0)} per spread)</p>}
          {hp && <p className="text-[var(--c-text-secondary)]">SPX {hp.p.toFixed(2)}</p>}
          {room != null && (
            <p className="text-[var(--c-text-muted)]">
              {room >= 0 ? `${room.toFixed(1)} pts from the short strike` : `${Math.abs(room).toFixed(1)} pts past the short strike`}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

function SpreadValuePanel({ date, width, defaultOffset, kind, live }) {
  const [d, setD]     = useState(null);
  const [err, setErr] = useState('');
  const [off, setOff] = useState(defaultOffset);

  useEffect(() => { setOff(defaultOffset); }, [defaultOffset, date]);
  useEffect(() => {
    let alive = true, timer;
    setD(null); setErr('');
    async function load() {
      try {
        const r = await apiFetch(`/historical/prior-close-spreads/minutes?date=${date}&spread_width=${width}`);
        if (alive) { setD(r); setErr(''); }
      } catch (e) {
        if (alive) setErr(e.message ?? 'No minute data.');
      }
      if (alive && live) timer = setTimeout(load, 60_000);   // today: new minute every minute
    }
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [date, width, live]);

  const leg = d?.legs?.[off];
  return (
    <div className="mt-4 border-t border-[var(--c-border)] pt-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <p className="text-[10px] font-bold uppercase tracking-widest text-[var(--c-text-dimmed)]">Spread Value Through the Day</p>
        <span className="rounded bg-violet-500/20 px-1 text-[8px] font-bold text-[var(--c-violet-strong)]">ADMIN</span>
        {d?.is_live && d.last_time && (
          <span className="text-[10px] text-[var(--c-text-muted)]">Today so far, through {fmtTime(d.last_time)} ET (about 15 minutes behind)</span>
        )}
        <div className="ml-auto flex gap-1">
          {OFFSETS.map(o => (
            <button key={o} type="button" onClick={() => setOff(o)}
              className={`rounded px-2 py-0.5 text-[10px] font-semibold transition ${
                off === o ? 'bg-cyan-500/15 text-[var(--c-cyan)]' : 'text-[var(--c-text-dimmed)] hover:text-[var(--c-text-secondary)]'}`}>
              {OFFSET_LABEL[o]}
            </button>
          ))}
        </div>
      </div>

      {err && <p className="text-xs text-[var(--c-text-faint)]">{err}</p>}
      {!d && !err && <div className="h-40 animate-pulse rounded-xl bg-[var(--c-hover-faint)]" />}
      {leg && leg.missing && <p className="text-xs text-[var(--c-text-faint)]">No trades recorded for the {leg.short}/{leg.long} {kind.toLowerCase()}s on this day.</p>}
      {leg && !leg.missing && (
        <div className="grid grid-cols-12 gap-4">
          <div className="col-span-8">
            <p className="mb-1 text-[10px] text-[var(--c-text-muted)]">
              Sell {leg.short}{kind[0]} / buy {leg.long}{kind[0]} · dollars per spread = value × 100
            </p>
            <SpreadValueChart series={leg.series} width={d.spread_width} model={leg.model_credit} best={leg.best}
              spx={d.spx} priorClose={d.prior_close} shortStrike={leg.short} side={d.side} />
          </div>
          <div className="col-span-4 space-y-2">
            <div className="grid grid-cols-2 gap-2">
              {[
                [d.is_live ? 'Best So Far' : 'Best Value', `$${leg.best.v.toFixed(2)}`, `at ${fmtTime(leg.best.t)} ET`],
                ['At the Open', `$${leg.open_value.toFixed(2)}`, `${fmtTime(leg.open_time)} ET`],
                d.is_live ? ['Lowest So Far', `$${leg.low.v.toFixed(2)}`, `at ${fmtTime(leg.low.t)} ET`] : ['Model Estimate', leg.model_credit != null ? `$${leg.model_credit.toFixed(2)}` : '—', 'at the open'],
                d.is_live
                  ? ['Latest', `$${leg.close_value.toFixed(2)}`, `at ${fmtTime(leg.series[leg.series.length - 1].t)} ET`]
                  : ['At the Close', `$${leg.close_value.toFixed(2)}`, RESULT_BADGE[leg.result]?.label ?? ''],
              ].map(([l, v, sub]) => (
                <div key={l} className="rounded-lg border border-[var(--c-border)] bg-[var(--c-bg-panel)] px-2 py-1.5">
                  <p className="text-[9px] uppercase tracking-wider text-[var(--c-text-dimmed)]">{l}</p>
                  <p className="font-mono text-sm font-bold text-[var(--c-text-primary)]">{v}</p>
                  <p className="text-[9px] text-[var(--c-text-faint)]">{sub}</p>
                </div>
              ))}
            </div>
            <table className="w-full text-[10px]">
              <tbody>
                {Object.entries(leg.checkpoints).filter(([, v]) => v != null).map(([cp, v]) => (
                  <tr key={cp} className="border-t border-white/[0.04]">
                    <td className="py-0.5 text-[var(--c-text-dimmed)]">{fmtTime(cp)} ET</td>
                    <td className="py-0.5 text-right font-mono text-[var(--c-text-secondary)]">${v.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <p className="mt-2 text-[9px] text-[var(--c-text-faint)]">
        Source: Massive 1-minute option trades (last trade of each leg), not bid/ask, so a real fill would usually be a little lower.
        Uses the listed 5-point strikes. History starts about 2 years back; today’s prices update every minute, about 15 minutes behind the market.
      </p>
    </div>
  );
}

function TodaySetup({ width, roundStrikes, minCredit, isAdmin, checkDate, setCheckDate, collapsed, setCollapsed }) {
  const [t, setT]     = useState(null);
  const [err, setErr] = useState('');
  const toggle = () => setCollapsed(!collapsed);

  useEffect(() => {
    let alive = true, timer;
    async function load() {
      try {
        const p = new URLSearchParams({ spread_width: width, round_strikes: String(roundStrikes), min_credit: minCredit });
        if (checkDate) p.set('as_of', checkDate);
        if (alive) setT(prev => (prev && (prev.requested_date ?? '') !== checkDate ? null : prev));
        const r = await apiFetch(`/historical/prior-close-spreads/today?${p}`);
        if (!alive) return;
        setT(r); setErr('');
        // Refresh every minute while the session is live or about to open
        if (!checkDate && (r.is_live || r.awaiting_open)) timer = setTimeout(load, 60_000);
      } catch (e) {
        if (alive) setErr(e.message ?? 'Could not load today’s setup.');
      }
    }
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, [width, roundStrikes, minCredit, checkDate]);

  // Admin-only date picker to re-check past days
  // Date picker is admin-only; Back to Today shows for everyone (Day Detail links set a date too)
  const picker = (isAdmin || checkDate) && (
    <div className="ml-auto flex items-center gap-1.5">
      {isAdmin && <>
        <span className="text-[9px] font-semibold uppercase tracking-wider text-[var(--c-text-dimmed)]">Check date</span>
        <input type="date" value={checkDate} max={new Date().toISOString().slice(0, 10)}
          onChange={e => { setT(null); setCheckDate(e.target.value); }}
          style={{ colorScheme: 'dark' }}
          className="rounded-lg border border-[var(--c-border)] bg-[var(--c-bg-page)] px-2 py-0.5 text-xs text-[var(--c-text-primary)] outline-none focus:border-cyan-500/50" />
      </>}
      {checkDate && (
        <button type="button" onClick={() => { setT(null); setCheckDate(''); }}
          className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-[var(--c-cyan-strong)] hover:bg-cyan-500/20">
          Back to Today
        </button>
      )}
    </div>
  );

  if (err) return (
    <div className="mb-4 flex items-center rounded-2xl border border-[var(--c-border)] bg-[var(--c-bg-panel)] px-4 py-3 text-xs text-[var(--c-text-faint)]">
      {err}{picker}
    </div>
  );
  if (!t) return (
    <div className="mb-4 h-24 animate-pulse rounded-2xl border border-[var(--c-border)] bg-[var(--c-bg-panel)]" />
  );

  const isPut  = t.side === 'put';
  const kind   = isPut ? 'Put' : 'Call';
  const hist   = t.history;
  // Recommend the distance with the best Edge Setup win rate (ties go to the farther strike)
  const best   = hist ? OFFSETS.reduce((a, o) => (hist[o].win_pct >= hist[a].win_pct ? o : a), '0') : '10';
  const rec    = t.legs?.[best];
  const closed = !t.is_live;

  const heading = t.requested_date ? 'Checking Past Day'
    : t.is_today ? (t.is_live ? 'Today’s Setup' : 'Today’s Setup · Closed') : 'Last Trading Day';

  return (
    <div id="pcs-today" className={`mb-4 rounded-2xl border p-4 ${
      t.edge
        ? isPut ? 'border-emerald-500/40 bg-emerald-500/[0.06]' : 'border-rose-500/40 bg-rose-500/[0.06]'
        : 'border-[var(--c-border)] bg-[var(--c-bg-panel)]'
    }`}>
      <div className={`flex flex-wrap items-center gap-2 ${collapsed ? '' : 'mb-3'}`}>
        <button type="button" onClick={toggle} title={collapsed ? 'Expand' : 'Collapse'}
          className="flex items-center gap-2 rounded-md text-left hover:opacity-80">
          <span className={`inline-block text-[10px] text-[var(--c-text-dimmed)] transition-transform duration-150 ${collapsed ? '' : 'rotate-90'}`}>▶</span>
          <span className="text-[10px] font-bold uppercase tracking-widest text-[var(--c-text-dimmed)]">{heading}</span>
        </button>
        {/* One trading day back / forward. Forward past the last completed day returns to the live view. */}
        <div className="flex items-center gap-1">
          <button type="button" title={`Previous trading day (${fmtDay(t.prior_date)})`}
            onClick={() => { setT(null); setCheckDate(t.prior_date); }}
            className="rounded-md border border-[var(--c-border)] bg-[var(--c-hover)] px-1.5 text-xs leading-5 text-[var(--c-text-secondary)] hover:border-cyan-500/40 hover:text-[var(--c-cyan)]">
            ◀
          </button>
          <p className="text-xs font-semibold text-[var(--c-text-primary)]">{fmtDay(t.session_date)}</p>
          <button type="button" disabled={!checkDate}
            title={!checkDate ? 'Already showing the latest day'
              : t.next_date && t.next_date < t.today ? `Next trading day (${fmtDay(t.next_date)})` : 'Back to today'}
            onClick={() => { setT(null); setCheckDate(t.next_date && t.next_date < t.today ? t.next_date : ''); }}
            className="rounded-md border border-[var(--c-border)] bg-[var(--c-hover)] px-1.5 text-xs leading-5 text-[var(--c-text-secondary)] hover:border-cyan-500/40 hover:text-[var(--c-cyan)] disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:border-[var(--c-border)] disabled:hover:text-[var(--c-text-secondary)]">
            ▶
          </button>
        </div>
        {t.is_live && (
          <span className="flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-bold text-[var(--c-emerald-strong)]">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />LIVE
          </span>
        )}
        {t.awaiting_open && (
          <span className="text-[10px] text-[var(--c-text-faint)]">Today’s setup will be checked at the 9:30 AM ET open.</span>
        )}
        {t.requested_date && t.requested_date !== t.session_date && (
          <span className="text-[10px] text-[var(--c-amber)]">No session on {fmtDay(t.requested_date)}, so this shows the trading day before it.</span>
        )}
        {collapsed && (t.edge
          ? <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${isPut ? 'bg-emerald-500/15 text-[var(--c-emerald)]' : 'bg-rose-500/15 text-[var(--c-rose)]'}`}>
              EDGE · Sell {kind} Credit Spread{rec ? ` ${rec.short}/${rec.long}` : ''}
            </span>
          : <span className="rounded bg-[var(--c-hover)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--c-text-muted)]">No Edge Setup</span>)}
        {picker}
      </div>

      {!collapsed && <div className="grid grid-cols-12 gap-4">
        {/* Verdict + checklist */}
        <div className="col-span-5 space-y-3">
          {t.edge ? (
            <div>
              <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[9px] font-bold text-[var(--c-violet-strong)]">EDGE SETUP</span>
              <p className={`mt-1.5 text-xl font-bold ${isPut ? 'text-[var(--c-emerald)]' : 'text-[var(--c-rose)]'}`}>
                Sell a {kind} Credit Spread
              </p>
              {rec && (
                <p className="mt-1 text-sm text-[var(--c-text-secondary)]">
                  Short <span className="font-mono font-bold text-[var(--c-text-primary)]">{rec.short}{kind[0]}</span>
                  {' / '}Long <span className="font-mono font-bold text-[var(--c-text-primary)]">{rec.long}{kind[0]}</span>
                  <span className="text-[var(--c-text-dimmed)]"> · {best === '0' ? 'at' : `${best} pts ${isPut ? 'below' : 'above'}`} the prior close · 0DTE · hold to close</span>
                </p>
              )}
              {Number(t.min_credit) > 0 && (
                <p className="mt-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/[0.06] px-2 py-1 text-[11px] text-[var(--c-text-secondary)]">
                  <span className="font-semibold text-[var(--c-cyan)]">Entry:</span> {entryText(t.min_credit)}
                </p>
              )}
              {hist && (
                <p className="mt-1 text-[11px] text-[var(--c-text-muted)]">
                  {Number(t.min_credit) > 0
                    ? <>With this entry rule, this spread won {hist[best].wins} of {hist[best].days} trades on past Edge Setup {kind.toLowerCase()} days ({hist[best].win_pct}%); {hist[best].skipped} days never reached the credit and were skipped.</>
                    : <>This spread won on {hist[best].wins} of {hist[best].days} Edge Setup {kind.toLowerCase()} days in the 3 years before this day ({hist[best].win_pct}%).</>}
                </p>
              )}
            </div>
          ) : (
            <div>
              <p className="text-xl font-bold text-[var(--c-text-muted)]">No Edge Setup</p>
              <p className="mt-1 text-[11px] text-[var(--c-text-faint)]">
                {t.side
                  ? 'Both conditions below must be met. No trade is suggested for this day.'
                  : 'SPX opened exactly at the prior close. No trade is suggested for this day.'}
              </p>
            </div>
          )}

          {t.side && (
            <div className="space-y-1.5 rounded-xl border border-[var(--c-border)] bg-[var(--c-hover-faint)] p-3">
              <Check ok={t.gap_ok}>
                Gap {isPut ? 'up' : 'down'} of {Math.abs(t.gap).toFixed(1)} pts is {t.gap_atr}× the 14-day average range
                <span className="text-[var(--c-text-faint)]"> (needs {t.min_gap_atr}× or more, about {(t.atr * t.min_gap_atr).toFixed(1)} pts)</span>
              </Check>
              <Check ok={t.beyond_prior_range}>
                Opened at {t.open} {isPut ? `above the prior day’s high of ${t.prior_high}` : `below the prior day’s low of ${t.prior_low}`}
              </Check>
            </div>
          )}
        </div>

        {/* Strikes at each distance */}
        <div className="col-span-7">
          <div className="mb-2 grid grid-cols-4 gap-2 text-center">
            {[['Prior Close', t.prior_close], ['Open', t.open], [t.is_live ? 'Last' : 'Close', t.last], ['Day Range', `${t.low} – ${t.high}`]].map(([l, v]) => (
              <div key={l} className="rounded-lg border border-[var(--c-border)] bg-[var(--c-bg-panel)] px-2 py-1.5">
                <p className="text-[9px] uppercase tracking-wider text-[var(--c-text-dimmed)]">{l}</p>
                <p className="font-mono text-xs font-semibold text-[var(--c-text-primary)]">{v}</p>
              </div>
            ))}
          </div>

          {t.side && t.edge && (
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[9px] uppercase tracking-widest text-[var(--c-text-faint)]">
                  <th className="py-1 text-left">Distance</th>
                  <th className="py-1 text-right">Short</th>
                  <th className="py-1 text-right">Long</th>
                  <th className="py-1 text-right">{Number(t.min_credit) > 0 ? 'Win Rate (trades taken)' : '3-Yr Edge Win Rate'}</th>
                  {Number(t.min_credit) > 0 && <th className="py-1 text-center">Entry</th>}
                  <th className="py-1 text-center">{closed ? 'Result' : 'Right Now'}</th>
                </tr>
              </thead>
              <tbody>
                {OFFSETS.map(o => {
                  const l = t.legs[o];
                  const h = hist?.[o];
                  const b = closed ? RESULT_BADGE[l.status] : LIVE_STATUS[l.status];
                  return (
                    <tr key={o} className={`border-t border-white/[0.04] ${o === best ? 'bg-violet-500/[0.08]' : ''}`}>
                      <td className="py-1.5 text-[var(--c-text-secondary)]">
                        {OFFSET_LABEL[o]}
                        {o === best && <span className="ml-1.5 rounded bg-violet-500/20 px-1 text-[8px] font-bold text-[var(--c-violet-strong)]">SUGGESTED</span>}
                      </td>
                      <td className="py-1.5 text-right font-mono text-[var(--c-text-primary)]">{l.short}</td>
                      <td className="py-1.5 text-right font-mono text-[var(--c-text-dimmed)]">{l.long}</td>
                      <td className={`py-1.5 text-right font-mono font-semibold ${h ? winColor(h.win_pct) : 'text-[var(--c-text-faint)]'}`}
                        title={h ? `${h.wins} wins, ${h.partials} partial, ${h.losses} losses on ${h.days} Edge Setup ${kind.toLowerCase()} days` : ''}>
                        {h ? `${h.win_pct}%` : '—'}
                      </td>
                      {Number(t.min_credit) > 0 && (
                        <td className="py-1.5 text-center text-[10px]">
                          {l.entered === true
                            ? <span className="text-[var(--c-emerald)]" title={`Spread reached the credit at ${l.entry_time} ET`}>✓ {fmtTime(l.entry_time)}{l.credit != null ? ` · $${l.credit.toFixed(2)}` : ''}</span>
                            : l.entered === false
                              ? <span className="text-[var(--c-text-faint)]" title="Never reached the credit by 10:30 AM ET — no trade">Skipped</span>
                              : <span className="text-[var(--c-text-faint)]" title={t.is_live ? 'Not reached yet. Option prices run about 15 minutes behind the market' : 'No recorded option prices for this day'}>{t.is_live ? 'Check by 10:30' : '—'}</span>}
                        </td>
                      )}
                      <td className="py-1.5 text-center">
                        <span title={l.touched ? 'Price has traded through the short strike today' : 'Price has not reached the short strike'}
                          className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${b.cls}`}>
                          {b.label}{l.touched && l.status === 'win' ? '*' : ''}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          {t.edge && (
            <p className="mt-1.5 text-[9px] text-[var(--c-text-faint)]">
              {width}-pt wide spread. {closed ? 'Result is based on the closing price.' : '“Right now” compares the current SPX price with each strike; the spread is judged on the close.'}
              {' '}* = price traded through the short strike at some point.
            </p>
          )}
        </div>
      </div>}
      {!collapsed && isAdmin && (checkDate || t.is_today) && t.side && (
        <SpreadValuePanel date={t.session_date} width={width} defaultOffset={best} kind={kind} live={t.is_live} />
      )}
    </div>
  );
}

// ── Summary: average win / loss per day, week and month ──────────────────────

const CONTRACTS = [1, 2, 5, 10];

function PnlSummary({ pnl, width, filterText, minCredit = 0 }) {
  const offs = OFFSETS.filter(o => pnl[o]);
  const [off, setOff] = useState(offs.includes('10') ? '10' : offs[0]);
  const [qty, setQty] = useState(1);
  const p = pnl[off] ?? pnl[offs[0]];
  if (!p) return null;

  const usd = v => (v == null ? '—' : `${v < 0 ? '-' : v > 0 ? '+' : ''}$${Math.abs(v * qty).toLocaleString(undefined, { maximumFractionDigits: 0 })}`);
  const tone = v => (v == null ? 'text-[var(--c-text-faint)]' : v > 0 ? 'text-[var(--c-emerald)]' : v < 0 ? 'text-[var(--c-rose)]' : 'text-[var(--c-text-secondary)]');
  const ROWS = [
    ['daily',   'Daily',   'trading day'],
    ['weekly',  'Weekly',  'week'],
    ['monthly', 'Monthly', 'month'],
  ];

  return (
    <div id="pcs-pnl" className="rounded-2xl border border-[var(--c-border)] bg-[var(--c-bg-panel)]">
      <div className="flex flex-wrap items-center gap-3 border-b border-[var(--c-border)] px-4 py-3">
        <p className="text-xs font-semibold uppercase tracking-widest text-[var(--c-text-dimmed)]">Summary — Average Win / Loss</p>
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1">
            <span className="text-[10px] uppercase tracking-wider text-[var(--c-text-dimmed)]">Strike:</span>
            {offs.map(o => (
              <button key={o} type="button" onClick={() => setOff(o)}
                className={`rounded px-2 py-0.5 text-[10px] font-semibold transition ${
                  off === o ? 'bg-cyan-500/15 text-[var(--c-cyan)]' : 'text-[var(--c-text-dimmed)] hover:text-[var(--c-text-secondary)]'}`}>
                {OFFSET_LABEL[o]}
              </button>
            ))}
          </div>
          <div id="pcs-contracts" className="flex items-center gap-1">
            <span className="text-[10px] uppercase tracking-wider text-[var(--c-text-dimmed)]">Contracts:</span>
            {CONTRACTS.map(n => (
              <button key={n} type="button" onClick={() => setQty(n)}
                className={`min-w-[28px] rounded px-2 py-0.5 text-[10px] font-semibold transition ${
                  qty === n ? 'bg-violet-500/20 text-[var(--c-violet-strong)]' : 'text-[var(--c-text-dimmed)] hover:text-[var(--c-text-secondary)]'}`}>
                {n}
              </button>
            ))}
          </div>
        </div>
      </div>

      <table className="w-full text-xs">
        <thead>
          <tr className="border-b border-[var(--c-border-subtle)] text-[10px] uppercase tracking-widest text-[var(--c-text-faint)]">
            <th className="px-4 py-2 text-left">Period</th>
            <th className="px-3 py-2 text-right">Periods Traded</th>
            <th className="px-3 py-2 text-right">Winning Periods</th>
            <th className="px-3 py-2 text-right">Avg Win</th>
            <th className="px-3 py-2 text-right">Avg Loss</th>
            <th className="px-3 py-2 text-right">Avg Net</th>
            <th className="px-4 py-2 text-right">Total</th>
          </tr>
        </thead>
        <tbody>
          {ROWS.map(([k, label, unit]) => {
            const r = p[k];
            return (
              <tr key={k} className="border-b border-white/[0.04]">
                <td className="px-4 py-2 font-semibold text-[var(--c-text-primary)]">{label}</td>
                <td className="px-3 py-2 text-right font-mono text-[var(--c-text-secondary)]">{r.periods}</td>
                <td className="px-3 py-2 text-right font-mono text-[var(--c-text-secondary)]"
                  title={`Share of ${unit}s that finished with a profit`}>{r.win_pct}%</td>
                <td className={`px-3 py-2 text-right font-mono ${tone(r.avg_win)}`}
                  title={`Average result of the ${unit}s that made money`}>{usd(r.avg_win)}</td>
                <td className={`px-3 py-2 text-right font-mono ${tone(r.avg_loss)}`}
                  title={`Average result of the ${unit}s that lost money`}>{usd(r.avg_loss)}</td>
                <td className={`px-3 py-2 text-right font-mono font-bold ${tone(r.avg_net)}`}
                  title={`Average result across every ${unit}, wins and losses together`}>{usd(r.avg_net)}</td>
                <td className={`px-4 py-2 text-right font-mono font-bold ${tone(r.total)}`}>{usd(r.total)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <p className="px-4 py-2 text-[9px] leading-relaxed text-[var(--c-text-faint)]">
        {minCredit > 0
          ? <>Sells {qty} {width}-pt spread{qty > 1 ? 's' : ''} the first time the spread is worth at least ${minCredit.toFixed(2)} before 10:30 AM ET, on each day included ({filterText.charAt(0).toLowerCase() + filterText.slice(1)}), and holds to the close. {p.skipped} day{p.skipped === 1 ? '' : 's'} never reached the credit and were skipped{p.no_data ? `; ${p.no_data} earlier day${p.no_data === 1 ? '' : 's'} have no recorded option prices and are left out` : ''}. </>
          : <>Sells {qty} {width}-pt spread{qty > 1 ? 's' : ''} at the open on each day included ({filterText.charAt(0).toLowerCase() + filterText.slice(1)}) and holds to the close. </>}
        Weeks and months only count periods with at least one trade.{' '}
        {p.market_days > 0 && minCredit <= 0 && `Credits use actual traded prices from the first five minutes (9:31–9:35 ET) for ${p.market_days} day${p.market_days === 1 ? '' : 's'}${p.first_market_date ? ` from ${p.first_market_date} on` : ''}. `}
        {p.market_days > 0 && minCredit > 0 && 'Credits are the actual traded spread price at the minute it reached the target. '}
        {p.model_days > 0 && `${p.model_days} earlier day${p.model_days === 1 ? '' : 's'} use a pricing-model estimate instead, which tends to run high. `}
        Commissions and fees are not included.
      </p>
    </div>
  );
}

// ── Main page ────────────────────────────────────────────────────────────────

export default function PriorCloseSpreads() {
  const { role }   = useAuth();
  const canSeePnl  = role === 'admin' || role === 'superuser';
  // Top "Today's Setup" card state lives here so Day Detail rows can open it on a date
  const [checkDate, setCheckDate] = useState('');
  const [setupCollapsed, setSetupCollapsedRaw] = useState(() => localStorage.getItem('pcs-today-collapsed') === '1');
  const setSetupCollapsed = v => { localStorage.setItem('pcs-today-collapsed', v ? '1' : '0'); setSetupCollapsedRaw(v); };
  function openSetup(date) {
    setCheckDate(date);
    setSetupCollapsed(false);
    document.getElementById('pcs-today')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  const [form,     setForm]     = useState({ ...DEFAULTS });
  const [results,  setResults]  = useState(null);
  const [loading,  setLoading]  = useState(false);
  const [error,    setError]    = useState('');
  const [regOffset, setRegOffset] = useState('10');

  const set = k => v => setForm(f => ({ ...f, [k]: v }));

  async function runQuery() {
    setLoading(true); setError(''); setResults(null);
    try {
      const params = new URLSearchParams({
        start_date:    form.start_date,
        end_date:      form.end_date,
        day_filter:    form.day_filter,
        spread_width:  form.spread_width,
        round_strikes: String(form.round_strikes),
        min_credit:    form.min_credit,
      });
      setResults(await apiFetch(`/historical/prior-close-spreads?${params}`));
    } catch (e) {
      setError(e.message ?? 'Query failed.');
    } finally {
      setLoading(false);
    }
  }

  // Running P&L for the selected offset (chronological), shown newest-first
  const running = useMemo(() => {
    if (!results?.days || !canSeePnl) return [];
    let total = 0;
    return results.days.map(d => {
      const pnl = d.legs[regOffset]?.pnl;
      if (pnl == null) return null;
      total = Math.round((total + pnl) * 100) / 100;
      return total;
    });
  }, [results, regOffset, canSeePnl]);

  function exportCsv() {
    const cols = ['Date', 'Spread', 'Edge Setup', 'Prior Close', 'Prior High', 'Prior Low', 'Open', 'High', 'Low', 'Close',
      'Gap Pts', 'Gap %', '14d ATR', 'Gap/ATR', 'VIX'];
    OFFSETS.forEach(o => cols.push(`${OFFSET_SHORT[o]} Short`, `${OFFSET_SHORT[o]} Long`, `${OFFSET_SHORT[o]} Result`, `${OFFSET_SHORT[o]} Touched`, `${OFFSET_SHORT[o]} Traded`, `${OFFSET_SHORT[o]} Entry Time`));
    if (canSeePnl) OFFSETS.forEach(o => cols.push(`${OFFSET_SHORT[o]} Credit`, `${OFFSET_SHORT[o]} P&L`, `${OFFSET_SHORT[o]} Price Source`, `${OFFSET_SHORT[o]} Model Credit`));
    const rows = results.days.map(d => {
      const r = [d.date, d.side === 'put' ? 'Put' : 'Call', d.edge ? 1 : 0, d.prior_close, d.prior_high, d.prior_low,
        d.open, d.high, d.low, d.close, d.gap, d.gap_pct, d.atr ?? '', d.gap_atr ?? '', d.vix ?? ''];
      OFFSETS.forEach(o => { const l = d.legs[o]; r.push(l.short, l.long, l.result, l.touched ? 1 : 0, l.entered === true ? 'Yes' : l.entered === false ? 'Skipped' : 'No data', l.entry_time ?? ''); });
      if (canSeePnl) OFFSETS.forEach(o => { const l = d.legs[o]; r.push(l.credit ?? '', l.pnl ?? '', l.basis === 'market' ? 'Actual' : l.basis === 'model' ? 'Model' : '', l.model_credit ?? (l.basis === 'model' ? l.credit : '') ?? ''); });
      return r.join(',');
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([[cols.join(','), ...rows].join('\n')], { type: 'text/csv' }));
    a.download = `SPX_prior_close_spreads_${form.day_filter}_${form.start_date}_${form.end_date}.csv`;
    a.click();
  }

  const s = results?.summary;
  const width = results?.params?.spread_width ?? Number(form.spread_width);

  return (
    <div className="p-4 md:p-5">

      {/* ── Header ─────────────────────────────────────────────────────── */}
      <div className="mb-4 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold text-[var(--c-text-primary)]">Prior Close Spreads</h1>
          <p className="text-sm text-[var(--c-text-muted)]">0DTE credit spread win rates using the prior day’s close as the line in the sand</p>
        </div>
        <button id="pcs-run" onClick={runQuery} disabled={loading}
          className="rounded-lg bg-violet-600 px-4 py-1.5 text-xs font-bold text-[var(--c-text-primary)] transition hover:bg-violet-500 disabled:opacity-50">
          {loading ? 'Running…' : '▶  Run Query'}
        </button>
      </div>

      <TodaySetup width={form.spread_width} roundStrikes={form.round_strikes} minCredit={form.min_credit} isAdmin={canSeePnl}
        checkDate={checkDate} setCheckDate={setCheckDate}
        collapsed={setupCollapsed} setCollapsed={setSetupCollapsed} />

      <PageGuide
        guideKey="prior-close-spreads"
        title="How often a credit spread placed at the prior day’s close would have expired worthless."
        description="When SPX opens above yesterday’s close, this page tests selling a put credit spread at or below that close. When it opens below, it tests a call credit spread at or above it. Each spread is held to the close, and the page shows how often it won at three distances from the prior close."
        steps={[
          { text: 'The box at the top checks today against the Edge Setup rules once SPX opens at 9:30 AM ET. On an Edge Setup day it suggests the credit spread to sell, with the strikes and how often that spread has won on past Edge Setup days. On weekends, holidays and before the open it shows the last trading day. Use the ◀ and ▶ arrows beside the date to step back or forward one trading day at a time.', targetId: 'pcs-today' },
          { text: 'Pick the date range you want to study. The page will tell you if you ask for dates outside the history it has.', targetId: 'pcs-inputs' },
          { text: 'Choose which days to include. Gap Up days are tested with put spreads, Gap Down days with call spreads, and All Gaps includes both. Edge Setup keeps only the larger gaps that also opened beyond the prior day’s high or low, the days where the prior close has held up best.', targetId: 'pcs-filter' },
          { text: 'Set the spread width and choose whether strikes are rounded to real 5-point SPX strikes. Rounding always moves the short strike further away from price, never closer.', targetId: 'pcs-strikes' },
          { text: 'Choose the entry rule. At Open sells every day at the opening price. The credit rules ($1.00, $1.25 or $1.50) only sell once the spread is worth that much before 10:30 AM ET and skip the day if it never gets there, which tested better than selling at the open. Credit rules can only be tested from Dec 2024 on, where option prices are recorded.', targetId: 'pcs-entry' },
          { text: 'Click Run Query to calculate the results.', targetId: 'pcs-run' },
          { text: 'Each card shows the win rate with the short strike at the prior close, 5 points beyond it, or 10 points beyond it. Below the win rate you can see wins, partial losses and full losses, and how often price never even traded through the short strike. Hover any card for a plain-English explanation.', targetId: 'pcs-summary' },
          { text: 'Summary shows the average win and loss per trading day, week and month if you sold the spread at the open on every day included and held it to the close. Pick the strike distance and the number of contracts (1, 2, 5 or 10) to see the dollars change. Recent days use actual traded prices; older days use an estimate that tends to run high.', targetId: 'pcs-pnl' },
          { text: 'Day Detail lists every day, newest first, with the prior close, the day’s prices, and the short and long strike plus the result for each of the three distances. Click any date to open that day in the Edge Setup box at the top of the page. Export CSV downloads the full list.', targetId: 'pcs-detail' },
          ...(canSeePnl ? [
            { text: 'Admin: use Check Date in the top box to see whether any past day was an Edge Setup, which spread it suggested, and how each strike finished. Click Back to Today to return to the live view.', targetId: 'pcs-today' },
            { text: 'Admin: Spread Value Through the Day shows today during market hours, updating every minute and running about 15 minutes behind the market. Pick a date with Check Date to see a past day. It charts what the spread traded for each minute, with the best value and when it happened, the value at the open, the model estimate, and the close. Below it, SPX price for the same minutes shows the prior close and your short strike, so you can see how close price came. Hover either chart to read both at the same time. Switch distances with the buttons above the chart.', targetId: 'pcs-today' },
            { text: 'Admin: the P&L columns show the opening credit for the selected distance and add up the result of selling one spread every day. From Dec 2024 on the credit is the actual traded price at 9:31–9:35 ET; earlier days (marked with a dot) use a model estimate, which tends to run high.', targetId: 'pcs-register' },
          ] : []),
        ]}
      />

      <div className="grid grid-cols-12 gap-4">

        {/* ── Left: Inputs ───────────────────────────────────────────── */}
        <div id="pcs-inputs" className="col-span-3 rounded-2xl border border-[var(--c-border)] bg-[var(--c-bg-panel)] p-4">
          <p className="mb-3 text-[10px] font-bold uppercase tracking-widest text-[var(--c-text-dimmed)]">Query Inputs</p>

          <div className="space-y-4">
            <div>
              <Lbl>Date Range</Lbl>
              <div className="space-y-1.5">
                <div>
                  <p className="mb-0.5 text-[9px] uppercase tracking-wider text-[var(--c-text-dimmed)]">From</p>
                  <input type="date" value={form.start_date} onChange={e => set('start_date')(e.target.value)}
                    style={{ colorScheme: 'dark' }} className={inputCls} />
                </div>
                <div>
                  <p className="mb-0.5 text-[9px] uppercase tracking-wider text-[var(--c-text-dimmed)]">To</p>
                  <input type="date" value={form.end_date} onChange={e => set('end_date')(e.target.value)}
                    style={{ colorScheme: 'dark' }} className={inputCls} />
                </div>
              </div>
              {results?.data_range && (
                <p className="mt-1 text-[9px] text-[var(--c-text-faint)]">
                  SPX history available {results.data_range.first} to {results.data_range.last}
                </p>
              )}
            </div>

            <div id="pcs-filter">
              <Lbl>Days Included</Lbl>
              <div className="grid grid-cols-2 gap-1">
                {FILTERS.map(f => (
                  <button key={f.v} type="button" onClick={() => set('day_filter')(f.v)}
                    className={`rounded-lg border py-1.5 text-xs font-medium transition ${
                      form.day_filter === f.v
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-[var(--c-cyan)]'
                        : 'border-[var(--c-border)] bg-[var(--c-hover)] text-[var(--c-text-muted)] hover:border-white/20'
                    }`}>
                    {f.l}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[9px] leading-relaxed text-[var(--c-text-faint)]">{FILTER_TEXT[form.day_filter]}</p>
            </div>

            <div id="pcs-entry">
              <Lbl>Entry Rule · credit by 10:30 AM</Lbl>
              <div className="grid grid-cols-2 gap-1">
                {ENTRY_RULES.map(r => (
                  <button key={r.v} type="button" onClick={() => set('min_credit')(r.v)}
                    className={`rounded-lg border py-1.5 text-xs font-medium transition ${
                      form.min_credit === r.v
                        ? 'border-cyan-500/50 bg-cyan-500/15 text-[var(--c-cyan)]'
                        : 'border-[var(--c-border)] bg-[var(--c-hover)] text-[var(--c-text-muted)] hover:border-white/20'
                    }`}>
                    {r.l}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[9px] leading-relaxed text-[var(--c-text-faint)]">
                {entryText(form.min_credit)}
                {Number(form.min_credit) > 0 && ' Needs recorded option prices, so only days from Dec 2024 on can be tested.'}
              </p>
            </div>

            <div id="pcs-strikes" className="space-y-3">
              <div>
                <Lbl>Spread Width</Lbl>
                <Seg options={[{ v: '5', l: '5 pts' }, { v: '10', l: '10 pts' }]}
                  value={form.spread_width} onChange={set('spread_width')} />
              </div>
              <div className="rounded-xl border border-[var(--c-border)] bg-[var(--c-hover-faint)] p-3">
                <Lbl>Round to Listed Strikes</Lbl>
                <button type="button" onClick={() => set('round_strikes')(!form.round_strikes)}
                  className={`relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors duration-200 ${
                    form.round_strikes ? 'bg-violet-600' : 'bg-[var(--c-hover-strong)]'
                  }`}>
                  <span className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform duration-200 ${
                    form.round_strikes ? 'translate-x-5' : 'translate-x-0'
                  }`} />
                </button>
                <p className="mt-2 text-[10px] leading-relaxed text-[var(--c-text-muted)]">
                  {form.round_strikes
                    ? 'On: short strike moves out to the next real 5-point SPX strike (puts round down, calls round up).'
                    : 'Off: short strike is the exact prior close (± 5 or 10 pts).'}
                </p>
              </div>
            </div>

            {error && (
              <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-[var(--c-rose-strong)]">{error}</div>
            )}

            <button onClick={runQuery} disabled={loading}
              className="w-full rounded-xl bg-violet-600 py-2.5 text-sm font-bold text-[var(--c-text-primary)] transition hover:bg-violet-500 disabled:opacity-50">
              {loading ? 'Running…' : '▶  RUN QUERY'}
            </button>
          </div>
        </div>

        {/* ── Right: Results ──────────────────────────────────────────── */}
        <div className="col-span-9 space-y-4">

          {loading && (
            <div className="flex h-48 items-center justify-center rounded-2xl border border-[var(--c-border)] bg-[var(--c-bg-panel)]">
              <div className="text-center">
                <div className="mx-auto mb-3 h-8 w-8 animate-spin rounded-full border-2 border-violet-500/30 border-t-violet-400" />
                <p className="text-sm text-[var(--c-text-muted)]">Scoring spreads…</p>
              </div>
            </div>
          )}

          {!results && !loading && (
            <div className="flex h-48 items-center justify-center rounded-2xl border border-dashed border-[var(--c-border)] bg-[var(--c-bg-panel)]">
              <p className="text-sm text-[var(--c-text-faint)]">Configure inputs and click Run Query</p>
            </div>
          )}

          {results && s && (
            <>
              {/* ── Summary ─────────────────────────────────────────── */}
              <div id="pcs-summary" className="space-y-3">
                <div className="grid grid-cols-3 gap-3">
                  <MetricCard label="Days Analyzed" value={s.days.toLocaleString()}
                    sub={`${results.params.start_date} → ${results.params.end_date}`}
                    tooltip={[`${s.days} trading days matched your filter`, FILTER_TEXT[results.params.day_filter],
                      ...(s.skipped_flat ? [`${s.skipped_flat} days opened exactly at the prior close and were skipped.`] : [])]} />
                  <MetricCard label="Put Spread Days (Gap Up)" value={s.put_days.toLocaleString()}
                    color="text-[var(--c-emerald)]"
                    tooltip={['Days SPX opened ABOVE the prior close', 'A put credit spread is tested below the prior close.']} />
                  <MetricCard label="Call Spread Days (Gap Down)" value={s.call_days.toLocaleString()}
                    color="text-[var(--c-rose)]"
                    tooltip={['Days SPX opened BELOW the prior close', 'A call credit spread is tested above the prior close.']} />
                </div>

                <SpreadRow title="Put Credit Spreads" subtitle="Gap-up days · short put at / below the prior close"
                  accent="emerald" stats={s.put} side="put" canSeePnl={canSeePnl} width={width} />
                <SpreadRow title="Call Credit Spreads" subtitle="Gap-down days · short call at / above the prior close"
                  accent="rose" stats={s.call} side="call" canSeePnl={canSeePnl} width={width} />
                {s.put && s.call && (
                  <SpreadRow title="All Spreads Combined" subtitle="Puts and calls together"
                    accent="cyan" stats={s.combined} side="both" canSeePnl={canSeePnl} width={width} />
                )}
              </div>

              {/* ── P&L summary (everyone) ──────────────────────────── */}
              {s.pnl && Object.keys(s.pnl).length > 0 && (
                <PnlSummary pnl={s.pnl} width={width} filterText={FILTER_TEXT[results.params.day_filter]} minCredit={Number(results.params.min_credit ?? 0)} />
              )}

              {/* ── Day detail ──────────────────────────────────────── */}
              <div id="pcs-detail" className="rounded-2xl border border-[var(--c-border)] bg-[var(--c-bg-panel)]">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--c-border)] px-4 py-3">
                  <p className="text-xs font-semibold uppercase tracking-widest text-[var(--c-text-dimmed)]">
                    Day Detail — {results.days.length.toLocaleString()} days
                  </p>
                  {canSeePnl && (
                    <div id="pcs-register" className="flex items-center gap-1.5">
                      <span className="text-[10px] uppercase tracking-wider text-[var(--c-text-dimmed)]">P&amp;L:</span>
                      {OFFSETS.map(o => (
                        <button key={o} type="button" onClick={() => setRegOffset(o)}
                          className={`rounded px-2 py-0.5 text-[10px] font-semibold transition ${
                            regOffset === o
                              ? 'bg-emerald-500/20 text-[var(--c-emerald-strong)]'
                              : 'text-[var(--c-text-dimmed)] hover:text-[var(--c-text-secondary)]'
                          }`}>
                          {OFFSET_LABEL[o]}
                        </button>
                      ))}
                      <span className="text-[10px] text-[var(--c-text-faint)]">· ${width} wide · actual prices where recorded</span>
                    </div>
                  )}
                  <button onClick={exportCsv}
                    className="rounded-lg border border-cyan-500/30 bg-cyan-500/10 px-3 py-1 text-xs font-medium text-[var(--c-cyan-strong)] transition hover:bg-cyan-500/20">
                    ↓ Export CSV
                  </button>
                </div>

                <div className="overflow-auto rounded-b-2xl" style={{ maxHeight: '600px' }}>
                  <table className="w-full whitespace-nowrap text-xs">
                    <thead className="sticky top-0 z-10 bg-[var(--c-bg-panel)] shadow-[0_1px_0_var(--c-border-subtle)]">
                      <tr className="text-[9px] uppercase tracking-widest text-[var(--c-text-faint)]">
                        <th colSpan={8} />
                        {OFFSETS.map(o => (
                          <th key={o} colSpan={3} className="border-l border-[var(--c-border-subtle)] px-2 pt-2 text-center text-[var(--c-text-dimmed)]">
                            {OFFSET_LABEL[o]}
                          </th>
                        ))}
                        {canSeePnl && <th colSpan={3} className="border-l border-[var(--c-border-subtle)] px-2 pt-2 text-center text-[var(--c-violet-strong)]/80">P&amp;L ({OFFSET_SHORT[regOffset]})</th>}
                      </tr>
                      <tr className="border-b border-[var(--c-border-subtle)] text-[10px] uppercase tracking-widest text-[var(--c-text-faint)]">
                        <th className="px-3 py-2 text-left">Date</th>
                        <th className="px-2 py-2 text-left">Spread</th>
                        <th className="px-2 py-2 text-right">Gap</th>
                        <th className="px-2 py-2 text-right">Prior Close</th>
                        <th className="px-2 py-2 text-right">Open</th>
                        <th className="px-2 py-2 text-right">High</th>
                        <th className="px-2 py-2 text-right">Low</th>
                        <th className="px-2 py-2 text-right">Close</th>
                        {OFFSETS.map(o => [
                          <th key={`${o}s`} className="border-l border-[var(--c-border-subtle)] px-2 py-2 text-right">Short</th>,
                          <th key={`${o}l`} className="px-2 py-2 text-right">Long</th>,
                          <th key={`${o}r`} className="px-2 py-2 text-center">Result</th>,
                        ])}
                        {canSeePnl && [
                          <th key="cr" className="border-l border-[var(--c-border-subtle)] px-2 py-2 text-right">Credit</th>,
                          <th key="pl" className="px-2 py-2 text-right">P&amp;L</th>,
                          <th key="run" className="px-2 py-2 text-right">Running</th>,
                        ]}
                      </tr>
                    </thead>
                    <tbody>
                      {[...results.days].reverse().map((d, i) => {
                        const chrono = results.days.length - 1 - i;
                        const reg = d.legs[regOffset];
                        const run = running[chrono];
                        return (
                          <tr key={d.date} className="border-b border-white/[0.04] transition-colors hover:bg-white/[0.02]">
                            <td className="px-3 py-1.5 font-mono text-[var(--c-text-secondary)]">
                              <button type="button" onClick={() => openSetup(d.date)}
                                title="Open this day in the Edge Setup box at the top of the page"
                                className="underline decoration-dotted underline-offset-2 hover:text-[var(--c-cyan)]">
                                {d.date}
                              </button>
                              {d.edge && results.params.day_filter !== 'edge' && (
                                <span title={`Edge Setup day — both conditions were met at the open:\n1. The gap was at least ¼ of the 14-day average daily range (this day: ${d.gap_atr}×).\n2. SPX opened ${d.side === 'put' ? 'above the prior day’s high' : 'below the prior day’s low'}.`} className="ml-1 rounded bg-violet-500/20 px-1 text-[8px] font-bold text-[var(--c-violet-strong)]">EDGE</span>
                              )}
                            </td>
                            <td className="px-2 py-1.5">
                              <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                                d.side === 'put' ? 'bg-emerald-500/15 text-[var(--c-emerald)]' : 'bg-rose-500/15 text-[var(--c-rose)]'
                              }`}>{d.side === 'put' ? 'PUT' : 'CALL'}</span>
                            </td>
                            <td className={`px-2 py-1.5 text-right font-mono ${d.gap > 0 ? 'text-[var(--c-emerald)]' : 'text-[var(--c-rose)]'}`}
                              title={d.gap_atr != null ? `${d.gap_pct}% · ${d.gap_atr}× the 14-day average range` : `${d.gap_pct}%`}>
                              {d.gap > 0 ? '+' : ''}{d.gap.toFixed(1)}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono font-semibold text-[var(--c-text-primary)]">{d.prior_close}</td>
                            <td className="px-2 py-1.5 text-right font-mono text-[var(--c-text-muted)]">{d.open}</td>
                            <td className="px-2 py-1.5 text-right font-mono text-[var(--c-text-secondary)]">{d.high}</td>
                            <td className="px-2 py-1.5 text-right font-mono text-[var(--c-text-secondary)]">{d.low}</td>
                            <td className="px-2 py-1.5 text-right font-mono font-semibold text-[var(--c-text-primary)]">{d.close}</td>
                            {OFFSETS.map(o => {
                              const l = d.legs[o];
                              const b = l.entered === false ? { cls: 'bg-white/[0.04] text-[var(--c-text-faint)]', label: 'SKIP' }
                                : l.entered == null ? { cls: 'bg-white/[0.04] text-[var(--c-text-faint)]', label: 'N/A' }
                                : RESULT_BADGE[l.result];
                              return [
                                <td key={`${o}s`} className="border-l border-[var(--c-border-subtle)] px-2 py-1.5 text-right font-mono text-[var(--c-text-secondary)]">{l.short}</td>,
                                <td key={`${o}l`} className="px-2 py-1.5 text-right font-mono text-[var(--c-text-dimmed)]">{l.long}</td>,
                                <td key={`${o}r`} className="px-2 py-1.5 text-center">
                                  <span title={l.entered === false ? 'Skipped: the spread never reached the entry credit by 10:30 AM ET'
                                      : l.entered == null ? 'No recorded option prices for this day, so the entry rule can’t be checked'
                                      : `${l.entry_time ? `Entered ${l.entry_time} ET. ` : ''}${l.touched ? 'Price traded through the short strike during the day' : 'Price never reached the short strike'}`}
                                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${b.cls}`}>
                                    {b.label}{l.entered && l.touched && l.result === 'win' ? '*' : ''}
                                  </span>
                                </td>,
                              ];
                            })}
                            {canSeePnl && [
                              <td key="cr" className="border-l border-[var(--c-border-subtle)] px-2 py-1.5 text-right font-mono text-[var(--c-text-muted)]">
                                {reg.credit != null ? `$${reg.credit.toFixed(2)}` : '—'}
                                {reg.basis === 'model' && (
                                  <span title="Model estimate — no traded prices recorded for this day"
                                    className="ml-0.5 text-[var(--c-amber)]">•</span>
                                )}
                                {reg.basis === 'market' && reg.model_credit != null && (
                                  <span title={`Actual traded price (9:31–9:35 ET). The model would have estimated $${reg.model_credit.toFixed(2)}.`} className="ml-0.5 cursor-help text-[var(--c-text-faint)]">ⓘ</span>
                                )}
                              </td>,
                              <td key="pl" className={`px-2 py-1.5 text-right font-mono font-semibold ${
                                reg.pnl == null ? 'text-[var(--c-text-faint)]' : reg.pnl >= 0 ? 'text-[var(--c-emerald)]' : 'text-[var(--c-rose)]'}`}>
                                {money(reg.pnl)}
                              </td>,
                              <td key="run" className={`px-2 py-1.5 text-right font-mono font-bold ${
                                run == null ? 'text-[var(--c-text-faint)]' : run >= 0 ? 'text-[var(--c-emerald-strong)]' : 'text-[var(--c-rose-strong)]'}`}>
                                {money(run)}
                              </td>,
                            ]}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <p className="border-t border-[var(--c-border)] px-4 py-2 text-[9px] text-[var(--c-text-faint)]">
                  WIN* = expired worthless but price traded through the short strike at some point during the day.
                  {results.params.day_filter !== 'edge' && ' EDGE = the day met the Edge Setup conditions: a gap of at least ¼ of the 14-day average daily range, and an open beyond the prior day’s high (gap up) or low (gap down).'}{' '}
                  Strikes are measured from the prior day’s close; puts on gap-up days, calls on gap-down days, held to the close.
                  {canSeePnl && ' Credit: actual traded spread price averaged over 9:31–9:35 ET (Massive, last trades, not bid/ask) where recorded, from Dec 2024 on. Days marked • have no recorded prices and use a model estimate (Black-Scholes at the open, VIX as volatility), which tends to run high.'}
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
