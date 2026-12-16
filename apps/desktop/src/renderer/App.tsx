import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { AgentStatus, BuildMap, DesignFinding, InfraStatus, Meter, Mode, ProjectInfo, ScanResult, Settings, ShipItem, StepCard, TimelineItem } from "../shared/api.ts";
import { DEFAULT_SETTINGS } from "../shared/api.ts";
import { wb } from "./api.ts";
import { Drawer, Rail, TopBar } from "./components/Chrome.tsx";
import { Cleanup } from "./components/Cleanup.tsx";
import { CodePeek } from "./components/CodePeek.tsx";
import { Home } from "./components/Home.tsx";
import { MapCanvas } from "./components/MapCanvas.tsx";
import { SettingsModal } from "./components/SettingsModal.tsx";
import { Ship, type DeployState } from "./components/Ship.tsx";
import { StepPanel } from "./components/StepPanel.tsx";
import { touchedBoxes } from "./layout.ts";
import { cleanReducer, initialClean, initialSession, sessionReducer, themeFor } from "./state.ts";

/** Strip Electron's IPC wrapper so errors read as plain sentences. */
const plain = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (Error: )?/, "");

export function App() {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [prefersDark, setPrefersDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [map, setMap] = useState<BuildMap | null>(null);
  const [agents, setAgents] = useState<AgentStatus[]>([]);
  const [keyInfo, setKeyInfo] = useState<{ set: boolean; hint?: string; backend: string }>({ set: false, backend: "" });
  const [owners, setOwners] = useState<string[]>([]);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [view, setView] = useState<"steps" | "timeline">("steps");
  const [drawer, setDrawer] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [session, dispatch] = useReducer(sessionReducer, initialSession);
  const [main, setMain] = useState<"map" | "clean" | "ship">(() => (typeof location === "undefined" ? "map" : location.hash.includes("clean") ? "clean" : location.hash.includes("ship") ? "ship" : "map"));
  const [infra, setInfra] = useState<InfraStatus | null>(null);
  const [meters, setMeters] = useState<Meter[]>([]);
  const [shipItems, setShipItems] = useState<ShipItem[]>([]);
  const [shipRunning, setShipRunning] = useState(false);
  const [shipChecks, setShipChecks] = useState<{ name: string; command: string; ok?: boolean }[]>([]);
  const [deployState, setDeployState] = useState<DeployState | null>(null);
  const [design, setDesign] = useState<DesignFinding[]>([]);
  const [infraBusy, setInfraBusy] = useState(false);
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [scanning, setScanning] = useState(false);
  const [cleanRun, cleanDispatch] = useReducer(cleanReducer, initialClean);

  const theme = themeFor(settings.theme, prefersDark);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.dataset.density = settings.density;
  }, [theme, settings.density]);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const on = (e: MediaQueryListEvent) => setPrefersDark(e.matches);
    mq?.addEventListener("change", on);
    return () => mq?.removeEventListener("change", on);
  }, []);

  const fail = useCallback((e: unknown) => setError(plain(e)), []);
  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 6000);
    return () => clearTimeout(t);
  }, [error]);

  // Boot: settings, key, agents, and the project left open (if any).
  useEffect(() => {
    void (async () => {
      setSettings(await wb.settings());
      setKeyInfo(await wb.keyStatus());
      setAgents(await wb.agents());
      const p = await wb.project();
      if (p) setProject(p);
    })().catch(fail);
  }, [fail]);

  const rescan = useCallback(
    async (fresh = false) => {
      setScanning(true);
      try {
        setScan(await wb.cleanScan(fresh));
      } catch (e) {
        fail(e);
      } finally {
        setScanning(false);
      }
    },
    [fail],
  );

  const loadInfra = useCallback(async () => {
    try {
      setInfra(await wb.infraStatus());
      setMeters(await wb.meters());
      setDesign(await wb.designLint());
    } catch (e) {
      fail(e);
    }
  }, [fail]);
  useEffect(() => {
    if (project && main === "ship") void loadInfra();
  }, [project?.root, main, loadInfra]);

  /** Infra, ship and deploy calls run one at a time; their cards land in the step stack. */
  const infraCall = async (fn: () => Promise<unknown>) => {
    setInfraBusy(true);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setInfraBusy(false);
      void loadInfra();
    }
  };

  const loadProject = useCallback(async () => {
    setMap(await wb.map());
    setOwners(await wb.owners());
    setTimeline(await wb.timeline());
    setProject(await wb.project());
    void rescan(); // in the background: the junk count on the rail
  }, [rescan]);
  useEffect(() => {
    if (project) loadProject().catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.root]);

  useEffect(
    () =>
      wb.onEvent((e) => {
        if (e.type === "ship") {
          setShipItems((xs) => [...xs.filter((x) => x.id !== e.item.id), e.item]);
          return;
        }
        if (e.type === "ship-check") {
          setShipChecks((xs) => [...xs.filter((x) => x.name !== e.name), { name: e.name, command: e.command, ok: e.ok }]);
          return;
        }
        if (e.type === "deploy") {
          setDeployState({ state: e.state, url: e.url, message: e.message });
          return;
        }
        if (e.type === "clean") {
          cleanDispatch(e);
          if (e.phase === "done") loadProject().catch(fail);
          return;
        }
        dispatch(e);
        if (e.type === "done" || e.type === "error") {
          loadProject().catch(fail);
          if (e.type === "error") setDrawer(true);
        }
      }),
    [loadProject, fail],
  );

  const current: StepCard | undefined = session.pending[0];
  const touched = useMemo(() => (map && current ? touchedBoxes(map, current.files) : new Set<string>()), [map, current]);

  const open = async (root?: string) => {
    try {
      const p = root ? await wb.openProject(root) : await wb.pickProject();
      if (p) {
        dispatch({ type: "reset" });
        cleanDispatch({ type: "clean-reset" });
        setScan(null);
        setProject(p);
        setSettings(await wb.settings());
      }
    } catch (e) {
      fail(e);
    }
  };

  const saveSettings = async (p: Partial<Settings>) => setSettings(await wb.saveSettings(p));

  if (!project) {
    return (
      <>
        <Home recent={settings.recent} agents={agents} keySet={keyInfo.set} onPick={() => open()} onOpen={(r) => open(r)} onSettings={() => setShowSettings(true)} />
        {showSettings && <SettingsModal settings={settings} keyInfo={keyInfo} onSettings={setSettings} onKey={setKeyInfo} onClose={() => setShowSettings(false)} />}
        {error && <div className="toast" role="alert">{error}</div>}
      </>
    );
  }

  return (
    <div className="app">
      <Rail
        view={view}
        onView={setView}
        main={main}
        onMain={setMain}
        pending={session.pending.length}
        junk={scan?.junkCount ?? null}
        shipFails={shipItems.length ? shipItems.filter((i) => i.status === "fail").length : null}
        onSettings={() => setShowSettings(true)}
        onHome={() => !session.running && !cleanRun.running && setProject(null)}
      />
      <TopBar
        project={project}
        map={map}
        mode={settings.mode}
        onMode={(m: Mode) => saveSettings({ mode: m })}
        agents={agents}
        agent={settings.agent}
        onAgent={(a) => saveSettings({ agent: a })}
        costUsd={session.costUsd}
        budgetUsd={settings.budgetUsd}
        running={session.running}
        theme={theme}
        onTheme={() => saveSettings({ theme: theme === "paper" ? "ink" : "paper" })}
      />
      {main === "ship" ? (
        <div className="mapcell">
          <Ship
            status={infra}
            meters={meters}
            ship={shipItems}
            shipRunning={shipRunning}
            running={shipChecks.filter((c) => c.ok === undefined || shipRunning)}
            deploy={deployState}
            design={design}
            busy={infraBusy || session.running || cleanRun.running}
            onConnect={async (id, token) => {
              try {
                setInfra(await wb.connectAccount(id, token));
                setMeters(await wb.meters());
              } catch (e) {
                fail(e);
              }
            }}
            onDisconnect={async (id) => setInfra(await wb.disconnectAccount(id).catch((e) => (fail(e), infra)))}
            onProvision={() => infraCall(async () => setInfra(await wb.provision()))}
            onShip={() =>
              infraCall(async () => {
                setShipItems([]);
                setShipChecks([]);
                setShipRunning(true);
                try {
                  setShipItems((await wb.shipCheck(false)).items);
                } finally {
                  setShipRunning(false);
                  setShipChecks([]);
                }
              })
            }
            onDeploy={() =>
              infraCall(async () => {
                setDeployState(null);
                const r = await wb.deploy();
                setDeployState((d) => (r.ok ? { state: "READY", url: r.url } : { ...(d ?? { state: "STOPPED" }), state: "STOPPED", message: r.message }));
              })
            }
            onTheme={(id) =>
              infraCall(async () => {
                const r = await wb.applyTheme(id);
                if (!r.ok) fail(r.message);
              })
            }
          />
        </div>
      ) : main === "clean" ? (
        <div className="mapcell">
          <Cleanup
            scan={scan}
            scanning={scanning}
            run={cleanRun}
            busy={cleanRun.running || session.running}
            onRescan={() => rescan(true)}
            onApply={async (ids) => {
              cleanDispatch({ type: "clean-start" });
              try {
                await wb.cleanApply(ids);
              } catch (e) {
                cleanDispatch({ type: "clean-reset" });
                fail(e);
              }
            }}
            onIgnore={async (f) => {
              try {
                setScan(await wb.cleanIgnore(f.id));
              } catch (e) {
                fail(e);
              }
            }}
            onDone={() => {
              cleanDispatch({ type: "clean-reset" });
              void rescan();
            }}
          />
        </div>
      ) : map ? (
        <div className="mapcell">
          <MapCanvas map={map} touched={touched} owners={owners} selected={selected} onSelect={setSelected} />
          {selected && <CodePeek map={map} boxId={selected} owners={owners} onOwners={setOwners} onClose={() => setSelected(null)} />}
        </div>
      ) : (
        <div className="mapwrap">
          <div className="map-empty dim">Drawing the map…</div>
        </div>
      )}
      <Drawer log={session.log} open={drawer} onToggle={() => setDrawer((d) => !d)} />
      <StepPanel
        session={session}
        agents={agents}
        agent={settings.agent}
        mode={settings.mode}
        keySet={keyInfo.set}
        timeline={timeline}
        view={view}
        onView={setView}
        onStart={(task) => wb.startSession({ task, agent: settings.agent, mode: settings.mode, budgetUsd: settings.budgetUsd }).catch(fail)}
        onStop={() => wb.stopSession().catch(fail)}
        onAnswer={(card, a) => wb.answerCard(card.id, a).catch(fail)}
        onQuestion={(card, text) => wb.answerQuestion(card.id, text).catch(fail)}
        onUndo={async (sha) => {
          try {
            setTimeline(await wb.undo(sha));
            setMap(await wb.map());
          } catch (e) {
            fail(e);
          }
        }}
        onOpenSettings={() => setShowSettings(true)}
      />
      {showSettings && <SettingsModal settings={settings} keyInfo={keyInfo} onSettings={setSettings} onKey={setKeyInfo} onClose={() => setShowSettings(false)} />}
      {error && <div className="toast" role="alert">{error}</div>}
    </div>
  );
}
