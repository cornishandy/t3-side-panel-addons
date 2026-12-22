// List 5 (6 Dec 2026): thread-title fonts redo Andy confirmed on the confirm board.
// Replaces the 11 unused 4 Dec Bold faces with 12 measured faces, adds a Small capitals group first after
// T3 Code settings (moving Patrick Hand SC and Amatic SC into it), returns Mochiy Pop One to Rounded print,
// retires the Bold group and Heavier digits for Bold fonts, and keeps the 71 pre-list-4 faces intact.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fontCatalogProjection, fontAboutProjection } from "../lib.mjs";
import { cutOf, deriveTags, xRatioMedian } from "../tools/fonts.mjs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const FONTS = JSON.parse(read("fonts.json"));
const F = FONTS.families;
const ABOUT = JSON.parse(read("font-about.json"));
const BASE = JSON.parse(read("test/fixtures/fonts-list3.sha256.json"));
const ABOUT_BASE = JSON.parse(read("test/fixtures/font-about-list3.sha256.json"));
const SOURCE = read("public/extras.js");
const CSS = read("public/extras.css");
const box = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(SOURCE, box);
const C = box.window.__T3X_TEST__.core;
const plain = (x) => JSON.parse(JSON.stringify(x));
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

// The 12 confirmed list-5 faces (measured against frozen list-3 medians 798.4 / 1.66).
// [name, group, file, weight, googleFamily, size, sizeClamped, width, narrow, tall, xRatio, widthVsSystem, licence, licenceType, oneWeight, smallCaps, sha256]
const TWELVE = [
  ["Walter Turncoat", "sc", "walter-turncoat-latin-400.woff2", 400, null, 95, false, 962.2, false, false, 75, 9, "LICENSE-walter-turncoat.txt", "Apache-2.0", true, true, "94649c9d1d37d82f79be0248a5f40e03f40f84cfc0a8777cd40a8f2764f68f93"],
  ["Amatic SC Bold", "sc", "amatic-sc-latin-700.woff2", 700, "Amatic SC", 80, true, 583.4, true, true, 88, -45, "LICENSE-amatic-sc.txt", "OFL-1.1", false, true, "1f4f9795f331a22adbb5e31a4526f01728e7ee6839440141e2d124bb1e7e02a2"],
  ["Alumni Sans SC Medium", "sc", "alumni-sans-sc-latin-500.woff2", 500, "Alumni Sans SC", 105, false, 648.9, true, false, 84, -19, "LICENSE-alumni-sans-sc.txt", "OFL-1.1", false, true, "888afb988c224d230eedfa41a009542061f4fb45589f29c600d9aa0386e19f6c"],
  ["Alegreya Sans SC Medium", "sc", "alegreya-sans-sc-latin-500.woff2", 500, "Alegreya Sans SC", 100, false, 857.3, false, false, 78, 2, "LICENSE-alegreya-sans-sc.txt", "OFL-1.1", false, true, "6ac35066b0d95472a2fd1eaf08b7b51f4900e725f5e6611c6608e6f1730800ce"],
  ["Overlock SC", "sc", "overlock-sc-latin-400.woff2", 400, null, 95, false, 886.1, false, false, 79, 0, "LICENSE-overlock-sc.txt", "OFL-1.1", true, true, "4d40be22e55f3179907ed1388285c455e16fbe76e69c5f44c3165a4ca9222e6e"],
  ["Comic Relief Bold", "hand", "comic-relief-latin-700.woff2", 700, "Comic Relief", 95, false, 981.1, false, false, 71, 11, "LICENSE-comic-relief.txt", "OFL-1.1", false, false, "bfa15bda39dce2d43bac5f681eb78cd4916cab9ae67510ef989b4160b0ee9e75"],
  ["Balsamiq Sans", "hand", "balsamiq-sans-latin-400.woff2", 400, null, 95, false, 890.8, false, false, 75, 1, "LICENSE-balsamiq-sans.txt", "OFL-1.1", false, false, "b56e29d52f7eedc8652a3f4169f73200dd5a5bc57d096a5e9e14b202a4db6a49"],
  ["Pangolin", "hand", "pangolin-latin-400.woff2", 400, null, 95, false, 814.4, false, false, 76, -8, "LICENSE-pangolin.txt", "OFL-1.1", true, false, "d46813126f01478ffce3c1eae2d2af07610eb5b16c14d234e032cf0dfb5cdcd7"],
  ["Delicious Handrawn", "hand", "delicious-handrawn-latin-400.woff2", 400, null, 115, false, 658.2, true, true, 57, -10, "LICENSE-delicious-handrawn.txt", "OFL-1.1", true, false, "d405567e1c1e4cdc1d4135b8af83942fb3f0e1b6efcb5c616ea7a07f6566625f"],
  ["Dosis Semibold", "round", "dosis-latin-600.woff2", 600, "Dosis", 105, false, 784.2, false, false, 66, -2, "LICENSE-dosis.txt", "OFL-1.1", false, false, "c34d2de779143949badd71a2bd28c43e987662759fc723e15ab4b59d1ebd5c23"],
  ["PT Sans Narrow", "cond", "pt-sans-narrow-latin-400.woff2", 400, null, 100, false, 687.2, true, true, 71, -18, "LICENSE-pt-sans-narrow.txt", "OFL-1.1", false, false, "c786baa4448f77f0f2a5941eb02d3b6ca936ae00d289986feafe3e56b492bb0f"],
  ["Economica Bold", "cond", "economica-latin-700.woff2", 700, "Economica", 95, false, 656, true, true, 75, -26, "LICENSE-economica.txt", "OFL-1.1", false, false, "7ccebe99a24766eb53a38a5fe58ec628c78a07f919003e8bfc37553113ade4ac"],
];
const NAMES12 = TWELVE.map(([n]) => n);
const DROPPED11 = ["Kalam Bold", "Playpen Sans Bold", "Zen Maru Gothic Bold", "Yanone Kaffeesatz Bold", "Fira Sans Condensed Bold", "Potta One", "Baloo 2", "Lilita One", "Boogaloo", "Grandstander", "Big Shoulders Display"];

