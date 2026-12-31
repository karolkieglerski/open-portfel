import { useEffect, useState } from "react";
import { api } from "./api";
import { Summary } from "./views/Summary";
import { Composition } from "./views/Composition";
import { Mapa } from "./views/Mapa";
import { GpwMapa } from "./views/GpwMapa";
import { Returns } from "./views/Returns";
import { ValueContrib } from "./views/ValueContrib";
import { Annual } from "./views/Annual";
import { Structure } from "./views/Structure";
import { Rebalance } from "./views/Rebalance";
import { Tags } from "./views/Tags";
import { Operations } from "./views/Operations";
import { Import } from "./views/Import";
import { Portfele } from "./views/Portfele";
import { Obligacje } from "./views/Obligacje";
import { Pit38 } from "./views/Pit38";
import {
  ArrowLeftRight,
  BarChart3,
  Landmark,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  ChartPie,
  Layers,
  LayoutDashboard,
  LineChart,
  ListOrdered,
  Map as MapIcon,
  Globe2,
  Percent,
  Scale,
  Tags as TagsIcon,
  TrendingUp,
  Upload,
  Wallet,
  type LucideIcon,
} from "lucide-react";

// menu sections, in display order
const SECTIONS = [
  { id: "info", label: "Portfel" },
  { id: "markets", label: "Rynki" },
  { id: "rebalance", label: "Rebalancing" },
  { id: "tax", label: "Podatki" },
  { id: "data", label: "Dane i ustawienia" },
] as const;

const VIEWS = [
  {
    id: "summary",
    section: "info",
    icon: LayoutDashboard,
    label: "Podsumowanie",
    perPortfolio: false,
  },
  {
    id: "composition",
    section: "info",
    icon: ChartPie,
    label: "Skład",
    perPortfolio: true,
  },
  {
    id: "mapa",
    section: "info",
    icon: MapIcon,
    label: "Mapa portfela",
    perPortfolio: true,
  },
  {
    id: "gpw-mapa",
    section: "markets",
    icon: Globe2,
    label: "Mapa GPW",
    perPortfolio: false,
  },
  {
    id: "obligacje",
    section: "info",
    icon: Percent,
    label: "Obligacje",
    perPortfolio: false,
  },
  {
    id: "returns",
    section: "info",
    icon: TrendingUp,
    label: "Stopa zwrotu i benchmark",
    perPortfolio: true,
  },
  {
    id: "value",
    section: "info",
    icon: LineChart,
    label: "Wartość i wkład",
    perPortfolio: true,
  },
  {
    id: "annual",
    section: "info",
    icon: BarChart3,
    label: "Roczne stopy zwrotu",
    perPortfolio: true,
  },
  {
    id: "structure",
    section: "info",
    icon: Layers,
    label: "Struktura w czasie",
    perPortfolio: true,
  },
  {
    id: "rebalance",
    section: "rebalance",
    icon: Scale,
    label: "Rebalancing",
    perPortfolio: false,
  },
  {
    id: "pit38",
    section: "tax",
    icon: Landmark,
    label: "PIT-38",
    perPortfolio: false,
  },
  {
    id: "tags",
    section: "data",
    icon: TagsIcon,
    label: "Tagi",
    perPortfolio: false,
  },
  {
    id: "operations",
    section: "data",
    icon: ArrowLeftRight,
    label: "Operacje",
    perPortfolio: false,
  },
  {
    id: "import",
    section: "data",
    icon: Upload,
    label: "Import",
    perPortfolio: false,
  },
  {
    id: "portfele",
    section: "data",
    icon: Wallet,
    label: "Portfele i grupy",
    perPortfolio: false,
  },
] as const satisfies readonly {
  id: string;
  section: (typeof SECTIONS)[number]["id"];
  icon: LucideIcon;
  label: string;
  perPortfolio: boolean;
}[];

type ViewId = (typeof VIEWS)[number]["id"];

