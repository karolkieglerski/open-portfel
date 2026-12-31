// Local API for the web UI. Port 5181 (Vite dev server on 5180 proxies /api).
import fs from 'node:fs';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { bondsData, periodRate } from '../engine/bonds';
import { benchmarkSeries, setBenchmarkValue } from '../engine/benchmarks';
import { computeAll, effectiveOperations, type MarketData } from '../engine/engine';
import { fetchYahooMax } from '../engine/market';
import { annualStats, cpiAnnual, indexOfDate, periodStats, twrIndex } from '../engine/returns';
import { rebalance, resolveTargets, type RebalanceMode } from '../engine/rebalance';
import { getPit38, loadTaxSettings, saveTaxSettings, type TaxSettings } from '../engine/tax';
import { kindFromName, renameAccountReferences, renamePit38Keys, stripKindMarkers } from '../engine/accounts';
import { DATA, ROOT, loadState, newId, readJson, saveBrokerPrices, saveOperations, writeJson } from '../engine/store';
import type { BrokerQuote } from '../importers/common';
import type { Instrument, Model, Operation, TagTarget } from '../engine/types';
import { detectBroker, parseImport, resolveAccount, type Broker } from '../importers';

const app = new Hono();

let cache: { at: number; result: Awaited<ReturnType<typeof computeAll>>; bench?: Awaited<ReturnType<typeof benchmarkSeries>> } | null = null;
async function getComputed(force = false) {
  if (!cache || force || Date.now() - cache.at > 6 * 3600e3) {
    bondsData(true);
    const state = loadState();
    const result = await computeAll(state);
    const bench = await benchmarkSeries(result.days, result.market as MarketData);
    cache = { at: Date.now(), result, bench };
  }
  return cache;
}
function invalidate() {
  // recompute from cached market files (no network) on next request
  cache = null;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

function periods(days: string[]) {
  const last = days[days.length - 1];
  const y = +last.slice(0, 4);
  const minus = (months: number) => {
    const d = new Date(last + 'T00:00:00Z');
    d.setUTCMonth(d.getUTCMonth() - months);
    return d.toISOString().slice(0, 10);
  };
  return [
    { id: '1m', label: '1 mies.', from: minus(1) },
    { id: '3m', label: '3 mies.', from: minus(3) },
    { id: 'ytd', label: 'YTD', from: `${y - 1}-12-31` },
    { id: '1y', label: '1 rok', from: minus(12) },
    { id: '3y', label: '3 lata', from: minus(36) },
    { id: '5y', label: '5 lat', from: minus(60) },
    { id: 'all', label: 'Od początku', from: days[0] },
  ];
}

app.get('/api/summary', async (c) => {
  const { result } = (await getComputed()).result;
  const state = loadState();
  const cpi = bondsData().cpi;
  const out = result.portfolios.map((p) => {
    const s = p.series;
    const last = s.days.length - 1;
    const twr = twrIndex(s);
    const stats = periods(s.days).map((per) => {
      const i = per.from <= s.days[0] ? 0 : indexOfDate(s.days, per.from);
      const st = periodStats(s, i, last, twr);
      const infl = cpiAnnual(cpi, s.days[i], s.days[last]);
      // real annual return: (1 + nominal) / (1 + inflation) - 1
      const real = (x: number | null) => (x != null && infl != null ? ((1 + x / 100) / (1 + infl / 100) - 1) * 100 : null);
      return { ...per, ...st, cpiAnnual: infl, twrReal: real(st.twrAnnual), mwrReal: real(st.mwrAnnual) };
    });
    const day = periodStats(s, Math.max(0, last - 1), last, twr);
    return {
      id: p.id,
      name: p.name,
      isGroup: p.isGroup,
      value: r2(s.value[last]),
      contrib: r2(s.contrib[last]),
      profit: r2(s.value[last] - s.contrib[last]),
      income: r2(s.income.reduce((a, b) => a + b, 0)),
      cash: r2(p.cash.reduce((a, b) => a + b.value, 0)),
      dayChange: r2(day.profit),
      stats,
      warnings: p.warnings,
    };
  });
  // combined view (all portfolios) first
  out.sort((a, b) => Number(b.isGroup) - Number(a.isGroup));
  return c.json({ asOf: result.asOf, portfolios: out, warnings: result.warnings, config: state.config });
});

app.get('/api/portfolio/:id', async (c) => {
  const id = c.req.param('id');
  const comp = await getComputed();
  const { result } = comp.result;
  const p = result.portfolios.find((x) => x.id === id);
  if (!p) return c.json({ error: 'not found' }, 404);
  const s = p.series;
  const twr = twrIndex(s);
  const state = loadState();
  const accounts = state.config.accounts;
  // per-ticker change for the map: compare value/qty (per-unit value) so a buy or
  // sell between the two dates does not show up as a price move
  const last = s.days.length - 1;
  const y = +s.days[last].slice(0, 4);
  let ytd = last;
  while (ytd >= 0 && s.days[ytd] > `${y - 1}-12-31`) ytd--;
  const chg = (v: number[], q: number[], from: number, to: number) => {
    if (from < 0 || from >= to) return null;
    const q1 = q[to];
    const q0 = q[from];
    if (!(q1 > 1e-9) || !(q0 > 1e-9)) return null;
    const pu1 = v[to] / q1;
    const pu0 = v[from] / q0;
    if (!(pu0 > 0)) return null;
    return { pln: r2(q1 * (pu1 - pu0)), pct: Math.round((pu1 / pu0 - 1) * 1e4) / 100 };
  };
  const tickerChanges: Record<string, { d1: ReturnType<typeof chg>; ytd: ReturnType<typeof chg> }> = {};
  for (const [t, is] of Object.entries(p.instruments)) {
    tickerChanges[t] = { d1: chg(is.value, is.qty, last - 1, last), ytd: chg(is.value, is.qty, ytd, last) };
  }
  return c.json({
    id: p.id,
    name: p.name,
    isGroup: p.isGroup,
    portfolioNames: Object.fromEntries(state.config.portfolios.map((x) => [x.id, x.name])),
    asOf: result.asOf,
    days: s.days,
    value: s.value.map(r2),
    contrib: s.contrib.map(r2),
    twr: twr.map((x) => Math.round(x * 1e6) / 1e6),
    tagValues: Object.fromEntries(Object.entries(s.tagValues).map(([k, v]) => [k, v.map(r2)])),
    annual: annualStats(s),
    positions: p.positions,
    cash: p.cash,
    tickerChanges,
    accounts,
    warnings: p.warnings,
    goldSellSpreadPct: state.config.goldSellSpreadPct,
  });
});

/** History of one instrument in a portfolio: value, net contribution (buys − sells), cumulative dividends, quantity. */
app.get('/api/instrument/:id/:ticker', async (c) => {
  const comp = (await getComputed()).result;
  const { result } = comp;
  const market = comp.market as MarketData;
  const p = result.portfolios.find((x) => x.id === c.req.param('id'));
  if (!p) return c.json({ error: 'not found' }, 404);
  const ticker = c.req.param('ticker');
  const is = p.instruments[ticker];
  if (!is) return c.json({ error: 'Brak historii waloru w tym portfelu' }, 404);
  const state = loadState();
  const days = p.series.days;
  let i0 = 0;
  while (i0 < days.length - 1 && is.qty[i0] === 0 && is.contrib[i0] === 0) i0++;
  const cut = (a: number[]) => a.slice(i0).map(r2);
  const members = p.isGroup ? state.config.groups.find((g) => g.id === p.id)?.members ?? [] : [p.id];
  const ops = effectiveOperations(state)
    .filter((o) => o.ticker === ticker && o.source !== 'rule' && members.includes(o.portfolio))
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((o) => ({ date: o.date, type: o.type, account: o.account, quantity: o.quantity, price: o.price, currency: o.currency, cashAmount: o.cashAmount, cashCurrency: o.cashCurrency }));
  const ins = state.instruments[ticker];
  // price history in the instrument's currency; bonds have no quotes – use value per unit while held
  const raw = market.prices[ticker] ?? [];
  let price: (number | null)[] = days.map((_, i) => raw[i] ?? (is.qty[i] > 0 && ins?.source.kind === 'bond' ? is.value[i] / is.qty[i] : null));
  let p0 = price.findIndex((x) => x != null);
  if (p0 < 0) p0 = i0;
  let priceDays = days.slice(p0);
  price = price.slice(p0).map((x) => (x == null ? null : Math.round(x * 1e4) / 1e4));
  // listed instruments: full quote history from listing, not only the portfolio period
  if (ins?.source.kind === 'yahoo') {
    const src = ins.source;
    const full = (await fetchYahooMax(src.symbol)).map((p) => ({ d: p.d, c: src.divisor ? p.c / src.divisor : p.c }));
    if (full.length && full[0].d < (priceDays[0] ?? '9999')) {
      priceDays = full.map((p) => p.d);
      price = full.map((p) => Math.round(p.c * 1e4) / 1e4);
    }
  }
  return c.json({
    priceDays,
    price,
    priceCurrency: ins?.source.kind === 'bond' ? 'PLN' : ins?.source.kind === 'gold' ? 'PLN' : ins?.currency,
    ticker,
    name: ins?.name ?? ticker,
    tag: ins?.tag ?? null,
    currency: ins?.currency,
    portfolio: p.name,
    days: days.slice(i0),
    value: cut(is.value),
    contrib: cut(is.contrib),
    income: cut(is.income),
    qty: is.qty.slice(i0).map((x) => Math.round(x * 1e8) / 1e8),
    positions: p.positions.filter((x) => x.ticker === ticker),
    ops,
  });
});

app.get('/api/bonds', (c) => {
  const b = bondsData();
  const today = new Date().toISOString().slice(0, 10);
  const series = Object.entries(b.series).map(([id, s]) => ({
    id,
    ...s,
    // rate of a current interest period (k=1 so firstRate is skipped; CPI/NBP read relative to today)
    currentRate: Math.round(periodRate(s, 1, today, b) * 100) / 100,
  }));
  return c.json({
    series,
    cpi: b.cpi,
    nbpRef: b.nbpRef,
    taxRate: b.taxRate,
    cpiLagMonths: b.cpiLagMonths,
    refLagDays: b.refLagDays,
  });
});

app.get('/api/benchmarks', async (c) => {
  const comp = await getComputed();
  const b = comp.bench!;
  return c.json({ days: comp.result.days, defs: b.defs, series: Object.fromEntries(Object.entries(b.series).map(([k, v]) => [k, v.map((x) => (x == null ? null : Math.round(x * 1e6) / 1e6))])), warnings: b.warnings });
});

app.put('/api/benchmarks/:id', async (c) => {
  const { value } = (await c.req.json()) as { value: number };
  if (typeof value !== 'number' || !isFinite(value) || value < -50 || value > 100) return c.json({ error: 'Podaj liczbę od -50 do 100' }, 400);
  try {
    setBenchmarkValue(c.req.param('id'), Math.round(value * 100) / 100);
  } catch (e: any) {
    return c.json({ error: e.message }, 400);
  }
  const comp = await getComputed();
  comp.bench = await benchmarkSeries(comp.result.days, comp.result.market as MarketData, true);
  return c.json({ ok: true });
});

app.get('/api/stats/:id', async (c) => {
  // stats for an arbitrary period: ?from=YYYY-MM-DD&to=YYYY-MM-DD
  const { result } = (await getComputed()).result;
  const p = result.portfolios.find((x) => x.id === c.req.param('id'));
  if (!p) return c.json({ error: 'not found' }, 404);
  const s = p.series;
  const from = c.req.query('from') ?? s.days[0];
  const to = c.req.query('to') ?? s.days[s.days.length - 1];
  const i = from <= s.days[0] ? 0 : indexOfDate(s.days, from);
  return c.json(periodStats(s, i, indexOfDate(s.days, to)));
});

app.post('/api/refresh', async (c) => {
  // drop market cache timestamps by forcing re-download
  const cacheDir = path.join(ROOT, 'cache');
  if (fs.existsSync(cacheDir)) for (const sub of fs.readdirSync(cacheDir)) for (const f of fs.readdirSync(path.join(cacheDir, sub))) fs.utimesSync(path.join(cacheDir, sub, f), new Date(0), new Date(0));
  await getComputed(true);
  return c.json({ ok: true, at: new Date().toISOString() });
});

// ---------- instruments & tags ----------
app.get('/api/instruments', (c) => {
  const state = loadState();
  const used = new Set(state.operations.map((o) => o.ticker));
  const tags = new Set<string>();
  for (const m of state.model.models) for (const t of m.targets) tags.add(t.tag);
  for (const i of Object.values(state.instruments)) if (i.tag) tags.add(i.tag);
  return c.json({ instruments: Object.values(state.instruments).map((i) => ({ ...i, used: used.has(i.ticker) })), tags: [...tags].sort() });
});

app.put('/api/instruments/:ticker', async (c) => {
  const ticker = c.req.param('ticker');
  const body = (await c.req.json()) as Partial<Instrument>;
  const all = readJson<Record<string, Instrument>>('instruments.json', {});
  const cur = all[ticker] ?? ({ ticker, name: ticker, type: '?', currency: 'PLN', source: { kind: 'manual' } } as Instrument);
  const next = { ...cur, ...body, ticker };
  if (body.tag === '' || body.tag === null) delete next.tag;
  all[ticker] = next;
  writeJson('instruments.json', all);
  invalidate();
  return c.json(next);
});

// ---------- model portfolio ----------
app.get('/api/model', (c) => c.json(loadState().model));
app.put('/api/model', async (c) => {
  const body = (await c.req.json()) as Model;
  // group models with portfolio weights keep no own tag targets (they are derived)
  for (const m of body.models) if (m.portfolios) m.targets = [];
  writeJson('model.json', body);
  return c.json(body);
});

// ---------- portfolios & groups (config.json) ----------
const slug = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ł/g, 'l')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);