// ---------------------------------------------------------------- the catalogue

test("the 71 list-3 entries, their 132 files and the list's other fields equal d4da159; only Patrick Hand SC & Amatic SC moved to sc and Mochiy Pop One returned to round", () => {
  assert.equal(FONTS.listVersion, 5);
  assert.equal(F.length, 71 + 12);
  assert.deepEqual(F.slice(0, 71).map((f) => f.name), BASE.families.map(([n]) => n), "same names, same order, first");
  for (const [i, [name, want]] of BASE.families.entries()) {
    const f = F[i];
    const asBefore = (name === "Patrick Hand SC" || name === "Amatic SC") ? { ...f, group: "hand" } : f;
    assert.equal(sha(JSON.stringify(asBefore)), want, `${name} is unchanged`);
  }
  assert.equal(F.find((f) => f.name === "Mochiy Pop One").group, "round");
  assert.equal(F.find((f) => f.name === "Patrick Hand SC").group, "sc");
  assert.equal(F.find((f) => f.name === "Amatic SC").group, "sc");
  for (const gone of DROPPED11) assert.equal(F.some((f) => f.name === gone), false, `${gone} removed`);
  assert.equal(F.some((f) => f.group === "bold"), false, "Bold group retired");
  assert.equal(sha(JSON.stringify(FONTS.files.slice(0, 132))), BASE.files, "the 132 pinned files first, unchanged");
  for (const [k, want] of Object.entries(BASE.top)) assert.equal(sha(JSON.stringify(FONTS[k])), want, k);
  assert.match(FONTS.styleSource, /The twelve families with newIn 5 \(6 Dec 2026\)/);
  assert.equal(FONTS.xRatioMedian, 70);
  assert.equal(xRatioMedian(F.slice(0, 71)), 70, "the stored median is the list-3 median");
});

