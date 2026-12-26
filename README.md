# T3 side-panel add-ons

> **Personal experiment.** I'm not a professional developer; I use T3 Code on my Mac for personal movie and Twitter projects. I made this to suit my own workflow. It isn't an official T3 Code project or a supported product.

Personal customizations for the sidebar (side panel) of **T3 Code (Nightly)** on macOS. Two parts, kept together because each needs the other:

- **[`t3-extras/`](t3-extras/README.md)** — the add-ons themselves, behind a **✦** button in the sidebar's bottom row: usage meters for each AI lab (Claude, Codex, Gemini, Grok), thread "burn" tells, a Prepare handover button and handover chain pill, compact thread rows and other sidebar polish, and a 17-area Fonts workspace. Each add-on has its own switch. A small Node server on `127.0.0.1:8793` (loopback only, and every request must carry a token that only T3's own page has) serves them.
- **[`t3-sidebar-keeper/`](t3-sidebar-keeper/README.md)** — a LaunchAgent that puts two small changes back into T3's `app.asar` after every nightly update: the tiny signed loader that pulls in the add-ons, and first-click click-through.

These are built for one person's Mac and T3 Nightly builds. They patch an Electron app in place, so read both READMEs before installing; nothing here is supported by the T3 Code project.

## Install

These add-ons are for a Mac where every account is trusted. On a shared Mac, do not install them. Read [SECURITY.md](SECURITY.md) first. The ✦ switches do not hide what the service answers.

You need macOS on Apple silicon, T3 Code (Nightly) at `/Applications/T3 Code (Nightly).app` (opened once, so Gatekeeper has accepted that build), Node.js 22.16 or newer on the 22 line, or Node.js 24 or newer. Grant App Management to the exact Node binary the keeper installer prints (System Settings > Privacy & Security > App Management). The installers use that path as they find it. They do not resolve a symlink. Discovery order is `T3X_NODE`, then `node` on `PATH`, then `/opt/homebrew/bin/node`, then `/usr/local/bin/node`. When it updates an existing install, the keeper's installer puts the binary recorded in that install's `node-path` ahead of `PATH`, so the job stays on the binary that already has App Management; set `T3X_NODE` to change it. A version-manager path gets a warning, not a refusal.

Install the add-ons service first, then the keeper, from this repository:

```sh
t3-extras/install.sh
t3-sidebar-keeper/install.sh
```

Press Shift-Cmd-R in T3 after the keeper has patched the running build. The same one reload brings the add-ons back after each T3 update.

What changes on disk: `app.asar` inside T3 Code (Nightly), in place; two LaunchAgents, `com.cornishandy.t3-extras` and `com.cornishandy.t3-sidebar-keeper`; `~/.local/share/t3-extras` and `~/.local/share/t3-sidebar-keeper`.

What it reads, on this Mac: T3's saved quota readings, T3's state database and environment id, usage rates, settings and the usage scan cache, and transcript files under `~/.claude/projects`, `~/.codex/sessions`, `~/.codex-t3-api/sessions` and `~/.grok/sessions`. Optional local helpers are used only when executable/present: `~/.claude/bin/lab-usage`, `~/.claude/bin/antigravity-usage`, `~/.claude/bin/grok-usage`, `~/.claude/bin/handover`, and `~/Library/Caches/settle-sweep/sweep.py` (invoked by `/read-hold` to check or apply thread settlement). A missing tool stays off. The list is in [SECURITY.md](SECURITY.md).

Network: one-time pinned font downloads over https, each checked against its sha256, from `fonts.gstatic.com` and `raw.githubusercontent.com`. Nothing else, and no telemetry. Those optional tools, if you have them, are separate programs.

To remove everything, restore T3 before you delete the keeper:

```sh
node ~/.local/share/t3-sidebar-keeper/keeper.mjs --restore
t3-extras/install.sh --uninstall
t3-sidebar-keeper/install.sh --uninstall
```

