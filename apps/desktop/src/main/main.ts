import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, session, shell, type IpcMainInvokeEvent } from "electron";
import { CHANNELS, EVENT_CHANNEL, type Channel, type UiEvent } from "../shared/api.ts";
import { safeStorageKeys } from "./safe-keys.ts";
import { WorkbenchService } from "./service.ts";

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
  const service = new WorkbenchService({ dataDir, keys: await safeStorageKeys(dataDir), emit });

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

  void opening.then(() => createWindow(service));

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