test("the twelve list-5 entries: cuts, groups, measurements, pins and licences; print, unstarred, not hard, new in list 5", () => {
  const files = new Map(FONTS.files.map((x) => [x.file, x]));
  assert.deepEqual(F.slice(71).map((f) => f.name), NAMES12);
  for (const [name, group, file, weight, googleFamily, size, sizeClamped, width, narrow, tall, xRatio, widthVsSystem, licence, licenceType, oneWeight, smallCaps, hash] of TWELVE) {
    const f = F.find((x) => x.name === name);
    assert.deepEqual(
      [f.source, f.group, f.style, f.star, f.hard, f.newIn, f.file, f.weight ?? 400, f.googleFamily ?? null, f.size, f.sizeClamped, f.width, f.narrow, f.tall, f.xRatio, f.widthVsSystem, f.licence, f.licenceType, Boolean(f.oneWeight), Boolean(f.smallCaps)],
      ["google", group, "print", false, false, 5, file, weight, googleFamily, size, sizeClamped, width, narrow, tall, xRatio, widthVsSystem, licence, licenceType, oneWeight, smallCaps],
      name,
    );
    assert.ok(f.tallness > 1 && f.tallness < 3, name);
    assert.equal(files.get(file).sha256, hash, `${name}: pinned file sha256`);
    assert.match(files.get(file).url, /^https:\/\/fonts\.gstatic\.com\/s\/[a-z0-9]+\/v\d+\/[A-Za-z0-9_-]+\.woff2$/, name);
    const licDir = licenceType === "Apache-2.0" ? "apache" : "ofl";
    assert.ok(files.get(licence).url.startsWith(`https://raw.githubusercontent.com/google/fonts/${FONTS.googleFontsCommit}/${licDir}/`), name);
  }
  assert.equal(FONTS.files.length, 154);
  assert.equal(new Set(FONTS.files.map((x) => x.file)).size, 154);
});

test("the list-5 pinned files, when present (T3X_FONTS_DIR or the installed folder), match their sha256", (t) => {
  const dirs = [process.env.T3X_FONTS_DIR, path.join(os.homedir(), ".local/share/t3-extras/fonts")].filter(Boolean);
  const find = (f) => dirs.map((d) => path.join(d, f)).find((p) => fs.existsSync(p));
  const missing = [];
  for (const x of FONTS.files.slice(132)) {
    const p = find(x.file);
    if (!p) { missing.push(x.file); continue; }
    assert.equal(sha(fs.readFileSync(p)), x.sha256, x.file);
  }
  if (missing.length) t.skip(`not found: ${missing.join(", ")} (set T3X_FONTS_DIR to the pinned files)`);
});

// ---------------------------------------------------------------- the menu

const catalog = () => C.normalizeCatalog(fontCatalogProjection(FONTS));

test("Thread titles menu with Andy's default Print-only filter: Small capitals first after T3 Code settings, exact group counts, no Bold group", () => {
  const s = C.readSettings(null);
  const groups = plain(C.fontOptions(catalog(), s, "Comic Relief", () => true, "threadtitles"));
  assert.deepEqual(
    groups.map((g) => ({ label: g.label, rows: g.options.length })),
    [
      { label: "T3 Code settings", rows: 4 },
      { label: "Small capitals", rows: 7 },
      { label: "Handwritten", rows: 43 },
      { label: "Rounded print", rows: 9 },
      { label: "Condensed print", rows: 9 },
    ],
  );
  const sc = groups[1].options.map((o) => o.name);
  assert.deepEqual([...sc].sort(), ["Alegreya Sans SC Medium", "Alumni Sans SC Medium", "Amatic SC", "Amatic SC Bold", "Overlock SC", "Patrick Hand SC", "Walter Turncoat"]);
  const round = groups[3].options.map((o) => o.name);
  assert.ok(round.includes("Mochiy Pop One") && round.includes("Dosis Semibold"));
});

