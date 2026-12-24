const test = require("node:test");
const assert = require("node:assert/strict");
const axios = require("axios");

const {
  UNASSIGNED_PARTNER_LABEL,
  isPingableHost,
  parseDvrInfoFromCameraName,
  matchCondoIdByName,
  buildDigifortReportData,
  assembleUnifiedFinalReport,
} = require("../services/digifort");
const { generateDigifortCftvPdf, generateUnifiedFinalPdf } = require("../services/pdfReport");
const { checkDevicesCallStatusNow } = require("../workers/callWorker");

test("parseDvrInfoFromCameraName identifica prefixos PR/PF e agrupa DVR corretamente", () => {
  const r1 = parseDvrInfoFromCameraName("PF - Castanheiras DVR CAM 01");
  assert.equal(r1.portariaType, "PF");
  assert.equal(r1.dvrName, "PF - Castanheiras DVR");
  assert.equal(r1.shortLabel, "CAM 01");

  const r2 = parseDvrInfoFromCameraName("PR - JULIO  JULIO NVR CAM 09");
  assert.equal(r2.portariaType, "PR");
  assert.equal(r2.dvrName, "PR - JULIO JULIO NVR");
  assert.equal(r2.shortLabel, "CAM 09");

  const r3 = parseDvrInfoFromCameraName("PF - Millenium CAM 07");
  assert.equal(r3.portariaType, "PF");
  assert.equal(r3.dvrName, "PF - Millenium");
  assert.equal(r3.shortLabel, "CAM 07");

  const r4 = parseDvrInfoFromCameraName("PF - Ellenco DVR 15 CAM 01");
  assert.equal(r4.portariaType, "PF");
  assert.equal(r4.dvrName, "PF - Ellenco DVR 15");
  assert.equal(r4.shortLabel, "CAM 01");
});

test("buildDigifortReportData agrupa por parceiro, ignora DVR marcado e respeita filtro", () => {
  const statusCameras = [
    { Name: "PF - Castanheiras DVR CAM 01", Active: true, Working: false, InactiveTime: 74000, WrittingToDisk: false },
    { Name: "PF - Castanheiras DVR CAM 02", Active: true, Working: false, InactiveTime: 73990, WrittingToDisk: false },
    { Name: "PF - Serra Bonita DVR CAM 01", Active: true, Working: true, InactiveTime: 0, WrittingToDisk: false },
    { Name: "PF - Serra Bonita DVR CAM 02", Active: true, Working: true, InactiveTime: 0, WrittingToDisk: false },
    { Name: "PR - JULIO JULIO NVR CAM 01", Active: true, Working: true, InactiveTime: 0, WrittingToDisk: false },
    { Name: "PR - JULIO JULIO NVR CAM 02", Active: true, Working: false, InactiveTime: 3600, WrittingToDisk: false },
    { Name: "PR - Antigo DVR CAM 01", Active: true, Working: false, InactiveTime: 90000, WrittingToDisk: false },
  ];
  const metaCameras = [
    { Name: "PF - Castanheiras DVR CAM 01", ConnectionAddress: "10.0.0.10" },
    { Name: "PF - Serra Bonita DVR CAM 01", ConnectionAddress: "10.0.0.20" },
    { Name: "PR - JULIO JULIO NVR CAM 01", ConnectionAddress: "10.0.0.30" },
  ];
  const mappings = [
    { dvr_key: "pf - castanheiras dvr", dvr_name: "PF - Castanheiras DVR", partner: "Alpha Seg", ignored: false },
    { dvr_key: "pr - julio julio nvr", dvr_name: "PR - JULIO JULIO NVR", partner: "Beta Tech", ignored: false },
    { dvr_key: "pr - antigo dvr", dvr_name: "PR - Antigo DVR", partner: "Alpha Seg", ignored: true },
  ];
  const pingResultsByIp = {
    "10.0.0.10": { online: false, latency: null },
    "10.0.0.20": { online: true, latency: 12 },
    "10.0.0.30": { online: true, latency: 25 },
  };

  const full = buildDigifortReportData({
    statusCameras,
    metaCameras,
    mappings,
    pingResultsByIp,
    includeIgnored: false,
  });

  assert.equal(full.summary.totalDvrs, 3);
  assert.equal(full.summary.workingCameras, 3);
  assert.equal(full.summary.offlineCameras, 3);
  assert.equal(full.summary.pingOnlineCount, 2);
  assert.equal(full.summary.pingOfflineCount, 1);
  assert.equal(full.sections.length, 3);
  assert.equal(full.sections[0].label, "Alpha Seg");
  assert.equal(full.sections[1].label, "Beta Tech");
  assert.equal(full.sections[2].label, UNASSIGNED_PARTNER_LABEL);
  assert.equal(full.sections[0].dvrs[0].status, "offline");
  assert.equal(full.sections[1].dvrs[0].status, "partial");
  assert.equal(full.sections[2].dvrs[0].status, "ok");

  // Com includeIgnored: true, aparece em dvrs mas não nas seções de relatório
  const withIgnored = buildDigifortReportData({
    statusCameras,
    metaCameras,
    mappings,
    pingResultsByIp,
    includeIgnored: true,
  });
  assert.equal(withIgnored.dvrs.length, 4);
  assert.equal(withIgnored.summary.ignoredDvrs, 1);
  assert.equal(withIgnored.sections.length, 3);

  // Filtrado por parceiro
  const onlyAlpha = buildDigifortReportData({
    statusCameras,
    metaCameras,
    mappings,
    pingResultsByIp,
    partnerFilter: "Alpha Seg",
  });
  assert.equal(onlyAlpha.sections.length, 1);
  assert.equal(onlyAlpha.sections[0].label, "Alpha Seg");
  assert.equal(onlyAlpha.summary.totalDvrs, 1);
});

