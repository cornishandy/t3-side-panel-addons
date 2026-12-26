# T3 sidebar keeper

> **Personal experiment.** I'm not a professional developer; I use T3 Code on my Mac for personal movie and Twitter projects. I made this to suit my own workflow. It isn't an official T3 Code project or a supported product.

Every nightly update replaces T3 Code (Nightly). This small background job puts two changes back into the new build:

- **extras**: a tiny signed loader for the add-ons in [`../t3-extras/`](../t3-extras/README.md). If their service isn't running, T3 just shows nothing extra.
- **firstClick**: the first click on an inactive T3 window also clicks what is under it, so one click opens a thread when you come back from another app. T3 leaves Electron's `acceptFirstMouse` off, so on a Mac that click only brought the window forward. Thread popouts keep T3's own setting.

After an update, press **Shift-Cmd-R** once (View > Force Reload) when the notification appears, and the add-ons are back. First click starts the next time you quit and reopen T3, because it lives in code T3 loads only at start-up.

## How it works

- `keeper.mjs` edits two files inside `/Applications/T3 Code (Nightly).app/Contents/Resources/app.asar`, in place, keeping each file's byte length so nothing else in the archive moves: the page (`index.html`) and the desktop start-up code (`main.cjs`). It finds what to change by names T3 doesn't minify, so it keeps working across builds.
- **It always starts from T3's own bytes**, saved per build before the first change. So switching the loader off, changing it, or replacing an older keeper leaves nothing behind.
- **The loader's room** comes from the comments and indentation in T3's start-up script. A real parser (vendored [acorn](vendor/acorn/VERSION.txt)) finds them, and the result must have exactly the same tokens and line breaks or nothing is written.
- **The loader carries two things** from `~/.local/share/t3-extras/loader-key.json`: the public key that signs the add-ons, and the token their service asks for on every request. T3's desktop app strips its own `Origin` header, so the token is how the service recognizes this page. Install t3-extras first; without that file the loader is not applied, and one already in place is taken out.
- **It waits for each new build's first launch.** macOS Gatekeeper checks a new app version the first time it opens and blocks it ("damaged") if it was modified before then. The keeper proves the first launch by listing running T3 PIDs (`ps` first, skipping `lsof` completely when T3 is closed) and checking with PID-scoped `lsof` that a running T3 process has that exact file (device and inode) open. Once a build is already patched by the keeper, `--disable extras` / `--enable extras` and sidebar-mode switches can update it even while T3 is closed.
- **It swaps the file atomically.** It patches an instant APFS copy, checks it, and renames it into place, so a crash leaves either the old file or the new one. The running T3 keeps the old copy open, so the keeper also writes the changed page into that copy. That is what makes Shift-Cmd-R work without restarting.
- A LaunchAgent (`com.cornishandy.t3-sidebar-keeper`) runs it every 30 seconds on a fresh install (an upgrade preserves any custom `StartInterval`, e.g. 300 s) and whenever T3's server starts or `request.json` changes. Locking is unified on `code.flock` (concurrent `--auto` exits 0 quietly; an active installer exits 75). `asarKey` excludes `dev` so APFS device-number shifts across Mac reboots do not trigger redundant passes.
- **App Management:** macOS stops background jobs from changing apps, so the Node binary the job runs needs **System Settings > Privacy & Security > App Management** (`t3-extras` does not need it). The installer checks Node 22.16+ / 24+ directly, prints the binary path, stages `node-path` atomically alongside `keeper.mjs` and `vendor/` (rolling it back on any install failure), and keeps it on later runs. A Node update that replaces the file can switch the grant off; the keeper then posts a notification saying so.

The optional T3 Sidebar app can switch between these add-ons and T3's own sidebar. It writes a request; the loader carries the choice, and the keeper reports what is on disk in `applied.json`.

## Safety

- Refuses to patch if Electron's asar-integrity check is turned on in a future build (patching would stop T3 starting).
- Re-checks right before writing that the app hasn't changed, and that there is at least 1 GB free.
- Each change applies fully or not at all. If a future build changes too much, that part is left alone and one notification says so.
- `--restore` only undoes the exact file the keeper wrote; after a T3 update there is nothing to restore. Quit and reopen T3 afterwards. The keeper leaves a restored build alone and patches again at the next update.
- After a denied write or another error it waits 10 minutes before trying the same build again. `keeper.log` rotates at 1 MB, and originals are kept for the last 3 builds.

## Commands

```bash
node ~/.local/share/t3-sidebar-keeper/keeper.mjs --status           # what's patched, first-launch check, fuse state
node ~/.local/share/t3-sidebar-keeper/keeper.mjs --dry-run          # patch a temporary copy and report
node ~/.local/share/t3-sidebar-keeper/keeper.mjs --apply            # patch now
node ~/.local/share/t3-sidebar-keeper/keeper.mjs --restore          # put this build's original bytes back
node ~/.local/share/t3-sidebar-keeper/keeper.mjs --disable extras   # take only the add-ons out (then Shift-Cmd-R)
node ~/.local/share/t3-sidebar-keeper/keeper.mjs --enable extras    # put them back
tail ~/.local/share/t3-sidebar-keeper/keeper.log                    # what the background job did
```

To pause it: `launchctl bootout gui/$(id -u)/com.cornishandy.t3-sidebar-keeper`. To resume: run `install.sh` again.

## Install, update, uninstall

```bash
./install.sh                       # install or update (t3-extras first)
./install.sh --rollback BACKUP     # put back one of the two previous copies in install-rollback/
./install.sh --uninstall           # removes the job; T3 stays patched until --restore or its next update
node --test test/                  # fast synthetic app.asar tests + 4 real-app.asar smoke tests (never writes to T3)
```

An install that fails part-way puts the previous copy back. Changing the loader: bump the number in `EXTRAS_ID`. Changing what the keeper does: bump `KEEPER_VERSION`, so it looks again at a build it has already handled.

Keepers up to version 25 also wrapped sidebar titles, narrowed the sidebar's minimum width, shortened titles, fixed several Antigravity problems and reminded you to restart. T3 does those itself now, or no longer needs them, and version 26 takes them out.