app.get('/api/config', (c) => {
  const { config } = loadState();
  return c.json({ portfolios: config.portfolios, groups: config.groups, accounts: config.accounts });
});

app.post('/api/portfolios', async (c) => {
  const { name, kind } = (await c.req.json()) as { name?: string; kind?: 'IKE' | 'IKZE' | 'regular' };
  if (!name?.trim()) return c.json({ error: 'Podaj nazwę portfela' }, 400);
  const state = loadState();
  const id = slug(name);
  if (!id) return c.json({ error: 'Nazwa nie daje się zamienić na identyfikator' }, 400);
  if (state.config.portfolios.some((p) => p.id === id) || state.config.groups.some((g) => g.id === id))
    return c.json({ error: `Identyfikator „${id}” już istnieje` }, 400);
  state.config.portfolios.push({ id, name: name.trim(), currency: 'PLN', ...(kind && kind !== 'regular' ? { kind } : {}) });
  writeJson('config.json', state.config);
  // a portfolio without a model would be invisible in Rebalancing
  if (!state.model.models.some((m) => m.scope === id)) {
    state.model.models.push({ scope: id, targets: [] });
    writeJson('model.json', state.model);
  }
  invalidate();
  return c.json({ id });
});

app.put('/api/portfolios/:id', async (c) => {
  const id = c.req.param('id');
  const { name, kind } = (await c.req.json()) as { name?: string; kind?: 'IKE' | 'IKZE' | 'regular' };
  const state = loadState();
  const p = state.config.portfolios.find((x) => x.id === id);
  if (!p) return c.json({ error: 'Nie znaleziono portfela' }, 404);
  if (name != null && name.trim()) p.name = name.trim();
  if (kind === 'IKE' || kind === 'IKZE') p.kind = kind;
  else if (kind === 'regular') delete p.kind;
  writeJson('config.json', state.config);
  invalidate();
  return c.json(p);
});