test("isPingableHost diferencia IP/DDNS de serial cloud Intelbras", () => {
  assert.equal(isPingableHost("172.16.1.7"), true);
  assert.equal(isPingableHost("hcp086j59ha.sn.mynetname.net"), true);
  assert.equal(isPingableHost("1ZRH28058786W"), false);
  assert.equal(isPingableHost("N8BH5001338NI"), false);
  assert.equal(isPingableHost(""), false);
});

test("buildDigifortReportData suporta multi-selecao de parceiros, dvrKeys e connectionType cloud", () => {
  const statusCameras = [
    { Name: "PF - Castanheiras DVR CAM 01", Active: true, Working: false, InactiveTime: 74000 },
    { Name: "PF - Serra Bonita DVR CAM 01", Active: true, Working: true, InactiveTime: 0 },
    { Name: "PR - JULIO JULIO NVR CAM 01", Active: true, Working: true, InactiveTime: 0 },
  ];
  const metaCameras = [
    { Name: "PF - Castanheiras DVR CAM 01", ConnectionAddress: "1ZRH28058786W" },
    { Name: "PF - Serra Bonita DVR CAM 01", ConnectionAddress: "hcp086j59ha.sn.mynetname.net" },
    { Name: "PR - JULIO JULIO NVR CAM 01", ConnectionAddress: "172.16.1.7" },
  ];
  const mappings = [
    { dvr_key: "pf - castanheiras dvr", dvr_name: "PF - Castanheiras DVR", partner: "FoxProtege", ignored: false },
    { dvr_key: "pr - julio julio nvr", dvr_name: "PR - JULIO JULIO NVR", partner: "Space 2B", ignored: false },
  ];
  const pingResultsByIp = {
    "1ZRH28058786W": { online: false, latency: null }, // não deve ser usado
    "hcp086j59ha.sn.mynetname.net": { online: false, latency: null },
    "172.16.1.7": { online: true, latency: 17 },
  };

  const all = buildDigifortReportData({ statusCameras, metaCameras, mappings, pingResultsByIp });
  const cast = all.dvrs.find((d) => d.dvrKey === "pf - castanheiras dvr");
  const serra = all.dvrs.find((d) => d.dvrKey === "pf - serra bonita dvr");
  const julio = all.dvrs.find((d) => d.dvrKey === "pr - julio julio nvr");
  assert.equal(cast.connectionType, "cloud");
  assert.equal(cast.pingOnline, null); // serial cloud nunca gera falso PING OFF
  assert.equal(serra.connectionType, "ddns");
  assert.equal(serra.pingOnline, false);
  assert.equal(julio.connectionType, "ip");
  assert.equal(julio.pingOnline, true);

  // Filtro multi-parceiro
  const multi = buildDigifortReportData({
    statusCameras,
    metaCameras,
    mappings,
    pingResultsByIp,
    partnerFilters: ["FoxProtege", "__none__"],
  });
  assert.equal(multi.sections.length, 2);
  assert.equal(multi.summary.totalDvrs, 2);

  // Filtro por dvrKeys específicos
  const picked = buildDigifortReportData({
    statusCameras,
    metaCameras,
    mappings,
    pingResultsByIp,
    dvrKeys: ["pr - julio julio nvr"],
  });
  assert.equal(picked.summary.totalDvrs, 1);
  assert.equal(picked.sections[0].label, "Space 2B");
});

