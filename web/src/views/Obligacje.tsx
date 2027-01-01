import { useEffect, useMemo, useState } from 'react';
import { api, num, pln } from '../api';
import { Kpi } from './Summary';
import { Percent } from 'lucide-react';

/**
 * Obligacje skarbowe: przegląd serii (parametry + bieżąca stopa), stan posiadania
 * i prowadzenie operacji KUP/SPRZEDAJ. Odsetki kuponowe ROR/DOR silnik dopisuje
 * automatycznie (z podatkiem), a EDO/COI kapitalizują odsetki w wycenie — więc
 * nie wpisuje się ich ręcznie.
 */

interface Series {
  id: string;
  type: string;
  firstRate: number;
  margin: number;
  currentRate: number;
  maturity?: string | null;
  earlyRedemptionFee?: number;
}

interface Holding {
  portfolio: string;
  account: string;
  ticker: string;
  name: string;
  quantity: number;
  price: number;
  value: number;
}

const today = () => new Date().toISOString().slice(0, 10);
const SERIA = (t: string) => t.replace(/^OSP_/, '');

export function Obligacje({ onChange }: { onChange: () => void }) {
  const [series, setSeries] = useState<Series[]>([]);
  const [meta, setMeta] = useState<{ portfolios: any[]; accounts: any[] }>({ portfolios: [], accounts: [] });
  const [holdings, setHoldings] = useState<Holding[]>([]);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const [mode, setMode] = useState<'BUY' | 'SELL'>('BUY');
  const [f, setF] = useState<any>({
    portfolio: '',
    account: '',
    series: '',
    holdingKey: '',
    date: today(),
    quantity: '',
    price: '100',
    fee: '',
    autoCash: true,
  });
  const set = (k: string, v: any) => setF((x: any) => ({ ...x, [k]: v }));

  const load = async () => {
    const [b, ops] = await Promise.all([api('/api/bonds'), api('/api/operations')]);
    setSeries(b.series);
    setMeta({ portfolios: ops.portfolios, accounts: ops.accounts });
    const ports = ops.portfolios.filter((p: any) => !p.isGroup);
    const hs: Holding[] = [];
    await Promise.all(
      ports.map(async (p: any) => {
        const d = await api(`/api/portfolio/${p.id}`);
        for (const pos of d.positions ?? []) {
          const sid = SERIA(pos.ticker);
          if (pos.ticker?.startsWith('OSP_') || b.series.some((s: Series) => s.id === sid)) {
            hs.push({
              portfolio: p.id,
              account: pos.account,
              ticker: pos.ticker,
              name: pos.name,
              quantity: pos.quantity,
              price: pos.price,
              value: pos.value,
            });
          }
        }
      }),
    );
    setHoldings(hs);
    if (!f.portfolio && ops.portfolios[0]) setF((x: any) => ({ ...x, portfolio: ops.portfolios[0].id }));
  };
  useEffect(() => {
    load().catch((e) => setError(e.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const accounts = useMemo(() => meta.accounts.filter((a) => a.portfolio === f.portfolio), [meta.accounts, f.portfolio]);
  const held = holdings.filter((h) => h.portfolio === f.portfolio);
  const chosenHolding = holdings.find((h) => `${h.portfolio}|${h.account}|${h.ticker}` === f.holdingKey);

  const pickHolding = (key: string) => {
    const h = holdings.find((x) => `${x.portfolio}|${x.account}|${x.ticker}` === key);
    setF((x: any) => ({
      ...x,
      holdingKey: key,
      account: h?.account ?? x.account,
      ticker: h?.ticker,
      series: h ? SERIA(h.ticker) : x.series,
      price: h ? String(Math.round(h.price * 100) / 100) : x.price,
      quantity: h ? String(h.quantity) : x.quantity,
    }));
  };

  const submit = async () => {
    setError('');
    setMsg('');
    try {
      const qty = +String(f.quantity).replace(',', '.');
      const price = +String(f.price).replace(',', '.');
      const fee = f.fee ? +String(f.fee).replace(',', '.') : 0;
      if (!f.portfolio) throw new Error('Wybierz portfel');
      if (!f.account) throw new Error('Wybierz konto');
      if (!(qty > 0) || !(price > 0)) throw new Error('Podaj ilość i cenę');
      const sid = mode === 'BUY' ? f.series : chosenHolding ? SERIA(chosenHolding.ticker) : f.series;
      if (!sid) throw new Error('Wybierz serię obligacji');
      const ticker = `OSP_${sid}`;
      const gross = qty * price;
      const cashAmount = mode === 'BUY' ? -(gross + fee) : gross - fee;

      setBusy(true);
      // make sure the instrument exists with the bond source
      await api(`/api/instruments/${encodeURIComponent(ticker)}`, {
        method: 'PUT',
        json: {
          name: sid,
          type: 'Obligacje skarbowe',
          currency: 'PLN',
          source: { kind: 'bond', series: sid },
          tag: 'Obligacje skarbowe PL',
        },
      });
      const op: any = {
        date: f.date,
        portfolio: f.portfolio,
        type: mode,
        account: f.account,
        ticker,
        quantity: qty,
        price,
        currency: 'PLN',
        cashAmount: Math.round(cashAmount * 100) / 100,
        cashCurrency: 'PLN',
        note: `Obligacje ${sid}`,
      };
      if (fee) op.fee = fee;
      await api('/api/operations', { json: op });
      if (f.autoCash) {
        await api('/api/operations', {
          json: {
            date: f.date,
            portfolio: f.portfolio,
            type: mode === 'BUY' ? 'DEPOSIT' : 'WITHDRAWAL',
            account: f.account,
            cashAmount: Math.round(-cashAmount * 100) / 100,
            cashCurrency: 'PLN',
            note: mode === 'BUY' ? `Środki na zakup obligacji ${sid}` : `Wypłata ze sprzedaży obligacji ${sid}`,
          },
        });
      }
      setMsg(`Zapisano ${mode === 'BUY' ? 'zakup' : 'sprzedaż'} ${qty} × ${sid}.`);
      setF((x: any) => ({ ...x, quantity: '', fee: '', holdingKey: '' }));
      await load();
      onChange();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const totalValue = holdings.reduce((s, h) => s + h.value, 0);
  const totalAccrued = holdings.reduce((s, h) => s + (h.price - 100) * h.quantity, 0);

  return (
    <div>
      {error && <div className="error">{error}</div>}
      {msg && <div className="warn">{msg}</div>}

      <div className="card">
        <div className="kpis">
          <Kpi label="Wartość obligacji" value={pln(totalValue)} />
          <Kpi label="Naliczone odsetki / przeszacowanie" value={pln(totalAccrued)} c={totalAccrued >= 0 ? 'pos' : 'neg'} />
          <Kpi label="Pozycji" value={String(holdings.length)} />
          <Kpi label="Serii w bazie" value={String(series.length)} />
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <h3 style={{ margin: 0 }}>{mode === 'BUY' ? 'Kup obligacje' : 'Sprzedaj / wykup obligacje'}</h3>
          <div className="seg">
            <button className={mode === 'BUY' ? 'active' : ''} onClick={() => setMode('BUY')}>Kupno</button>
            <button className={mode === 'SELL' ? 'active' : ''} onClick={() => setMode('SELL')}>Sprzedaż / wykup</button>
          </div>
        </div>
        <div className="row" style={{ marginTop: 12, flexWrap: 'wrap' }}>
          <input type="date" value={f.date} onChange={(e) => set('date', e.target.value)} />
          <select value={f.portfolio} onChange={(e) => set('portfolio', e.target.value)}>
            {meta.portfolios.filter((p) => !p.isGroup).map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <select value={f.account} onChange={(e) => set('account', e.target.value)}>
            <option value="">konto…</option>
            {accounts.map((a) => (
              <option key={a.name} value={a.name}>{a.name}</option>
            ))}
          </select>
          {mode === 'BUY' ? (
            <select value={f.series} onChange={(e) => set('series', e.target.value)}>
              <option value="">seria…</option>
              {series.map((s) => (
                <option key={s.id} value={s.id}>{s.id} · {s.type} · {num(s.currentRate, 2)}%</option>
              ))}
            </select>
          ) : (
            <select value={f.holdingKey} onChange={(e) => pickHolding(e.target.value)}>
              <option value="">posiadana seria…</option>
              {held.map((h) => (
                <option key={`${h.portfolio}|${h.account}|${h.ticker}`} value={`${h.portfolio}|${h.account}|${h.ticker}`}>
                  {SERIA(h.ticker)} · {h.account} · {num(h.quantity, 0)} szt.
                </option>
              ))}
            </select>
          )}
          <input placeholder="Ilość szt." value={f.quantity} onChange={(e) => set('quantity', e.target.value)} style={{ width: 100 }} />
          <input placeholder="Cena za szt. (100 = nominał)" value={f.price} onChange={(e) => set('price', e.target.value)} style={{ width: 150 }} />
          <input placeholder="Prowizja" value={f.fee} onChange={(e) => set('fee', e.target.value)} style={{ width: 90 }} />
          <label className="row" style={{ gap: 4 }}>
            <input type="checkbox" checked={f.autoCash} onChange={(e) => set('autoCash', e.target.checked)} />
            {mode === 'BUY' ? 'pieniądze spoza portfela (dodaj wpłatę)' : 'wypłata środków z konta (dodaj wypłatę)'}
          </label>
          <button className="primary" disabled={busy} onClick={submit}>
            <Percent size={14} aria-hidden /> {busy ? 'Zapisuję…' : mode === 'BUY' ? 'Zapisz zakup' : 'Zapisz sprzedaż'}
          </button>
        </div>
        <p className="muted" style={{ fontSize: 12, marginBottom: 0 }}>
          Jedna sztuka = nominał 100 zł. Wycena i odsetki liczone są automatycznie z parametrów serii (CPI / stopa NBP w{' '}
          <code>bonds.json</code>); kuponów ROR/DOR nie wpisuje się ręcznie — silnik dopisuje je w dniu wypłaty wraz z podatkiem 19%.
        </p>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Posiadane obligacje</h3>
        {holdings.length === 0 ? (
          <div className="muted">Brak obligacji w portfelach. Dodaj pierwszy zakup powyżej.</div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Seria</th>
                <th>Portfel / konto</th>
                <th className="r">Ilość</th>
                <th className="r">Cena jedn.</th>
                <th className="r">Wartość</th>
                <th className="r">Naliczone</th>
              </tr>
            </thead>
            <tbody>
              {holdings.map((h) => (
                <tr key={h.portfolio + h.account + h.ticker}>
                  <td><b>{SERIA(h.ticker)}</b><div className="muted" style={{ fontSize: 12 }}>{h.name !== h.ticker ? h.name : ''}</div></td>
                  <td className="muted">{h.portfolio} · {h.account}</td>
                  <td className="r">{num(h.quantity, 0)}</td>
                  <td className="r">{num(h.price, 2)} zł</td>
                  <td className="r">{pln(h.value)}</td>
                  <td className={'r ' + (h.price - 100 >= 0 ? 'pos' : 'neg')}>{pln((h.price - 100) * h.quantity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Serie obligacji skarbowych</h3>
        <table>
          <thead>
            <tr>
              <th>Seria</th>
              <th>Typ</th>
              <th className="r">Oprocentowanie początkowe</th>
              <th className="r">Marża</th>
              <th className="r">Bieżąca stopa*</th>
              <th className="r">Opłata przedterminowa</th>
              <th>Wykup</th>
            </tr>
          </thead>
          <tbody>
            {series.map((s) => (
              <tr key={s.id}>
                <td><b>{s.id}</b></td>
                <td>{s.type}</td>
                <td className="r">{num(s.firstRate, 2)}%</td>
                <td className="r">+{num(s.margin, 2)} pp</td>
                <td className="r"><b>{num(s.currentRate, 2)}%</b></td>
                <td className="r">{s.earlyRedemptionFee != null ? `${num(s.earlyRedemptionFee, 1)}%` : '–'}</td>
                <td className="muted">{s.maturity ?? '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted" style={{ fontSize: 12 }}>
          *Bieżąca stopa dla nowego okresu odsetkowego: dla EDO/COI = CPI (z opóźnieniem zgodnym z <code>bonds.json → cpiLagMonths</code>) + marża, dla ROR/DOR = stopa NBP (z wyprzedzeniem <code>refLagDays</code>) + marża; pierwszy okres zawsze wg stopy początkowej.
        </p>
      </div>
    </div>
  );
}