app.delete('/api/portfolios/:id', async (c) => {
  const id = c.req.param('id');
  const state = loadState();
  if (!state.config.portfolios.some((x) => x.id === id)) return c.json({ error: 'Nie znaleziono portfela' }, 404);
  const ops = state.operations.filter((o) => o.portfolio === id).length;
  const insts = Object.values(state.instruments).filter((i) => i.portfolio === id).length;
  const accs = state.config.accounts.filter((a) => a.portfolio === id).length;
  if (ops || insts || accs)
    return c.json({ error: `Portfel „${id}” ma powiązane dane: operacji ${ops}, walorów ${insts}, kont ${accs}. Usuń je najpierw.` }, 400);
  state.config.portfolios = state.config.portfolios.filter((x) => x.id !== id);
  writeJson('config.json', state.config);
  state.model.models = state.model.models.filter((m) => m.scope !== id);
  writeJson('model.json', state.model);
  invalidate();
  return c.json({ ok: true });
});

app.post('/api/groups', async (c) => {
  const { name, members } = (await c.req.json()) as { name?: string; members?: string[] };
  if (!name?.trim()) return c.json({ error: 'Podaj nazwę grupy' }, 400);
  const state = loadState();
  const id = slug(name);
  if (!id) return c.json({ error: 'Nazwa nie daje się zamienić na identyfikator' }, 400);
  if (state.config.portfolios.some((p) => p.id === id) || state.config.groups.some((g) => g.id === id))
    return c.json({ error: `Identyfikator „${id}” już istnieje` }, 400);
  const mem = (members ?? []).filter((m) => state.config.portfolios.some((p) => p.id === m));
  if (!mem.length) return c.json({ error: 'Wybierz co najmniej jeden portfel w grupie' }, 400);
  state.config.groups.push({ id, name: name.trim(), members: mem });
  writeJson('config.json', state.config);
  // group model carries member weights (equal split by default)
  if (!state.model.models.some((m) => m.scope === id)) {
    const w = Math.round((100 / mem.length) * 100) / 100;
    state.model.models.push({ scope: id, targets: [], portfolios: Object.fromEntries(mem.map((m) => [m, w])) });
    writeJson('model.json', state.model);
  }
  invalidate();
  return c.json({ id });
});