test("sister pairs (Amatic SC / Amatic SC Bold, Comic Relief / Comic Relief Bold) hide independently", () => {
  const base = C.readSettings(null);
  const find = (s, n) => plain(C.fontOptions(catalog(), s, "off")).flatMap((g) => g.options.map((o) => ({ ...o, group: g.label }))).find((o) => o.name === n);
  assert.equal(find(base, "Amatic SC").group, "Small capitals");
  assert.equal(find(base, "Amatic SC Bold").group, "Small capitals");
  assert.equal(find({ ...base, hiddenFonts: ["Amatic SC"] }, "Amatic SC"), undefined);
  assert.equal(find({ ...base, hiddenFonts: ["Amatic SC"] }, "Amatic SC Bold").group, "Small capitals");
  assert.equal(find({ ...base, hiddenFonts: ["Comic Relief Bold"] }, "Comic Relief Bold"), undefined);
  assert.equal(find({ ...base, hiddenFonts: ["Comic Relief Bold"] }, "Comic Relief").group, "Handwritten");
});

test("Visualizations' menu starts with Small capitals (no T3 fonts there); ‹ › walks cleanly into Handwritten", () => {
  const s = C.readSettings(null);
  const viz = plain(C.fontOptions(catalog(), s, "off", () => true, "viz"));
  assert.deepEqual(viz.map((g) => g.label), ["Small capitals", "Handwritten", "Rounded print", "Condensed print"]);
  const lastSc = viz[0].options.at(-1).name;
  assert.equal(C.fontNeighbor(catalog(), s, lastSc, 1, () => true, "viz"), viz[1].options[0].name);
});

// ---------------------------------------------------------------- About records

const G = {
  Kalam: { was: "Thin strokes, as from a felt-tip or ballpoint pen", now: "Strokes as from a felt-tip or ballpoint pen" },
  "Yanone Kaffeesatz": {
    was: "From Google Fonts' description, the font's GitHub page, Fontwerk's designer page and Fonts In Use. Not found in them: how it was made, what it's based on, what it was made for.",
    now: "From Google Fonts' description, the font's GitHub page and Fonts In Use. Not found in them: how it was made, what it's based on, what it was made for.",
    link: { text: "Fontwerk's designer page", url: "https://fontwerk.com/designers/yanone" },
  },
};

test("font-about.json: list 5, all 83 families have a record; 69 list-3 untouched, Kalam and Yanone Kaffeesatz keep item G, 12 new records present", () => {
  assert.equal(ABOUT.listVersion, 5);
  assert.equal(ABOUT.listVersion, FONTS.listVersion);
  assert.equal(sha(JSON.stringify(ABOUT.note)), ABOUT_BASE.noteSha);
  assert.deepEqual(Object.keys(ABOUT.records), [...ABOUT_BASE.records.map(([n]) => n), ...NAMES12], "the 71 in their order, then the twelve");
  assert.deepEqual(Object.keys(ABOUT.records).sort(), F.map((f) => f.name).sort(), "exactly the catalogue's families");
  const untouched = ABOUT_BASE.records.filter(([name]) => !(name in G));
  assert.equal(untouched.length, 69);
  for (const [name, want] of untouched) assert.equal(sha(JSON.stringify(ABOUT.records[name])), want, name);
  const base = new Map(ABOUT_BASE.records);
  const kalam = structuredClone(ABOUT.records.Kalam);
  assert.equal(kalam.apart[1], G.Kalam.now);
  kalam.apart[1] = G.Kalam.was;
  assert.equal(sha(JSON.stringify(kalam)), base.get("Kalam"));
  const yan = structuredClone(ABOUT.records["Yanone Kaffeesatz"]);
  assert.equal(yan.storySources.text, G["Yanone Kaffeesatz"].now);
  yan.storySources.text = G["Yanone Kaffeesatz"].was;
  yan.storySources.links.splice(2, 0, G["Yanone Kaffeesatz"].link);
  assert.equal(sha(JSON.stringify(yan)), base.get("Yanone Kaffeesatz"));
  const sent = fontAboutProjection(ABOUT, FONTS);
  assert.equal(sent.listVersion, 5);
  assert.equal(Object.keys(sent.records).length, 83);
  for (const n of NAMES12) assert.deepEqual(sent.records[n], ABOUT.records[n], `${n}: whole record sent`);
});

