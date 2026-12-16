// Landing page motion and interaction. No dependencies; everything degrades to a static page.
(() => {
  const doc = document.documentElement;
  doc.classList.add("js");
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---- theme: Auto -> Paper -> Ink ---- */
  const themes = ["auto", "paper", "ink"];
  const names = { auto: "Auto", paper: "Paper", ink: "Ink" };
  const themeBtn = $(".theme");
  const showTheme = () => { $(".theme-name").textContent = names[doc.dataset.theme] || "Auto"; };
  themeBtn.addEventListener("click", () => {
    const next = themes[(themes.indexOf(doc.dataset.theme) + 1) % themes.length];
    doc.dataset.theme = next;
    try { localStorage.setItem("wb-theme", next); } catch {}
    showTheme();
  });
  showTheme();

  /* ---- scroll progress + active nav ---- */
  const bar = $(".progress span");
  const onScroll = () => {
    const max = doc.scrollHeight - innerHeight;
    bar.style.setProperty("--p", max > 0 ? (scrollY / max).toFixed(4) : 0);
  };
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();
  const navLinks = $$(".top nav a[href^='#']");
  const spy = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) {
      navLinks.forEach((a) => a.classList.toggle("on", a.getAttribute("href") === "#" + e.target.id));
    }
  }, { rootMargin: "-45% 0px -50% 0px" });
  navLinks.forEach((a) => { const t = $(a.getAttribute("href")); if (t) spy.observe(t); });

  /* ---- reveal on scroll, staggered within a parent ---- */
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { e.target.classList.add("in"); seen.unobserve(e.target); }
  }, { rootMargin: "0px 0px -8% 0px" });
  $$(".reveal").forEach((el) => {
    const sibs = $$(":scope > .reveal", el.parentElement);
    el.style.setProperty("--d", Math.min(sibs.indexOf(el), 6) * 0.07 + "s");
    seen.observe(el);
  });

  /* ---- count-up figures ---- */
  const counter = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) {
      counter.unobserve(e.target);
      const to = +e.target.dataset.count;
      if (still) continue;
      const t0 = performance.now();
      const tick = (t) => {
        const k = Math.min(1, (t - t0) / 1100);
        e.target.textContent = Math.round(to * (1 - Math.pow(1 - k, 3)));
        if (k < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
  }, { threshold: 0.6 });
  $$("[data-count]").forEach((el) => counter.observe(el));

  /* ---- hero: coordinate readout like a drafting table ---- */
  const board = $(".hero-board");
  const coords = $(".coords");
  board.addEventListener("pointermove", (e) => {
    const r = board.getBoundingClientRect();
    const p = (n) => String(Math.max(0, Math.round(n))).padStart(3, "0");
    coords.textContent = `x ${p(e.clientX - r.left)} y ${p(e.clientY - r.top)}`;
  });

  /* ---- hero: the step-card loop ---- */
  const steps = [
    { title: "Add the notes page", why: "Why: the task needs a place to paste notes. 1 file, low risk.", commit: "add /notes page" },
    { title: "Add POST /api/summarize", why: "Why: the page sends notes here. 1 file, low risk.", commit: "add summarize route" },
    { title: "Create the summaries table", why: "Why: summaries should survive a reload. Migration, medium risk.", commit: "create summaries table" },
    { title: "Call Claude to summarize", why: "Why: the route needs the model. Key stays in the keychain.", commit: "call claude from route" },
    { title: "Deploy a preview to Vercel", why: "Why: share it. Cloud step, always high risk, shows the cost.", commit: "deploy preview" },
  ];
  const nodes = $$(".node");
  const edges = $$(".edge");
  edges.forEach((p) => {
    p.style.setProperty("--len", Math.ceil(p.getTotalLength()) + 10);
    const base = p.cloneNode();
    base.setAttribute("class", "edge-base");
    p.before(base);
  });
  const card = $(".card");
  const log = $(".log");
  let i = 0, timer = 0, busy = false;
  const hex = () => Math.random().toString(16).slice(2, 9);

  function paint() {
    const s = steps[i];
    nodes.forEach((n) => {
      const k = +n.dataset.step;
      n.classList.toggle("done", k < i);
      n.classList.toggle("active", k === i);
    });
    edges.forEach((e) => {
      const k = +e.dataset.step;
      e.classList.toggle("done", k < i);
      e.classList.toggle("active", k === i);
    });
    card.classList.remove("accepted");
    $(".pill", card).textContent = "proposed";
    $(".step-no", card).textContent = `step ${i + 1} / ${steps.length}`;
    $(".card-title", card).textContent = s.title;
    $(".card-why", card).textContent = s.why;
  }

  function addLog(text) {
    const li = document.createElement("li");
    li.innerHTML = `<b>${hex()}</b>`;
    li.append(text);
    log.prepend(li);
    while (log.children.length > 3) log.lastChild.remove();
  }

  function accept(how = "accepted") {
    if (busy) return;
    busy = true;
    clearTimeout(timer);
    card.classList.add("accepted");
    $(".pill", card).textContent = how === "mine" ? "yours" : how;
    nodes[i]?.classList.replace("active", "done");
    edges.find((e) => +e.dataset.step === i)?.classList.replace("active", "done");
    addLog((how === "mine" ? "you: " : how === "edited" ? "edited: " : "step: ") + steps[i].commit);
    setTimeout(() => {
      card.classList.add("swap");
      setTimeout(() => {
        i += 1;
        if (i >= steps.length) {
          addLog("— 5 steps, 1 session, all undoable");
          i = 0;
          setTimeout(() => { log.replaceChildren(); paint(); card.classList.remove("swap"); busy = false; schedule(); }, 1800);
          return;
        }
        paint();
        card.classList.remove("swap");
        busy = false;
        schedule();
      }, 300);
    }, 900);
  }
  function schedule() { if (!still) timer = setTimeout(() => accept(), 2600); }

  $(".accept", card).addEventListener("click", () => accept());
  $$("[data-alt]", card).forEach((b) => b.addEventListener("click", () => accept(b.dataset.alt === "mine" ? "mine" : "edited")));
  board.addEventListener("pointerenter", () => clearTimeout(timer));
  board.addEventListener("pointerleave", () => { if (!busy) schedule(); });
  paint();
  // start once the board is on screen
  new IntersectionObserver((en, o) => { if (en[0].isIntersecting) { o.disconnect(); schedule(); } }).observe(board);

  /* ---- modes ---- */
  const modes = {
    pilot: {
      text: "Low-risk edits inside your project run on their own and still land as commits you can undo. You only see cards for the steps that matter.",
      rows: [["auto", "Edit app/notes/page.tsx", "1 file"], ["auto", "Edit app/api/summarize/route.ts", "1 file"], ["card", "Run migration: create summaries", "database"], ["warn", "Deploy preview to Vercel", "high risk"]],
    },
    pair: {
      text: "Every edit is a card with the why, the files and the diff. You accept, edit or ask, one step at a time.",
      rows: [["card", "Edit app/notes/page.tsx", "+42 −0"], ["card", "Edit app/api/summarize/route.ts", "+28 −0"], ["card", "Run migration: create summaries", "database"], ["warn", "Deploy preview to Vercel", "high risk"]],
    },
    learn: {
      text: "The agent leaves the key part to you, with a hint and a check. You write it, Workbench runs it, and Recap asks about it later.",
      rows: [["card", "Scaffold app/api/summarize/route.ts", "+12 −0"], ["yours", "You write: the prompt and the model call", "hint · check", "write"], ["card", "Run migration: create summaries", "database"], ["warn", "Deploy preview to Vercel", "high risk"]],
    },
  };
  const label = { auto: "auto · undo", card: "card", yours: "yours", warn: "high risk" };
  const tabs = $$(".tabs button");
  function showMode(m) {
    tabs.forEach((t) => t.setAttribute("aria-selected", String(t.dataset.mode === m)));
    $(".mode-text").textContent = modes[m].text;
    const ul = $(".mode-cards");
    ul.replaceChildren(...modes[m].rows.map(([st, what, f, cls]) => {
      const li = document.createElement("li");
      if (cls) li.className = cls;
      li.innerHTML = `<span class="st ${st}">${label[st]}</span><span></span><span class="f"></span>`;
      li.children[1].textContent = what;
      li.children[2].textContent = f;
      return li;
    }));
  }
  tabs.forEach((t) => t.addEventListener("click", () => showMode(t.dataset.mode)));
  $(".tabs").addEventListener("keydown", (e) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const k = tabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
    const n = tabs[(k + (e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    n.focus(); showMode(n.dataset.mode); e.preventDefault();
  });
  showMode("pilot");

  /* ---- screenshot viewer ---- */
  const img = $(".viewer img");
  const cap = $(".viewer .cap");
  $$(".thumbs button").forEach((b) => b.addEventListener("click", () => {
    $$(".thumbs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    img.classList.add("fade");
    const next = new Image();
    next.onload = () => { img.src = b.dataset.src; img.alt = b.textContent + " screen"; cap.textContent = b.dataset.cap; img.classList.remove("fade"); };
    next.src = b.dataset.src;
  }));

  /* ---- permission gate (a small copy of the real rules) ---- */
  function judge(raw) {
    const c = raw.trim().replace(/\s+/g, " ");
    if (!c) return ["block", "blocked", "An empty command does nothing. The gate fails closed on anything it can't read."];
    if (/[;|&>`]|\$\(/.test(c)) return ["block", "blocked", "Shell composition (pipes, chaining, redirects, subshells) is never allowed. Ask for each command on its own."];
    if (/^sudo\b|\bsu\b/.test(c)) return ["block", "blocked", "Workbench never uses sudo. Installing system tools is a Setup card that you run yourself."];
    if (/(^|[\s/])\.env(\.|\s|$)/.test(c)) return ["block", "blocked", "Reading .env files is blocked. The agent sees key names, never values."];
    if (/^rm\b|\bgit (push|reset|clean)\b|\bdrop\b/i.test(c)) return ["high", "high-risk card", "Deletes or rewrites history. Always a card with what changes and how to undo it, in every mode."];
    if (/^(npm|pnpm|yarn|bun) (i|install|add)\b|^pip install\b|^uv (add|pip)\b/.test(c)) return ["card", "card", "Adds a dependency. You see the package, its size and why it is needed before it installs."];
    if (/^(curl|wget)\b/.test(c)) return ["card", "card", "Network access. Shown as a card with the address, never run silently."];
    if (/^(npm|pnpm|yarn|bun) (test|run (test|lint|build|typecheck))\b|^(pytest|ruff|tsc|eslint)\b/.test(c)) return ["allow", "allowed", "Runs your project's own checks. Nothing outside the repo changes."];
    if (/^(ls|cat|git (status|diff|log))\b/.test(c)) return ["allow", "allowed", "Read-only inside the repo."];
    return ["card", "card", "Not on the allow list, so it becomes a card. The gate fails closed: unknown means ask."];
  }
  const form = $(".gate-form");
  const verdict = $(".verdict");
  function check(cmd) {
    const [v, word, why] = judge(cmd);
    verdict.dataset.v = v;
    $(".v-word", verdict).textContent = word;
    $(".v-why", verdict).textContent = why;
    verdict.classList.remove("bump"); void verdict.offsetWidth; verdict.classList.add("bump");
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); check(form.cmd.value); });
  $$(".chips button").forEach((b) => b.addEventListener("click", () => { form.cmd.value = b.textContent; check(b.textContent); }));
})();
