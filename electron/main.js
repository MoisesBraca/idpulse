const { app, BrowserWindow, Tray, Menu, shell, dialog, nativeImage, ipcMain } = require("electron");
const { autoUpdater } = require("electron-updater");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

let mainWindow = null;
let voipWindow = null;
let voipNormalBounds = { width: 1040, height: 680 };
let tray = null;
let isQuitting = false;
let serverModule = null;
let serverStopped = false;
let serverPort = 3001;
let notifiedMinimize = false;
let manualUpdateCheck = false;
let updateCheckTimer = null;
let updateState = {
  status: "idle", // idle | checking | available | downloading | downloaded | not-available | error
  currentVersion: app.getVersion(),
  version: null,
  percent: 0,
  error: null,
};

function setUpdateState(partial) {
  updateState = { ...updateState, currentVersion: app.getVersion(), ...partial };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("updater:state", updateState);
  }
}

async function stopInternalServer() {
  if (serverStopped) return;
  serverStopped = true;
  if (updateCheckTimer) {
    clearInterval(updateCheckTimer);
    updateCheckTimer = null;
  }
  if (serverModule?.stopServer) {
    try { await serverModule.stopServer(); } catch { /* ignore */ }
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// Monitoramento 24/7: erros inesperados são registrados em arquivo e o app continua rodando
// (sem abrir o diálogo "A JavaScript error occurred in the main process").
function logFatal(kind, err) {
  try {
    const dir = app.getPath("userData");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "idpulse-errors.log");
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > 2 * 1024 * 1024) {
        fs.renameSync(file, `${file}.old`);
      }
    } catch { /* ignora rotação */ }
    const detail = err && err.stack ? err.stack : String(err);
    fs.appendFileSync(file, `[${new Date().toISOString()}] ${kind}: ${detail}\n`);
  } catch { /* nunca deixa o handler falhar */ }
  console.error(`[${kind}]`, err);
}
process.on("uncaughtException", (err) => logFatal("uncaughtException", err));
process.on("unhandledRejection", (reason) => logFatal("unhandledRejection", reason));

function getAppConfig() {
  const userDataDir = app.getPath("userData");
  fs.mkdirSync(userDataDir, { recursive: true });

  const configPath = path.join(userDataDir, "config.json");
  let config = {};

  if (fs.existsSync(configPath)) {
    try {
      config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } catch {
      config = {};
    }
  }

  let changed = false;
  if (!config.jwtSecret) {
    config.jwtSecret = crypto.randomBytes(32).toString("hex");
    changed = true;
  }
  if (!config.port) {
    config.port = 3001;
    changed = true;
  }
  // Chave separada do JWT: se o JWT_SECRET for rotacionado, as credenciais dos
  // dispositivos continuam legíveis. Gerada uma vez e persistida no config.json.
  if (!config.dataEncryptionKey) {
    config.dataEncryptionKey = crypto.randomBytes(32).toString("hex");
    changed = true;
  }
  if (typeof config.allowNetwork !== "boolean") {
    // Seguro por padrão: só escuta em 127.0.0.1 até o admin liberar explicitamente.
    config.allowNetwork = false;
    changed = true;
  }

  if (changed) {
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2), "utf-8");
  }

  return {
    ...config,
    configPath,
    userDataDir,
    sqlitePath: path.join(userDataDir, "idpulse.db"),
  };
}

function updateAppConfig(partial) {
  const userDataDir = app.getPath("userData");
  fs.mkdirSync(userDataDir, { recursive: true });
  const configPath = path.join(userDataDir, "config.json");
  let current = {};
  if (fs.existsSync(configPath)) {
    try {
      current = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } catch {
      current = {};
    }
  }
  const updated = { ...current, ...partial };
  fs.writeFileSync(configPath, JSON.stringify(updated, null, 2), "utf-8");
  return updated;
}

function resolveIconPath(filename) {
  const unpackedPath = path.join(__dirname.replace("app.asar", "app.asar.unpacked"), filename);
  if (fs.existsSync(unpackedPath)) return unpackedPath;
  return path.join(__dirname, filename);
}