app.put('/api/groups/:id', async (c) => {
  const id = c.req.param('id');
  const { name, members } = (await c.req.json()) as { name?: string; members?: string[] };
  const state = loadState();
  const g = state.config.groups.find((x) => x.id === id);
  if (!g) return c.json({ error: 'Nie znaleziono grupy' }, 404);
  if (name != null && name.trim()) g.name = name.trim();
  if (members != null) {
    const mem = members.filter((m) => state.config.portfolios.some((p) => p.id === m));
    if (!mem.length) return c.json({ error: 'Grupa musi mieć co najmniej jeden portfel' }, 400);
    g.members = mem;
    // keep member weights in sync (equal split for new members, drop removed)
    const model = state.model.models.find((m) => m.scope === id);
    if (model?.portfolios) {
      const next: Record<string, number> = {};
      const kept = mem.filter((m) => model.portfolios![m] != null);
      const keptSum = kept.reduce((s, m) => s + model.portfolios![m], 0);
      const fresh = mem.filter((m) => model.portfolios![m] == null);
      if (fresh.length && keptSum > 0 && keptSum < 100) {
        const share = (100 - keptSum) / fresh.length;
        for (const m of kept) next[m] = model.portfolios![m];
        for (const m of fresh) next[m] = Math.round(share * 100) / 100;
      } else if (fresh.length) {
        const w = Math.round((100 / mem.length) * 100) / 100;
        for (const m of mem) next[m] = w;
      } else {
        for (const m of kept) next[m] = model.portfolios![m];
      }
      model.portfolios = next;
      model.targets = [];
      writeJson('model.json', state.model);
    }
  }
  writeJson('config.json', state.config);
  invalidate();
  return c.json(g);
});

