// Runs inside the fable-browser test page, between the production pieces cut from extras.js.
// C, lab, view, svgBar, NOW, MIN, HOUR, DAY come from the page.
const { visibleLabs, underLeft, underDrawn, compactLabel, spokenUsage, bTooltip, compactParts, lowScoped, lowShort, scopedPart, resetsTogether, lowRefills, composerSummary, fmtPct, fmtWhen, fmtClock } = C;
let compactMode = true;
const barsCompact = () => compactMode;
const sig = (node, key) => { if (node.__sig === key) return false; node.__sig = key; return true; };
const bSvg = svgBar;
function h(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === "text") node.textContent = v;
    else node.setAttribute(k, v);
  }
  const add = (k) => { if (Array.isArray(k)) k.forEach(add); else if (k != null && k !== false) node.append(k); };
  kids.forEach(add);
  return node;
}
/*METERS*/
/*KEY*/
const settings = { usageComposer: true, handoverButton: false };
const lastState = null;
const toolGates = () => ({ handover: false });
const handoverBlocker = () => null;
/*PIECES*/
const bars = { /*BARS*/ };
const chip = { /*CHIP*/ };

window.mountMeter = (v, compact, px) => {
  compactMode = compact;
  const node = h("button", { "data-t3x": "bars", class: "t3x-bars" });
  node.style.width = px + "px";
  bars.update(node, [v], NOW);
  return node;
};
const WEEK_AT = NOW + 3 * DAY + 17 * HOUR + 59 * MIN; // a single-digit hour, like the board's "Sun 3:59 PM"
const mk = (opts) => {
  const l = lab(opts);
  for (const w of l.windows) if (w.kind === "weekly") w.resetsAt = WEEK_AT;
  return C.labView(l, NOW, {});
};
const cases = {
  healthy: { week: 20, five: 38, fable: 30, stop: 90 },
  low: { week: 45, five: 38, fable: 92, stop: 90 },
  lowNoStop: { week: 45, five: 38, fable: 86 },
  both: { week: 45, five: 96, fable: 92, stop: 90 },
  fiveOnly: { week: 45, five: 80, fable: 30 },
  fiveOnlyToday: { week: 45, five: 80 },
  weekOnly: { week: 90, five: 38, fable: 30 },
  weekOnlyToday: { week: 90, five: 38 },
  weekAndFable: { week: 97, five: 38, fable: 92, stop: 90 },
  allThree: { week: 97, five: 96, fable: 92, stop: 90 },
  week12: { week: 88, five: 38, fable: 95, stop: 90 },
  weekFableOut: { week: 97, five: 38, fable: 100 },
  blockedOut: { week: 100, five: 10, fable: 100 },
  tieLow: { week: 45, five: 92, fable: 92, stop: 90 },
  tieHealthy: { week: 20, five: 38, fable: 38 },
  fableLowest: { week: 40, five: 0, fable: 62 },
  weekLower: { week: 70, five: 0, fable: 62 },
  fiveTighter: { week: 40, five: 52, fable: 30 },
};
const rows = [];
const home = document.getElementById("dark");
for (const mode of ["line", "side"]) {
  compactMode = mode === "line";
  for (const px of [226, 160]) {
    for (const [name, opts] of Object.entries(cases)) {
      const node = h("button", { "data-t3x": "bars", class: "t3x-bars", "data-prod": `${mode}-${name}-${px}` });
      node.style.width = `${px}px`;
      home.append(node);
      const v = mk(opts);
      bars.update(node, [v], NOW);
      const find = (cls) => node.querySelector(".t3x-" + cls);
      const rail = find("rail").getBoundingClientRect();
      const modelRail = find("model-rail")?.getBoundingClientRect();
      const overflow = [...node.querySelectorAll("span, time")].filter((el) =>
        el.clientWidth && el.scrollWidth > el.clientWidth + 1 && !el.matches(".t3x-rail"));
      rows.push({
        mode, name, px, primary: find("main-left").firstChild.data, model: find("model")?.firstChild.data,
        five: find("short")?.firstChild.data, reset: find("long-reset")?.querySelector("time")?.title,
        shortReset: find("short")?.querySelector("time")?.dateTime, warn: find("model")?.classList.contains("t3x-low"),
        overflow: overflow.map((el) => el.className), width: rail.width, text: node.innerText,
        labelEnd: find("bar-label").getBoundingClientRect().right, left: rail.left, right: rail.right,
        valueStart: find("main-left").getBoundingClientRect().left, title: find("bar").title,
        details: !!find("other-left"), modelReset: find("model")?.querySelector("time")?.title,
        modelGap: modelRail ? modelRail.y - rail.bottom : null,
        ticks: [...node.querySelectorAll(".t3x-day")].map((el) => (el.getBoundingClientRect().x - rail.x) / rail.width),
        primaryFill: find("bar").style.getPropertyValue("--t3x-left"),
        modelFill: find("rail").style.getPropertyValue("--t3x-model-left"),
        spoken: node.getAttribute("aria-label"),
      });
    }
  }
}
// No implicit seven-day ruler when boundaries are unknown. Fractional days count
// backwards from the reset. Changing the reset must invalidate an unchanged fill.
const probe = h("button", { class: "t3x-bars" });
const clockCase = (hours, reset) => {
  const item = lab({ week: 90 });
  Object.assign(item.windows[0], { lengthSec: hours == null ? null : hours * 3600, resetsAt: reset });
  bars.update(probe, [C.labView(item, NOW, {})], NOW);
  return {
    ticks: [...probe.querySelectorAll(".t3x-day")].map((el) => parseFloat(el.style.left)),
    pace: probe.querySelector(".t3x-pace")?.style.left ?? null,
    clock: probe.querySelector("time")?.dateTime ?? null,
  };
};
const ruler = [clockCase(60, NOW + DAY), clockCase(30 * 24, NOW + DAY),
  clockCase(null, WEEK_AT), clockCase(null, WEEK_AT + HOUR), clockCase(168, null), clockCase(168, NOW - MIN)];
