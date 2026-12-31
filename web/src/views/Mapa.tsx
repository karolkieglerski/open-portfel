import { useMemo, useRef, useState } from 'react';
import ReactECharts from 'echarts-for-react';
import { cls, num, pct, pln } from '../api';
import { Kpi } from './Summary';
import { usePortfolio } from './usePortfolio';
import { InstrumentModal, splitInstrumentName } from './Instrument';
import { Download } from 'lucide-react';

/** Portfolio map (treemap à la market map): tile size = share of the portfolio,
 * colour = return over the selected horizon, groups = tag / account / portfolio. */
type Metric = 'd1' | 'ytd' | 'gain';
type GroupBy = 'tag' | 'account' | 'portfolio';

const METRIC_LABEL: Record<Metric, string> = { d1: 'Zmiana dzisiaj', ytd: 'Zmiana YTD', gain: 'Zysk od zakupu' };
const GROUP_LABEL: Record<GroupBy, string> = { tag: 'Tag', account: 'Konto', portfolio: 'Portfel' };
/** minimum colour scale per horizon (±%), so a quiet day is not over-saturated */
const SCALE_FLOOR: Record<Metric, number> = { d1: 1, ytd: 8, gain: 25 };

interface Leaf {
  group: string;
  label: string;
  ticker: string | null;
  name: string;
  account: string;
  portfolio: string;
  currency: string;
  quantity: number | null;
  price: number | null;
  value: number;
  cost: number | null;
  profit: number | null;
  mPln: number | null; // metric in PLN (day change / YTD change / gain)
}

interface Row extends Leaf {
  tag: string;
  ret: number | null;
  isCash: boolean;
  d1: number | null;
  d1Pct: number | null;
}

function heat(x: number | null, scale: number): string {
  if (x == null || !isFinite(x)) return '#eef1f5'; // no data / cash → neutral grey
  const t = Math.max(-1, Math.min(1, x / scale));
  const a = Math.abs(t);
  if (a < 0.015) return '#eef1f5';
  const hue = t > 0 ? 146 : 357;
  return `hsl(${hue} ${25 + a * 40}% ${93 - a * 22}%)`;
}

