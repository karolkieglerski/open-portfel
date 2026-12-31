// GPW market map data: index composition + weights from GPW Benchmark
// (gpwbenchmark.pl — official index cards), then daily/YTD change from Yahoo.
// gpwbenchmark's WAF resets Node's fetch (ECONNRESET), so its table is fetched
// with curl (HTTP/2 + browser headers); everything is cached on disk.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './store';

const exec = promisify(execFile);
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CACHE = path.join(ROOT, 'cache', 'gpw');

export const GPW_INDICES: Record<string, { name: string; isin: string }> = {
  wig20: { name: 'WIG20', isin: 'PL9999999987' },
  mwig40: { name: 'mWIG40', isin: 'PL9999999912' },
  swig80: { name: 'sWIG80', isin: 'PL9999999979' },
  wig140: { name: 'WIG140', isin: 'PL9999998377' },
};

/** Well-known ISIN → Yahoo symbol for the largest names (avoids search rate limits). */
const SYMBOL_OVERRIDES: Record<string, string> = {
  PLPKO0000016: 'PKO.WA',
  PLPKN0000018: 'PKN.WA',
  LU2237380790: 'ALE.WA',
  PLPEKAO00016: 'PEO.WA',
  PLLPP0000011: 'LPP.WA',
  PLPZU0000011: 'PZU.WA',
  PLKGHM000017: 'KGH.WA',
  PLBNFTS00018: 'BFT.WA',
  PLOPTTC00011: 'CDR.WA',
  PLBRE0000012: 'MBK.WA',
  PLDINPL00011: 'DNP.WA',
  PLPGER000010: 'PGE.WA',
  PLKETY000011: 'KTY.WA',
  PLALIOR00045: 'ALR.WA',
  PLBUDMX00013: 'BDX.WA',
  NL0015000AU7: 'PCO.WA',
  PLTAURN00011: 'TPE.WA',
  PLCCC0000016: 'MDV.WA',
  PLKRK0000010: 'KRU.WA',
};

export interface GpwConstituent {
  ticker: string;
  isin: string;
  weight: number; // % in index portfolio
  yahoo: string | null;
  price: number | null;
  d1: number | null; // % last session
  ytd: number | null; // % since last year's close
}

