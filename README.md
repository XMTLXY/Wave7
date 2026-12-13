# Wave7

Apple Music and Spotify on the desktop for **Windows 7 SP1** and later, in the style of **Windows Media Player 12**.

Spotify's desktop app no longer supports Windows 7, Apple's Music app needs Windows 10, and modern browsers dropped Windows 7 too. Wave7 plays your own Apple Music or Spotify library without a browser. It opens in the service's own web player; choose **Look → Windows Media Player 12** for a Windows Media Player 12 interface on top instead, with the Library view, navigation pane, album-grouped song list, Now Playing mode and the round play button from Windows 7.

> **Unofficial.** This project is not made by, affiliated with or endorsed by Apple, Spotify or Microsoft. It plays your own subscription through each service's normal web player (music.apple.com, open.spotify.com).

---

## Download

Grab the latest version from the **[Releases](../../releases)** page.

| File | For |
|---|---|
| `Wave7-Setup-<version>-x64.exe` | Installer, 64-bit Windows |
| `Wave7-Portable-<version>-x64.exe` | No install, just run it (64-bit) |

> **Testing status:** tested on Windows 7 SP1 (64-bit) with **Apple Music** and **Spotify** (Spotify works since v1.1.0's newer engine). Windows 10 and 11 should work; Windows 8 and 8.1 haven't been tested (see [Windows 8 and 8.1](#windows-8-and-81-untested)). Please [open an issue](../../issues) if something doesn't work.

- The **Setup** installs for your Windows account only (no administrator rights needed). It can add a desktop shortcut, pin Wave7 to the taskbar and add a Start menu folder, and puts an uninstaller under *Programs and Features*. (Windows 10 and 11 don't let programs pin themselves; there, right-click Wave7 in the Start menu → **Pin to taskbar**.)
- The **Portable** unpacks itself once into `%LOCALAPPDATA%\Wave7\Portable` on first start; later starts open straight away. It keeps that folder, rather than a temporary one, so your DRM signature (below) stays next to `Wave7.exe`.

The files are not code-signed, so Windows SmartScreen or your antivirus may warn about them. Choose **More info → Run anyway** if you trust the download.

## First start

1. Run **Wave7 DRM Setup** once: it's in the Start menu, and in Wave7 under **Help → DRM Setup**. It signs your copy for Apple Music / Spotify DRM with a free castLabs account, then restarts Wave7 ([details](#drm-setup-once)).
2. Open **Wave7**, choose **Apple Music** or **Spotify**, and sign in with your own account. It opens in the service's own web player; for the Windows Media Player 12 look, choose **Look → Windows Media Player 12**.
3. **Windows 7 only:** install VxKex first (Wave7 needs it to start), as described in [Windows 7](#windows-7-widevine-and-vxkex).
4. That's it. You stay signed in, and Wave7 remembers your look, service, zoom, window and other choices after closing and restarting.

---

## Features

### Two looks, your choice
- **Web player** (the default): the service's own Apple Music or Spotify site, in its own window with a menu bar.
- **Windows Media Player 12**: choose **Look → Windows Media Player 12** (in the WMP look: **Organize → Look**). Wave7 remembers the look you picked, along with your service, close behaviour, zoom and window size.

### The Windows Media Player 12 look
- The Library with **Artist**, **Album**, **Genre**, **Playlists** and **Recently Added**, an album-grouped song list, the address bar with back/forward, and the command bar (**Organize**, **Stream**, view options, **?**).
- WMP 12's own buttons, artwork and hover animations, **read from the Windows Media Player on your PC** (nothing of Microsoft's is included), so it looks exactly like the real thing.
- **Now Playing mode:** the button at the bottom right shrinks the window into WMP 12's dark Now Playing view.
- The service's own web player is one click away: **Organize → Look → Apple Music Web Player** (or Spotify Web Player).

### Apple Music or Spotify
- Choose on first start; switch any time from **Stream** (Wave7 restarts into the other service).
- Your songs, albums, artists, genres and playlists, plus search and creating playlists.

### Playback
- Play/pause, previous/next, stop, seek, volume, shuffle, repeat and the Up Next queue.
- **Media keys** work, plus **Ctrl+Space** (play/pause) and **Ctrl+Left / Ctrl+Right** (previous/next), even while Wave7 is in the background.

### Tray and taskbar
- Closing the window **keeps the music playing** in the tray, or quits Wave7 if you prefer: **When I Close Wave7 → Minimise to Tray / Quit Wave7** (in the web player's **Controls** menu, or **Organize** in the WMP look). Quit any time from the tray menu or with **Ctrl+Q**.
- The Wave7 icon in the tray, on the taskbar and on its shortcuts; the WMP look's window uses WMP's own icon.

### A proper Windows program
- Real Windows menus and an About box, like any Windows 7 program.
- **Help → DRM Status** shows whether DRM and Widevine are ready.

---

## Requirements

- Windows 7 SP1, 8, 8.1, 10 or 11, **64-bit**. (Windows XP and Vista can't run any Widevine-capable engine.)
- An **Apple Music** subscription or **Spotify Premium** (Spotify only lets Premium accounts control playback this way).
- **For the Windows Media Player style: Windows Media Player 12.** Windows 7 includes it. On Windows 10 and 11 it's the optional feature *Windows Media Player Legacy* (Settings → Apps → Optional features); N editions need the Media Feature Pack. Without it, Wave7 tells you and offers the service's own web player instead.
- **.NET Framework 4.5** or later, for the Setup, the Portable and the menus. Windows 8 and later include it; on Windows 7 it comes from Windows Update.
- A free castLabs account and an internet connection, for the one-time [DRM Setup](#drm-setup-once). Python is included; there's nothing else to install.
- **Windows 7 only:** [VxKex](https://github.com/i486/vxkex), installed in its default folder; Wave7 can't start without it. See [Windows 7](#windows-7-widevine-and-vxkex). (Windows 8 / 8.1: [VxKex-NEXT](https://github.com/YuZhouRen86/VxKex-NEXT), untested.)

## DRM Setup (once)

Apple Music and Spotify protect songs with Widevine DRM, and their licence servers only send songs to apps that carry a *production VMP signature*. castLabs, who make the [Electron build](https://github.com/castlabs/electron-releases) Wave7 runs on, give these out free through their EVS service. A signature belongs to the castLabs account that made it, so **every user signs their own copy**; downloads of Wave7 never include anyone's signature.

**Wave7 DRM Setup** does it all in one window:

1. It uses the portable **Python 3.8.10** that comes with Wave7 (in the `python` folder next to `Wave7.exe`), so you don't install Python yourself. (A very out-of-date Windows 7 may first need the [Universal C Runtime update, KB2999226](https://support.microsoft.com/kb/2999226).)
2. The first time, it downloads castLabs' signing tool into that Python.
3. It asks whether to **Sign in** to your castLabs EVS account or **Sign up** for a free one (email, name, *Organization: Personal*, a user name, a password, and the code castLabs emails you). If this PC is already signed in, a third option carries on with that account.
4. It uploads `Wave7.exe` to castLabs to be signed and saves `Wave7.exe.sig` next to it.
5. It **restarts Wave7** (or starts it), because the signature is only read when Wave7 starts.

If a song won't play with a `MEDIA_LICENSE` error, Wave7 offers to run it. After an update that changes `Wave7.exe`, run it again.

Forgot your castLabs password? There's no website for EVS accounts; reset it from a Command Prompt in Wave7's folder with `python\python.exe -m castlabs_evs.account reset`, then `... confirm-reset` with the code castLabs emails you.

## Windows 7: Widevine and VxKex

On Windows 10 and 11 nothing here applies.

Since v1.1.0, Wave7 runs on a current engine (castLabs Electron 44, Chromium 152) that is built for Windows 10. Windows 7 only runs it through **VxKex**, which adds the Windows 10 functions it (and the Widevine DRM module) needs. On Windows 7:

1. Install [VxKex](https://github.com/i486/vxkex) in its default folder (`C:\Program Files\VxKex`). There's nothing to configure: Wave7's shortcuts, Setup and the Portable start Wave7 through it. (Starting `Wave7.exe` directly says it isn't a valid program on Windows 7; use the shortcut.)
2. Start Wave7. The Widevine module downloads by itself within a minute or so; **Help → DRM Status** shows it.

Supermium is no longer needed. (If a Chromium-based browser such as Supermium has a newer Widevine module than Wave7, Wave7 still borrows it.)

DRM Setup also handles a Windows 7 catch: recent versions of Python's `cryptography` library need Windows 10, so it installs the last version that doesn't (42.x), which works on every Windows version.

## Windows 8 and 8.1 (untested)

Wave7 hasn't been tested on Windows 8 or 8.1. Its engine is built for Windows 10, so like Windows 7 they need a VxKex:

1. Install [VxKex-NEXT](https://github.com/YuZhouRen86/VxKex-NEXT), a version of VxKex that also supports Windows 8 and 8.1.
2. If it installs to `C:\Program Files\VxKex`, Wave7's shortcuts use it automatically. Otherwise turn it on for Wave7: right-click `Wave7.exe` → **Properties** → **VxKex** tab.

If you try it on Windows 8 or 8.1, please [open an issue](../../issues) saying whether it worked.

## Your data and privacy

- **No telemetry, no servers of our own.** Wave7 only talks to Apple and Spotify (through their web players), and to castLabs when you run DRM Setup.
- Everything stays on your PC:

  | What | Where |
  |---|---|
  | Settings, window position, log | `%APPDATA%\Wave7` |
  | Apple Music and Spotify sign-ins (the web players' own cookies) | `%APPDATA%\Wave7\Partitions` |
  | Widevine module | `%APPDATA%\Wave7\WidevineCdm` |
  | Your castLabs EVS sign-in (from DRM Setup) | `%USERPROFILE%\.config\evs` |

- The Portable uses the same folders as the installed version.
- **Stream → Sign Out** removes a service's sign-in. The uninstaller asks whether to delete `%APPDATA%\Wave7` too.

## Known limitations

- On Windows 7 (and 8/8.1) Wave7 only runs through VxKex. Wave7 only ever loads Apple Music and Spotify.
- **Known error:** Wave7 could show *"Wave7.exe - Application Error: The exception Breakpoint, a breakpoint has been reached (0x80000003)"* or *"Wave7 has stopped working"* when it closed or restarted. v1.1.0 fixes the cases found (DRM Setup's restart, opening Wave7 while it's already running). If you still see it when closing, it's harmless: click OK. A further fix is planned for v1.1.1.
- Spotify support uses the Spotify web player's internals and may need an update when Spotify changes them.
- The WMP look's **Burn** and **Sync** tabs are disabled.
- While a native menu is open, the left and right arrow keys don't move to the next menu.

---

## Building from source

You only need what Windows 7 SP1 ships with: PowerShell 2.0 and the .NET Framework 4.5+ C# compiler. No Node.js or npm.

```
powershell -ExecutionPolicy Bypass -File build.ps1              # dist\x64\Wave7\Wave7.exe
powershell -ExecutionPolicy Bypass -File build.ps1 -Release     # + Setup and Portable .exe in release\ (-ReleaseDir to change)
powershell -ExecutionPolicy Bypass -File build.ps1 -Sign        # sign with your own castLabs account (testing)
```

Notes:
- The script downloads **castLabs Electron 44.11.6+wvcus** (Electron with Widevine, Chromium 152; 64-bit only) and python.org's portable Python 3.8.10, and checks both against their published checksums.
- The engine is built for Windows 10+; on Windows 7/8 it runs through VxKex's loader, which the shortcuts, Setup, Portable, DRM Setup and Wave7's own restarts use. (Plain Electron builds for Windows 7, such as e3k's, have no Widevine, so Apple Music and Spotify can't play on them.)
- Release builds are never signed: the script refuses `-Release -Sign` and refuses to package any signature that isn't castLabs' own.
- Plain JavaScript, no bundler, no frameworks; the Setup, Portable launcher and menus are small C# programs.
- When building from a terminal inside VS Code, clear `ELECTRON_RUN_AS_NODE` first, or Electron runs as plain Node.

Handy flags (sent to the already-running Wave7):
- `Wave7.exe --quit` quits the running app (DRM Setup uses it to restart Wave7)

### Project layout
```
app/
  main.js                windows, menus, tray, services, Widevine import, WMP artwork
  player-bridge.js       runs in music.apple.com; wraps Apple's MusicKit for the interface
  spotify.js             the hidden Spotify web player window
  spotify-bridge.js      runs in open.spotify.com; its player and library services
  preload-*.js           bridges between the pages and the app
  ui/                    the interface (app.js) and the WMP look (theme-wmp.css)
  icon.ico               the Wave7 icon
native/
  setup.cs               Setup wizard, uninstaller and Portable launcher
  xmenu.cs               real Windows menus and the About box
  exeres.cs              gives Wave7.exe its icon and name at build time
packaging/
  Wave7 DRM Setup.cmd    the castLabs signing script
  icon-source/           the icon artwork
build.ps1                the build
```

---

## Credits

- **Vibecoded by:** [XMTLXY](https://github.com/XMTLXY)
- **AI used:** [Claude Code](https://claude.com/claude-code) (Claude Opus 5.5)
- **App engine:** [castLabs Electron for Content Security](https://github.com/castlabs/electron-releases) 44.11.6+wvcus (MIT), castLabs' port of [Electron](https://www.electronjs.org/) 44 with Widevine DRM; it includes Chromium 152 (BSD-style licence)
- **DRM signing:** [castLabs EVS](https://github.com/castlabs/electron-releases/wiki/EVS) (free account)
- **DRM Setup's Python:** [Python](https://www.python.org/) 3.8.10 (PSF licence) and [pip](https://pip.pypa.io/) (MIT)
- **Installers and menus:** written for Wave7 in C# (.NET Framework)
- **App and tray icons:** the Wave7 logo, by [XMTLXY](https://github.com/XMTLXY) (made with [Claude Code](https://claude.com/claude-code))
- **Windows Media Player look:** Windows Media Player 12 and Windows Explorer artwork (© Microsoft), read from your own PC. None of it is included.
- **Music:** the official Apple Music and Spotify web players. No music is included.
- **Electron 44 port for Windows 7:** [Electron-for-windows-7](https://github.com/e3kskoy7wqk/Electron-for-windows-7) by e3kskoy7wqk
- **Running Electron 44 on Windows 7:** [VxKex](https://github.com/i486/vxkex) by i486 (Windows 8 / 8.1: [VxKex-NEXT](https://github.com/YuZhouRen86/VxKex-NEXT)); not included, you install it

## Disclaimer

Apple Music and iTunes are trademarks of Apple Inc.; Spotify is a trademark of Spotify AB; Windows and Windows Media Player are trademarks of Microsoft Corporation. Wave7 is an independent, unofficial project that plays your own subscription through each service's official web player. It is not affiliated with or endorsed by Apple, Spotify, Microsoft or castLabs. It doesn't download, record or remove DRM from anything. Use it at your own risk.

## Licence

[MIT](LICENSE) © 2026 XMTLXY. Electron, Chromium, Python and the other bundled components keep their own licences (`LICENSE`, `LICENSES.chromium.html` and `python\LICENSE.txt` in the app folder).