test("all twelve new records build real About cards; the five SC faces use small-capitals copy and Amatic SC Bold notes its 80% floor", () => {
  const cat = catalog();
  const sent = fontAboutProjection(ABOUT, FONTS).records;
  const ctx = { median: cat.xRatioMedian, usage: [], uiWidth: FONTS.measuredWith.uiWidth };
  for (const n of NAMES12) {
    const f = cat.find((x) => x.name === n);
    const m = plain(C.fontAbout(f, sent[n], ctx));
    assert.ok(m && m.kind === "font" && m.name === n, `${n}: a card`);
    assert.deepEqual([m.desc, m.strip, m.card], [ABOUT.records[n].desc, ABOUT.records[n].strip, ABOUT.records[n].apart.slice(0, 2)], n);
    assert.ok(m.technical.includes(`${ABOUT.records[n].weightLoaded} weight`), `${n}: loaded weight`);
    assert.ok(m.panel.rows.some(([, v]) => v === ABOUT.records[n].weight), `${n}: Weight row`);
    if (f.smallCaps) {
      assert.match(m.technicalFirst, /^Lower-case letters appear as small capitals, \d+% as tall as capitals\.$/, n);
      assert.match(m.panel.rows[0][1], /^Small capitals, \d+% of capital height$/, n);
    }
  }
  const amaticBold = plain(C.fontAbout(cat.find((x) => x.name === "Amatic SC Bold"), sent["Amatic SC Bold"], ctx));
  assert.match(amaticBold.panel.using, /^Default size here 80%, the smallest size; its small capitals are still taller/);
});

// ---------------------------------------------------------------- tools/fonts.mjs

test("cutOf: every Google entry maps to its own file and licence; non-400 googleFamily cuts resolve cleanly and the 71 legacy entries stay unchanged", () => {
  for (const f of F.filter((x) => x.source === "google")) {
    const c = cutOf(f, F);
    assert.deepEqual([c.file, c.licence], [f.file, f.licence], f.name);
  }
  for (const f of F.slice(0, 71).filter((x) => x.source === "google")) {
    const c = cutOf(f, F);
    assert.equal(c.weight, 400, f.name);
    assert.doesNotMatch(c.css, /:wght@/, `${f.name}: legacy request unchanged`);
    assert.equal(c.css, `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f.name).replace(/%20/g, "+")}&display=swap`);
  }
  assert.equal(cutOf(F.find((f) => f.name === "Alumni Sans SC Medium"), F).css, "https://fonts.googleapis.com/css2?family=Alumni+Sans+SC:wght@500&display=swap");
  assert.equal(cutOf(F.find((f) => f.name === "Dosis Semibold"), F).css, "https://fonts.googleapis.com/css2?family=Dosis:wght@600&display=swap");
  assert.equal(cutOf(F.find((f) => f.name === "Amatic SC Bold"), F).css, "https://fonts.googleapis.com/css2?family=Amatic+SC:wght@700&display=swap");
  assert.equal(cutOf(F.find((f) => f.name === "Economica Bold"), F).css, "https://fonts.googleapis.com/css2?family=Economica:wght@700&display=swap");
  assert.equal(cutOf(F.find((f) => f.name === "Walter Turncoat"), F).css, "https://fonts.googleapis.com/css2?family=Walter+Turncoat&display=swap");
  assert.equal(cutOf({ name: "Nobody Bold", source: "google" }, F).family, "Nobody Bold");
});