app.delete('/api/groups/:id', async (c) => {
  const id = c.req.param('id');
  const state = loadState();
  if (!state.config.groups.some((x) => x.id === id)) return c.json({ error: 'Nie znaleziono grupy' }, 404);
  state.config.groups = state.config.groups.filter((x) => x.id !== id);
  writeJson('config.json', state.config);
  state.model.models = state.model.models.filter((m) => m.scope !== id);
  writeJson('model.json', state.model);
  invalidate();
  return c.json({ ok: true });
});

// ---------- accounts (type flag + clean names) ----------
app.post('/api/accounts', async (c) => {
  const body = (await c.req.json()) as { portfolio: string; name: string; kind?: string; broker?: string; brokerAccountNo?: string };
  if (!body.portfolio || !body.name?.trim()) return c.json({ error: 'Podaj portfel i nazwę konta' }, 400);
  const state = loadState();
  if (!state.config.portfolios.some((p) => p.id === body.portfolio)) return c.json({ error: 'Nieznany portfel' }, 400);
  if (state.config.accounts.some((a) => a.portfolio === body.portfolio && a.name === body.name.trim()))
    return c.json({ error: 'Konto o tej nazwie już istnieje' }, 400);
  state.config.accounts.push({
    portfolio: body.portfolio,
    name: body.name.trim(),
    kind: (body.kind as any) || 'regular',
    ...(body.broker ? { broker: body.broker as any } : {}),
    ...(body.brokerAccountNo?.trim() ? { brokerAccountNo: body.brokerAccountNo.trim() } : {}),
  });
  writeJson('config.json', state.config);
  invalidate();
  return c.json({ ok: true });
});