bars.update(probe, [{ name: "Gemini", id: "gemini", showUnknown: true, hasData: false }], NOW);
const unknown = { text: probe.textContent, fill: !!probe.querySelector(".t3x-rail") };
bars.update(probe, [], NOW);
const empty = probe.textContent;
// F6: the same node, a second per-model reading changes.
compactMode = false;
const changing = h("button", { "data-t3x": "bars", class: "t3x-bars" });
changing.style.width = "226px";
home.append(changing);
const first = lab({ week: 20, fable: 92, stop: 90 });
first.windows.push({ ...first.windows.at(-1), id: "seven_day_opus", usedPct: 30 });
bars.update(changing, [C.labView(first, NOW, {})], NOW);
const before = changing.querySelector(".t3x-bar").title;
const second = JSON.parse(JSON.stringify(first));
second.windows.at(-1).usedPct = 40;
bars.update(changing, [C.labView(second, NOW, {})], NOW);
const afterWhole = changing.querySelector(".t3x-bar").title;
// A change of 0.02 points that moves the shown whole number (71% to 70%) refreshes it too.
const third = JSON.parse(JSON.stringify(first));
third.windows.at(-1).usedPct = 29.49;
bars.update(changing, [C.labView(third, NOW, {})], NOW);
const frac71 = changing.querySelector(".t3x-bar").title;
third.windows.at(-1).usedPct = 29.51;
bars.update(changing, [C.labView(third, NOW, {})], NOW);
const frac70 = changing.querySelector(".t3x-bar").title;
// F5: the chip, with and without a Fable reading.
const chipOf = (opts) => {
  const host = h("div", {}, h("button", { class: "t3x-handover" }), h("button", { class: "t3x-meters" }));
  home.append(host);
  chip.update(host, [view(opts)], NOW);
  const meters = host.querySelector(".t3x-meters");
  return { text: meters.textContent, title: meters.title, spoken: meters.getAttribute("aria-label") };
};
const withFable = chipOf({ week: 20, five: 20, fable: 30 });
window.__PROD__ = {
  font: `${getComputedStyle(changing).fontWeight} ${getComputedStyle(changing).fontSize} ${getComputedStyle(changing).fontFamily}`,
  rows, ruler, unknown, empty,
  clocks: { week: fmtWhen(WEEK_AT), five: new Date(NOW + 2.5 * HOUR).toISOString() },
  tip: { before, after: afterWhole, frac71, frac70, spoken: changing.getAttribute("aria-label") },
  chip: { ...withFable, plainTitle: chipOf({ week: 20, five: 20 }).title },
  chipTie: chipOf({ week: 20, five: 38, fable: 38 }).text,
  chipTieWeek: chipOf({ week: 38, five: 20, fable: 38.3 }).text,
};
// Keep the screenshot gallery at the top of the viewport after taking measurements.
home.replaceChildren();