function readCache<T>(file: string, maxAgeMs: number): T | null {
  try {
    const p = path.join(CACHE, file);
    const st = fs.statSync(p);
    if (Date.now() - st.mtimeMs > maxAgeMs) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeCache(file: string, data: unknown) {
  try {
    fs.mkdirSync(CACHE, { recursive: true });
    fs.writeFileSync(path.join(CACHE, file), JSON.stringify(data));
  } catch {
    /* cache is best-effort */
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function curlText(url: string, referer?: string): Promise<string> {
  const args = [
    '-s', '--max-time', '25', '--http2',
    '-A', UA,
    '-H', 'Accept: */*; q=0.01',
    '-H', 'Accept-Language: pl-PL,pl;q=0.9',
  ];
  if (referer) args.push('-H', 'X-Requested-With: XMLHttpRequest', '-H', `Referer: ${referer}`);
  args.push(url);
  try {
    const { stdout } = await exec('curl', args, { maxBuffer: 8 * 1024 * 1024 });
    if (stdout && stdout.length > 40) return stdout;
    throw new Error('empty response');
  } catch {
    await sleep(1200);
    const { stdout } = await exec('curl', args, { maxBuffer: 8 * 1024 * 1024 });
    return stdout;
  }
}

async function curlJson<T = any>(url: string, referer?: string): Promise<T | null> {
  try {
    const txt = await curlText(url, referer);
    return JSON.parse(txt) as T;
  } catch {
    return null;
  }
}

const decode = (s: string) =>
  s
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));

const cleanCell = (s: string) => decode(s.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
const plNum = (s: string) => parseFloat(s.replace(/\s/g, '').replace(',', '.'));

interface CompositionRow {
  ticker: string;
  isin: string;
  weight: number;
}

/** Index portfolio table (instrument, ISIN, weight) from GPW Benchmark, cached 24 h. */
export async function fetchComposition(indexId: string, force = false): Promise<{ date: string | null; rows: CompositionRow[] }> {
  const def = GPW_INDICES[indexId];
  if (!def) throw new Error('Nieznany indeks');
  if (!force) {
    const cached = readCache<{ date: string | null; rows: CompositionRow[] }>(`composition-${indexId}.json`, 24 * 3600e3);
    if (cached) return cached;
  }

  const url = `https://www.gpwbenchmark.pl/ajaxindex.php?action=GPWIndexes&start=ajaxPortfolio&format=json&lang=PL&isin=${def.isin}`;
  const raw = await curlText(url, `https://www.gpwbenchmark.pl/karta-indeksu?isin=${def.isin}`);
  const html = raw.match(/<!\[CDATA\[([\s\S]*?)\]\]>/)?.[1] ?? raw;
  const date = html.match(/(\d{2}-\d{2}-\d{4})/)?.[1] ?? null;
  const rows: CompositionRow[] = [];
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/g;
  let tr: RegExpExecArray | null;
  while ((tr = trRe.exec(html))) {
    const cells = [...tr[1].matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/g)].map((m) => cleanCell(m[1]));
    if (cells.length < 5 || !/^[A-Z0-9]{6,12}$/.test(cells[1] ?? '')) continue;
    const weight = plNum(cells[4] ?? '');
    if (!isFinite(weight)) continue;
    rows.push({ ticker: cells[0], isin: cells[1], weight });
  }
  if (!rows.length) throw new Error('Nie udało się odczytać składu indeksu z GPW Benchmark');
  const out = { date, rows };
  writeCache(`composition-${indexId}.json`, out);
  return out;
}

async function yahooSearch(q: string): Promise<string | null> {
  const j = await curlJson<any>(
    `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0`,
  );
  const qs: any[] = j?.quotes ?? [];
  return qs.find((x) => x.symbol?.endsWith('.WA'))?.symbol ?? qs.find((x) => x.exchange === 'WSE')?.symbol ?? null;
}

/** Resolve a GPW instrument to a Yahoo symbol: override → persistent map → ISIN/ticker search. */
export async function resolveYahoo(ticker: string, isin: string): Promise<string | null> {
  if (SYMBOL_OVERRIDES[isin]) return SYMBOL_OVERRIDES[isin];
  const map = readCache<Record<string, string>>('symbols.json', 365 * 24 * 3600e3) ?? {};
  if (map[isin]) return map[isin];
  const found = (await yahooSearch(isin)) ?? (await yahooSearch(ticker));
  if (found) {
    map[isin] = found;
    writeCache('symbols.json', map);
  }
  return found;
}

interface Quote {
  price: number | null;
  d1: number | null;
  ytd: number | null;
}

/** Last-session and YTD % change from a ~14-month daily chart, cached 12 h (failures 10 min). */
export async function fetchQuote(symbol: string, force = false): Promise<Quote> {
  const file = `quote-${symbol.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;
  if (!force) {
    const cached = readCache<Quote>(file, 12 * 3600e3);
    if (cached) return cached;
    if (readCache<{ failed: true }>(`fail-${file}`, 10 * 60e3)) return { price: null, d1: null, ytd: null };
  }
  const empty: Quote = { price: null, d1: null, ytd: null };
  const p1 = Math.floor((Date.now() - 420 * 86400e3) / 1000);
  const p2 = Math.floor(Date.now() / 1000);
  const j = await curlJson<any>(
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${p1}&period2=${p2}&interval=1d`,
  );
  try {
    const res = j.chart?.result?.[0];
    const ts: number[] = res?.timestamp ?? [];
    const closes: (number | null)[] = res?.indicators?.quote?.[0]?.close ?? [];
    const series = ts
      .map((t, i) => ({ d: new Date(t * 1000).toISOString().slice(0, 10), c: closes[i] }))
      .filter((x): x is { d: string; c: number } => x.c != null && isFinite(x.c));
    if (series.length < 2) throw new Error('no series');
    const last = series[series.length - 1];
    const prev = series[series.length - 2];
    const year = last.d.slice(0, 4);
    const base = series.filter((x) => x.d < `${year}-01-01`).pop();
    const q: Quote = {
      price: Math.round(last.c * 100) / 100,
      d1: Math.round((last.c / prev.c - 1) * 1e4) / 100,
      ytd: base ? Math.round((last.c / base.c - 1) * 1e4) / 100 : null,
    };
    writeCache(file, q);
    return q;
  } catch {
    writeCache(`fail-${file}`, { failed: true });
    return empty;
  }
}

async function pool<T, R>(items: T[], n: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]);
    }
  });
  await Promise.all(workers);
  return out;
}