Quit and reopen T3 after `--restore`. The keeper's uninstall only removes its background job: `~/.local/share/t3-sidebar-keeper` (its log, settings and the original-file backups) stays, so delete that folder yourself if you want it gone. Uninstall does not clear T3's localStorage keys `t3x:settings:v1`, `t3x:diag`, `t3x:reported-version` and `t3x:working-fallback-open:v1`, or the IndexedDB database `t3x-usage-history`. Those are the add-ons' own keys, not T3's. Delete them yourself if you want them gone.

## Known issues

- First click starts the next time you quit and reopen T3: it lives in code T3 loads only at start-up.
- Apple silicon only.

## Tests

```sh
npm test               # keeper + all t3-extras tests
npm run test:keeper    # t3-sidebar-keeper suite
npm run test:unit      # fast t3-extras unit & installer tests
npm run test:browser   # t3-extras headless Chrome tests
npm run check:syntax   # node --check & bash -n across shipped scripts
npm run check:privacy  # gitleaks detect --no-git
```

## Status

- [x] Usage meters, burn tells, handover button and chain pill
- [x] Compact threads, sidebar polish, Fonts workspace with T3's own fonts
- [x] Sidebar sections: a "Pinned" label and line, older threads folded under one header, one-row titles that keep a trailing (N) — each with its own switch
- [x] Older threads section: threads last active more than 2 days ago (12 hours to 1 week, or Auto, in the ✦ panel) fold under one "Older than 2 days" header
- [x] Compact sidebar usage in a short window (under 800 px tall)
- [x] Sidebar stays docked in a narrow window (under 768 px wide), with a switch to put T3's own auto-hide back (15 Nov 2026)
- [x] Fable's own weekly limit inside Claude's usage item: thin twin bar, label, chip, detail row (13 Nov 2026)
- [x] Claude without a 5-hour window: no tank or `5h` number in its item, and the legend names the tank only while a lab has one (13 Nov 2026)
- [x] Find fonts on screen: hover names the font area, Shift labels every area, a click opens Fonts beside the text, Show on screen — each with its own switch
- [x] Move popups out of the way: every popup drags by its top bar and reopens there; Fonts stops dimming, and its Small card sits clear of the text
- [x] About this font & List 5 catalog: 83 families (`listVersion: 5`, 78 Google + 5 Mac, 76 licences), Small capitals group, and checked About cards across the font menu, Preview, Your fonts and docked card (shipped Dec 2026)
- [x] Stronger section headers, Section order & limits, and Dynamic Auto-fit sections
- [x] Thread details float & lock, Auto-size chat between panels, and Center chat when locked
- [x] Closed group previews and Double-click to fit titles
- [x] Needs you red pills (`/needs`), Reading/Settle status & one-click Done/Leave (`/settle`, `/read-hold`), and Last message time on all threads (`/thread-times`)
- [x] Claude AG sizing: thin line under Gemini once used, full row, or popup only (22 Dec 2026)
- [x] Keeper v26 slim-down (`extras` + `firstClick` only), per-install page token auth, shared `sql-worker-host.mjs`, retired dead `grouping*` modules (`/grouping` compatibility shim served from `thread-times`), and removed reply footer styling & retired Claude hub / second-plan meters (Dec 2026)
- [x] Committed add-on and keeper tests cover usage, fonts, sidebar behavior, installer transactions and real-`app.asar` smoke checks (browser tests use the newest installed headless Chrome)
- [x] Sidebar hooks follow nightly 4736/5230/6145/6171 markup changes

## Docs

- [SECURITY.md](SECURITY.md) — what this protects, and what it does not
- [docs/DECISIONS.md](docs/DECISIONS.md) — why things are the way they are
- [docs/SESSION_HANDOFF.md](docs/SESSION_HANDOFF.md) — history and a resume prompt

MIT licensed. Vendored [acorn](t3-sidebar-keeper/vendor/acorn/) keeps its own MIT license.
