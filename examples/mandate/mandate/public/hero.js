// The authority map: you sign on MOI, the agent sends orders, and each company
// asks MOI on its own. app.js drives it with Hero.send() (a packet along a
// wire), Hero.flash(), Hero.chip() and Hero.status().

(() => {
  const map = document.getElementById("map");
  const svg = document.getElementById("wires");
  const NS = "http://www.w3.org/2000/svg";
  const node = (name) => map.querySelector(`[data-node="${name}"]`);

  const WIRES = [
    { id: "you-agent", from: "you", to: "agent", label: "acts for you", own: true },
    { id: "you-moi", from: "you", to: "moi", label: "you sign" },
    { id: "agent-shop", from: "agent", to: "shop", label: "orders" },
    { id: "shop-pay", from: "shop", to: "pay", label: "charges" },
    { id: "shop-moi", from: "shop", to: "moi", label: "check", check: true },
    { id: "pay-moi", from: "pay", to: "moi", label: "check", check: true },
  ];
  const paths = new Map();
  // Where a node's icon sits, and how far short of it a wire stops.
  // Measured in the map's own CSS pixels, so the wires line up even on a scaled page.
  const center = (name) => {
    const box = map.getBoundingClientRect();
    const z = box.width / (map.offsetWidth || box.width || 1);
    const r = node(name).querySelector(".node-ic").getBoundingClientRect();
    // How far below the icon its name and subtitle reach: a wire leaving downward starts under them.
    const below = (node(name).getBoundingClientRect().bottom - r.bottom) / z;
    return { x: (r.left - box.left + r.width / 2) / z, y: (r.top - box.top + r.height / 2) / z, r: r.width / z / 2 + 10, below };
  };

  // The largest node size whose two rows fit the map's height, nothing poking out of it.
  // Each row keeps its place from the CSS where it can, and moves just enough to stay inside.
  const TOP = ["you", "moi"], BOTTOM = ["agent", "shop", "pay"], EDGE = 4, GAP = 8;
  const fit = (height) => {
    const box = map.getBoundingClientRect();
    const z = box.width / (map.offsetWidth || box.width || 1);
    const span = (el) => {
      const r = el.getBoundingClientRect();
      return { top: (r.top - box.top) / z, bottom: (r.bottom - box.top) / z };
    };
    const rect = (name) => span(node(name));
    const icon = (name) => span(node(name).querySelector(".node-ic"));
    const sizes = [[], ["short"], ["short", "tiny"]];
    for (const [i, size] of sizes.entries()) {
      map.classList.toggle("short", size.includes("short"));
      map.classList.toggle("tiny", size.includes("tiny"));
      for (const n of [...TOP, ...BOTTOM]) node(n).style.removeProperty("top");
      const shift = (names, dy) => {
        if (dy) for (const n of names) node(n).style.setProperty("top", `${node(n).offsetTop + dy}px`, "important");
      };
      const highest = () => Math.min(...TOP.map((n) => rect(n).top));
      const lowest = () => Math.max(...BOTTOM.map((n) => rect(n).bottom));
      // It fits when the top row stays clear of the bottom row's icons.
      const clear = () => rect("you").bottom + GAP <= icon("agent").top
        && icon("moi").bottom + GAP <= Math.min(icon("shop").top, icon("pay").top)
        && highest() >= 0;
      // Each row moves as one: down off the top edge, up off the bottom edge.
      shift(TOP, Math.max(0, EDGE - highest()));
      shift(BOTTOM, Math.min(0, height - EDGE - lowest()));
      if (clear()) return;
      // Still touching: the rows go to the edges, as far apart as they can be.
      shift(TOP, EDGE - highest());
      shift(BOTTOM, height - EDGE - lowest());
      if (clear() || i === sizes.length - 1) return;
    }
  };

  const draw = () => {
    const width = map.offsetWidth, height = map.offsetHeight;
    if (!width || !height) return; // not on screen (signed out, or hidden): drawn when it shows
    // A narrow map drops the wire labels; a short one gets smaller nodes.
    map.classList.toggle("narrow", width < 560);
    fit(height);
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.innerHTML = "";
    map.querySelectorAll(".wire-label").forEach((l) => l.remove());
    paths.clear();
    for (const w of WIRES) {
      const a = center(w.from), b = center(w.to);
      const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
      // A wire straight down from a node clears its name and subtitle first.
      const lead = uy > 0.9 ? a.r + a.below : a.r;
      const p = { x: a.x + ux * lead, y: a.y + uy * lead }, q = { x: b.x - ux * b.r, y: b.y - uy * b.r };
      const path = document.createElementNS(NS, "path");
      path.setAttribute("d", `M${p.x},${p.y} L${q.x},${q.y}`);
      path.setAttribute("class", `wire${w.check ? " check" : ""}${w.own ? " own" : ""}`);
      svg.append(path);
      paths.set(w.id, path);
      if (width < 560) continue;
      // A label that doesn't fit its wire is dropped: the line still says it.
      const room = Math.hypot(q.x - p.x, q.y - p.y);
      if (room < (Math.abs(q.y - p.y) > Math.abs(q.x - p.x) ? 60 : w.label.length * 7 + 30)) continue;
      const label = document.createElement("div");
      label.className = `wire-label${w.check ? " check" : ""}${w.own ? " own" : ""}`;
      label.textContent = w.label;
      // A check label sits nearer MOI, clear of the verdict chip over the company.
      const t = w.check && !map.classList.contains("short") ? 0.64 : 0.5;
      label.style.left = `${p.x + (q.x - p.x) * t}px`;
      label.style.top = `${p.y + (q.y - p.y) * t}px`;
      map.append(label);
    }
  };

  const COLORS = { moi: "#ef7a2e", ok: "#3fb38b", bad: "#c9503f", agent: "#d9601a", shop: "#c2477a", pay: "#4c8fd6", warn: "#f2a23a" };

  /** Sends a glowing packet along a wire (reversed if `back`). Resolves when it arrives. */
  const send = (id, color = "moi", ms = 650, back = false) => new Promise((resolve) => {
    const path = paths.get(id);
    if (!path) return resolve();
    const c = COLORS[color] ?? color;
    const len = path.getTotalLength();
    const tail = Math.min(70, len * 0.35);
    const trail = document.createElementNS(NS, "path");
    trail.setAttribute("d", path.getAttribute("d"));
    trail.setAttribute("class", "trail");
    trail.setAttribute("stroke", c);
    trail.setAttribute("stroke-dasharray", `${tail} ${len + tail}`);
    const dot = document.createElementNS(NS, "circle");
    dot.setAttribute("r", "6");
    dot.setAttribute("class", "packet");
    dot.setAttribute("fill", c);
    dot.style.color = c;
    svg.append(trail, dot);
    const start = performance.now();
    const step = (now) => {
      const k = Math.min(1, (now - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      const at = back ? len * (1 - e) : len * e;
      const p = path.getPointAtLength(at);
      dot.setAttribute("cx", String(p.x));
      dot.setAttribute("cy", String(p.y));
      trail.setAttribute("stroke-dashoffset", String(back ? -at : tail - at));
      if (k < 1) return void requestAnimationFrame(step);
      dot.remove();
      trail.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280 }).onfinish = () => trail.remove();
      resolve();
    };
    requestAnimationFrame(step);
  });

  /** Lights a node up: ok, bad or moi. */
  const flash = (name, kind, ms = 1400) => {
    const el = node(name);
    if (!el) return;
    el.classList.remove("flash-ok", "flash-bad", "flash-moi");
    void el.offsetWidth;
    el.classList.add(`flash-${kind}`);
    setTimeout(() => el.classList.remove(`flash-${kind}`), ms);
  };

  /** A verdict tag on a node for a moment. */
  const chip = (name, text, kind, ms = 2600) => {
    const el = node(name);
    if (!el) return;
    el.querySelector(".verdict")?.remove();
    const c = document.createElement("div");
    c.className = `verdict ${kind}`;
    c.textContent = text;
    el.querySelector(".node-ic").append(c);
    setTimeout(() => {
      c.classList.add("out");
      setTimeout(() => c.remove(), 300);
    }, ms);
  };

  // New text can make a node taller (a long name wraps on a phone): the map fits its nodes again when it does.
  const heights = () => [...map.querySelectorAll(".node")].map((n) => n.offsetHeight).join();
  const refit = (change) => {
    const before = heights();
    change();
    if (heights() !== before) draw();
  };

  const status = (name, text, cls = "") => {
    const el = map.querySelector(`[data-sub="${name}"]`);
    if (!el) return;
    refit(() => {
      el.textContent = text;
      el.className = `node-sub ${cls}`;
    });
  };

  const waiting = (name, on) => node(name)?.classList.toggle("waiting", on);

  const agent = (name, label, intruder = false) => refit(() => {
    map.querySelector('[data-name="agent"]').textContent = name;
    if (label) status("agent", label);
    node("agent").classList.toggle("intruder", intruder);
  });

  new ResizeObserver(draw).observe(map);
  document.fonts?.ready.then(draw);
  draw();
  window.Hero = { send, flash, chip, status, waiting, agent, redraw: draw };
})();