export function App() {
  const [view, setView] = useState<ViewId>(
    () => (location.hash.slice(1) as ViewId) || "summary",
  );
  const [summary, setSummary] = useState<any>(null);
  // every start opens the combined view of all portfolios (falls back to the first
  // available group/portfolio — an empty install has neither)
  const [portfolio, setPortfolio] = useState<string>("");
  const [untagged, setUntagged] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem("navCollapsed") === "1",
  );
  const toggleNav = () =>
    setCollapsed((c) => {
      localStorage.setItem("navCollapsed", c ? "0" : "1");
      return !c;
    });

  const reload = () => setVersion((v) => v + 1);
  useEffect(() => {
    api("/api/summary").then(setSummary, (e) => setError(e.message));
    api("/api/instruments").then((r) =>
      setUntagged(r.instruments.filter((i: any) => i.used && !i.tag).length),
    );
  }, [version]);
  // resolve the default portfolio once the list is known (and when it changes)
  useEffect(() => {
    if (!summary) return;
    const ids = summary.portfolios.map((p: any) => p.id);
    setPortfolio((cur) =>
      cur && ids.includes(cur) ? cur : (summary.portfolios.find((p: any) => p.isGroup)?.id ?? ids[0] ?? ""),
    );
  }, [summary]);
  useEffect(() => {
    location.hash = view;
  }, [view]);
  useEffect(() => {
    const on = () => setView((location.hash.slice(1) as ViewId) || "summary");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);

  const refresh = async () => {
    setRefreshing(true);
    try {
      await api("/api/refresh", { method: "POST" });
      reload();
    } finally {
      setRefreshing(false);
    }
  };

  const current = VIEWS.find((v) => v.id === view)!;
  return (
    <div className={"app" + (collapsed ? " collapsed" : "")}>
      <aside>
        <div className="aside-head">
          <h1>Portfel</h1>
          <button
            className="nav-toggle"
            onClick={toggleNav}
            title={collapsed ? "Rozwiń menu" : "Zwiń menu do ikon"}
            aria-label={collapsed ? "Rozwiń menu" : "Zwiń menu"}
          >
            {collapsed ? (
              <PanelLeftOpen size={18} />
            ) : (
              <PanelLeftClose size={18} />
            )}
          </button>
        </div>
        <nav>
          {SECTIONS.map((sec) => (
            <div className="nav-section" key={sec.id}>
              <div className="nav-section-label">{sec.label}</div>
              {VIEWS.filter((v) => v.section === sec.id).map((v) => (
                <button
                  key={v.id}
                  className={v.id === view ? "active" : ""}
                  onClick={() => setView(v.id)}
                  title={collapsed ? v.label : undefined}
                >
                  <span className="nav-label">
                    <v.icon size={16} strokeWidth={2} aria-hidden />
                    <span className="nav-text">{v.label}</span>
                  </span>
                  {v.id === "tags" && untagged > 0 && (
                    <span className="badge">{untagged}</span>
                  )}
                </button>
              ))}
            </div>
          ))}
        </nav>
        <div className="aside-foot">
          {summary && (
            <div className="muted nav-text">Wycena na {summary.asOf}</div>
          )}
          <button
            onClick={refresh}
            disabled={refreshing}
            title={
              collapsed
                ? `Odśwież ceny${summary ? " (wycena na " + summary.asOf + ")" : ""}`
                : undefined
            }
          >
            {collapsed ? (
              <RefreshCw size={16} className={refreshing ? "spin" : ""} />
            ) : refreshing ? (
              "Pobieram ceny…"
            ) : (
              "Odśwież ceny"
            )}
          </button>
        </div>
      </aside>
      <main>
        <header>
          <h2>{current.label}</h2>
          {current.perPortfolio && summary && (
            <div className="seg">
              {summary.portfolios.map((p: any) => (
                <button
                  key={p.id}
                  className={p.id === portfolio ? "active" : ""}
                  onClick={() => setPortfolio(p.id)}
                >
                  {p.name}
                </button>
              ))}
            </div>
          )}
        </header>
        {error && <div className="error">{error}</div>}
        {!summary ? (
          <div className="muted">Liczę portfel…</div>
        ) : summary.portfolios.length === 0 && view !== "portfele" && view !== "gpw-mapa" && view !== "obligacje" ? (
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Zacznij od utworzenia portfela</h3>
            <p className="muted">
              Nie masz jeszcze żadnego portfela. Utwórz pierwszy portfel (np. „Długoterminowy”),
              a potem dodaj operacje ręcznie lub zaimportuj raport brokera.
            </p>
            <button onClick={() => setView("portfele")}>
              <Wallet size={14} aria-hidden /> Portfele i grupy
            </button>
          </div>
        ) : (
          <div key={version}>
            {view === "summary" && (
              <Summary
                data={summary}
                onOpen={(id) => (setPortfolio(id), setView("returns"))}
              />
            )}
            {view === "composition" && portfolio && <Composition id={portfolio} />}
            {view === "mapa" && portfolio && <Mapa id={portfolio} />}
            {view === "gpw-mapa" && <GpwMapa />}
            {view === "obligacje" && <Obligacje onChange={reload} />}
            {view === "returns" && portfolio && <Returns id={portfolio} />}
            {view === "value" && portfolio && <ValueContrib id={portfolio} />}
            {view === "annual" && portfolio && <Annual id={portfolio} />}
            {view === "structure" && portfolio && <Structure id={portfolio} />}
            {view === "rebalance" && <Rebalance onChange={reload} />}
            {view === "pit38" && <Pit38 />}
            {view === "tags" && <Tags onChange={reload} />}
            {view === "operations" && <Operations onChange={reload} />}
            {view === "import" && <Import onChange={reload} />}
            {view === "portfele" && <Portfele onChange={reload} />}
          </div>
        )}
      </main>
    </div>
  );
}
