import { useEffect, useState } from "react";
import { api } from "../api";
import { Plus, Trash2, Wand2 } from "lucide-react";

const PORTFOLIO_KINDS = [
  ["regular", "zwykły"],
  ["IKE", "IKE"],
  ["IKZE", "IKZE"],
] as const;

const ACCOUNT_KINDS = [
  ["regular", "zwykłe"],
  ["IKE", "IKE"],
  ["IKZE", "IKZE"],
  ["cash", "gotówkowe"],
  ["bonds", "obligacje"],
  ["physical", "fizyczne"],
  ["crypto", "krypto"],
] as const;

const BROKERS = ["", "xtb", "mbank", "revolut", "pkobp", "pekao", "other"] as const;

/** Create/rename/delete portfolios and groups, set IKE/IKZE flags, edit accounts. */
export function Portfele({ onChange }: { onChange: () => void }) {
  const [cfg, setCfg] = useState<{ portfolios: any[]; groups: any[]; accounts: any[] } | null>(null);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");
  const [newName, setNewName] = useState("");
  const [newKind, setNewKind] = useState<string>("regular");
  const [newGroup, setNewGroup] = useState("");
  const [groupMembers, setGroupMembers] = useState<string[]>([]);
  const [accForm, setAccForm] = useState({ portfolio: "", name: "", kind: "regular", broker: "", brokerAccountNo: "" });

  const load = () =>
    api("/api/config")
      .then((r) => (setCfg(r), setError("")))
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    try {
      await fn();
      await load();
      onChange();
      if (ok) setMsg(ok);
      setError("");
    } catch (e: any) {
      setError(e.message);
      setMsg("");
    }
  };

  const addPortfolio = () =>
    run(async () => {
      await api("/api/portfolios", { method: "POST", json: { name: newName, kind: newKind } });
      setNewName("");
      setNewKind("regular");
    }, "Dodano portfel");

  const setPortfolioKind = (id: string, kind: string) =>
    run(() => api(`/api/portfolios/${id}`, { method: "PUT", json: { kind } }));

  const addGroup = () =>
    run(async () => {
      await api("/api/groups", { method: "POST", json: { name: newGroup, members: groupMembers } });
      setNewGroup("");
      setGroupMembers([]);
    }, "Dodano grupę");

  const saveAccount = (acc: any, patch: Record<string, unknown>) =>
    run(
      () =>
        api("/api/accounts", {
          method: "PUT",
          json: { portfolio: acc.portfolio, oldName: acc.name, ...patch },
        }),
      "Zapisano konto",
    );

  const normalizeNames = () =>
    run(async () => {
      const r = await api("/api/accounts/normalize", { method: "POST" });
      if (!r.changes?.length) setMsg("Nazwy kont są już czyste.");
      else setMsg(`Wyczyszczono ${r.changes.length} nazw: ${r.changes.map((c: any) => `${c.from} → ${c.to}`).join("; ")}`);
    });

  const addAccount = () =>
    run(async () => {
      await api("/api/accounts", { method: "POST", json: accForm });
      setAccForm({ portfolio: accForm.portfolio, name: "", kind: "regular", broker: "", brokerAccountNo: "" });
    }, "Dodano konto");

  if (!cfg) return <div className="muted">Ładuję…</div>;

  const pnames = Object.fromEntries(cfg.portfolios.map((p) => [p.id, p.name]));
  const accountsOf = (pid: string) => cfg.accounts?.filter((a: any) => a.portfolio === pid) ?? [];

  return (
    <div>
      {error && <div className="error">{error}</div>}
      {msg && <div className="warn">{msg}</div>}

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Portfele</h3>
        {cfg.portfolios.length === 0 && (
          <div className="muted" style={{ marginBottom: 12 }}>
            Brak portfeli — dodaj pierwszy poniżej. Dane demonstracyjne (2 przykładowe portfele) włączysz przez{" "}
            <code>PORTFEL_DEMO=1 npm run dev</code>.
          </div>
        )}
        <table>
          <thead>
            <tr>
              <th>Nazwa</th>
              <th>Identyfikator</th>
              <th>Typ</th>
              <th className="r">Konta</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {cfg.portfolios.map((p) => (
              <tr key={p.id}>
                <td>{p.name}</td>
                <td className="muted">{p.id}</td>
                <td>
                  <select value={p.kind ?? "regular"} onChange={(e) => setPortfolioKind(p.id, e.target.value)} title="Cały portfel w IKE/IKZE?">
                    {PORTFOLIO_KINDS.map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="r">{accountsOf(p.id).length || "–"}</td>
                <td className="r">
                  <button
                    className="link-btn danger"
                    title="Usuń portfel"
                    onClick={() =>
                      confirm(`Usunąć portfel „${p.name}”?`) &&
                      run(() => api(`/api/portfolios/${p.id}`, { method: "DELETE" }))
                    }
                  >
                    <Trash2 size={14} aria-hidden />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 12 }}>
          <input
            placeholder="Nowy portfel (nazwa)…"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && newName.trim() && addPortfolio()}
          />
          <select value={newKind} onChange={(e) => setNewKind(e.target.value)} title="Typ portfela">
            {PORTFOLIO_KINDS.map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
          <button onClick={addPortfolio} disabled={!newName.trim()}>
            <Plus size={14} aria-hidden /> Dodaj portfel
          </button>
        </div>
      </div>

      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3 style={{ margin: 0 }}>Konta</h3>
          <button className="link-btn" onClick={normalizeNames} title="Przenosi dopiski IKE/IKZE z nazw do flagi typu i czyści nazwy (np. „XTB IKZE” → „XTB” + flaga IKZE)">
            <Wand2 size={14} aria-hidden /> Wykryj IKE/IKZE z nazw i wyczyść dopiski
          </button>
        </div>
        {(!cfg.accounts || cfg.accounts.length === 0) && (
          <div className="muted" style={{ marginTop: 10 }}>
            Konta pojawią się po imporcie raportu brokera albo możesz je dopisać ręcznie w <code>data/config.json</code>.
          </div>
        )}
        <table style={{ marginTop: 10 }}>
          <thead>
            <tr>
              <th>Portfel</th>
              <th>Nazwa konta</th>
              <th>Typ</th>
              <th>Broker</th>
              <th>Nr rachunku</th>
            </tr>
          </thead>
          <tbody>
            {(cfg.accounts ?? []).map((a) => (
              <AccountRow key={a.portfolio + "::" + a.name} acc={a} portfolioName={pnames[a.portfolio] ?? a.portfolio} onSave={saveAccount} />
            ))}
          </tbody>
        </table>
        <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
          <select value={accForm.portfolio} onChange={(e) => setAccForm((f) => ({ ...f, portfolio: e.target.value }))}>
            <option value="">portfel…</option>
            {cfg.portfolios.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
          <input placeholder="Nazwa konta (np. XTB)" value={accForm.name} onChange={(e) => setAccForm((f) => ({ ...f, name: e.target.value }))} />
          <select value={accForm.kind} onChange={(e) => setAccForm((f) => ({ ...f, kind: e.target.value }))}>
            {ACCOUNT_KINDS.map(([k, l]) => (
              <option key={k} value={k}>{l}</option>
            ))}
          </select>
          <select value={accForm.broker} onChange={(e) => setAccForm((f) => ({ ...f, broker: e.target.value }))}>
            {BROKERS.map((b) => (
              <option key={b} value={b}>{b || "broker…"}</option>
            ))}
          </select>
          <input placeholder="nr rachunku (opcjonalnie)" value={accForm.brokerAccountNo} onChange={(e) => setAccForm((f) => ({ ...f, brokerAccountNo: e.target.value }))} />
          <button onClick={addAccount} disabled={!accForm.portfolio || !accForm.name.trim()}>
            <Plus size={14} aria-hidden /> Dodaj konto
          </button>
        </div>
      </div>

      <div className="card">
        <h3 style={{ marginTop: 0 }}>Grupy portfeli</h3>
        {cfg.groups.length === 0 && (
          <div className="muted" style={{ marginBottom: 12 }}>
            Brak grup — widok „Wszystkie portfele” pojawi się po utworzeniu grupy.
          </div>
        )}
        {cfg.groups.map((g) => (
          <div key={g.id} className="row" style={{ justifyContent: "space-between", padding: "8px 0", borderBottom: "1px solid var(--line, #eee)" }}>
            <div>
              <b>{g.name}</b> <span className="muted">({g.id})</span>
              <div className="muted" style={{ fontSize: 13 }}>
                {(g.members ?? []).map((m: string) => pnames[m] ?? m).join(" · ") || "bez członków"}
              </div>
            </div>
            <button
              className="link-btn danger"
              title="Usuń grupę"
              onClick={() =>
                confirm(`Usunąć grupę „${g.name}”?`) &&
                run(() => api(`/api/groups/${g.id}`, { method: "DELETE" }))
              }
            >
              <Trash2 size={14} aria-hidden />
            </button>
          </div>
        ))}
        <div className="row" style={{ marginTop: 12, flexWrap: "wrap" }}>
          <input
            placeholder="Nowa grupa (nazwa)…"
            value={newGroup}
            onChange={(e) => setNewGroup(e.target.value)}
          />
          {cfg.portfolios.map((p) => (
            <label key={p.id} className="row" style={{ gap: 4 }}>
              <input
                type="checkbox"
                checked={groupMembers.includes(p.id)}
                onChange={(e) =>
                  setGroupMembers((m) => (e.target.checked ? [...m, p.id] : m.filter((x) => x !== p.id)))
                }
              />
              {p.name}
            </label>
          ))}
          <button onClick={addGroup} disabled={!newGroup.trim() || groupMembers.length === 0}>
            <Plus size={14} aria-hidden /> Dodaj grupę
          </button>
        </div>
      </div>
    </div>
  );
}

function AccountRow({ acc, portfolioName, onSave }: { acc: any; portfolioName: string; onSave: (acc: any, patch: Record<string, unknown>) => void }) {
  const [name, setName] = useState(acc.name);
  const [no, setNo] = useState(acc.brokerAccountNo ?? "");
  useEffect(() => {
    setName(acc.name);
    setNo(acc.brokerAccountNo ?? "");
  }, [acc.name, acc.brokerAccountNo]);
  return (
    <tr>
      <td className="muted">{portfolioName}</td>
      <td>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== acc.name && onSave(acc, { name: name.trim() })}
          style={{ minWidth: 160 }}
        />
      </td>
      <td>
        <select value={acc.kind ?? "regular"} onChange={(e) => onSave(acc, { kind: e.target.value })}>
          {ACCOUNT_KINDS.map(([k, l]) => (
            <option key={k} value={k}>
              {l}
            </option>
          ))}
        </select>
      </td>
      <td>
        <select value={acc.broker ?? ""} onChange={(e) => onSave(acc, { broker: e.target.value })}>
          {BROKERS.map((b) => (
            <option key={b} value={b}>
              {b || "—"}
            </option>
          ))}
        </select>
      </td>
      <td>
        <input
          value={no}
          placeholder="nr z pliku"
          onChange={(e) => setNo(e.target.value)}
          onBlur={() => no !== (acc.brokerAccountNo ?? "") && onSave(acc, { brokerAccountNo: no })}
          style={{ minWidth: 120 }}
        />
      </td>
    </tr>
  );
}
