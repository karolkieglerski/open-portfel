import { useEffect, useMemo, useRef, useState } from 'react';
import ReactECharts from 'echarts-for-react';
import { Download, ExternalLink, RefreshCw } from 'lucide-react';
import { num, pct } from '../api';

/** GPW market map: tile size = index weight, colour = session/YTD change (GPW Benchmark + Yahoo). */

type Metric = 'd1' | 'ytd';
const SCALE_FLOOR: Record<Metric, number> = { d1: 1, ytd: 8 };

interface Constituent {
  ticker: string;
  isin: string;
  weight: number;
  yahoo: string | null;
  price: number | null;
  d1: number | null;
  ytd: number | null;
}

function heat(x: number | null, scale: number): string {
  if (x == null || !isFinite(x)) return '#eef1f5';
  const t = Math.max(-1, Math.min(1, x / scale));
  const a = Math.abs(t);
  if (a < 0.015) return '#eef1f5';
  const hue = t > 0 ? 146 : 357;
  return `hsl(${hue} ${25 + a * 40}% ${93 - a * 22}%)`;
}

export function GpwMapa() {
  const [indices, setIndices] = useState<{ id: string; name: string }[]>([
    { id: 'wig20', name: 'WIG20' },
    { id: 'mwig40', name: 'mWIG40' },
    { id: 'swig80', name: 'sWIG80' },
  ]);
  const [index, setIndex] = useState('wig20');
  const [metric, setMetric] = useState<Metric>('d1');
  const [data, setData] = useState<({ name: string; date: string | null; fetchedAt?: string; cached?: boolean; stale?: boolean; constituents: Constituent[] }) | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const chartRef = useRef<ReactECharts>(null);

  useEffect(() => {
    fetch('/api/gpw-map/indices')
      .then((r) => r.json())
      .then((j) => j.indices?.length && setIndices(j.indices))
      .catch(() => {});
  }, []);

  const load = (idx: string, force = false) => {
    if (force) setRefreshing(true);
    else setLoading(true);
    setError('');
    let alive = true;
    fetch(`/api/gpw-map/${idx}${force ? '?force=1' : ''}`)
      .then(async (r) => {
        const j = await r.json();
        if (!r.ok) throw new Error(j.error ?? `HTTP ${r.status}`);
        if (alive) setData(j);
      })
      .catch((e) => alive && setError(e.message))
      .finally(() => {
        if (!alive) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      alive = false;
    };
  };

  useEffect(() => load(index), [index]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = data?.constituents ?? [];
  const scale = Math.max(SCALE_FLOOR[metric], ...rows.map((r) => Math.abs(r[metric] ?? 0)));
  const resolved = rows.filter((r) => r[metric] != null).length;
  const avg = useMemo(() => {
    const v = rows.map((r) => r[metric]).filter((x): x is number => x != null);
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
  }, [rows, metric]);

  const tree = rows
    .slice()
    .sort((a, b) => b.weight - a.weight)
    .map((r) => ({
      name: r.ticker,
      value: Math.max(0.01, r.weight),
      itemStyle: { color: heat(r[metric], scale) },
      label: { formatter: r[metric] == null ? r.ticker : `${r.ticker}\n${pct(r[metric] as number, 2)}` },
      _row: r,
    }));

  const option = {
    tooltip: {
      trigger: 'item' as const,
      formatter: (p: any) => {
        const r: Constituent | undefined = p.data?._row;
        if (!r) return p.name;
        return [
          `<b>${r.ticker}</b> <span style="color:#94a3b8">${r.isin}</span>`,
          `Waga w indeksie: <b>${num(r.weight, 2)}%</b>`,
          r.price != null ? `Kurs: <b>${num(r.price, 2)}</b>` : 'Kurs: brak danych Yahoo',
          `Dzisiaj: <b>${pct(r.d1)}</b> · YTD: <b>${pct(r.ytd)}</b>`,
          r.yahoo ? `<span style="color:#94a3b8">${r.yahoo} — kliknij, aby otworzyć notowania</span>` : '',
        ].join('<br/>');
      },
    },
    series: [
      {
        type: 'treemap' as const,
        roam: false as const,
        nodeClick: false as const,
        breadcrumb: { show: false as const },
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        data: tree,
        labelLayout: { hideOverflow: true },
        label: {
          show: true,
          fontSize: 12,
          fontWeight: 600 as const,
          color: '#0f172a',
          lineHeight: 15,
          padding: 2,
          overflow: 'truncate' as const,
        },
        itemStyle: { borderColor: '#fff', borderWidth: 2, gapWidth: 2 },
      },
    ],
  };

  const savePng = () => {
    const inst = chartRef.current?.getEchartsInstance();
    if (!inst) return;
    const a = document.createElement('a');
    a.href = inst.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#fff' });
    a.download = `mapa-gpw-${index}-${data?.date ?? ''}.png`;
    a.click();
  };

  return (
    <div>
      <div className="card">
        <div className="row" style={{ gap: 16, flexWrap: 'wrap' }}>
          <div className="seg">
            {indices.map((i) => (
              <button key={i.id} className={index === i.id ? 'active' : ''} onClick={() => setIndex(i.id)}>
                {i.name}
              </button>
            ))}
          </div>
          <span className="muted">Kolor:</span>
          <div className="seg">
            <button className={metric === 'd1' ? 'active' : ''} onClick={() => setMetric('d1')}>
              Dzisiaj
            </button>
            <button className={metric === 'ytd' ? 'active' : ''} onClick={() => setMetric('ytd')}>
              YTD
            </button>
          </div>
          <button className="link-btn" onClick={() => load(index, true)} disabled={refreshing} title="Pobierz ponownie skład indeksu i notowania (domyślnie dane są czytane z pliku do następnego dnia)">
            <RefreshCw size={14} aria-hidden className={refreshing ? 'spin' : ''} /> {refreshing ? 'Odświeżam…' : 'Odśwież'}
          </button>
          <button className="link-btn" onClick={savePng} title="Zapisz mapę jako PNG">
            <Download size={14} aria-hidden /> Pobierz PNG
          </button>
        </div>
        <div className="map-legend">
          <span className="muted">
            {metric === 'd1' ? 'Zmiana dzisiaj' : 'Zmiana YTD'} −{num(scale, 1)}% … +{num(scale, 1)}%
          </span>
          <span
            className="legend-bar"
            aria-hidden
            style={{ background: 'linear-gradient(90deg, hsl(357 80% 55%), hsl(357 30% 93%), #eef1f5, hsl(146 30% 93%), hsl(146 80% 55%))' }}
          />
          <span className="muted">skala koloru</span>
          {data && (
            <span className="muted">
              · {data.name} · portfel indeksu z {data.date ?? '?'} · {resolved}/{rows.length} spółek z notowaniami
              {avg != null && <> · średnia {metric === 'd1' ? 'sesyjna' : 'YTD'} {pct(avg)}</>}
              {data.fetchedAt && <> · pobrano {new Date(data.fetchedAt).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' })}</>}
              {data.stale && <> · <b>dane archiwalne (źródło chwilowo niedostępne)</b></>}
            </span>
          )}
        </div>
        {data && resolved === 0 && !loading && (
          <div className="warn" style={{ marginTop: 8 }}>
            Skład i wagi są z GPW, ale notowania (kolory) nie dotarły z Yahoo — mogło wystąpić chwilowe ograniczenie zapytań.
            Kliknij <b>Odśwież</b> za kilka minut; ostatnie udane notowania są zapisywane w pliku i używane ponownie.
          </div>
        )}
        <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
          Rozmiar kafelka = udział spółki w indeksie (GPW Benchmark). Skład i wagi pobierane z gpwbenchmark.pl, notowania z Yahoo Finance; dane mogą być opóźnione.
        </div>
      </div>

      <div className="card">
        {error && (
          <div className="error">
            Nie udało się pobrać mapy: {error}
            <div style={{ marginTop: 8 }}>
              <button onClick={() => load(index, true)}>Spróbuj ponownie</button>
            </div>
          </div>
        )}
        {loading && <div className="muted">Pobieram skład indeksu i notowania spółek — pierwsze pobranie może chwilę potrwać…</div>}
        {!loading && !error && (
          <ReactECharts
            ref={chartRef}
            option={option}
            style={{ height: 'calc(100vh - 300px)', minHeight: 460 }}
            notMerge
            onEvents={{
              click: (p: any) => {
                const y = p.data?._row?.yahoo;
                if (y) window.open(`https://finance.yahoo.com/quote/${encodeURIComponent(y)}`, '_blank', 'noopener');
              },
            }}
          />
        )}
        {!loading && !error && rows.some((r) => r.yahoo) && (
          <div className="muted" style={{ fontSize: 12, marginTop: 6 }}>
            <ExternalLink size={12} aria-hidden /> kliknięcie kafelka otwiera notowania Yahoo w nowej karcie.
          </div>
        )}
      </div>
    </div>
  );
}