const inflight = new Map<string, Promise<unknown>>();

/** Local calendar day (YYYY-MM-DD) — the index refreshes automatically only on a new day. */
function localDay(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

type IndexConstituent = CompositionRow & { yahoo: string | null };

export interface GpwIndexSnapshot {
  index: string;
  name: string;
  date: string | null;
  fetchedAt: string;
  constituents: IndexConstituent[];
}

const snapFile = (indexId: string) => `map-${indexId}.json`;
const quoteFile = (symbol: string) => `quote-${symbol.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;

/**
 * The downloaded INDEX (composition + weights + resolved Yahoo symbols),
 * persisted as a daily file: same-day reads are pure file reads (no network);
 * a new day or `force` re-downloads. If the GPW source is down, the previous
 * file is served with `stale: true`.
 */
async function getIndex(indexId: string, force: boolean): Promise<GpwIndexSnapshot & { cached: boolean; stale?: boolean }> {
  const key = `idx:${indexId}${force ? ':force' : ''}`;
  const running = inflight.get(key);
  if (running) return running as Promise<GpwIndexSnapshot & { cached: boolean }>;
  const job = (async () => {
    const prev = readCache<GpwIndexSnapshot>(snapFile(indexId), Infinity);
    if (!force && prev && prev.fetchedAt?.slice(0, 10) === localDay()) return { ...prev, cached: true };
    try {
      const def = GPW_INDICES[indexId];
      const comp = await fetchComposition(indexId, force);
      const constituents: IndexConstituent[] = await pool(comp.rows, 5, async (row) => ({
        ...row,
        yahoo: await resolveYahoo(row.ticker, row.isin),
      }));
      const snap: GpwIndexSnapshot = {
        index: indexId,
        name: def.name,
        date: comp.date,
        fetchedAt: new Date().toISOString(),
        constituents,
      };
      writeCache(snapFile(indexId), snap);
      return { ...snap, cached: false };
    } catch (e) {
      if (prev) return { ...prev, cached: true, stale: true };
      throw e;
    }
  })();
  inflight.set(key, job);
  try {
    return await job;
  } finally {
    inflight.delete(key);
  }
}

/**
 * Full map = daily index snapshot + quotes merged from the per-symbol cache.
 * Quotes refresh on their own TTL (and retry after the negative-cache window);
 * a failed quote falls back to the last good file regardless of age, so a
 * transient Yahoo 429 does not erase colours. `force` re-downloads everything.
 */
export async function getGpwMap(indexId: string, force = false) {
  const idx = await getIndex(indexId, force);
  const constituents: GpwConstituent[] = await pool(idx.constituents, 5, async (row) => {
    if (!row.yahoo) return { ...row, price: null, d1: null, ytd: null };
    let q = await fetchQuote(row.yahoo, force);
    if (q.d1 == null && q.ytd == null) {
      const last = readCache<Quote>(quoteFile(row.yahoo), Infinity); // last known good, any age
      if (last && (last.d1 != null || last.ytd != null)) q = last;
    }
    return { ...row, ...q };
  });
  return {
    index: idx.index,
    name: idx.name,
    date: idx.date,
    fetchedAt: idx.fetchedAt,
    cached: idx.cached,
    stale: idx.stale,
    constituents,
  };
}
