/* ============================================================
   Substrate Observe — App controller
   Owns route, global time-range, live ticking, drill-in.
   ============================================================ */
const { useState: useStateApp, useEffect: useEffectApp, useRef: useRefApp } = React;

const TITLES = {
  overview: ["monitor", "Overview"],
  live: ["monitor", "Live stream"],
  models: ["analyze", "Models"],
  sessions: ["analyze", "Session history"],
  tools: ["analyze", "Tool usage"],
  costs: ["account", "Costs & consumption"],
  settings: ["account", "Config & changes"],
};

function seedLiveBuf(n) {
  const buf = [];
  let prev = null;
  for (let i = 0; i < n; i++) { prev = OBS.liveTick(prev); buf.push(prev); }
  return buf;
}

function App() {
  const [route, setRoute] = useStateApp("overview");
  const [range, setRange] = useStateApp("1h");
  const [live, setLive] = useStateApp(true);
  const [liveBuf, setLiveBuf] = useStateApp(() => seedLiveBuf(48));
  const [feed, setFeed] = useStateApp(() => OBS.recentJobs(14));
  const [seedSession, setSeedSession] = useStateApp(null);
  const [seedNonce, setSeedNonce] = useStateApp(0);
  const prevRef = useRefApp(liveBuf[liveBuf.length - 1]);

  useEffectApp(() => {
    if (!live) return;
    const id = setInterval(() => {
      const tick = OBS.liveTick(prevRef.current);
      prevRef.current = tick;
      setLiveBuf((b) => [...b.slice(-79), tick]);
      if (OBS.rand(0, 1) > 0.45) {
        const j = OBS.makeJob(0);
        setFeed((f) => [j, ...f].slice(0, 40));
      }
    }, 1100);
    return () => clearInterval(id);
  }, [live]);

  const onDrill = (r, payload) => {
    setRoute(r);
    if (r === "sessions" && payload) { setSeedSession(payload); setSeedNonce((n) => n + 1); }
  };
  const [crumb, title] = TITLES[route];

  let screen;
  if (route === "overview") screen = <OverviewScreen range={range} onDrill={onDrill} />;
  else if (route === "live") screen = <LiveScreen live={live} liveBuf={liveBuf} feed={feed} />;
  else if (route === "models") screen = <ModelsScreen range={range} />;
  else if (route === "sessions") screen = <SessionsScreen seedSessionId={seedSession} seedNonce={seedNonce} />;
  else if (route === "tools") screen = <ToolsScreen range={range} />;
  else if (route === "costs") screen = <CostsScreen range={range} />;
  else if (route === "settings") screen = <SettingsScreen />;

  const showLive = route === "live";
  const showRange = route !== "settings" && route !== "sessions";

  return (
    <div style={{ display: "grid", gridTemplateColumns: "236px 1fr", minHeight: "100vh" }}>
      <Sidebar route={route} onNav={(r) => { setRoute(r); }} />
      <main style={{ minWidth: 0, display: "flex", flexDirection: "column" }}>
        <Topbar title={title} crumb={crumb} range={range} onRange={setRange} live={live} onToggleLive={() => setLive((v) => !v)} showLive={showLive} showRange={showRange} />
        <div style={{ padding: "28px 28px 64px", flex: 1 }} key={route + (showLive ? "" : range)}>
          {!showRange && route === "settings" ? null : null}
          {screen}
        </div>
      </main>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root")).render(<App />);
