// List 4 (4 Dec 2026): the Bold group Andy confirmed on the board. Eleven bolder faces, Mochiy Pop One moved into
// Bold, digits beside Bold-group faces in T3's system font at 600 (D1), and nothing else in the list changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fontCatalogProjection, fontAboutProjection } from "../lib.mjs";
import { cutOf, xRatioMedian } from "../tools/fonts.mjs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const FONTS = JSON.parse(read("fonts.json"));
const F = FONTS.families;
const ABOUT = JSON.parse(read("font-about.json"));
const BASE = JSON.parse(read("test/fixtures/fonts-list3.sha256.json"));
const ABOUT_BASE = JSON.parse(read("test/fixtures/font-about-list3.sha256.json"));
const MENU = JSON.parse(read("test/fixtures/bold-menu.json"));
const SOURCE = read("public/extras.js");
const CSS = read("public/extras.css");
const box = { window: { __T3X_TEST__: {} } };
vm.runInNewContext(SOURCE, box);
const C = box.window.__T3X_TEST__.core;
const plain = (x) => JSON.parse(JSON.stringify(x));
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");

// The eleven, as the board measured and pinned them (board/candidates.json, confirm/order.json; tags against the
// frozen medians 798.4 / 1.66). [name, file, weight, size, width, narrow, tall, xRatio, widthVsSystem, licence, oneWeight, sha256]
const ELEVEN = [
  ["Kalam Bold", "kalam-latin-700.woff2", 700, 95, 893.2, false, false, 71, 1, "LICENSE-kalam.txt", false, "c1bc5092263cb16e72fa43621eb116966068950e1b77ffd38fd401dd43ce1120"],
  ["Playpen Sans Bold", "playpen-sans-latin-800.woff2", 800, 90, 1037.9, false, false, 71, 11, "LICENSE-playpen-sans.txt", false, "d820e522909063eb8fbdd99a58c2ee37eb9766f99a69b359ad428fcac45e9924"],
  ["Zen Maru Gothic Bold", "zen-maru-gothic-latin-900.woff2", 900, 105, 871.6, false, false, 69, 9, "LICENSE-zen-maru-gothic.txt", false, "3e04ec1d29dcfdd8dc0a52169a7ba78c0c07259ab6085cd6b1179ad955136dca"],
  ["Yanone Kaffeesatz Bold", "yanone-kaffeesatz-latin-700.woff2", 700, 100, 578, true, true, 71, -31, "LICENSE-yanone-kaffeesatz.txt", false, "b4ff5261d168702b855caa1a5e1bc8067ff32364a231fd16076284df9604b1c0"],
  ["Fira Sans Condensed Bold", "fira-sans-condensed-latin-700.woff2", 700, 95, 822.4, false, false, 77, -7, "LICENSE-fira-sans-condensed.txt", false, "b21b9c5fee0a26a8735cf1ffc9f7dc5dcf71bdcc45889190654f5a75c0c27033"],
  ["Potta One", "potta-one-latin-400.woff2", 400, 90, 1080.4, false, false, 73, 16, "LICENSE-potta-one.txt", true, "98914bb178221153c1fc926aa12dc4674b629977be6c0c425279d2a5dd577d72"],
  ["Baloo 2", "baloo-2-latin-800.woff2", 800, 100, 904, false, false, 80, 7, "LICENSE-baloo-2.txt", false, "05dada341dc76ec6b755324afb74e998c57db06147c4c6d362d51132050aa6f4"],
  ["Lilita One", "lilita-one-latin-400.woff2", 400, 100, 840.8, false, false, 72, 0, "LICENSE-lilita-one.txt", true, "8d6cd0f298738a92ca9bf6e13f54a9191afd06ce04ea00ebbf24499c017191b7"],
  ["Boogaloo", "boogaloo-latin-400.woff2", 400, 105, 679, true, true, 66, -15, "LICENSE-boogaloo.txt", true, "331ce0e7ee747fd70870614975f9108a5eea203fa14bec587840a77d39121945"],
  ["Grandstander", "grandstander-latin-800.woff2", 800, 95, 973.7, false, false, 81, 10, "LICENSE-grandstander.txt", false, "f454e102920b2566a78d604e9162e148f6bac1bc9665b10818c9dff9e42fda07"],
  ["Big Shoulders Display", "big-shoulders-display-latin-800.woff2", 800, 85, 742.6, false, true, 75, -25, "LICENSE-big-shoulders-display.txt", false, "44241ec636f7d619bedaf3ee739abce7f4cb82ddef7658d90c65aa8408b2e3ca"],
];
const NAMES11 = ELEVEN.map(([n]) => n);