test("generateDigifortCftvPdf gera PDF válido com seções por parceiro e sem exibir IPs/seriais", async () => {
  const reportData = {
    generatedAt: new Date().toISOString(),
    pingExecuted: true,
    summary: {
      totalDvrs: 2,
      activeCameras: 10,
      workingCameras: 7,
      offlineCameras: 3,
      sectionsCount: 2,
      prCount: 1,
      pfCount: 1,
      pingTestedCount: 1,
      pingOnlineCount: 1,
      pingOfflineCount: 0,
    },
    sections: [
      {
        partner: "Alpha Seg",
        label: "Alpha Seg",
        isUnassigned: false,
        totalDvrs: 1,
        activeCameras: 6,
        workingCameras: 4,
        offlineCameras: 2,
        dvrs: [
          {
            portariaType: "PR",
            dvrName: "PR - Residencial Sol",
            dvrIp: "172.16.1.7",
            connectionType: "ip",
            pingOnline: true,
            pingLatency: 14,
            activeCameras: 6,
            workingCameras: 4,
            offlineCameras: 2,
            status: "partial",
            failingCameras: [
              { shortLabel: "CAM 02", inactiveSeconds: 1800 },
              { shortLabel: "CAM 05", inactiveSeconds: 3600 },
            ],
          },
        ],
      },
      {
        partner: "",
        label: UNASSIGNED_PARTNER_LABEL,
        isUnassigned: true,
        totalDvrs: 1,
        activeCameras: 4,
        workingCameras: 3,
        offlineCameras: 1,
        dvrs: [
          {
            portariaType: "PF",
            dvrName: "PF - Galpão Central",
            dvrIp: "1ZRH28058786W",
            connectionType: "cloud",
            pingOnline: null,
            pingLatency: null,
            activeCameras: 4,
            workingCameras: 3,
            offlineCameras: 1,
            status: "partial",
            failingCameras: [{ shortLabel: "CAM 04", inactiveSeconds: 7200 }],
          },
        ],
      },
    ],
  };

  const buf = await generateDigifortCftvPdf({
    reportData,
    scopeLabel: "Todos os parceiros",
    companyName: "Grupo FOX Protege",
  });

  assert.ok(Buffer.isBuffer(buf));
  assert.ok(buf.length > 1000);
  const raw = buf.toString("latin1");
  assert.equal(raw.slice(0, 5), "%PDF-");
  const pages = raw.match(/\/Type\s*\/Page\b(?!s)/g) || [];
  assert.equal(pages.length, 1);
  assert.equal(raw.includes("172.16.1.7"), false);
  assert.equal(raw.includes("1ZRH28058786W"), false);
});