function setupAutoUpdater() {
  ipcMain.handle("updater:state", () => updateState);
  ipcMain.handle("updater:check", async () => {
    if (!app.isPackaged) {
      setUpdateState({ status: "error", error: "Auto-atualização funciona apenas no aplicativo instalado (.exe)." });
      return updateState;
    }
    try {
      setUpdateState({ status: "checking", error: null });
      await autoUpdater.checkForUpdates();
    } catch (err) {
      setUpdateState({ status: "error", error: err?.message || "Erro ao verificar atualizações." });
    }
    return updateState;
  });
  ipcMain.handle("updater:install", async () => {
    if (!app.isPackaged || updateState.status !== "downloaded") return false;
    isQuitting = true;
    await stopInternalServer();
    // Instalação silenciosa (true) + reabrir automaticamente após atualizar (true)
    autoUpdater.quitAndInstall(true, true);
    return true;
  });

  if (!app.isPackaged) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on("checking-for-update", () => {
    setUpdateState({ status: "checking", error: null });
  });

  autoUpdater.on("update-available", (info) => {
    setUpdateState({ status: "downloading", version: info?.version || null, percent: 0, error: null });
    if (tray) {
      tray.displayBalloon({
        title: "Atualização encontrada",
        content: `Baixando ID Pulse v${info.version} em segundo plano...`,
      });
    }
  });

  autoUpdater.on("download-progress", (prog) => {
    setUpdateState({
      status: "downloading",
      percent: Math.min(100, Math.max(0, Math.round(prog?.percent || 0))),
    });
  });

  autoUpdater.on("update-not-available", () => {
    setUpdateState({ status: "not-available", version: null, percent: 0, error: null });
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      dialog.showMessageBox({
        type: "info",
        title: "ID Pulse",
        message: `Você já está na versão mais recente (v${app.getVersion()}).`,
      });
    }
  });

  autoUpdater.on("error", (err) => {
    console.error("[AutoUpdater] Erro:", err?.message || err);
    setUpdateState({ status: "error", error: err?.message || "Falha ao verificar atualizações." });
    if (manualUpdateCheck) {
      manualUpdateCheck = false;
      dialog.showMessageBox({
        type: "warning",
        title: "Verificar atualizações",
        message: "Não foi possível verificar atualizações agora.",
        detail: err?.message || "Verifique sua conexão com a internet ou se já existe uma Release publicada no GitHub.",
      });
    }
  });

  autoUpdater.on("update-downloaded", async (info) => {
    manualUpdateCheck = false;
    setUpdateState({ status: "downloaded", version: info?.version || null, percent: 100, error: null });
    if (tray) {
      tray.displayBalloon({
        title: "Atualização pronta — ID Pulse",
        content: `v${info.version} baixada. Clique em "Atualizar agora" no topo da tela.`,
      });
    }
  });

  // Verifica 15s após iniciar e depois a cada 4 horas
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 15000);

  updateCheckTimer = setInterval(() => {
    autoUpdater.checkForUpdates().catch(() => {});
  }, 4 * 60 * 60 * 1000);
}

function checkForUpdatesManually() {
  if (!app.isPackaged) {
    dialog.showMessageBox({
      type: "info",
      title: "ID Pulse",
      message: "Auto-atualização funciona apenas no aplicativo instalado (.exe).",
    });
    return;
  }
  manualUpdateCheck = true;
  autoUpdater.checkForUpdates().catch(() => {});
}

function createWindow(port) {
  const iconPath = resolveIconPath("icon.png");

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    title: "ID Pulse — Monitoramento Control iD",
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    show: false,
    backgroundColor: "#0f172a",
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // Monitoramento 24/7: não throttlar timers/áudio quando a janela está na bandeja.
      backgroundThrottling: false,
      preload: path.join(__dirname, "preload.js"),
    },
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}`);

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
  });

  mainWindow.on("focus", () => {
    mainWindow.flashFrame(false);
  });

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
      if (tray && !notifiedMinimize) {
        notifiedMinimize = true;
        tray.displayBalloon({
          title: "ID Pulse continua monitorando",
          content: "O aplicativo foi minimizado para a bandeja do sistema. Clique no ícone para reabrir.",
        });
      }
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

function createTray(port, userDataDir, initialAllowNetwork) {
  const iconPath = resolveIconPath(process.platform === "win32" ? "icon.ico" : "icon.png");
  const trayImage = fs.existsSync(iconPath)
    ? nativeImage.createFromPath(iconPath)
    : nativeImage.createEmpty();

  let allowNetwork = Boolean(initialAllowNetwork);
  tray = new Tray(trayImage);

  const updateTooltip = () => {
    tray.setToolTip(`ID Pulse v${app.getVersion()} — Monitorando (porta ${port}, ${allowNetwork ? "rede" : "local"})`);
  };
  updateTooltip();

  const buildMenu = () => {
    const loginSettings = app.getLoginItemSettings();
    return Menu.buildFromTemplate([
      {
        label: "Abrir ID Pulse",
        click: () => {
          if (mainWindow) {
            mainWindow.show();
            mainWindow.focus();
          } else {
            createWindow(port);
          }
        },
      },
      {
        label: `Abrir no Navegador (localhost:${port})`,
        click: () => shell.openExternal(`http://localhost:${port}`),
      },
      { type: "separator" },
      {
        label: `Verificar atualizações (v${app.getVersion()})`,
        click: () => checkForUpdatesManually(),
      },
      {
        label: "Iniciar com o Windows",
        type: "checkbox",
        checked: Boolean(loginSettings.openAtLogin),
        click: (menuItem) => {
          app.setLoginItemSettings({ openAtLogin: menuItem.checked });
          tray.setContextMenu(buildMenu());
        },
      },
      {
        label: "Permitir acesso pela rede (LAN)",
        type: "checkbox",
        checked: allowNetwork,
        click: async (menuItem) => {
          allowNetwork = menuItem.checked;
          updateAppConfig({ allowNetwork });
          updateTooltip();
          tray.setContextMenu(buildMenu());

          const { response } = await dialog.showMessageBox({
            type: "info",
            buttons: ["Reiniciar agora", "Mais tarde"],
            defaultId: 0,
            cancelId: 1,
            title: "ID Pulse — Acesso pela rede",
            message: allowNetwork
              ? "Acesso pela rede (LAN) ativado."
              : "Acesso pela rede (LAN) desativado (apenas este computador).",
            detail: "É necessário reiniciar o ID Pulse para aplicar essa alteração.",
          });

          if (response === 0) {
            isQuitting = true;
            await stopInternalServer();
            app.relaunch();
            app.quit();
          }
        },
      },
      {
        label: "Abrir pasta de dados (Banco SQLite)",
        click: () => shell.openPath(userDataDir),
      },
      { type: "separator" },
      {
        label: "Sair",
        click: async () => {
          isQuitting = true;
          await stopInternalServer();
          app.quit();
        },
      },
    ]);
  };

  tray.setContextMenu(buildMenu());

  tray.on("double-click", () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    } else {
      createWindow(port);
    }
  });
}

