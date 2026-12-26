import React, { useMemo, useState } from "react";
import { Plus, Search } from "lucide-react";

export default function AcessosTab({
  user,
  condos,
  devices,
  onSelectDevice,
  onOpenNewDevice,
}) {
  const [search, setSearch] = useState("");
  const isAdmin = user?.role === "admin";

  const grouped = useMemo(() => {
    const q = search.trim().toLowerCase();
    return condos
      .map((c) => {
        const cDevs = devices.filter((d) => d.condo_id === c.id);
        const matchCondo = !q || c.name.toLowerCase().includes(q) || String(c.partner || "").toLowerCase().includes(q);
        const filteredDevs = matchCondo
          ? cDevs
          : cDevs.filter(
              (d) =>
                d.name.toLowerCase().includes(q) ||
                String(d.ip || "").toLowerCase().includes(q) ||
                String(d.sip_ramal || "").toLowerCase().includes(q)
            );
        if (!matchCondo && filteredDevs.length === 0) return null;
        const vpnDevs = cDevs.filter((d) => d.type === "vpn");
        const vpnStatus = vpnDevs.length === 0 ? null : vpnDevs.every((v) => v.status !== "offline");
        return { condo: c, devices: filteredDevs, vpnStatus };
      })
      .filter(Boolean);
  }, [condos, devices, search]);

  return (
    <div className="screen-scroll">
      <div className="screen-header">
        <div>
          <h1 className="screen-title">Acessos & Campo</h1>
          <p className="screen-subtitle">Control iD • HTTP, SIP e RTSP</p>
        </div>
        {isAdmin && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onOpenNewDevice}>
            <Plus size={15} />
            Novo
          </button>
        )}
      </div>

      <div className="search-wrap">
        <Search size={16} className="search-icon" />
        <input
          className="input search-input"
          placeholder="Buscar condomínio, IP ou ramal..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {grouped.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Nenhum condomínio ou dispositivo encontrado.
          </p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          {grouped.map(({ condo, devices: cDevs, vpnStatus }) => (
            <div key={condo.id} className="card-flush">
              <div className="card-head">
                <div style={{ minWidth: 0 }}>
                  <div className="card-title truncate">{condo.name}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {condo.partner ? `${condo.partner} • ` : ""}{cDevs.length} equipamento(s)
                  </div>
                </div>
                {vpnStatus !== null && (
                  <span className={`badge ${vpnStatus ? "badge-success" : "badge-danger"}`}>
                    {vpnStatus ? "VPN OK" : "VPN OFF"}
                  </span>
                )}
              </div>

              <div>
                {cDevs.map((d) => {
                  const httpOk = d.status !== "offline";
                  return (
                    <button
                      key={d.id}
                      type="button"
                      className="row-btn"
                      onClick={() => onSelectDevice(d)}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: 13, fontWeight: 600 }} className="truncate">
                          {d.name}
                        </div>
                        <div className="mono muted truncate" style={{ fontSize: 12 }}>
                          {d.ip}{d.sip_ramal ? ` • R.${d.sip_ramal}` : ""}
                        </div>
                      </div>
                      <div style={{ display: "flex", alignItems: "center", gap: 5, flexShrink: 0 }}>
                        <span className={`badge ${httpOk ? "badge-success" : "badge-danger"}`}>
                          {d.type === "vpn" ? "VPN" : "HTTP"}
                        </span>
                        {d.type === "facial" && d.sip_enabled && (
                          <span className={`badge ${d.sip_registered ? "badge-success" : "badge-warning"}`}>
                            SIP
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