test("matchCondoIdByName e assembleUnifiedFinalReport separam Acesso e CFTV por condomínio", () => {
  const condos = [
    { id: 1, name: "Residencial Quality", city: "Sorocaba", partner: "FoxProtege" },
    { id: 2, name: "Condomínio Castanheiras", city: "Votorantim", partner: "FoxProtege" },
  ];
  assert.equal(matchCondoIdByName("PR - Quality DVR1", condos), 1);
  assert.equal(matchCondoIdByName("PF - Castanheiras DVR", condos), 2);
  assert.equal(matchCondoIdByName("PF - Inexistente XYZ", condos), null);

  const condosData = [
    {
      ...condos[0],
      devices: [
        { id: 10, type: "vpn", name: "VPN Quality", ip: "10.8.0.14", port: "0", status: "online", latency: 14 },
        { id: 11, type: "facial", name: "Facial Pedestre", ip: "192.168.10.21", port: "80", status: "online", latency: 22, sip_enabled: true, sip_registered: true, sip_ramal: "101" },
      ],
    },
    {
      ...condos[1],
      devices: [
        { id: 20, type: "facial", name: "Facial Social", ip: "192.168.30.12", port: "80", status: "online", latency: 30, sip_enabled: true, sip_registered: false, sip_ramal: "301" },
      ],
    },
  ];
  const digifortData = {
    pingExecuted: true,
    dvrs: [
      { dvrKey: "pr - quality dvr1", dvrName: "PR - Quality DVR1", condoId: 1, portariaType: "PR", connectionType: "ip", pingOnline: true, pingLatency: 17, activeCameras: 10, workingCameras: 10, offlineCameras: 0, status: "ok", failingCameras: [], ignored: false },
      { dvrKey: "pf - castanheiras dvr", dvrName: "PF - Castanheiras DVR", condoId: 2, portariaType: "PF", connectionType: "cloud", pingOnline: null, pingLatency: null, activeCameras: 6, workingCameras: 0, offlineCameras: 6, status: "offline", failingCameras: [{ shortLabel: "CAM 01", inactiveSeconds: 74000 }], ignored: false },
      { dvrKey: "pf - avulso dvr", dvrName: "PF - Avulso DVR", condoId: null, portariaType: "PF", connectionType: "cloud", pingOnline: null, pingLatency: null, activeCameras: 4, workingCameras: 4, offlineCameras: 0, status: "ok", failingCameras: [], ignored: false },
    ],
  };

  const full = assembleUnifiedFinalReport({ condosData, digifortData, onlyIssues: false });
  assert.equal(full.condos.length, 2);
  assert.equal(full.condos[0].accessDevices.length, 2);
  assert.equal(full.condos[0].dvrs.length, 1);
  assert.equal(full.condos[0].hasIssues, false);
  assert.equal(full.condos[1].hasIssues, true);
  assert.equal(full.unmatchedDvrs.length, 1);
  assert.equal(full.summary.accessOk, 2);
  assert.equal(full.summary.accessTotal, 3);
  assert.equal(full.summary.camerasOk, 14);
  assert.equal(full.summary.camerasTotal, 20);

  const onlyFail = assembleUnifiedFinalReport({ condosData, digifortData, onlyIssues: true });
  assert.equal(onlyFail.condos.length, 1);
  assert.equal(onlyFail.condos[0].name, "Condomínio Castanheiras");
  assert.equal(onlyFail.unmatchedDvrs.length, 0);
});