if (gotLock) {
  ipcMain.on("flash-attention", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (win && !win.isDestroyed() && !win.isFocused()) {
      win.flashFrame(true);
    }
  });

  ipcMain.on("focus-window", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });

  ipcMain.on("voip-set-compact", (_event, enabled) => {
    if (!voipWindow || voipWindow.isDestroyed()) return;
    if (enabled) {
      const bounds = voipWindow.getBounds();
      if (bounds.width > 460) {
        voipNormalBounds = { width: bounds.width, height: bounds.height };
      }
      voipWindow.setSize(380, 660, true);
    } else {
      voipWindow.setSize(
        Math.max(760, voipNormalBounds.width || 1040),
        Math.max(580, voipNormalBounds.height || 680),
        true
      );
    }
  });

  ipcMain.on("voip-set-always-on-top", (_event, enabled) => {
    if (!voipWindow || voipWindow.isDestroyed()) return;
    voipWindow.setAlwaysOnTop(Boolean(enabled), "floating");
  });

  ipcMain.on("open-voip-window", () => {
    if (voipWindow && !voipWindow.isDestroyed()) {
      if (voipWindow.isMinimized()) voipWindow.restore();
      voipWindow.show();
      voipWindow.focus();
      return;
    }
    const iconPath = resolveIconPath("icon.ico");
    voipWindow = new BrowserWindow({
      width: 1040,
      height: 680,
      minWidth: 340,
      minHeight: 500,
      title: "ID Pulse — Central de Atendimento VoIP",
      icon: fs.existsSync(iconPath) ? iconPath : undefined,
      backgroundColor: "#0a0d14",
      autoHideMenuBar: true,
      webPreferences: {
        nodeIntegration: false,
        contextIsolation: true,
        backgroundThrottling: false,
        preload: path.join(__dirname, "preload.js"),
      },
    });
    voipWindow.setMenuBarVisibility(false);
    voipWindow.loadURL(`http://127.0.0.1:${serverPort}/?window=voip`);
    voipWindow.on("focus", () => {
      voipWindow.flashFrame(false);
    });
    voipWindow.on("closed", () => {
      voipWindow = null;
    });
  });

  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      const config = getAppConfig();
      serverPort = config.port;

      process.env.DB_DRIVER = "sqlite";
      process.env.SQLITE_PATH = config.sqlitePath;
      process.env.JWT_SECRET = config.jwtSecret;
      process.env.DATA_ENCRYPTION_KEY = config.dataEncryptionKey;
      process.env.ADMIN_USERNAME = process.env.ADMIN_USERNAME || "admin";
      process.env.ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "admin123";
      process.env.PORT = String(serverPort);
      process.env.HOST = config.allowNetwork ? "0.0.0.0" : "127.0.0.1";
      process.env.APP_VERSION = app.getVersion();
      process.env.FRONTEND_DIST_PATH = path.join(__dirname, "../frontend/dist");
      process.env.MOBILE_DIST_PATH = path.join(__dirname, "../mobile/dist");

      serverModule = require("../backend/server");
      await serverModule.startServer(serverPort);

      createWindow(serverPort);
      createTray(serverPort, config.userDataDir, config.allowNetwork);
      setupAutoUpdater();
    } catch (err) {
      dialog.showErrorBox(
        "Erro ao iniciar ID Pulse",
        `Não foi possível iniciar o servidor interno na porta ${serverPort}.\n\nDetalhes: ${err.message}`
      );
      isQuitting = true;
      app.quit();
    }
  });

  app.on("before-quit", (event) => {
    isQuitting = true;
    if (!serverStopped && serverModule?.stopServer) {
      event.preventDefault();
      stopInternalServer().finally(() => {
        app.quit();
      });
    }
  });

  app.on("window-all-closed", () => {
    // Mantém rodando na bandeja do sistema até o usuário clicar em "Sair"
  });
}