test("deriveTags keeps Patrick Hand SC and Amatic SC (group sc, no newIn) in the frozen median baseline", () => {
  const fams = [
    { group: "sc", m: { w: 100, tall: 1, xh: 0.5, cap: 0.7 } },
    { group: "hand", m: { w: 200, tall: 2, xh: 0.5, cap: 0.7 } },
    { group: "hand", m: { w: 300, tall: 3, xh: 0.5, cap: 0.7 } },
    { group: "sc", newIn: 5, m: { w: 10, tall: 9, xh: 0.5, cap: 0.7 } },
  ];
  deriveTags(fams, { xh: 0.5, w: 200 });
  assert.deepEqual(fams.slice(0, 3).map((f) => [f.narrow, f.tall]), [[true, false], [false, false], [false, true]]);
});

// ---------------------------------------------------------------- retired digits & removed 4 Dec font fallback

const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
const fontsCode = SOURCE.slice(SOURCE.indexOf("  const DIGITLESS ="), SOURCE.indexOf("  // ---------- add-ons panel"));
function harness(cat) {
  const faces = [], added = new Set(), attrs = new Set();
  const ctx = {
    disposed: false, pop: null, settings: { fontThreadtitles: { family: "off", size: null }, fontFooter: { family: "off", size: null } }, api: (p) => "http://fixture/" + p, Map,
    FontFace: class { constructor(alias, src, options) { Object.assign(this, { alias, src, options }); faces.push(this); }
      load() { return new Promise((resolve, reject) => { this.resolve = () => resolve(this); this.reject = reject; }); } },
    D: { fonts: { add: (f) => added.add(f), delete: (f) => added.delete(f) }, documentElement: { setAttribute: (a) => attrs.add(a), removeAttribute: (a) => attrs.delete(a) } },
    sizePct: (x) => x, fetch: () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }), fillPopover() {},
  };
  vm.createContext(ctx);
  vm.runInContext(`${fontsCode}\ncatalog=${JSON.stringify(cat)};`, ctx);
  const choose = (family, size = null) => { ctx.settings.fontThreadtitles = { family, size }; return vm.runInContext("applyRole('threadtitles')", ctx); };
  const aliases = () => [...added].map((f) => f.alias).sort();
  return { ctx, faces, added, attrs, choose, aliases };
}

test("no digit face is loaded for any group, and a saved removed 4 Dec Bold font drops cleanly without throwing", async () => {
  const cat = [
    { name: "Alumni Sans SC Medium", group: "sc", source: "google", file: "alumni-sans-sc-latin-500.woff2", size: 105 },
    { name: "Comic Relief Bold", group: "hand", source: "google", file: "comic-relief-latin-700.woff2", size: 95 },
    { name: "Dosis Semibold", group: "round", source: "google", file: "dosis-latin-600.woff2", size: 105 },
    { name: "Economica Bold", group: "cond", source: "google", file: "economica-latin-700.woff2", size: 95 },
  ];
  const h = harness(cat);
  for (const f of cat) {
    const p = h.choose(f.name); await tick();
    h.faces.at(-1).resolve(); await p;
    assert.deepEqual(h.aliases(), ["T3X Thread titles"], `${f.name}: letter face only, no digit face`);
    assert.ok(h.attrs.has("data-t3x-fthreadtitles"));
  }
  assert.equal(h.faces.length, 4, "exactly one FontFace per pick");
  // Saved removed 4 Dec font (e.g. Kalam Bold / Potta One): drops cleanly, removes root attr, no throw.
  await h.choose("Kalam Bold");
  assert.deepEqual(h.aliases(), []);
  assert.equal(h.attrs.has("data-t3x-fthreadtitles"), false);
  await h.choose("Potta One");
  assert.deepEqual(h.aliases(), []);
  assert.equal(h.attrs.has("data-t3x-fthreadtitles"), false);
});

test("retired Bold digits leave zero '<alias> Digits' stacks in extras.css and zero bolddigits in extras.js", () => {
  assert.doesNotMatch(CSS, / Digits"/);
  assert.doesNotMatch(SOURCE, /bolddigits|Heavier digits for Bold fonts/);
});