test("generateUnifiedFinalPdf gera PDF válido sem IP quando showIp=false", async () => {
  const unifiedData = assembleUnifiedFinalReport({
    condosData: [
      {
        id: 1,
        name: "Residencial Quality",
        city: "Sorocaba",
        partner: "FoxProtege",
        devices: [
          { id: 10, type: "vpn", name: "MikroTik", ip: "10.8.0.14", port: "0", status: "online", latency: 14 },
          { id: 11, type: "facial", name: "Facial Social", ip: "192.168.10.21", port: "80", status: "online", latency: 22, sip_enabled: true, sip_registered: true, sip_ramal: "101" },
        ],
      },
    ],
    digifortData: {
      pingExecuted: true,
      dvrs: [
        { dvrKey: "pr - quality dvr1", dvrName: "PR - Quality DVR1", dvrIp: "1ZRH28058786W", condoId: 1, portariaType: "PR", connectionType: "cloud", pingOnline: null, pingLatency: null, activeCameras: 10, workingCameras: 10, offlineCameras: 0, status: "ok", failingCameras: [], ignored: false },
      ],
    },
  });

  const bufNoIp = await generateUnifiedFinalPdf({
    unifiedData,
    scopeLabel: "Parceiro: FoxProtege",
    liveChecked: true,
    showIp: false,
    companyName: "Grupo FOX Protege",
  });
  assert.ok(Buffer.isBuffer(bufNoIp) && bufNoIp.length > 1000);
  const rawNoIp = bufNoIp.toString("latin1");
  assert.equal(rawNoIp.slice(0, 5), "%PDF-");
  assert.equal(rawNoIp.includes("192.168.10.21"), false);
  assert.equal(rawNoIp.includes("1ZRH28058786W"), false);
  const pages = rawNoIp.match(/\/Type\s*\/Page\b(?!s)/g) || [];
  assert.equal(pages.length, 1);

  const bufWithIp = await generateUnifiedFinalPdf({
    unifiedData,
    scopeLabel: "Parceiro: FoxProtege",
    liveChecked: true,
    showIp: true,
    groupByPartner: true,
    companyName: "Grupo FOX Protege",
  });
  assert.ok(Buffer.isBuffer(bufWithIp) && bufWithIp.length > 1000);
  assert.equal(bufWithIp.subarray(0, 5).toString("latin1"), "%PDF-");

  // Com 1 único parceiro + DVR avulso do mesmo parceiro, mantém faixa do parceiro e renderiza sem erro
  const withExtra = assembleUnifiedFinalReport({
    condosData: [
      {
        id: 1,
        name: "Residencial Quality",
        city: "Sorocaba",
        partner: "FoxProtege",
        devices: [
          { id: 10, type: "vpn", name: "MikroTik", ip: "10.8.0.14", port: "0", status: "online", latency: 14 },
        ],
      },
    ],
    digifortData: {
      pingExecuted: true,
      dvrs: [
        { dvrKey: "pr - quality dvr1", dvrName: "PR - Quality DVR1", partner: "FoxProtege", condoId: 1, portariaType: "PR", connectionType: "cloud", pingOnline: null, pingLatency: null, activeCameras: 10, workingCameras: 10, offlineCameras: 0, status: "ok", failingCameras: [], ignored: false },
        { dvrKey: "pf - avulso fox", dvrName: "PF - Avulso Fox", partner: "FoxProtege", condoId: null, portariaType: "PF", connectionType: "cloud", pingOnline: null, pingLatency: null, activeCameras: 4, workingCameras: 2, offlineCameras: 2, status: "partial", failingCameras: [{ shortLabel: "CAM 01", inactiveSeconds: 1200 }], ignored: false },
      ],
    },
  });
  const bufGrouped = await generateUnifiedFinalPdf({
    unifiedData: withExtra,
    scopeLabel: "Parceiro: FoxProtege",
    liveChecked: true,
    showIp: false,
    groupByPartner: true,
    companyName: "Grupo FOX Protege",
  });
  assert.ok(Buffer.isBuffer(bufGrouped) && bufGrouped.length > 1000);
  assert.equal(bufGrouped.subarray(0, 5).toString("latin1"), "%PDF-");
});

test("checkDevicesCallStatusNow fecha chamada encerrada e preserva estado em queryFailed", async () => {
  const origPost = axios.post;
  let sipInCall = true;
  let shouldFailNetwork = false;

  axios.post = async (url) => {
    if (shouldFailNetwork) {
      throw new Error("timeout");
    }
    if (String(url).includes("login.fcgi")) {
      return { data: { session: "sess-test-call" } };
    }
    return { data: { status: 200, in_call: sipInCall } };
  };

  const callsUpdated = [];
  const fakeDb = {
    async query(sql, params = []) {
      if (sql.includes("FROM devices d")) {
        return {
          rows: [
            {
              id: 777,
              condo_id: 1,
              condo_name: "Condo Teste",
              name: "Facial Portaria",
              ip: "127.0.0.1",
              port: "80",
              login: "admin",
              senha: "secret",
              sip_ramal: "101",
              status: "online",
            },
          ],
        };
      }
      if (sql.includes("INSERT INTO calls")) {
        return { rows: [{ id: 55 }] };
      }
      if (sql.includes("UPDATE calls SET ended_at")) {
        callsUpdated.push({ callId: params[3], duration: params[1] });
        return { rows: [] };
      }
      return { rows: [] };
    },
  };

  try {
    // 1. Inicia chamada
    const r1 = await checkDevicesCallStatusNow(fakeDb, [777]);
    assert.deepEqual(r1.activeIds, [777]);

    // 2. Falha transitória de rede: NÃO fecha o pop-up
    shouldFailNetwork = true;
    const rFail = await checkDevicesCallStatusNow(fakeDb, [777]);
    assert.deepEqual(rFail.activeIds, [777]);
    assert.equal(callsUpdated.length, 0);

    // 3. Chamada encerrou: remove imediatamente e finaliza no banco
    shouldFailNetwork = false;
    sipInCall = false;
    const rEnd = await checkDevicesCallStatusNow(fakeDb, [777]);
    assert.deepEqual(rEnd.activeIds, []);
    assert.equal(callsUpdated.length, 1);
    assert.equal(callsUpdated[0].callId, 55);
  } finally {
    axios.post = origPost;
  }
});