app.put('/api/accounts', async (c) => {
  const body = (await c.req.json()) as {
    portfolio: string;
    oldName: string;
    name?: string;
    kind?: string;
    broker?: string;
    brokerAccountNo?: string;
  };
  const state = loadState();
  const acc = state.config.accounts.find((a) => a.portfolio === body.portfolio && a.name === body.oldName);
  if (!acc) return c.json({ error: 'Nie znaleziono konta' }, 404);
  const newName = body.name?.trim() || body.oldName;
  if (newName !== body.oldName) {
    if (state.config.accounts.some((a) => a.portfolio === body.portfolio && a.name === newName))
      return c.json({ error: `Konto „${newName}” już istnieje w tym portfelu` }, 400);
    renameAccountReferences(state.operations, body.portfolio, body.oldName, newName);
    const tax = loadTaxSettings();
    renamePit38Keys(tax, body.portfolio, body.oldName, newName);
    saveTaxSettings({ accountIncluded: tax.accountIncluded });
    acc.name = newName;
  }
  if (body.kind) (acc as any).kind = body.kind;
  if (body.broker !== undefined) (acc as any).broker = body.broker || undefined;
  if (body.brokerAccountNo !== undefined) acc.brokerAccountNo = body.brokerAccountNo.trim() || undefined;
  writeJson('config.json', state.config);
  writeJson('operations.json', state.operations);
  invalidate();
  return c.json(acc);
});

app.delete('/api/accounts', async (c) => {
  const { portfolio, name } = (await c.req.json().catch(() => ({}))) as { portfolio?: string; name?: string };
  if (!portfolio || !name) return c.json({ error: 'Podaj portfel i nazwę konta' }, 400);
  const state = loadState();
  const before = state.config.accounts.length;
  state.config.accounts = state.config.accounts.filter((a) => !(a.portfolio === portfolio && a.name === name));
  if (state.config.accounts.length === before) return c.json({ error: 'Nie znaleziono konta' }, 404);
  const used = state.operations.filter((o) => o.portfolio === portfolio && (o.account === name || o.cashAccount === name)).length;
  if (used) return c.json({ error: `Konto „${name}” ma ${used} operacji — najpierw usuń operacje albo zmień ich konto.` }, 400);
  writeJson('config.json', state.config);
  invalidate();
  return c.json({ ok: true });
});

/** Strip IKE/IKZE markers from account names and move them into the kind flag (with ledger rename). */
app.post('/api/accounts/normalize', async (c) => {
  const state = loadState();
  const changes: { portfolio: string; from: string; to: string; kind: string }[] = [];
  for (const acc of state.config.accounts) {
    const detected = kindFromName(acc.name);
    if (!detected) continue;
    if (acc.kind !== 'IKE' && acc.kind !== 'IKZE') acc.kind = detected;
    let clean = stripKindMarkers(acc.name);
    if (!clean) clean = acc.broker ? acc.broker.toUpperCase() : 'Konto';
    // avoid a collision with another account in the same portfolio
    if (clean !== acc.name && state.config.accounts.some((a) => a !== acc && a.portfolio === acc.portfolio && a.name === clean)) {
      clean = `${clean}${acc.brokerAccountNo ? ' ' + acc.brokerAccountNo.slice(-4) : ' 2'}`;
    }
    if (clean !== acc.name) {
      renameAccountReferences(state.operations, acc.portfolio, acc.name, clean);
      const tax = loadTaxSettings();
      renamePit38Keys(tax, acc.portfolio, acc.name, clean);
      saveTaxSettings({ accountIncluded: tax.accountIncluded });
      changes.push({ portfolio: acc.portfolio, from: acc.name, to: clean, kind: acc.kind });
      acc.name = clean;
    }
  }
  writeJson('config.json', state.config);
  writeJson('operations.json', state.operations);
  invalidate();
  return c.json({ changes });
});

