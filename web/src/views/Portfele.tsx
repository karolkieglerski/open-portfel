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

/** Create/rename/delete portfolios, groups and accounts; set IKE/IKZE flags. */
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

  const deleteAccount = (acc: any) =>
    run(() => api("/api/accounts", { method: "DELETE", json: { portfolio: acc.portfolio, name: acc.name } }), "Usunięto konto");

  const normalizeNames = () =>
    run(async () => {
      const r = await api("/api/accounts/normalize", { method: "POST" });
      if (!r.changes?.length) setMsg("Nazwy kont są już czyste.");
      else setMsg(`Wyczyszczono ${r.changes.length} nazw: ${r.changes.map((c: any) => `${c.from} → ${c.to}`).join("; ")}`);
    });

  const addAccount = () =>
    run(async () => {
      await api("/api/accounts", { method: "POST", json: accForm });
      setAccForm((f) => ({ ...f, name: "", kind: "regular", broker: "", brokerAccountNo: "" }));
    }, "Dodano konto");

  if (!cfg) return <div className="muted">Ładuję…</div>;

  const pnames = Object.fromEntries(cfg.portfolios.map((p) => [p.id, p.name]));
  const accountsOf = (pid: string) => cfg.accounts?.filter((a: any) => a.portfolio === pid) ?? [];
  const hasPortfolios = cfg.portfolios.length > 0;

  return (
    <div>
      {error && <div className="error">{error}</div>}
      {msg && <div className="warn">{msg}</div>}

      {/* ── Portfele ─────────────────────────────────────────── */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Portfele</h3>
        {!hasPortfolios && (
          <div className="muted" style={{ marginBottom: 12 }}>
            Brak portfeli — dodaj pierwszy w wierszu poniżej. Do portfela przypisujesz konta i operacje.
          </div>
        )}
        <div className="cfg-scroll"><table className="cfg-table">
          <thead>
            <tr>
              <th>Nazwa</th>
              <th>Identyfikator</th>
              <th>Typ</th>
              <th className="r">Konta</th>
              <th className="r">Akcje</th>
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
                      <option key={k} value={k}>{l}</option>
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
            <tr className="row-add">
              <td>
                <input
                  placeholder="Nazwa nowego portfela…"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && newName.trim() && addPortfolio()}
                />
              </td>
              <td className="muted">automatyczny</td>
              <td>
                <select value={newKind} onChange={(e) => setNewKind(e.target.value)} title="Typ portfela">
                  {PORTFOLIO_KINDS.map(([k, l]) => (
                    <option key={k} value={k}>{l}</option>
                  ))}
                </select>
              </td>
              <td />
              <td className="r">
                <button className="add-btn" onClick={addPortfolio} disabled={!newName.trim()}>
                  <Plus size={14} aria-hidden /> Dodaj
                </button>
              </td>
            </tr>
          </tbody>
        </table></div>
      </div>

      {/* ── Konta ────────────────────────────────────────────── */}
      <div className="card">
        <div className="row" style={{ justifyContent: "space-between" }}>
          <h3 style={{ margin: 0 }}>Konta</h3>
          <button className="link-btn" onClick={normalizeNames} title="Przenosi dopiski IKE/IKZE z nazw do flagi typu i czyści nazwy (np. „XTB IKZE” → „XTB” + flaga IKZE)">
            <Wand2 size={14} aria-hidden /> Wykryj IKE/IKZE z nazw i wyczyść dopiski
          </button>
        </div>

        {!hasPortfolios ? (
          <div className="muted" style={{ marginTop: 12 }}>
            Najpierw utwórz portfel — konto przypisujesz do konkretnego portfela.
          </div>
        ) : (
          <div className="cfg-scroll"><table className="cfg-table cfg-accounts">
            <thead>
              <tr>
                <th>Portfel</th>
                <th>Nazwa konta</th>
                <th>Typ</th>
                <th>Broker</th>
                <th>Nr rachunku</th>
                <th className="r">Akcje</th>
              </tr>
            </thead>
            <tbody>
              {(cfg.accounts ?? []).map((a) => (
                <AccountRow
                  key={a.portfolio + "::" + a.name}
                  acc={a}
                  portfolioName={pnames[a.portfolio] ?? a.portfolio}
                  onSave={saveAccount}
                  onDelete={() =>
                    confirm(`Usunąć konto „${a.name}”? Operacje pozostaną w historii, ale stracą definicję konta.`) &&
                    deleteAccount(a)
                  }
                />
              ))}
              <tr className="row-add">
                <td>
                  <select value={accForm.portfolio} onChange={(e) => setAccForm((f) => ({ ...f, portfolio: e.target.value }))}>
                    <option value="">portfel…</option>
                    {cfg.portfolios.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input placeholder="Nazwa, np. XTB" value={accForm.name} onChange={(e) => setAccForm((f) => ({ ...f, name: e.target.value }))} />
                </td>
                <td>
                  <select value={accForm.kind} onChange={(e) => setAccForm((f) => ({ ...f, kind: e.target.value }))}>
                    {ACCOUNT_KINDS.map(([k, l]) => (
                      <option key={k} value={k}>{l}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <select value={accForm.broker} onChange={(e) => setAccForm((f) => ({ ...f, broker: e.target.value }))}>
                    {BROKERS.map((b) => (
                      <option key={b} value={b}>{b || "broker…"}</option>
                    ))}
                  </select>
                </td>
                <td>
                  <input placeholder="opcjonalnie" value={accForm.brokerAccountNo} onChange={(e) => setAccForm((f) => ({ ...f, brokerAccountNo: e.target.value }))} />
                </td>
                <td className="r">
                  <button className="add-btn" onClick={addAccount} disabled={!accForm.portfolio || !accForm.name.trim()}>
                    <Plus size={14} aria-hidden /> Dodaj
                  </button>
                </td>
              </tr>
            </tbody>
          </table></div>
        )}
        {hasPortfolios && (!cfg.accounts || cfg.accounts.length === 0) && (
          <div className="muted" style={{ marginTop: 8, fontSize: 13 }}>
            Brak kont — dodaj pierwsze w wierszu powyżej albo zaimportuj raport brokera.
          </div>
        )}
      </div>

      {/* ── Grupy ────────────────────────────────────────────── */}
      <div className="card">
        <h3 style={{ marginTop: 0 }}>Grupy portfeli</h3>
        {cfg.groups.length === 0 && (
          <div className="muted" style={{ marginBottom: 12 }}>
            Brak grup — widok „Wszystkie portfele” pojawi się po utworzeniu grupy.
          </div>
        )}
        <div className="cfg-scroll"><table className="cfg-table">
          <thead>
            <tr>
              <th>Nazwa</th>
              <th>Portfele w grupie</th>
              <th className="r">Akcje</th>
            </tr>
          </thead>
          <tbody>
            {cfg.groups.map((g) => (
              <tr key={g.id}>
                <td style={{ whiteSpace: "nowrap" }}>
                  <b>{g.name}</b> <span className="muted">({g.id})</span>
                </td>
                <td className="muted">{(g.members ?? []).map((m: string) => pnames[m] ?? m).join(" · ") || "bez członków"}</td>
                <td className="r">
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
                </td>
              </tr>
            ))}
            <tr className="row-add">
              <td>
                <input placeholder="Nazwa nowej grupy…" value={newGroup} onChange={(e) => setNewGroup(e.target.value)} />
              </td>
              <td>
                <div className="members">
                  {cfg.portfolios.map((p) => (
                    <label key={p.id}>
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
                  {cfg.portfolios.length === 0 && <span className="muted">najpierw utwórz portfele</span>}
                </div>
              </td>
              <td className="r">
                <button className="add-btn" onClick={addGroup} disabled={!newGroup.trim() || groupMembers.length === 0}>
                  <Plus size={14} aria-hidden /> Dodaj
                </button>
              </td>
            </tr>
          </tbody>
        </table></div>
      </div>
    </div>
  );
}

function AccountRow({
  acc,
  portfolioName,
  onSave,
  onDelete,
}: {
  acc: any;
  portfolioName: string;
  onSave: (acc: any, patch: Record<string, unknown>) => void;
  onDelete: () => void;
}) {
  const [name, setName] = useState(acc.name);
  const [no, setNo] = useState(acc.brokerAccountNo ?? "");
  useEffect(() => {
    setName(acc.name);
    setNo(acc.brokerAccountNo ?? "");
  }, [acc.name, acc.brokerAccountNo]);
  return (
    <tr>
      <td className="muted" style={{ whiteSpace: "nowrap" }}>{portfolioName}</td>
      <td>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => name.trim() && name !== acc.name && onSave(acc, { name: name.trim() })}
        />
      </td>
      <td>
        <select value={acc.kind ?? "regular"} onChange={(e) => onSave(acc, { kind: e.target.value })}>
          {ACCOUNT_KINDS.map(([k, l]) => (
            <option key={k} value={k}>{l}</option>
          ))}
        </select>
      </td>
      <td>
        <select value={acc.broker ?? ""} onChange={(e) => onSave(acc, { broker: e.target.value })}>
          {BROKERS.map((b) => (
            <option key={b} value={b}>{b || "—"}</option>
          ))}
        </select>
      </td>
      <td>
        <input
          value={no}
          placeholder="nr z pliku"
          onChange={(e) => setNo(e.target.value)}
          onBlur={() => no !== (acc.brokerAccountNo ?? "") && onSave(acc, { brokerAccountNo: no })}
        />
      </td>
      <td className="r">
        <button className="link-btn danger" title="Usuń konto" onClick={onDelete}>
          <Trash2 size={14} aria-hidden />
        </button>
      </td>
    </tr>
  );
}