// ---------------------------------------------------------------- the catalogue

test("the 71 list-3 entries, their 132 files and the list's other fields equal d4da159; only Mochiy Pop One's group moved", () => {
  assert.equal(FONTS.listVersion, 4);
  assert.equal(F.length, 71 + 11);
  assert.deepEqual(F.slice(0, 71).map((f) => f.name), BASE.families.map(([n]) => n), "same names, same order, first");
  for (const [i, [name, want]] of BASE.families.entries()) {
    const f = F[i];
    const asBefore = name === "Mochiy Pop One" ? { ...f, group: "round" } : f;
    assert.equal(sha(JSON.stringify(asBefore)), want, `${name} is unchanged`);
  }
  assert.equal(F.find((f) => f.name === "Mochiy Pop One").group, "bold");
  assert.equal(F.find((f) => f.name === "Mochiy Pop One").newIn, 3, "its newIn stays 3, so list 4 ends its \"new\"");
  assert.equal(sha(JSON.stringify(FONTS.files.slice(0, 132))), BASE.files, "the 132 pinned files first, unchanged");
  for (const [k, want] of Object.entries(BASE.top)) assert.equal(sha(JSON.stringify(FONTS[k])), want, k);
  assert.notEqual(sha(FONTS.styleSource), BASE.styleSource, "styleSource gains the list-4 sentence");
  assert.match(FONTS.styleSource, /The eleven families with newIn 4 \(4 Dec 2026\)/);
  assert.equal(FONTS.xRatioMedian, 70);
  assert.equal(FONTS.xRatioMedian, BASE.xRatioMedian);
  assert.equal(xRatioMedian(F.slice(0, 71)), 70, "the stored median is the list-3 median");
});

test("the eleven Bold entries: the board's cut, size, width, tags and pins; print, unstarred, not hard, new in list 4", () => {
  const files = new Map(FONTS.files.map((x) => [x.file, x]));
  assert.deepEqual(F.slice(71).map((f) => f.name), NAMES11);
  for (const [name, file, weight, size, width, narrow, tall, xRatio, widthVsSystem, licence, oneWeight, hash] of ELEVEN) {
    const f = F.find((x) => x.name === name);
    assert.deepEqual(
      [f.source, f.group, f.style, f.star, f.hard, f.newIn, f.file, f.weight, f.size, f.sizeClamped, f.width, f.narrow, f.tall, f.xRatio, f.widthVsSystem, f.licence, f.licenceType, Boolean(f.oneWeight)],
      ["google", "bold", "print", false, false, 4, file, weight, size, false, width, narrow, tall, xRatio, widthVsSystem, licence, "OFL-1.1", oneWeight], name);
    assert.ok(f.tallness > 1 && f.tallness < 3, name);
    assert.equal(files.get(file).sha256, hash, `${name}: the board's file`);
    assert.match(files.get(file).url, /^https:\/\/fonts\.gstatic\.com\/s\/[a-z0-9]+\/v\d+\/[A-Za-z0-9_-]+\.woff2$/, name);
    assert.ok(files.get(licence).url.startsWith(`https://raw.githubusercontent.com/google/fonts/${FONTS.googleFontsCommit}/ofl/`), name);
  }
  assert.equal(FONTS.files.length, 149);
  assert.equal(new Set(FONTS.files.map((x) => x.file)).size, 149);
});

