import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, session, shell, type IpcMainInvokeEvent } from "electron";
import { CHANNELS, EVENT_CHANNEL, type Channel, type UiEvent } from "../shared/api.ts";
import electronUpdater from "electron-updater";
import { safeStorageKeys } from "./safe-keys.ts";
import { WorkbenchService } from "./service.ts";

/** Set at build time for release builds; empty means opted-in crash reports stay on this computer. */
declare const __CRASH_URL__: string;
declare const __SERVER_URL__: string;
declare const __LICENCE_PUBLIC_KEY__: string;
declare const __SUPPORT_URL__: string;

const here = path.dirname(fileURLToPath(import.meta.url));
const RENDERER = path.join(here, "renderer", "index.html");

let win: BrowserWindow | null = null;

// Every renderer runs in Chromium's OS sandbox. WORKBENCH_NO_SANDBOX exists only for
// containers and CI that run as root, where Chromium refuses to start sandboxed.
if (process.env.WORKBENCH_NO_SANDBOX === "1") app.commandLine.appendSwitch("no-sandbox");
else app.enableSandbox();
// Headless screenshots (smoke tests, CI) render in software; GPU capture fails on virtual displays.
if (process.env.WORKBENCH_SCREENSHOT) app.disableHardwareAcceleration();

function createWindow(service: WorkbenchService) {
  // A window that dies is recorded (scrubbed) and brought back, so a renderer bug costs a reload, not the session.
  const relaunch = (reason: string) => {
    service.crashes.record("window", new Error(`The window stopped (${reason}).`));
    if (win && !win.isDestroyed()) win.reload();
  };
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 640,
    title: "Workbench",
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#10151f" : "#f3f0e8",
    show: false,
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });
  win.once("ready-to-show", () => win?.show());
  // Nothing in the app ever navigates; links open in the system browser.
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("render-process-gone", (_e, d) => d.reason !== "clean-exit" && relaunch(d.reason));
  win.webContents.on("unresponsive", () => service.crashes.record("window", new Error("The window stopped responding.")));
  void win.loadFile(RENDERER);
  win.on("closed", () => {
    void service.stopSession();
    win = null;
  });
}

function trusted(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? "";
  return url.startsWith("file://") && e.sender === win?.webContents;
}

