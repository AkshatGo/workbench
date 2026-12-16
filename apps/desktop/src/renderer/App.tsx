import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import type { AgentStatus, BuildMap, DesignFinding, DoctorItem, DoctorReport, IdeaRoomState, InfraStatus, Meter, Mode, ProjectInfo, Recap as RecapData, ScanResult, Settings, ShipItem, SliceStep, SprintStatus, StepCard, TimelineItem, UpdateStatus, AccountStatus } from "../shared/api.ts";
import { DEFAULT_SETTINGS } from "../shared/api.ts";
import { wb } from "./api.ts";
import { Drawer, Rail, TopBar, type MainView } from "./components/Chrome.tsx";
import { Cleanup } from "./components/Cleanup.tsx";
import { CodePeek } from "./components/CodePeek.tsx";
import { DoctorBanner, DoctorPanel } from "./components/Doctor.tsx";
import { UpdatePill } from "./components/Release.tsx";
import { Home } from "./components/Home.tsx";
import { IdeaRoom } from "./components/IdeaRoom.tsx";
import { Recap } from "./components/Recap.tsx";
import { SprintPanel, SprintPill } from "./components/Sprint.tsx";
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
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [account, setAccount] = useState<AccountStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [session, dispatch] = useReducer(sessionReducer, initialSession);
  const [main, setMain] = useState<MainView>(() => {
    const h = typeof location === "undefined" ? "" : location.hash;
    return h.includes("clean") ? "clean" : h.includes("ship") ? "ship" : h.includes("recap") ? "recap" : h.includes("idea") || h.includes("brief") ? "idea" : "map";
  });
  const [room, setRoom] = useState<IdeaRoomState | null>(null);
  const [homeIdea, setHomeIdea] = useState(() => typeof location !== "undefined" && /idea|brief/.test(location.hash) && !location.hash.includes("open"));
  const [ideaBusy, setIdeaBusy] = useState(false);
  const [recap, setRecap] = useState<RecapData | null>(null);
  const [recapLoading, setRecapLoading] = useState(false);
  const [recapDue, setRecapDue] = useState(false);
  const [sprint, setSprint] = useState<SprintStatus>({ settings: null, minutesLeft: null, timer: null, cut: null, warm: null });
  const [health, setHealth] = useState<DoctorReport | null>(null);
  const [showDoctor, setShowDoctor] = useState(() => typeof location !== "undefined" && location.hash.includes("doctor"));
  const [doctorBusy, setDoctorBusy] = useState(false);
  const [showSprint, setShowSprint] = useState(() => typeof location !== "undefined" && location.hash.includes("sprintpanel"));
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
      setRoom(await wb.idea());
      void wb.doctor().then(setHealth).catch(() => {});
      void wb.updateStatus().then(setUpdate).catch(() => {});
      void wb.account().then(setAccount).catch(() => {});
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
    setSprint(await wb.sprint());
    void wb.doctor().then(setHealth).catch(() => {});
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
        if (e.type === "update") {
          setUpdate(e.status);
          return;
        }
        if (e.type === "account") {
          setAccount(e.status);
          // Pro credits can make the built-in agent available without a key.
          if (e.status.state === "signed-in" || e.status.state === "signed-out") void wb.agents().then(setAgents);
          return;
        }
        if (e.type === "warm") {
          void wb.sprint().then(setSprint);
          return;
        }
        if (e.type === "clean") {
          cleanDispatch(e);
          if (e.phase === "done") loadProject().catch(fail);
          return;
        }
        dispatch(e);
        if (e.type === "done" && e.ok) setRecapDue(true);
        if (e.type === "done" || e.type === "error") {
          loadProject().catch(fail);
          if (e.type === "error") setDrawer(true);
        }
      }),
    [loadProject, fail],
  );

  const current: StepCard | undefined = session.pending[0];
  const touched = useMemo(() => (map && current ? touchedBoxes(map, current.files) : new Set<string>()), [map, current]);

  // The sprint timer is computed in main; refresh it each minute.
  useEffect(() => {
    if (!project || !sprint.settings) return;
    const t = setInterval(() => void wb.sprint().then(setSprint).catch(() => {}), 30_000);
    return () => clearInterval(t);
  }, [project?.root, sprint.settings]);

  const recheck = async () => {
    setDoctorBusy(true);
    try {
      setHealth(await wb.doctor(true));
    } catch (e) {
      fail(e);
    } finally {
      setDoctorBusy(false);
    }
  };
  const fixSetup = async (item: DoctorItem) => {
    try {
      const r = await wb.doctorFix(item.id);
      setHealth(r.report);
      if (!r.ok || /Restart/.test(r.message)) fail(r.message);
    } catch (e) {
      fail(e);
    }
  };

  /** Idea Room calls run one at a time and may wait on the model. */
  const ideaCall = async (fn: () => Promise<IdeaRoomState | null>) => {
    setIdeaBusy(true);
    try {
      setRoom(await fn());
    } catch (e) {
      fail(e);
    } finally {
      setIdeaBusy(false);
    }
  };

  const startStep = (step: SliceStep) => {
    setMain("map");
    setView("steps");
    void wb.startSession({ task: step.prompt, agent: settings.agent, mode: settings.mode, budgetUsd: settings.budgetUsd, step: step.title }).catch(fail);
  };

  const loadRecap = async () => {
    setRecapLoading(true);
    try {
      setRecap(await wb.recap());
      setRecapDue(false);
    } catch (e) {
      fail(e);
    } finally {
      setRecapLoading(false);
    }
  };
  useEffect(() => {
    if (project && main === "recap" && !recap && !recapLoading) void loadRecap();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.root, main]);

  const sprintCall = async (fn: () => Promise<SprintStatus>) => {
    try {
      setSprint(await fn());
      setMap(await wb.map());
    } catch (e) {
      fail(e);
    }
  };

  const ideaRoom = (inProject: boolean, onClose?: () => void) => (
    <IdeaRoom
      room={room}
      inProject={inProject}
      busy={ideaBusy || session.running}
      onCompare={(input) => ideaCall(() => wb.ideaCompare(input))}
      onRescore={(id, sc) => void ideaCall(() => wb.ideaRescore(id, sc))}
      onPick={(id) => ideaCall(() => wb.ideaPick(id))}
      onEdit={(patch) => void ideaCall(() => wb.ideaEditBrief(patch))}
      onSave={async () => {
        setIdeaBusy(true);
        try {
          const r = await wb.ideaSave();
          if (!r.ok) fail(r.message);
          setRoom(await wb.idea());
          setMap(await wb.map());
          setTimeline(await wb.timeline());
        } catch (e) {
          fail(e);
        } finally {
          setIdeaBusy(false);
        }
      }}
      onNewProject={async () => {
        setIdeaBusy(true);
        try {
          const p = await wb.ideaNewProject();
          setRoom(await wb.idea());
          if (p) {
            dispatch({ type: "reset" });
            setScan(null);
            setHomeIdea(false);
            setMain("idea");
            setProject(p);
            setSettings(await wb.settings());
          }
        } catch (e) {
          fail(e);
        } finally {
          setIdeaBusy(false);
        }
      }}
      onReset={() => void ideaCall(() => wb.ideaReset())}
      onStartStep={inProject ? startStep : undefined}
      onClose={onClose}
    />
  );

  const open = async (root?: string) => {
    try {
      const p = root ? await wb.openProject(root) : await wb.pickProject();
      if (p) {
        dispatch({ type: "reset" });
        cleanDispatch({ type: "clean-reset" });
        setScan(null);
        setRecap(null);
        setRecapDue(false);
        setHomeIdea(false);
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
        {homeIdea ? (
          <div className="home-idea">{ideaRoom(false, () => setHomeIdea(false))}</div>
        ) : (
          <Home
            doctor={<DoctorPanel compact report={health} busy={doctorBusy} onFix={fixSetup} onRecheck={() => void recheck()} />}
            recent={settings.recent} agents={agents} keySet={keyInfo.set || (account?.state === "signed-in" && account.plan === "pro")} onPick={() => open()} onOpen={(r) => open(r)} onSettings={() => setShowSettings(true)} onIdea={() => setHomeIdea(true)} ideaTitle={room && !room.existing && room.phase !== "saved" ? (room.brief?.title ?? "your ideas") : null} />
        )}
        {showSettings && <SettingsModal settings={settings} keyInfo={keyInfo} onSettings={setSettings} onKey={setKeyInfo} onClose={() => setShowSettings(false)} update={update} account={account} onAccount={setAccount} />}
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
        recapDue={recapDue}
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
        update={<UpdatePill status={update} onOpen={() => setShowSettings(true)} />}
        sprint={
          <span className="sprint-slot">
            <SprintPill sprint={sprint} onClick={() => setShowSprint((x) => !x)} />
            {showSprint && (
              <SprintPanel
                sprint={sprint}
                busy={session.running}
                onStart={(d, o) => sprintCall(() => wb.sprintStart(d, o))}
                onUpdate={(patch) => void sprintCall(() => wb.sprintUpdate(patch))}
                onStop={() => void sprintCall(() => wb.sprintStop())}
                onCut={(titles) => void sprintCall(() => wb.sprintCut(titles))}
                onReadme={async () => {
                  try {
                    const r = await wb.writeReadme();
                    if (!r.ok) fail(r.message);
                    setTimeline(await wb.timeline());
                  } catch (e) {
                    fail(e);
                  }
                }}
                onClose={() => setShowSprint(false)}
              />
            )}
          </span>
        }
      />
      {main === "idea" ? (
        <div className="mapcell">{ideaRoom(true)}</div>
      ) : main === "recap" ? (
        <div className="mapcell">
          <Recap
            recap={recap}
            loading={recapLoading}
            onLoad={() => void loadRecap()}
            onAnswer={(a) => wb.recapAnswer(a).catch((e) => (fail(e), []))}
            onSave={async () => {
              try {
                const r = await wb.recapSave();
                if (!r.ok) fail(r.message);
                setTimeline(await wb.timeline());
              } catch (e) {
                fail(e);
              }
            }}
          />
        </div>
      ) : main === "ship" ? (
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
            onHost={(h) => infraCall(async () => setInfra(await wb.setHost(h)))}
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
          {!showDoctor && <DoctorBanner report={health} onOpen={() => setShowDoctor(true)} />}
          {showDoctor && <DoctorPanel report={health} busy={doctorBusy || session.running} onFix={fixSetup} onRecheck={() => void recheck()} onClose={() => setShowDoctor(false)} />}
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
        keySet={keyInfo.set || (account?.state === "signed-in" && account.plan === "pro")}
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
      {showSettings && <SettingsModal settings={settings} keyInfo={keyInfo} onSettings={setSettings} onKey={setKeyInfo} onClose={() => setShowSettings(false)} update={update} account={account} onAccount={setAccount} />}
      {error && <div className="toast" role="alert">{error}</div>}
    </div>
  );
}