export function Mapa({ id }: { id: string }) {
  const { data, error } = usePortfolio(id);
  const [metric, setMetric] = useState<Metric>('d1');
  const [by, setBy] = useState<GroupBy>('tag');
  const [open, setOpen] = useState<string | null>(null);
  const chartRef = useRef<ReactECharts>(null);

  const rows: Row[] = useMemo(() => {
    if (!data) return [];
    const out: Row[] = [];
    for (const p of data.positions ?? []) {
      const raw = splitInstrumentName(p.name ?? p.ticker, p.ticker).code || p.ticker;
      const code = raw.replace(/^[A-Za-z]+_/, '') || raw;
      const ch = data.tickerChanges?.[p.ticker];
      out.push({
        group: '',
        label: code,
        ticker: p.ticker,
        name: p.name,
        account: p.account,
        portfolio: p.portfolio,
        currency: p.currency,
        quantity: p.quantity,
        price: p.price,
        value: p.value,
        cost: p.cost,
        profit: p.profit,
        mPln: null,
        tag: p.tag ?? 'Bez tagu',
        ret: p.returnPct,
        isCash: false,
        // chg.pln is ticker-level (all rows of the ticker); scale to this row's
        // value so split/merged rows add up (pln = value × pct/(100+pct))
        d1: ch?.d1 ? (p.value > 0 ? (p.value * ch.d1.pct) / (100 + ch.d1.pct) : ch.d1.pln) : null,
        d1Pct: ch?.d1?.pct ?? null,
      });
    }
    for (const c of data.cash ?? []) {
      out.push({
        group: '',
        label: c.currency,
        ticker: null,
        name: `Gotówka ${c.currency}`,
        account: c.account,
        portfolio: c.portfolio,
        currency: c.currency,
        quantity: c.amount,
        price: null,
        value: c.value,
        cost: null,
        profit: null,
        mPln: null,
        tag: 'Gotówka',
        ret: null,
        isCash: true,
        d1: null,
        d1Pct: null,
      });
    }
    return out;
  }, [data]);

  if (error) return <div className="error">{error}</div>;
  if (!data) return <div className="muted">Ładuję…</div>;

  const groupBy = (r: Row) =>
    by === 'tag' ? r.tag : by === 'account' ? r.account : data.portfolioNames?.[r.portfolio] ?? r.portfolio;

  // metric per row: day / YTD change from tickerChanges, gain from the position itself
  const metricOf = (r: Row): { pln: number | null; pct: number | null } => {
    if (r.isCash) return { pln: null, pct: null };
    if (metric === 'gain') return { pln: r.profit, pct: r.ret };
    const ch = data.tickerChanges?.[r.ticker!]?.[metric];
    if (!ch) return { pln: null, pct: null };
    // same scaling as d1: ticker-level pln → this row's share
    return { pln: r.value > 0 ? (r.value * ch.pct) / (100 + ch.pct) : ch.pln, pct: ch.pct };
  };

  // merge same ticker within a group (group portfolios list a ticker once per member;
  // across accounts too, unless we are grouping by account)
  const leaves = new Map<string, Row & { mPct: number | null }>();
  for (const r of rows) {
    const g = groupBy(r);
    const key = `${g}|${r.label}|${by === 'account' ? r.account : ''}`;
    const m = metricOf(r);
    const prev = leaves.get(key);
    if (prev) {
      prev.value += r.value;
      prev.cost = prev.cost != null && r.cost != null ? prev.cost + r.cost : null;
      prev.profit = prev.profit != null && r.profit != null ? prev.profit + r.profit : null;
      prev.d1 = (prev.d1 ?? 0) + (r.d1 ?? 0);
      continue;
    }
    leaves.set(key, { ...r, group: g, mPln: m.pln, mPct: null });
  }
  const leafList = [...leaves.values()].map((l) => {
    const m = metricOf(l);
    const pctVal =
      metric === 'gain'
        ? l.cost && l.cost > 0 && l.profit != null
          ? (l.profit / l.cost) * 100
          : null
        : m.pln != null && l.value - m.pln > 0
          ? (m.pln / (l.value - m.pln)) * 100
          : m.pct;
    return { ...l, mPln: m.pln, mPct: pctVal };
  });

  const total = leafList.reduce((s, l) => s + l.value, 0);
  const scale = Math.max(SCALE_FLOOR[metric], ...leafList.map((l) => Math.abs(l.mPct ?? 0)));
  const d1Sum = leafList.reduce((s, l) => s + (l.d1 ?? 0), 0);
  const profit = leafList.reduce((s, l) => s + (l.profit ?? 0), 0);
  const cost = leafList.reduce((s, l) => s + (l.cost ?? 0), 0);

  // groups ordered by value (tags keep their usual colour order via colorFor)
  const groups = new Map<string, typeof leafList>();
  for (const l of leafList) {
    if (!groups.has(l.group)) groups.set(l.group, []);
    groups.get(l.group)!.push(l);
  }
  const ordered = [...groups.entries()].sort((a, b) => b[1].reduce((s, l) => s + l.value, 0) - a[1].reduce((s, l) => s + l.value, 0));

  const tree = ordered.map(([g, list]) => ({
    name: g,
    value: list.reduce((s, l) => s + l.value, 0),
    itemStyle: { borderColor: '#fff', borderWidth: 3, gapWidth: 3 },
    children: list
      .sort((a, b) => b.value - a.value)
      .map((l) => ({
        name: l.label,
        value: Math.max(0, l.value),
        itemStyle: { color: heat(l.mPct, scale) },
        label: { formatter: l.mPct == null ? l.label : `${l.label}\n${pct(l.mPct, 2)}` },
        _leaf: l,
      })),
  }));

  const option = {
    tooltip: {
      trigger: 'item' as const,
      formatter: (p: any) => {
        const l = p.data?._leaf;
        if (!l) {
          const list = groups.get(p.name) ?? [];
          return `<b>${p.name}</b><br/>${pln(list.reduce((s, x) => s + x.value, 0))} (${num(((list.reduce((s, x) => s + x.value, 0) / total) * 100), 1)}%)`;
        }
        const share = total > 0 ? (l.value / total) * 100 : 0;
        const m = metricOf(l);
        const lines = [
          `<b>${l.label}</b> <span style="color:#94a3b8">${l.name}</span>`,
          `Wartość: <b>${pln(l.value)}</b> (${num(share, 1)}% portfela)`,
        ];
        if (l.isCash) {
          lines.push(`Saldo: ${num(l.quantity, 2)} ${l.currency}`);
        } else {
          if (l.quantity != null && l.price != null) lines.push(`Ilość: ${num(l.quantity, l.quantity % 1 ? 4 : 0)} × ${num(l.price, 2)} ${l.currency}`);
          lines.push(`Koszt: ${pln(l.cost)} · Zysk: <span style="color:${(l.profit ?? 0) >= 0 ? '#059669' : '#dc2626'}">${pln(l.profit)}</span> (${pct(l.ret)})`);
          lines.push(`${METRIC_LABEL[metric]}: <b>${pct(m.pct)}</b> (${pln(m.pln)})`);
          lines.push(`Dzisiaj: ${pct(l.d1Pct)} (${pln(l.d1)})`);
        }
        lines.push(`Konto: ${l.account} · ${GROUP_LABEL[by]}: ${l.group}`);
        return lines.join('<br/>');
      },
    },
    series: [
      {
        type: 'treemap' as const,
        roam: false as const,
        nodeClick: false as const,
        breadcrumb: { show: false as const },
        // ECharts 6 defaults these to design tokens (20/50px) — zero them so the map fills the card
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        data: tree,
        labelLayout: { hideOverflow: true },
        levels: [
          { itemStyle: { borderWidth: 0, gapWidth: 4 } },
          {
            itemStyle: { borderColor: '#fff', borderWidth: 3, gapWidth: 3 },
            upperLabel: { show: true, fontSize: 12, fontWeight: 600, color: '#334155', height: 20 },
          },
          {
            itemStyle: { borderColor: '#fff', borderWidth: 2, gapWidth: 2 },
            label: { show: true, fontSize: 12, fontWeight: 600 as const, color: '#0f172a', lineHeight: 15, padding: 2, overflow: 'truncate' as const },
          },
        ],
      },
    ],
  };

  const savePng = () => {
    const inst = chartRef.current?.getEchartsInstance();
    if (!inst) return;
    const a = document.createElement('a');
    a.href = inst.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#fff' });
    a.download = `mapa-${id}-${data.asOf}.png`;
    a.click();
  };

  const seg = <T extends string>(value: T, set: (v: T) => void, opts: readonly (readonly [T, string])[]) => (
    <div className="seg">
      {opts.map(([k, l]) => (
        <button key={k} className={value === k ? 'active' : ''} onClick={() => set(k)}>
          {l}
        </button>
      ))}
    </div>
  );

  return (
    <div>
      <div className="card">
        <div className="kpis">
          <Kpi label="Wartość" value={pln(total)} />
          <Kpi label="Zmiana dzisiaj" value={pln(d1Sum)} c={cls(d1Sum)} />
          <Kpi label="Zysk niezrealizowany" value={pln(profit)} c={cls(profit)} />
          <Kpi label="Stopa od zakupu" value={cost > 0 ? pct((profit / cost) * 100) : '–'} c={cls(profit)} />
        </div>
        <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
          <span className="muted">Kolor:</span>
          {seg(metric, setMetric, [
            ['d1', 'Dzisiaj'],
            ['ytd', 'YTD'],
            ['gain', 'Zysk od zakupu'],
          ] as const)}
          <span className="muted">Grupuj wg:</span>
          {seg(
            by,
            setBy,
            (
              data.isGroup
                ? ([
                    ['tag', 'Tag'],
                    ['account', 'Konto'],
                    ['portfolio', 'Portfel'],
                  ] as const)
                : ([
                    ['tag', 'Tag'],
                    ['account', 'Konto'],
                  ] as const)
            ) as readonly (readonly [GroupBy, string])[],
          )}
          <button className="link-btn" onClick={savePng} title="Zapisz mapę jako PNG">
            <Download size={14} aria-hidden /> Pobierz PNG
          </button>
        </div>
        <div className="map-legend">
          <span className="muted">
            {METRIC_LABEL[metric]} −{num(scale, 1)}% … +{num(scale, 1)}%
          </span>
          <span
            className="legend-bar"
            aria-hidden
            style={{
              background:
                'linear-gradient(90deg, hsl(357 80% 55%), hsl(357 30% 93%), #eef1f5, hsl(146 30% 93%), hsl(146 80% 55%))',
            }}
          />
          <span className="muted">skala koloru</span>
          <span className="muted">· rozmiar kafelka = udział w portfelu · kliknij kafelek, aby zobaczyć historię waloru</span>
        </div>
      </div>
      <div className="card">
        <ReactECharts
          ref={chartRef}
          option={option}
          style={{ height: 'calc(100vh - 330px)', minHeight: 440 }}
          notMerge
          onEvents={{
            click: (p: any) => {
              const l = p.data?._leaf;
              if (l?.ticker) setOpen(l.ticker);
            },
          }}
        />
      </div>
      {open && <InstrumentModal portfolio={id} ticker={open} onClose={() => setOpen(null)} />}
    </div>
  );
}