app.whenReady().then(async () => {
  // No remote content, no permissions (camera, notifications, …).
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    cb({ cancel: !/^(file|devtools|data):/.test(details.url) });
  });

  const dataDir = app.getPath("userData");
  const emit = (e: UiEvent) => win?.webContents.send(EVENT_CHANNEL, e);
  const service = new WorkbenchService({
    dataDir,
    keys: await safeStorageKeys(dataDir),
    emit,
    version: app.getVersion(),
    // Only an installed app updates itself; a development build never does.
    updater: app.isPackaged ? electronUpdater.autoUpdater : null,
    crashEndpoint: typeof __CRASH_URL__ === "string" && __CRASH_URL__ ? __CRASH_URL__ : null,
    // A development build can point at a local server (npm run dev -w @workbench/server); a release uses what it was built with.
    serverUrl: (!app.isPackaged && process.env.WB_SERVER_URL) || (typeof __SERVER_URL__ === "string" ? __SERVER_URL__ : ""),
    licencePublicKey: (!app.isPackaged && process.env.WB_LICENCE_PUBLIC_KEY?.replace(/\\n/g, "\n")) || (typeof __LICENCE_PUBLIC_KEY__ === "string" ? __LICENCE_PUBLIC_KEY__ : ""),
  });
  process.on("uncaughtException", (e) => {
    console.error(e);
    service.crashes.record("main", e);
  });
  process.on("unhandledRejection", (e) => {
    console.error(e);
    service.crashes.record("main", e);
  });
  app.on("child-process-gone", (_e, d) => {
    if (d.reason !== "clean-exit" && d.reason !== "killed") service.crashes.record("child", new Error(`${d.type} process stopped (${d.reason}, exit ${d.exitCode}).`));
  });
  app.on("before-quit", () => {
    service.updates.stop();
    service.dispose();
  });

  const handlers: Record<Channel, (...args: any[]) => Promise<unknown>> = {
    pickProject: async () => {
      if (!win) return null;
      const r = await dialog.showOpenDialog(win, { title: "Open a project", properties: ["openDirectory"] });
      if (r.canceled || !r.filePaths[0]) return null;
      return service.openProject(r.filePaths[0]);
    },
    openProject: (root: string) => service.openProject(root),
    project: () => service.project(),
    map: () => service.map(),
    readFile: (rel: string) => service.readFile(rel),
    agents: () => service.agents(),
    startSession: (s) => service.startSession(s),
    stopSession: () => service.stopSession(),
    answerCard: (id, a) => service.answerCard(id, a),
    answerQuestion: (id, t) => service.answerQuestion(id, t),
    timeline: () => service.timeline(),
    undo: (sha) => service.undo(sha),
    owners: () => service.owners(),
    setOwner: (rel, mine) => service.setOwner(rel, mine),
    keyStatus: () => service.keyStatus(),
    setKey: (v) => service.setKey(v),
    clearKey: () => service.clearKey(),
    cleanScan: (fresh) => service.cleanScan(fresh === true),
    cleanApply: (ids) => service.cleanApply(ids),
    cleanIgnore: (id) => service.cleanIgnore(id),
    infraStatus: () => service.infraStatus(),
    meters: () => service.meters(),
    connectAccount: (id, token) => service.connectAccount(id, token),
    disconnectAccount: (id) => service.disconnectAccount(id),
    provision: (ids) => service.provision(ids),
    shipCheck: (quick) => service.shipCheck(quick === true),
    deploy: () => service.deploy(),
    designLint: () => service.designLint(),
    applyTheme: (id) => service.applyTheme(id),
    setHost: (h) => service.setHost(h),
    idea: () => service.idea(),
    ideaCompare: (input) => service.ideaCompare(input),
    ideaRescore: (id, sc) => service.ideaRescore(id, sc),
    ideaPick: (id) => service.ideaPick(id),
    ideaEditBrief: (patch) => service.ideaEditBrief(patch),
    ideaSave: () => service.ideaSave(),
    ideaNewProject: async () => {
      if (!win) return null;
      const r = await dialog.showSaveDialog(win, { title: "New project folder", buttonLabel: "Create project", nameFieldLabel: "Folder", defaultPath: service.suggestedProjectName() });
      if (r.canceled || !r.filePath) return null;
      return service.ideaNewProject(r.filePath);
    },
    ideaReset: () => service.ideaReset(),
    brief: () => service.brief(),
    recap: () => service.recap(),
    recapAnswer: (a) => service.recapAnswer(a),
    recapSave: () => service.recapSave(),
    sprint: () => service.sprint(),
    sprintStart: (d, o) => service.sprintStart(d, o),
    sprintUpdate: (p) => service.sprintUpdate(p),
    sprintStop: () => service.sprintStop(),
    sprintCut: (t) => service.sprintCut(t),
    writeReadme: () => service.writeReadme(),
    doctor: (fresh) => service.doctor(fresh === true),
    doctorFix: (id) => service.doctorFix(id),
    appInfo: async () => service.appInfo(),
    updateStatus: async () => service.updates.get(),
    updateCheck: () => service.updates.check(),
    updateDownload: () => service.updates.download(),
    updateInstall: async () => service.updates.install(),
    crashList: async () => service.crashes.list(),
    crashRemove: async (id) => service.crashes.remove(String(id)),
    crashClear: async () => service.crashes.clear(),
    crashSend: () => service.crashes.flush(),
    reportError: (m, st) => service.reportError(m, st),
    account: () => service.account.status(),
    accountSignIn: async () => {
      const s = await service.account.signIn();
      if (s.state === "signing-in" && /^https:\/\/github\.com\//.test(s.verificationUri)) void shell.openExternal(s.verificationUri);
      return s;
    },
    accountCancelSignIn: () => service.account.cancelSignIn(),
    accountSignOut: () => service.account.signOut(),
    accountCheckout: async (currency) => {
      const url = await service.account.checkout(currency === "INR" ? "INR" : "USD");
      void shell.openExternal(url);
    },
    accountCancelPro: () => service.account.cancelPro(),
    accountExport: async () => {
      if (!win) return { saved: false };
      const json = await service.account.exportData();
      const r = await dialog.showSaveDialog(win, { title: "Save your Workbench data", defaultPath: "workbench-data.json", filters: [{ name: "JSON", extensions: ["json"] }] });
      if (r.canceled || !r.filePath) return { saved: false };
      (await import("node:fs")).writeFileSync(r.filePath, json, { mode: 0o600 });
      return { saved: true };
    },
    accountDelete: (login) => service.accountDelete(String(login ?? "")),
    diagnostics: () => service.diagnostics(),
    openSupport: async () => {
      const url = typeof __SUPPORT_URL__ === "string" ? __SUPPORT_URL__ : "";
      if (/^https:\/\//.test(url)) void shell.openExternal(url);
    },
    settings: () => service.settings(),
    saveSettings: (p) => service.saveSettings(p),
  };
  for (const ch of CHANNELS) {
    ipcMain.handle(`wb:${ch}`, async (e, ...args) => {
      if (!trusted(e)) throw new Error("Untrusted sender.");
      return handlers[ch](...args);
    });
  }

  // `workbench <folder>` opens that project straight away.
  const arg = process.argv.slice(app.isPackaged ? 1 : 2).find((a) => !a.startsWith("-") && a !== ".");
  const opening = arg ? service.openProject(path.resolve(arg)).catch((e) => console.error(`Could not open ${arg}: ${e.message}`)) : Promise.resolve();

  void opening.then(() => {
    createWindow(service);
    if (!process.env.WORKBENCH_SCREENSHOT) setTimeout(() => void service.updates.start(), 10_000);
  });

  // Smoke test hook: WORKBENCH_SCREENSHOT=out.png renders the window, saves it and quits.
  const shot = process.env.WORKBENCH_SCREENSHOT;
  if (shot) {
    void opening.then(() =>
      setTimeout(async () => {
        try {
          const img = await win?.webContents.capturePage();
          if (img) (await import("node:fs")).writeFileSync(shot, img.toPNG());
          app.quit();
        } catch (e) {
          console.error(`screenshot failed: ${e instanceof Error ? e.message : String(e)}`);
          app.exit(1);
        }
      }, Number(process.env.WORKBENCH_SCREENSHOT_DELAY ?? 2500)),
    );
  }
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow(service);
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