app.post('/api/rebalance', async (c) => {
  // `targets` (optional) = unsaved weights from the editor, for a live preview
  const { scope, cash, mode, targets, minTrade } = (await c.req.json()) as { scope: string; cash: number; mode: RebalanceMode; targets?: TagTarget[]; minTrade?: number };
  const { result } = (await getComputed()).result;
  const state = loadState();
  const p = result.portfolios.find((x) => x.id === scope);
  if (!p) return c.json({ error: 'Brak portfela' }, 400);
  const last = p.series.days.length - 1;
  const values: Record<string, number> = {};
  for (const [t, arr] of Object.entries(p.series.tagValues)) values[t] = arr[last];
  const res = rebalance(values, targets ?? resolveTargets(state.model, scope), state.config.cashTag, cash, mode, minTrade ?? 0);
  const byTag: Record<string, typeof p.positions> = {};
  for (const pos of p.positions) (byTag[pos.tag ?? 'Bez tagu'] ??= []).push(pos);
  // cash accounts (kind "cash") are listed even with no money on them yet
  const members = state.config.groups.find((g) => g.id === scope)?.members ?? [scope];
  const cashByAccount = [...p.cash];
  for (const a of state.config.accounts)
    if (a.kind === 'cash' && members.includes(a.portfolio) && !cashByAccount.some((x) => x.account === a.name && x.portfolio === a.portfolio))
      cashByAccount.push({ portfolio: a.portfolio, account: a.name, currency: 'PLN', amount: 0, value: 0 });
  const order = (x: { portfolio: string; account: string }) => state.config.accounts.findIndex((a) => a.name === x.account && a.portfolio === x.portfolio);
  cashByAccount.sort((x, y) => order(x) - order(y));
  return c.json({ ...res, cashTag: state.config.cashTag, positionsByTag: byTag, currentCash: r2(p.cash.reduce((a, b) => a + b.value, 0)), cashByAccount, cashAccounts: state.config.accounts.filter((a) => a.kind === 'cash').map((a) => a.name) });
});

// ---------- operations ----------
app.get('/api/operations', (c) => {
  const state = loadState();
  const portfolio = c.req.query('portfolio');
  const ops = state.operations.filter((o) => !portfolio || o.portfolio === portfolio);
  return c.json({ operations: ops.reverse(), accounts: state.config.accounts, portfolios: state.config.portfolios });
});

app.post('/api/operations', async (c) => {
  const body = (await c.req.json()) as Omit<Operation, 'id' | 'source'>;
  const state = loadState();
  const op: Operation = { ...body, id: newId('man'), source: 'manual' } as Operation;
  if (!op.date || !op.portfolio || !op.type || !op.account || op.cashAmount == null || !op.cashCurrency) return c.json({ error: 'Brak wymaganych pól' }, 400);
  saveOperations([...state.operations, op]);
  invalidate();
  return c.json(op);
});

app.delete('/api/operations/:id', (c) => {
  const id = c.req.param('id');
  const state = loadState();
  const ops = state.operations.filter((o) => o.id !== id);
  if (ops.length === state.operations.length) return c.json({ error: 'not found' }, 404);
  saveOperations(ops);
  invalidate();
  return c.json({ ok: true });
});

/** Balance reconciliation: books a DEPOSIT/WITHDRAWAL so that cash on account equals `balance`. */
app.post('/api/reconcile', async (c) => {
  const { portfolio, account, currency, balance, date } = (await c.req.json()) as { portfolio: string; account: string; currency: string; balance: number; date: string };
  const state = loadState();
  const current = state.operations
    .filter((o) => o.portfolio === portfolio && (o.cashAccount ?? o.account) === account && o.cashCurrency === currency && o.date <= date)
    .reduce((s, o) => s + o.cashAmount, 0);
  const diff = r2(balance - current);
  if (Math.abs(diff) < 0.005) return c.json({ ok: true, diff: 0 });
  const op: Operation = {
    id: newId('rec'),
    date,
    portfolio,
    type: diff > 0 ? 'DEPOSIT' : 'WITHDRAWAL',
    account,
    cashAmount: diff,
    cashCurrency: currency,
    note: `Uzgodnienie salda z ${r2(current)} do ${balance}`,
    source: 'reconcile',
  };
  saveOperations([...state.operations, op]);
  invalidate();
  return c.json({ ok: true, diff, op });
});

// ---------- PIT-38 ----------
app.get('/api/pit38', async (c) => {
  try {
    const force = c.req.query('force') === '1';
    const report = await getPit38(force);
    return c.json(report);
  } catch (e: any) {
    return c.json({ error: e.message }, 400);
  }
});

