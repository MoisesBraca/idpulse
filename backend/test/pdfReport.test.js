const test = require("node:test");
const assert = require("node:assert/strict");
const { generateEventsPdf, generateCondosStatusPdf } = require("../services/pdfReport");

function countPdfPages(buffer) {
  const text = buffer.toString("latin1");
  const matches = text.match(/\/Type\s*\/Page\b/g) || [];
  return matches.length;
}

test("generateEventsPdf gera PDF válido sem páginas em branco extras (100 eventos)", async () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({
    created_at: new Date(Date.now() - i * 60000).toISOString(),
    device_name: `Facial ${i + 1}`,
    condo_name: "Condominio Teste",
    event_type: "HTTP",
    status: "OFFLINE",
    duration_seconds: 120,
    details: "Sem resposta",
  }));

  const buf = await generateEventsPdf({
    periodLabel: "Ultimos 7 dias",
    scopeLabel: "Todos os Condominios",
    rows,
    companyName: "Grupo FOX Protege",
  });

  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.subarray(0, 5).toString("ascii"), "%PDF-");
  const pages = countPdfPages(buf);
  assert.ok(pages >= 2 && pages <= 5, `Esperava entre 2 e 5 páginas, obteve ${pages}`);
});

test("generateCondosStatusPdf gera relatório de equipamentos sem páginas vazias", async () => {
  const buf = await generateCondosStatusPdf({
    partnerLabel: "Fox Protege",
    condos: [
      {
        name: "Fox Showroom",
        partner: "Fox Protege",
        devices: [
          { name: "Facial Entrada", type: "facial", ip: "172.16.0.14", port: 80, status: "online", latency: 4, sip_registered: true, sip_ramal: "111" },
          { name: "NVR Principal", type: "nvr", ip: "172.16.0.50", port: 37777, status: "offline", latency: null },
        ],
      },
    ],
    companyName: "Grupo FOX Protege",
  });

  assert.ok(Buffer.isBuffer(buf));
  assert.equal(buf.subarray(0, 5).toString("ascii"), "%PDF-");
  assert.equal(countPdfPages(buf), 1);
});