test("the pinned files, when present (T3X_FONTS_DIR or the installed folder), match their sha256", (t) => {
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

test("Thread titles menu with Andy's filters equals the confirmed board: groups, row counts, Bold order and labels", () => {
  const s = { ...C.readSettings(null), printOnly: MENU.settings.printOnly, showPartly: MENU.settings.showPartly, showHidden: MENU.settings.showHidden, hiddenFonts: MENU.settings.hiddenFonts };
  const groups = plain(C.fontOptions(catalog(), s, MENU.settings.current, () => true, "threadtitles"));
  assert.deepEqual(groups.map((g) => ({ label: g.label, rows: g.options.length })), MENU.groups);
  const bold = groups.find((g) => g.label === "Bold").options;
  assert.deepEqual(bold.map((o) => ({ name: o.name, label: o.label })), MENU.bold);
  assert.ok(bold.every((o) => !o.hidden && !o.userHidden));
});

test("Kalam and Kalam Bold are separate entries: semi-cursive Kalam with Show semi-cursive, each hidden on its own", () => {
  const base = C.readSettings(null);
  const label = (s, n) => plain(C.fontOptions(catalog(), s, "off")).flatMap((g) => g.options.map((o) => ({ ...o, group: g.label }))).find((o) => o.name === n);
  assert.equal(label(base, "Kalam"), undefined, "print only hides regular Kalam");
  assert.deepEqual([label(base, "Kalam Bold").group, label(base, "Kalam Bold").label], ["Bold", "Kalam Bold · new"]);
  const partly = { ...base, showPartly: true };
  assert.deepEqual([label(partly, "Kalam").group, label(partly, "Kalam").label], ["Handwritten", "Kalam · semi-cursive"]);
  assert.equal(label(partly, "Kalam Bold").group, "Bold");
  const noKalam = { ...partly, hiddenFonts: ["Kalam"] };
  assert.equal(label(noKalam, "Kalam"), undefined);
  assert.equal(label(noKalam, "Kalam Bold").label, "Kalam Bold · new", "hiding Kalam leaves Kalam Bold");
  const noBold = { ...partly, hiddenFonts: ["Kalam Bold"] };
  assert.equal(label(noBold, "Kalam Bold"), undefined);
  assert.equal(label(noBold, "Kalam").label, "Kalam · semi-cursive", "hiding Kalam Bold leaves Kalam");
  assert.equal(plain(C.readSettings(JSON.stringify({ hiddenFonts: ["Kalam Bold"] })).hiddenFonts)[0], "Kalam Bold", "the name is a valid saved choice");
});

test("Visualizations' menu has the Bold group too (no T3 fonts there); the ‹ › order walks into Bold", () => {
  const s = C.readSettings(null);
  const viz = plain(C.fontOptions(catalog(), s, "off", () => true, "viz"));
  assert.deepEqual(viz.map((g) => g.label), ["Handwritten", "Rounded print", "Condensed print", "Bold"]);
  const lastCond = viz[2].options.at(-1).name;
  assert.equal(C.fontNeighbor(catalog(), s, lastCond, 1, () => true, "viz"), viz[3].options[0].name);
});

// ---------------------------------------------------------------- About records

// Item G (Andy, 4 Dec 2026, ~3:42 AM, card "Optional": "Yes, do it (Recommended)"): two existing records change
// in exactly these fields; undoing them gives d4da159's record back, byte for byte.
const G = {
  Kalam: { was: "Thin strokes, as from a felt-tip or ballpoint pen", now: "Strokes as from a felt-tip or ballpoint pen" },
  "Yanone Kaffeesatz": {
    was: "From Google Fonts' description, the font's GitHub page, Fontwerk's designer page and Fonts In Use. Not found in them: how it was made, what it's based on, what it was made for.",
    now: "From Google Fonts' description, the font's GitHub page and Fonts In Use. Not found in them: how it was made, what it's based on, what it was made for.",
    link: { text: "Fontwerk's designer page", url: "https://fontwerk.com/designers/yanone" },
  },
};
const NEW_ABOUT = JSON.parse(read("test/fixtures/font-about-list4-new.sha256.json"));

test("font-about.json: list 4, all 82 families have a record; 69 exactly as at d4da159, Kalam and Yanone Kaffeesatz only item G", () => {
  assert.equal(ABOUT.listVersion, 4);
  assert.equal(ABOUT.listVersion, FONTS.listVersion);
  assert.equal(sha(JSON.stringify(ABOUT.note)), ABOUT_BASE.noteSha);
  assert.deepEqual(Object.keys(ABOUT.records), [...ABOUT_BASE.records.map(([n]) => n), ...NAMES11], "the 71 in their order, then the eleven");
  assert.deepEqual(Object.keys(ABOUT.records).sort(), F.map((f) => f.name).sort(), "exactly the catalogue's families");
  const untouched = ABOUT_BASE.records.filter(([name]) => !(name in G));
  assert.equal(untouched.length, 69);
  for (const [name, want] of untouched) assert.equal(sha(JSON.stringify(ABOUT.records[name])), want, name);
  const base = new Map(ABOUT_BASE.records);
  const kalam = structuredClone(ABOUT.records.Kalam);
  assert.equal(kalam.apart[1], G.Kalam.now);
  kalam.apart[1] = G.Kalam.was;
  assert.equal(sha(JSON.stringify(kalam)), base.get("Kalam"), "Kalam differs only in apart[1]");
  const yan = structuredClone(ABOUT.records["Yanone Kaffeesatz"]);
  assert.equal(yan.storySources.text, G["Yanone Kaffeesatz"].now);
  assert.ok(!yan.storySources.links.some((l) => /fontwerk/i.test(l.url) || l.text === G["Yanone Kaffeesatz"].link.text), "the Fontwerk link is gone");
  assert.deepEqual(yan.storySources, ABOUT.records["Yanone Kaffeesatz Bold"].storySources, "the same sources line as Yanone Kaffeesatz Bold");
  yan.storySources.text = G["Yanone Kaffeesatz"].was;
  yan.storySources.links.splice(2, 0, G["Yanone Kaffeesatz"].link);
  assert.equal(sha(JSON.stringify(yan)), base.get("Yanone Kaffeesatz"), "Yanone Kaffeesatz differs only in storySources");
  assert.deepEqual(NEW_ABOUT.records.map(([n]) => n), NAMES11);
  for (const [name, want] of NEW_ABOUT.records) assert.equal(sha(JSON.stringify(ABOUT.records[name])), want, `${name}: the confirmed wording`);
  const sent = fontAboutProjection(ABOUT, FONTS);
  assert.equal(sent.listVersion, 4);
  assert.equal(Object.keys(sent.records).length, 82);
  for (const n of [...NAMES11, ...Object.keys(G)]) assert.deepEqual(sent.records[n], ABOUT.records[n], `${n}: the service sends the whole record`);
});

test("the eleven new records make real About cards (Kalam Bold included); Kalam's card shows item G's trait", () => {
  const cat = catalog();
  const sent = fontAboutProjection(ABOUT, FONTS).records;
  const ctx = { median: cat.xRatioMedian, usage: [], uiWidth: FONTS.measuredWith.uiWidth };
  for (const n of NAMES11) {
    const m = plain(C.fontAbout(cat.find((f) => f.name === n), sent[n], ctx));
    assert.ok(m && m.kind === "font" && m.name === n, `${n}: a card`);
    assert.deepEqual([m.desc, m.strip, m.card], [ABOUT.records[n].desc, ABOUT.records[n].strip, ABOUT.records[n].apart.slice(0, 2)], n);
    assert.ok(m.technical.includes(`${ABOUT.records[n].weightLoaded} weight`), `${n}: the loaded weight`);
    assert.ok(m.panel.rows.some(([, v]) => v === ABOUT.records[n].weight), `${n}: the Weight row`);
  }
  const k = plain(C.fontAbout(cat.find((f) => f.name === "Kalam"), sent.Kalam, ctx));
  assert.deepEqual(k.card, ["Letters slant steeply to the right", G.Kalam.now]);
});

test("a face with no record has no About card and nothing throws; Kalam's card still builds", () => {
  const cat = catalog();
  const bold = cat.find((f) => f.name === "Kalam Bold"), kalam = cat.find((f) => f.name === "Kalam");
  const ctx = { median: cat.xRatioMedian, usage: [] };
  assert.equal(C.fontAbout(bold, undefined, ctx), null);
  assert.equal(C.fontAbout(bold, null, ctx), null);
  // A synthetic list missing one record: the service drops nothing else, and that face has no card.
  const { "Kalam Bold": _gone, ...rest } = ABOUT.records;
  const sent = fontAboutProjection({ ...ABOUT, records: rest }, FONTS);
  assert.equal(Object.keys(sent.records).length, 81);
  assert.equal(C.fontAbout(bold, sent.records["Kalam Bold"], ctx), null);
  const card = C.fontAbout(kalam, sent.records.Kalam, ctx);
  assert.ok(card && card.name === "Kalam", "an existing record still makes a card");
});

// ---------------------------------------------------------------- tools/fonts.mjs

test("cutOf: every Google entry maps to its own file and licence; Bold cuts ask for the base family at their weight", () => {
  for (const f of F.filter((x) => x.source === "google")) {
    const c = cutOf(f, F);
    assert.deepEqual([c.file, c.licence], [f.file, f.licence], f.name);
  }
  for (const f of F.slice(0, 71).filter((x) => x.source === "google")) {
    const c = cutOf(f, F);
    assert.equal(c.weight, 400, f.name);
    assert.doesNotMatch(c.css, /:wght@/, `${f.name}: the 71 keep their old request`);
    assert.equal(c.css, `https://fonts.googleapis.com/css2?family=${encodeURIComponent(f.name).replace(/%20/g, "+")}&display=swap`);
  }
  assert.equal(cutOf(F.find((f) => f.name === "Kalam Bold"), F).css, "https://fonts.googleapis.com/css2?family=Kalam:wght@700&display=swap");
  assert.equal(cutOf(F.find((f) => f.name === "Big Shoulders Display"), F).css, "https://fonts.googleapis.com/css2?family=Big+Shoulders+Display:wght@800&display=swap");
  assert.equal(cutOf(F.find((f) => f.name === "Potta One"), F).css, "https://fonts.googleapis.com/css2?family=Potta+One&display=swap");
  assert.equal(cutOf({ name: "Nobody Bold", source: "google" }, F).family, "Nobody Bold", "no base in the list: its own name");
});

// ---------------------------------------------------------------- the digit face (real loader code in a vm)

const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
const fontsCode = SOURCE.slice(SOURCE.indexOf("  const DIGITLESS ="), SOURCE.indexOf("  // ---------- add-ons panel"));
function harness(cat) {
  const faces = [], added = new Set(), attrs = new Set();
  const ctx = {
    disposed: false, pop: null, settings: { fontFooter: { family: "off", size: null }, fontSidebar: { family: "off", size: null } }, BASE: "http://fixture/", Map,
    FontFace: class { constructor(alias, src, options) { Object.assign(this, { alias, src, options }); faces.push(this); }
      load() { return new Promise((resolve, reject) => { this.resolve = () => resolve(this); this.reject = reject; }); } },
    D: { fonts: { add: (f) => added.add(f), delete: (f) => added.delete(f) }, documentElement: { setAttribute: (a) => attrs.add(a), removeAttribute: (a) => attrs.delete(a) } },
    sizePct: (x) => x, fetch: () => Promise.resolve({ ok: true, arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }), fillPopover() {},
  };
  vm.createContext(ctx);
  vm.runInContext(`${fontsCode}\ncatalog=${JSON.stringify(cat)};`, ctx);
  const choose = (family, size = null) => { ctx.settings.fontFooter = { family, size }; return vm.runInContext("applyRole('footer')", ctx); };
  const aliases = () => [...added].map((f) => f.alias).sort();
  return { ctx, faces, added, attrs, choose, aliases, run: (c) => vm.runInContext(c, ctx) };
}
const CAT = [
  { name: "Boldy", group: "bold", source: "google", file: "b.woff2", size: 95 },
  { name: "Plain", group: "hand", source: "google", file: "p.woff2", size: 100 },
  { name: "T3 system font", group: "t3", source: "t3", css: "system-ui" },
];

test("a Bold pick adds \"<alias> Digits\" (system font, digits only, 600 and up, no size-adjust); the letter face is unchanged", async () => {
  const h = harness(CAT);
  const p = h.choose("Boldy", 120); await tick();
  const [letters, digits] = h.faces;
  assert.deepEqual([letters.alias, letters.options.unicodeRange, letters.options.sizeAdjust, letters.options.weight], ["T3X Footer", "U+0-2F, U+3A-10FFFF", "120%", "1 1000"], "DIGITLESS and size-adjust as before");
  assert.deepEqual([digits.alias, digits.src, digits.options.unicodeRange, digits.options.weight, digits.options.sizeAdjust], ["T3X Footer Digits", 'local("System Font Regular")', "U+30-39", "600 1000", undefined]);
  letters.resolve(); digits.resolve(); await p;
  assert.deepEqual(h.aliases(), ["T3X Footer", "T3X Footer Digits"]);
  assert.ok(h.attrs.has("data-t3x-ffooter"));
});

test("an ordinary pick loads no digit face, so digits draw as before; Bold → ordinary → T3 font → off leaves no digit face", async () => {
  const h = harness(CAT);
  let p = h.choose("Plain"); await tick(); assert.equal(h.faces.length, 1, "no digit face for an ordinary pick"); h.faces[0].resolve(); await p;
  assert.deepEqual(h.aliases(), ["T3X Footer"]);
  p = h.choose("Boldy"); await tick(); h.faces[1].resolve(); h.faces[2].resolve(); await p;
  assert.deepEqual(h.aliases(), ["T3X Footer", "T3X Footer Digits"]);
  p = h.choose("Plain"); await tick(); assert.equal(h.faces.length, 4); h.faces[3].resolve(); await p;
  assert.deepEqual(h.aliases(), ["T3X Footer"], "the Bold digit face is gone");
  p = h.choose("Boldy"); await tick(); h.faces[4].resolve(); h.faces[5].resolve(); await p;
  await h.choose("T3 system font");
  assert.deepEqual(h.aliases(), [], "T3's own font: no faces");
  p = h.choose("Boldy"); await tick(); h.faces[6].resolve(); h.faces[7].resolve(); await p;
  await h.choose("off");
  assert.deepEqual(h.aliases(), [], "off: no faces");
  assert.ok(!h.attrs.has("data-t3x-ffooter"));
});

test("a failed digit lookup never blocks the letter face; a failed letter face drops both", async () => {
  const h = harness(CAT);
  let p = h.choose("Boldy"); await tick();
  h.faces[1].reject(new Error("no System Font Regular")); h.faces[0].resolve(); await p;
  assert.deepEqual(h.aliases(), ["T3X Footer"], "letters load, digits fall back to T3's font as today");
  assert.ok(h.attrs.has("data-t3x-ffooter"));
  assert.equal(h.run("roleFaces.footer.digits"), null);
  p = h.choose("Boldy", 130); await tick();
  h.faces[3].resolve(); h.faces[2].reject(new Error("bad font")); await p;
  assert.deepEqual(h.aliases(), [], "a failed letter face drops the area, digit face included");
  assert.ok(!h.attrs.has("data-t3x-ffooter"));
});

test("rapid switches: a stale Bold load never adds its digit face after a newer ordinary pick", async () => {
  const h = harness(CAT);
  const a = h.choose("Boldy"); await tick();
  const b = h.choose("Plain"); await tick();
  const c = h.choose("Boldy", 110); await tick();
  const d = h.choose("Plain", 105); await tick();
  for (const f of h.faces) f.resolve();
  await Promise.all([a, b, c, d]);
  assert.deepEqual(h.aliases(), ["T3X Footer"]);
  assert.equal(h.run("roleFaces.footer.key"), "Plain|105");
  assert.equal(h.run("roleFaces.footer.digits"), null);
});

test("the group is part of the reuse check: a family that moves into Bold gains its digit face on the next load", async () => {
  const before = [{ name: "Mochiy Pop One", group: "round", source: "google", file: "m.woff2", size: 90 }];
  const h = harness(before);
  let p = h.choose("Mochiy Pop One"); await tick(); h.faces[0].resolve(); await p;
  assert.deepEqual(h.aliases(), ["T3X Footer"]);
  p = h.choose("Mochiy Pop One"); await p;
  assert.equal(h.faces.length, 1, "same family, size and group: the face is reused");
  h.run(`catalog=${JSON.stringify([{ ...before[0], group: "bold" }])};`);
  p = h.choose("Mochiy Pop One"); await tick();
  assert.equal(h.faces.length, 3, "list 4 moved it into Bold: a fresh letter face and its digit face");
  h.faces[1].resolve(); h.faces[2].resolve(); await p;
  assert.deepEqual(h.aliases(), ["T3X Footer", "T3X Footer Digits"]);
  assert.deepEqual([h.run("roleFaces.footer.key"), h.run("roleFaces.footer.group")], ["Mochiy Pop One|90", "bold"]);
});

test("every area's alias is followed by its \"<alias> Digits\" in every CSS stack, the diagram font included", () => {
  const aliases = new Set(C.FONT_ROLES.map((r) => r.alias));
  const css = CSS.replace(/\/\*[\s\S]*?\*\//g, ""); // rules only, not comments
  const uses = [...css.matchAll(/"(T3X [A-Za-z ]+?)"(,\s*"(T3X [A-Za-z ]+?)")?/g)].filter((m) => !m[1].endsWith(" Digits"));
  const stacks = uses.filter((m) => aliases.has(m[1]));
  assert.ok(stacks.length >= 21);
  for (const m of stacks) assert.equal(m[3], `${m[1]} Digits`, `${m[1]}: the digit face follows the alias`);
  const covered = new Set(stacks.map((m) => m[1]));
  for (const a of aliases) assert.ok(covered.has(a), `${a} has a stack`);
  assert.match(css, /--pele-font: "T3X Viz", "T3X Viz Digits", var\(--font-sans\)/);
  assert.equal((css.match(/ Digits"/g) || []).length, stacks.length, "no stray digit names");
});