app.put('/api/pit38/settings', async (c) => {
  const body = (await c.req.json()) as Partial<TaxSettings>;
  // only known keys, basic shape checks
  const patch: Partial<TaxSettings> = {};
  if (body.settlement === 'auto' || body.settlement === 'T1' || body.settlement === 'T2' || body.settlement === 'trade') patch.settlement = body.settlement;
  if (body.dividendsGross === 'auto' || body.dividendsGross === 'gross' || body.dividendsGross === 'net') patch.dividendsGross = body.dividendsGross;
  if (body.accountIncluded && typeof body.accountIncluded === 'object') patch.accountIncluded = body.accountIncluded;
  if (body.lossDeduction && typeof body.lossDeduction === 'object') patch.lossDeduction = body.lossDeduction;
  if (body.lossOpening && typeof body.lossOpening === 'object') patch.lossOpening = body.lossOpening as TaxSettings['lossOpening'];
  saveTaxSettings(patch);
  const report = await getPit38(false);
  return c.json(report);
});

// ---------- import ----------
const pending = new Map<string, { broker: Broker; ops: Omit<Operation, 'id'>[]; fileName: string; buf: Buffer; quotes: BrokerQuote[] }>();

app.post('/api/import/preview', async (c) => {
  const form = await c.req.parseBody();
  const file = form.file as File;
  if (!file) return c.json({ error: 'Brak pliku' }, 400);
  const buf = Buffer.from(await file.arrayBuffer());
  const state = loadState();
  const broker = ((form.broker as string) || detectBroker(file.name, buf)) as Broker | undefined;
  if (!broker) return c.json({ error: 'Nie rozpoznano formatu – wybierz brokera' }, 400);
  let portfolio = (form.portfolio as string) || '';
  let account = (form.account as string) || '';
  try {
    if (!account) {
      const probe = parseImport(broker, buf, { portfolio: portfolio || state.config.portfolios[0]?.id || '', account: '?', instruments: state.instruments }, file.name, []);
      const acc = resolveAccount(state.config, broker, probe.detectedAccount, portfolio || undefined);
      if (acc) {
        account = acc.name;
        portfolio = portfolio || acc.portfolio;
      }
    }
    if (!account || !portfolio) return c.json({ error: 'Wybierz portfel i konto', broker, needAccount: true }, 400);
    const cashAccount = state.config.accounts.find((a) => a.portfolio === portfolio && a.name === account)?.cashAccount;
    const res = parseImport(broker, buf, { portfolio, account, cashAccount, instruments: state.instruments }, file.name, state.operations);
    const token = newId('imp');
    pending.set(token, { broker, ops: res.rows.filter((r) => !r.duplicateOf).map((r) => r.op), fileName: file.name, buf, quotes: res.quotes ?? [] });
    return c.json({ token, broker, portfolio, account, detectedAccount: res.detectedAccount, rows: res.rows, unknownSymbols: res.unknownSymbols, warnings: res.warnings });
  } catch (e: any) {
    return c.json({ error: e.message }, 400);
  }
});

app.post('/api/import/commit', async (c) => {
  const { token } = (await c.req.json()) as { token: string };
  const p = pending.get(token);
  if (!p) return c.json({ error: 'Podgląd wygasł – wgraj plik ponownie' }, 400);
  const bad = p.ops.filter((o) => o.ticker?.startsWith('?'));
  if (bad.length) return c.json({ error: `Nieznane walory: ${[...new Set(bad.map((o) => o.ticker))].join(', ')} – dodaj je najpierw (np. poproś Claude)` }, 400);
  const state = loadState();
  const add = p.ops.map((o) => ({ id: newId(p.broker), ...o }) as Operation);
  saveOperations([...state.operations, ...add]);
  if (p.quotes.length) saveBrokerPrices(p.quotes);
  // keep the imported file for reference (imports/ is git-ignored)
  const dir = path.join(ROOT, 'imports');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${new Date().toISOString().slice(0, 10)}_${p.fileName}`), p.buf);
  pending.delete(token);
  invalidate();
  return c.json({ ok: true, added: add.length });
});

app.get('/api/instructions', (c) => {
  const f = path.join(DATA, 'export-instructions.md');
  return c.text(fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : 'Brak instrukcji');
});

const port = Number(process.env.API_PORT ?? 5181);
serve({ fetch: app.fetch, port });
console.log(`API: http://localhost:${port}`);
getComputed().then(
  () => console.log('Dane przeliczone'),
  (e) => console.error('Błąd przeliczenia', e),
);
