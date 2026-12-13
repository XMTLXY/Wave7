'use strict';

// Wave7: a custom Apple Music / Spotify player for Windows 7-11 on castLabs Electron 22
// (the last Electron line that supports Windows 7, built with Widevine DRM).
//
// Windows:
//   ui      - our own interface (ui/index.html), shown to the user.
//   player  - music.apple.com, kept hidden. It owns sign-in, DRM and audio; player-bridge.js
//             is injected into it so the UI can browse the library and control playback.
//   spotify - open.spotify.com, kept hidden the same way (spotify.js + spotify-bridge.js),
//             used instead of the Apple player when the Service menu is set to Spotify.

const {
  app, components, BrowserWindow, Tray, Menu, globalShortcut,
  shell, dialog, session, ipcMain, screen,
} = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { SpotifyService } = require('./spotify');

// `Wave7.exe --quit` quits a running Wave7 fully (as tray → Quit does) and then exits; with
// none running it just exits. "Wave7 DRM Setup" uses it to restart Wave7 after signing.
// It goes through the normal single-instance handshake further down (exiting straight away
// here ended the process before the message reached the running Wave7), but never
// relaunches through VxKex and never starts the app itself.
const QUIT_FLAG = '--quit';
const QUIT_ONLY = process.argv.includes(QUIT_FLAG);

// Windows 7: the Widevine module that can still be found for Windows 7 (Supermium's) needs
// Windows 10 functions, which the VxKex compatibility layer supplies; without it every song
// fails with "CDM creation failed". When VxKex is installed, start again through its loader
// (no settings or administrator rights needed). --vxkex marks the second start.
const IS_WIN7 = process.platform === 'win32' && /^6\.1\./.test(os.release());
const VXKEX_LOADER = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'VxKex', 'VxKexLdr.exe');
const VXKEX_FLAG = '--vxkex';
if (IS_WIN7 && !QUIT_ONLY && !process.argv.includes(VXKEX_FLAG) && fs.existsSync(VXKEX_LOADER)) {
  spawn(VXKEX_LOADER, [process.execPath, ...process.argv.slice(1), VXKEX_FLAG], { detached: true, stdio: 'ignore' }).unref();
  process.exit(0);
}

const PLAYER_URL = 'https://music.apple.com/';
const PARTITION = 'persist:applemusic';
// Looks for the Look menu: the WMP 12 look, or the service's own web player.
const THEMES = { wmp: 'Windows Media Player 12' };

// Apple's web player turns away old Chromium versions, so present as a current Chrome.
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

// Hosts the player window may navigate to (player, Apple ID sign-in, artwork CDN).
const INTERNAL_HOSTS = ['apple.com', 'icloud.com', 'mzstatic.com', 'apple-cloudkit.com'];

// HardwareMediaKeyHandling: we register the media keys ourselves; stop Chromium grabbing them.
// UserAgentClientHint: the Sec-CH-UA headers would still say Chromium 108, contradicting
// USER_AGENT, and Apple's sign-in rejects the mismatch.
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling,UserAgentClientHint');
// Playback is started from the UI window, not by a click inside the hidden player page.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

let uiWindow = null;
let playerWindow = null;
let tray = null;
let quitting = false;
// mode: 'custom' shows our UI with the player hidden; 'web' shows Apple's web player itself.
// service: 'apple' or 'spotify'.
let settings = { mode: 'custom', service: 'apple' };
let lastPlayerStatus = { ready: false, authorized: false };
let spotify = null;
const SERVICES = { apple: 'Apple Music', spotify: 'Spotify' };
let signInTimer = null;
let lastPageMessage = '';

const userData = () => app.getPath('userData');
const logFile = () => path.join(userData(), 'wave7.log');
const stateFile = () => path.join(userData(), 'window-state.json');
const settingsFile = () => path.join(userData(), 'settings.json');
const bridgeSource = fs.readFileSync(path.join(__dirname, 'player-bridge.js'), 'utf8');

function log(...parts) {
  const line = `[${new Date().toISOString()}] ${parts.join(' ')}\n`;
  try { fs.appendFileSync(logFile(), line); } catch (_) { /* logging is best effort */ }
}

function readJson(file, fallback) {
  try { return Object.assign({}, fallback, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch (_) { return fallback; }
}

function writeJson(file, value) {
  try { fs.writeFileSync(file, JSON.stringify(value)); } catch (err) { log('write failed', file, err.message); }
}

// Google's component updater no longer serves Widevine to Chromium 108 on Windows 7,
// so borrow the newest CDM from a Chromium-based browser that is installed alongside.
function cdmSources() {
  const local = process.env.LOCALAPPDATA || '';
  const dirs = ['Supermium', 'Google\\Chrome', 'Thorium', 'Chromium']
    .map((b) => path.join(local, b, 'User Data', 'WidevineCdm'));
  for (const base of [path.join(local, 'Google', 'Chrome', 'Application'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Google', 'Chrome', 'Application')]) {
    try {
      for (const v of fs.readdirSync(base)) dirs.push(path.join(base, v, 'WidevineCdm'));
    } catch (_) { /* not installed */ }
  }
  return dirs;
}

function compareVersions(a, b) {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d;
  }
  return 0;
}

// Returns [{version, dir}] for CDM folders under a WidevineCdm directory that hold this arch's dll.
function findCdms(widevineDir) {
  const arch = process.arch === 'ia32' ? 'win_x86' : 'win_x64';
  const found = [];
  let entries = [];
  try { entries = fs.readdirSync(widevineDir); } catch (_) { return found; }
  for (const name of entries) {
    const dir = path.join(widevineDir, name);
    const dll = path.join(dir, '_platform_specific', arch, 'widevinecdm.dll');
    if (/^\d+(\.\d+)+$/.test(name) && fs.existsSync(path.join(dir, 'manifest.json')) && fs.existsSync(dll)) {
      found.push({ version: name, dir });
    }
  }
  return found.sort((x, y) => compareVersions(y.version, x.version));
}

function importWidevine() {
  const target = path.join(userData(), 'WidevineCdm');
  const installed = findCdms(target)[0];
  const best = cdmSources().flatMap(findCdms).sort((x, y) => compareVersions(y.version, x.version))[0];
  if (!best || (installed && compareVersions(best.version, installed.version) <= 0)) return;
  try {
    fs.cpSync(best.dir, path.join(target, best.version), { recursive: true });
    log('imported widevine', best.version, 'from', best.dir);
  } catch (err) {
    log('widevine import failed:', err.message);
  }
}

// ---- real WMP 12 artwork --------------------------------------------------
// The WMP look can use Windows Media Player's own control images. They are read at run
// time from this PC's wmploc.dll (PNG resources of type 257) and never shipped with the app.

const WMP_ASSET_IDS = [
  4154, 4155, 4156, // prev | play orb | next capsule: pressed, playing, idle
  4162, 4164, // play, pause glyphs
  4160, // glow ring drawn around the orb on hover
  4166, 4167, 4168, 4169, // next blue/grey, previous blue/grey
  4174, 4175, 4176, 4177, // shuffle on/off, repeat on/off
  4179, 4180, // stop blue/grey
  5247, 5248, // speaker, speaker without waves
  5350, 5351, 5352, 5353, // back/forward pair: normal, pressed, hover, disabled
  2164, // the control pill itself (orb bump, separator and volume groove drawn in)
  2102, 2103, 2104, // volume knob: normal, hover, pressed
  4724, 4725, // small-button glass frame: pressed, hover
  4191, // "switch to Now Playing" icon, bottom right
  5244, 5245, 5246, // speaker: muted, low, medium (5247 is high)
  5235, // breadcrumb arrow
  2169, 2171, // seek bar handle: normal, hover
  5321, // Now Playing background
  5335, 5333, 5272, // Now Playing: play all, go to library, play previous list (25x25, white)
  5281, 5282, // Now Playing items: pressed, hover (normal 5280 is empty)
  4190, // Now Playing's library button glyph (ModeSwitcher)
  4200, 4201, 4202, // Now Playing's stop | prev | play | next capsule: normal, pressed, hover
  7805, // its play glow
  7790, 7791, 7792, // its volume split button: normal (arrow), pressed, hover
  4205, 4206, 4207, 4208, // its next / previous glyphs: white, dimmed
  34179, 34180, // its stop: white, grey
  35244, 35245, 35246, 35247, // its speaker: muted, low, medium, high (white)
  'LIBRARY_BACKGROUND7.PNG', // the library's pale-blue background (a JPEG despite the name)
];
let wmpAssets;

// Minimal PE resource reader: returns { id: Buffer } for the wanted IDs (numbers, or
// upper-case names for named resources) of one resource type.
function readDllResources(file, typeId, wanted) {
  const buf = fs.readFileSync(file);
  const pe = buf.readUInt32LE(0x3c);
  if (buf.readUInt32LE(pe) !== 0x4550) throw new Error('not a PE file');
  const coff = pe + 4;
  const sectionCount = buf.readUInt16LE(coff + 2);
  const optSize = buf.readUInt16LE(coff + 16);
  const opt = coff + 20;
  const dataDirs = opt + (buf.readUInt16LE(opt) === 0x20b ? 112 : 96);
  const resourceRva = buf.readUInt32LE(dataDirs + 2 * 8);
  const sections = [];
  for (let i = 0; i < sectionCount; i++) {
    const s = opt + optSize + i * 40;
    sections.push({
      va: buf.readUInt32LE(s + 12),
      size: Math.max(buf.readUInt32LE(s + 8), buf.readUInt32LE(s + 16)),
      raw: buf.readUInt32LE(s + 20),
    });
  }
  const toOffset = (rva) => {
    const s = sections.find((x) => rva >= x.va && rva < x.va + x.size);
    if (!s) throw new Error('bad RVA');
    return rva - s.va + s.raw;
  };
  const base = toOffset(resourceRva);
  const entries = (dir) => {
    const count = buf.readUInt16LE(dir + 12) + buf.readUInt16LE(dir + 14);
    const out = [];
    for (let i = 0; i < count; i++) {
      const e = dir + 16 + i * 8;
      const name = buf.readUInt32LE(e);
      const off = buf.readUInt32LE(e + 4);
      let id = name;
      if (name & 0x80000000) {
        // Named entry: a length-prefixed UTF-16 string inside the resource section.
        const s = base + (name & 0x7fffffff);
        id = buf.toString('utf16le', s + 2, s + 2 + buf.readUInt16LE(s) * 2);
      }
      out.push({ id, isDir: !!(off & 0x80000000), off: off & 0x7fffffff });
    }
    return out;
  };

  const type = entries(base).find((e) => e.id === typeId && e.isDir);
  if (!type) throw new Error('resource type not found');
  const found = {};
  for (const name of entries(base + type.off)) {
    if (!wanted.includes(name.id) || !name.isDir) continue;
    const lang = entries(base + name.off)[0];
    if (!lang || lang.isDir) continue;
    const data = base + lang.off;
    const offset = toOffset(buf.readUInt32LE(data));
    found[name.id] = buf.subarray(offset, offset + buf.readUInt32LE(data + 4));
  }
  return found;
}

// Command-bar glyphs WMP shares with Explorer: { cssName: [dll, resourceType, id] }.
// Type 3 is RT_ICON (an icon image), type 2 is RT_BITMAP.
const SHELL_GLYPHS = {
  'ico-view': ['wmploc.dll', 3, 673], // "View options" (details) icon
  'ico-help': ['wmploc.dll', 3, 1385], // round blue help "?"
  'ico-search': ['ExplorerFrame.dll', 2, 34560], // search box magnifier
  // Navigation pane icons (16px, 32-bit versions).
  'nav-root': ['wmploc.dll', 3, 1167], // library root
  'nav-playlists': ['wmploc.dll', 3, 421],
  'nav-playlist': ['wmploc.dll', 3, 416],
  'nav-music': ['wmploc.dll', 3, 975],
  'nav-artist': ['wmploc.dll', 3, 891],
  'nav-album': ['wmploc.dll', 3, 867],
  'nav-genre': ['wmploc.dll', 3, 939],
  'nav-recent': ['wmploc.dll', 3, 1071],
};

// Wraps icon images (DIBs with their height doubled for the AND mask) in one .ico file.
function dibToIco(...dibs) {
  const head = Buffer.alloc(6 + dibs.length * 16);
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(dibs.length, 4);
  let offset = head.length;
  dibs.forEach((dib, i) => {
    const e = 6 + i * 16;
    const width = dib.readInt32LE(4);
    const height = dib.readInt32LE(8) / 2;
    head.writeUInt8(width >= 256 ? 0 : width, e);
    head.writeUInt8(height >= 256 ? 0 : height, e + 1);
    head.writeUInt16LE(1, e + 4); // planes
    head.writeUInt16LE(dib.readUInt16LE(14), e + 6); // bit count
    head.writeUInt32LE(dib.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += dib.length;
  });
  return Buffer.concat([head, ...dibs]);
}

// ---- WMP artwork, read from this PC ------------------------------------------------
// The WMP look's images, window icon and command-bar glyphs are read at run time from this
// PC's own Windows Media Player 12 (wmploc.dll) and Explorer (ExplorerFrame.dll). None of
// Microsoft's artwork ships with the app, so the WMP look needs WMP 12 installed.

// WMP's own window icon (16, 32 and 48px, 32-bit) as an .ico, from this PC's wmploc.dll.
function readWmpIcon() {
  try {
    const dll = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wmploc.dll');
    const res = readDllResources(dll, 3, [23, 21, 20]);
    if (res[23] && res[21] && res[20]) return dibToIco(res[23], res[21], res[20]);
  } catch (err) {
    log('wmp window icon unavailable:', err.message);
  }
  return null;
}

// The window icon file for the WMP look, written from this PC's WMP (null without WMP 12).
let wmpIconPath;
function wmpWindowIcon() {
  if (wmpIconPath !== undefined) return wmpIconPath;
  wmpIconPath = null;
  const ico = readWmpIcon();
  if (ico) {
    wmpIconPath = path.join(userData(), 'wmp-window.ico');
    fs.writeFileSync(wmpIconPath, ico);
  }
  return wmpIconPath;
}

// Window chrome: the WMP look's window gets WMP's icon. The web player windows (Apple
// Music, Spotify, sign-in) keep the exe's own icon, which is Wave7's (packaging\app.ico),
// so the taskbar shows Wave7 whenever the service's own site is on screen.
async function applyWindowIcon() {
  const icon = wmpWindowIcon();
  if (icon && uiWindow && !uiWindow.isDestroyed()) uiWindow.setIcon(icon);
  // Electron's own menu bar stays hidden (Alt included): the menus are in the command bar.
  if (uiWindow && !uiWindow.isDestroyed()) {
    uiWindow.setAutoHideMenuBar(false);
    uiWindow.setMenuBarVisibility(false);
  }
}

// Turns a 32-bit RT_BITMAP into an icon DIB: doubled height plus an empty AND mask.
function bitmapToIconDib(bmp) {
  const headerSize = bmp.readUInt32LE(0);
  const width = bmp.readInt32LE(4);
  const height = Math.abs(bmp.readInt32LE(8));
  const header = Buffer.from(bmp.subarray(0, headerSize));
  header.writeInt32LE(height * 2, 8);
  header.writeUInt32LE(0, 16); // BI_RGB
  header.writeUInt32LE(0, 20);
  const pixels = bmp.subarray(headerSize, headerSize + width * height * 4);
  const mask = Buffer.alloc(Math.ceil(width / 32) * 4 * height);
  return Buffer.concat([header, pixels, mask]);
}

function loadShellGlyphs(urls) {
  const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  for (const name of Object.keys(SHELL_GLYPHS)) {
    const [dll, type, id] = SHELL_GLYPHS[name];
    try {
      const res = readDllResources(path.join(sys, dll), type, [id])[id];
      if (!res) continue;
      const dib = type === 2 ? bitmapToIconDib(res) : res;
      urls[name] = 'data:image/x-icon;base64,' + dibToIco(dib).toString('base64');
    } catch (err) {
      log('shell glyph', name, 'unavailable:', err.message);
    }
  }
}

// The WMP look's images from this PC's WMP 12. Without it, say so once per start and offer
// the service's own web player instead of a WMP look with no images.
let wmpMissingShown = false;
function loadWmpAssets() {
  if (wmpAssets === undefined) wmpAssets = readWmpAssets();
  if (!wmpAssets && !wmpMissingShown) {
    wmpMissingShown = true;
    dialog.showMessageBox(uiWindow, {
      type: 'warning', title: 'Wave7', buttons: ['Use Web Player', 'OK'], defaultId: 0, cancelId: 1, noLink: true,
      message: 'Windows Media Player 12 wasn’t found on this PC.',
      detail: 'The Windows Media Player look uses Windows Media Player 12’s own images, so it needs it installed. '
        + 'On Windows 10 and 11 it’s the optional feature “Windows Media Player Legacy”; '
        + 'on N editions, install the Media Feature Pack.\n\n'
        + 'Until then you can use the service’s own web player (Organize → Look).',
    }).then(({ response }) => { if (response === 0) setMode('web'); }).catch(() => {});
  }
  return wmpAssets;
}

// { id: dataURL } from this PC's wmploc.dll and ExplorerFrame.dll, or null without WMP 12
// (e.g. Windows N editions, or Wine).
function readWmpAssets() {
  try {
    const dll = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'wmploc.dll');
    const res = readDllResources(dll, 257, WMP_ASSET_IDS);
    const urls = {};
    for (const id of Object.keys(res)) {
      const magic = res[id].readUInt32BE(0);
      const type = magic === 0x89504e47 ? 'png' : (magic >>> 16) === 0xffd8 ? 'jpeg' : null;
      if (type) urls[id] = `data:image/${type};base64,` + res[id].toString('base64');
    }
    const missing = WMP_ASSET_IDS.filter((id) => !urls[id]);
    log('wmp artwork:', Object.keys(urls).length, 'of', WMP_ASSET_IDS.length, 'images found in', dll,
      missing.length ? '- missing: ' + missing.join(', ') : '');
    if (!missing.length) {
      loadShellGlyphs(urls);
      return urls;
    }
  } catch (err) {
    log('wmp artwork unavailable:', err.message);
  }
  return null;
}

function drmStatusText() {
  const status = components.status();
  const lines = Object.keys(status).map((id) => {
    const c = status[id];
    return `${c.title || id}: ${c.status} (version ${c.version || 'none'})`;
  });
  return lines.length ? lines.join('\n') : 'No DRM components registered.';
}

function isInternal(url) {
  try {
    const host = new URL(url).hostname;
    return INTERNAL_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch (_) {
    return false;
  }
}

// ---- player window -------------------------------------------------------

// The hidden page that plays for the chosen service.
function activePlayer() {
  if (settings.service === 'spotify') return spotify && spotify.window && !spotify.window.isDestroyed() ? spotify.window : null;
  return playerWindow;
}

async function callPlayer(method, args) {
  if (method === 'play' || (method === 'control' && args && (args[0] === 'play' || args[0] === 'toggle'))) notePlayAttempt();
  const win = activePlayer();
  const name = SERVICES[settings.service];
  if (!win) throw new Error(`${name} is not running`);
  const js = `window.__wave7
    ? window.__wave7.call(${JSON.stringify(method)}, ${JSON.stringify(args || [])})
    : { ok: false, error: '${name} is still loading' }`;
  const res = await win.webContents.executeJavaScript(js, true);
  if (!res || !res.ok) throw new Error((res && res.error) || 'player call failed');
  return res.value;
}

// Switching service restarts Wave7, so the new service starts from a clean slate (its
// own player window, library and sign-in state) rather than being swapped in live.
function setService(service) {
  if (!SERVICES[service] || service === settings.service) return;
  settings.service = service;
  writeJson(settingsFile(), settings);
  log('service:', service, '- restarting');
  restart();
}

function restart() {
  saveWindowState();
  quitting = true;
  // Without --vxkex, so the new start goes through the VxKex loader again on Windows 7.
  app.relaunch({ args: process.argv.slice(1).filter((a) => a !== VXKEX_FLAG) });
  app.exit(0);
}

// ---- DRM problems that stop songs playing ----
// 'vxkex': Widevine couldn't start (Windows 7 without VxKex). 'license': Apple refused this
// copy (MEDIA_LICENSE) because it isn't signed yet. Every play attempt while one is
// unresolved asks again; a problem noticed on its own (Apple's page checks DRM a few
// seconds after loading) only asks once the user actually presses play.
let drmProblem = null;
let lastPlayAttempt = 0;
let lastDrmPrompt = 0;
let drmPromptOpen = false;

function notePlayAttempt() {
  lastPlayAttempt = Date.now();
  if (drmProblem) promptDrmProblem();
}

function noteDrmProblem(kind) {
  drmProblem = kind;
  // The error answering a play attempt that hasn't been prompted for yet.
  if (Date.now() - lastPlayAttempt < 20000 && lastPlayAttempt > lastDrmPrompt) promptDrmProblem();
}

async function promptDrmProblem() {
  if (drmPromptOpen) return;
  drmPromptOpen = true;
  lastDrmPrompt = Date.now();
  try {
    if (drmProblem === 'vxkex') await vxkexPrompt();
    else if (drmProblem === 'license') await drmSetupPrompt();
  } finally {
    drmPromptOpen = false;
  }
}

// A page reported that Widevine couldn't start. On Windows 7 that means VxKex is missing.
function checkCdmFailure(message) {
  if (IS_WIN7 && /CDM creation failed/i.test(message)) noteDrmProblem('vxkex');
}

async function vxkexPrompt() {
  const installed = fs.existsSync(VXKEX_LOADER);
  const { response } = await dialog.showMessageBox(uiWindow, {
    type: 'warning', title: 'Wave7', buttons: installed ? ['OK'] : ['Get VxKex', 'Not Now'], defaultId: 0, noLink: true,
    message: 'Songs can’t play: Widevine DRM couldn’t start',
    detail: installed
      ? 'VxKex is installed but wasn’t active for Wave7. Quit Wave7 from its tray icon and start it again.'
      : 'On Windows 7, the Widevine module needs VxKex, a free add-on that gives Windows 7 the newer functions it uses. '
        + 'Install VxKex, then restart Wave7: it uses VxKex automatically, no settings needed.',
  });
  if (!installed && response === 0) shell.openExternal('https://github.com/i486/vxkex');
}

// Signs out of the current service by clearing its web player's saved session, then
// restarts so Wave7 comes back at that service's sign-in screen.
async function signOut() {
  const name = SERVICES[settings.service];
  const { response } = await dialog.showMessageBox(uiWindow, {
    type: 'question', title: 'Wave7', buttons: ['Sign Out', 'Cancel'], defaultId: 0, cancelId: 1,
    message: `Sign out of ${name}?`, detail: `You'll need to sign in again to use ${name} in Wave7.`,
  });
  if (response !== 0) return;
  if (settings.service === 'spotify') await spotify.signOut();
  else await session.fromPartition(PARTITION).clearStorageData();
  log('signed out of', name);
  restart();
}

// Songs only play once Wave7.exe carries a production VMP signature, which each user
// makes for their own copy with "Wave7 DRM Setup.cmd" (shipped next to the exe; see
// packaging/). It opens in its own console window.
const DRM_SCRIPT = path.join(path.dirname(process.execPath), 'Wave7 DRM Setup.cmd');
function runDrmSetup() {
  if (!fs.existsSync(DRM_SCRIPT)) {
    dialog.showMessageBox(uiWindow, {
      type: 'warning', title: 'Wave7', message: 'Wave7 DRM Setup is missing',
      detail: `It should be next to Wave7.exe:\n${DRM_SCRIPT}\n\nReinstall Wave7 to get it back.`,
    });
    return;
  }
  shell.openPath(DRM_SCRIPT).then((err) => { if (err) log('DRM setup failed to start:', err); });
}

// Apple's licence server refuses this copy (MEDIA_LICENSE): it hasn't been signed yet.
async function drmSetupPrompt() {
  const { response } = await dialog.showMessageBox(uiWindow, {
    type: 'warning', title: 'Wave7', buttons: ['Run DRM Setup', 'Not Now'], defaultId: 0, cancelId: 1, noLink: true,
    message: 'Songs can’t play until Wave7 is signed for DRM',
    detail: 'Apple Music and Spotify only send songs to apps with a castLabs signature. Wave7 DRM Setup '
      + 'makes one for your copy: it’s free and only needed once. When it’s done, it restarts '
      + 'Wave7 for you so the signature takes effect.',
  });
  if (response === 0) runDrmSetup();
}

// Help > About: a native About box (drawn by native/xmenu.exe) centred on the window, with
// WMP's icon. Falls back to a plain message box.
function showAbout() {
  const name = 'Wave7';
  const description = 'Apple Music and Spotify on Windows 7-11, in the style of Windows Media Player 12.';
  const credit = 'Vibecoded by XMTLXY';
  const url = 'https://github.com/XMTLXY';
  const fallback = () => dialog.showMessageBox(uiWindow, {
    type: 'info', title: `About ${name}`, message: name,
    detail: `Version ${app.getVersion()}\n\n${description}\n\n${credit}\n${url}`,
  }).then(() => null);
  if (!fs.existsSync(MENU_HELPER) || !uiWindow) return fallback();
  const icon = wmpWindowIcon() || '';
  const b = uiWindow.getBounds();
  const scale = screen.getDisplayMatching(b).scaleFactor;
  const rect = [b.x, b.y, b.width, b.height].map((v) => String(Math.round(v * scale)));
  return new Promise((resolve) => {
    const child = spawn(MENU_HELPER, ['--about', ...rect, icon, name, app.getVersion(), description, credit, url], { windowsHide: false });
    child.on('error', () => fallback().then(resolve));
    child.on('close', () => resolve(null));
  });
}

// First launch (until a service has been picked here): ask which service to use, and say
// where to change it later.
async function askForService() {
  const ids = Object.keys(SERVICES);
  const { response } = await dialog.showMessageBox({
    type: 'question', title: 'Welcome to Wave7',
    buttons: ids.map((id) => SERVICES[id]), defaultId: 0, cancelId: 0, noLink: true,
    message: 'Which music service do you want to use?',
    detail: 'You can change this any time from the Stream button in the bar above your music. '
      + 'Wave7 restarts when you switch.\n\n'
      + 'Spotify needs a Premium account to play music here.',
  });
  settings.service = ids[response] || 'apple';
  settings.serviceChosen = true;
  writeJson(settingsFile(), settings);
}

function player(action) {
  callPlayer('control', [action]).catch((e) => log('control', action, 'failed:', e.message));
}

function sendToUi(channel, msg) {
  if (uiWindow && !uiWindow.isDestroyed()) uiWindow.webContents.send(channel, msg);
}

const WEB_TITLES = { apple: 'Apple Music (web player)', spotify: 'Spotify (web player) - Wave7' };

// The web player window of the chosen service.
function webWindow() {
  return settings.service === 'spotify' ? spotify && spotify.ensureWindow() : playerWindow;
}

function showWebPlayer(show) {
  const web = webWindow();
  if (!web) return;
  if (show) { web.show(); web.focus(); } else web.hide();
}

// Sign-in goes through Apple's own web player UI, exactly as in a browser.
function signIn() {
  if (settings.service === 'spotify') { spotify.signIn(uiWindow && uiWindow.getBounds()); return; }
  if (!playerWindow) return;
  playerWindow.setTitle('Sign in to Apple Music - Wave7');
  if (uiWindow) playerWindow.setBounds(uiWindow.getBounds());
  showWebPlayer(true);
  callPlayer('signIn')
    .then((via) => log('sign-in started via', via))
    .catch((e) => log('sign-in start failed:', e.message));
}

function createPlayerWindow() {
  playerWindow = new BrowserWindow({
    width: 1100,
    height: 750,
    show: false,
    title: 'Apple Music (web player)',
    autoHideMenuBar: true,
    webPreferences: {
      partition: PARTITION,
      preload: path.join(__dirname, 'preload-player.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  const wc = playerWindow.webContents;
  wc.setUserAgent(USER_AGENT);

  // Apple ID sign-in opens popups on apple.com; anything else goes to the default browser.
  wc.setWindowOpenHandler(({ url }) => {
    // Popups inherit this window's session and settings, keeping window.opener intact,
    // which Apple's sign-in needs to hand the result back.
    if (isInternal(url)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true } };
    shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('did-create-window', (child) => child.webContents.setUserAgent(USER_AGENT));
  wc.on('will-navigate', (event, url) => {
    if (!isInternal(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  wc.on('dom-ready', () => {
    wc.executeJavaScript(bridgeSource).catch((e) => log('bridge inject failed:', e.message));
  });
  wc.on('did-fail-load', (_e, code, desc, url) => log('player load failed', code, desc, url));
  wc.on('render-process-gone', (_e, details) => {
    log('player renderer gone', details.reason);
    lastPlayerStatus = { ready: false, authorized: false };
    sendToUi('player-event', { type: 'status', data: lastPlayerStatus });
    if (!quitting) wc.reload();
  });
  // Errors only, and not the same one over and over.
  wc.on('console-message', (_e, level, message) => {
    if (level >= 3 && message !== lastPageMessage) {
      lastPageMessage = message;
      log('page:', message);
      checkCdmFailure(message);
    }
  });

  // The player only ever hides; it must stay alive to keep the music going.
  playerWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      playerWindow.hide();
    }
  });
  playerWindow.on('closed', () => { playerWindow = null; });

  playerWindow.loadURL(PLAYER_URL);
}

// ---- UI window -----------------------------------------------------------

function showUi() {
  if (settings.mode === 'web') { showWebPlayer(true); return; }
  if (!uiWindow) return;
  if (uiWindow.isMinimized()) uiWindow.restore();
  uiWindow.show();
  uiWindow.focus();
}

function saveWindowState() {
  if (!uiWindow || uiWindow.isDestroyed()) return;
  // In Now Playing mode the window is temporarily small; keep the library-size window.
  const state = nowPlayingSaved || { bounds: uiWindow.getNormalBounds(), maximized: uiWindow.isMaximized() };
  writeJson(stateFile(), { ...state.bounds, maximized: state.maximized });
}

// WMP's Now Playing mode: the window shrinks to WMP's Now Playing size (a 237x237 content
// area with no title text, measured from WMP 12) at the same top-left corner, and goes
// back to the library size afterwards.
const UI_MIN_SIZE = [760, 460];
let nowPlayingSaved = null;
function setNowPlayingWindow(on) {
  if (!uiWindow || uiWindow.isDestroyed()) return;
  if (on && !nowPlayingSaved) {
    nowPlayingSaved = { bounds: uiWindow.getNormalBounds(), maximized: uiWindow.isMaximized() };
    if (uiWindow.isMaximized()) uiWindow.unmaximize();
    uiWindow.setMinimumSize(200, 200);
    const { x, y } = nowPlayingSaved.bounds;
    uiWindow.setPosition(x, y);
    uiWindow.setContentSize(237, 237);
    uiWindow.setTitle('');
  } else if (!on && nowPlayingSaved) {
    const saved = nowPlayingSaved;
    nowPlayingSaved = null;
    uiWindow.setMinimumSize(...UI_MIN_SIZE);
    uiWindow.setBounds(saved.bounds);
    if (saved.maximized) uiWindow.maximize();
    uiWindow.setTitle(uiWindow.webContents.getTitle());
  }
}

function setMode(mode) {
  if (mode !== 'custom' && mode !== 'web') return;
  settings.mode = mode;
  writeJson(settingsFile(), settings);
  buildMenu();
  const web = webWindow();
  if (!web || !uiWindow) return;
  if (mode === 'web') {
    web.setTitle('Wave7');
    web.setBounds(uiWindow.getBounds());
    uiWindow.hide();
    showWebPlayer(true);
  } else {
    web.setTitle(WEB_TITLES[settings.service]);
    uiWindow.setBounds(web.getBounds());
    showWebPlayer(false);
    showUi();
  }
}

function createUiWindow() {
  const state = readJson(stateFile(), { width: 1100, height: 720, maximized: false });
  uiWindow = new BrowserWindow({
    width: state.width,
    height: state.height,
    x: state.x,
    y: state.y,
    minWidth: UI_MIN_SIZE[0],
    minHeight: UI_MIN_SIZE[1],
    title: 'Wave7',
    show: settings.mode !== 'web',
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload-ui.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  if (state.maximized && settings.mode !== 'web') uiWindow.maximize();

  // The UI is local; any link it opens belongs in the default browser.
  uiWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
  uiWindow.webContents.on('will-navigate', (event) => event.preventDefault());
  // Interface errors go to the log too.
  uiWindow.webContents.on('console-message', (_e, level, message, line, source) => {
    if (level >= 3) log('ui:', message, `(${path.basename(source || '')}:${line})`);
  });

  // Closing hides to the tray so music keeps playing; Quit lives in the tray and the menu.
  uiWindow.on('close', (event) => {
    saveWindowState();
    if (!quitting && tray) {
      event.preventDefault();
      uiWindow.hide();
    }
  });
  uiWindow.on('closed', () => { uiWindow = null; });
  // WMP's Now Playing window has no title text, whatever the page title says.
  uiWindow.on('page-title-updated', (event) => { if (nowPlayingSaved) event.preventDefault(); });
  // Windows 7 greys selections in windows that aren't active; the UI mirrors that.
  uiWindow.on('focus', () => sendToUi('app-event', { type: 'focus', focused: true }));
  uiWindow.on('blur', () => sendToUi('app-event', { type: 'focus', focused: false }));

  uiWindow.loadFile(path.join(__dirname, 'ui', 'index.html'));
}

function buildMenu() {
  // In a web player there is no skin UI to switch back from, so the shown web player keeps
  // a visible menu bar with a one-click way back.
  for (const id of Object.keys(SERVICES)) {
    const w = id === 'spotify' ? spotify && spotify.window : playerWindow;
    if (!w || w.isDestroyed()) continue;
    const show = settings.mode === 'web' && settings.service === id;
    w.setAutoHideMenuBar(!show);
    w.setMenuBarVisibility(show);
  }
  const template = [];
  if (settings.mode === 'web') {
    template.push({ label: '◄ Back to Wave7 Skin', click: () => setMode('custom') });
  }
  template.push(
    { label: '&Service', submenu: serviceItems() },
    {
      label: '&Controls',
      submenu: [
        { label: 'Play / Pause', accelerator: 'Ctrl+Space', click: () => player('toggle') },
        { label: 'Next', accelerator: 'Ctrl+Right', click: () => player('next') },
        { label: 'Previous', accelerator: 'Ctrl+Left', click: () => player('previous') },
        { type: 'separator' },
        { label: 'Quit', accelerator: 'Ctrl+Q', click: () => { quitting = true; app.quit(); } },
      ],
    },
    { label: '&Look', submenu: lookItems() },
    { label: '&View', submenu: zoomItems() },
    { label: '&Help', submenu: helpItems() },
  );
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// Menu contents shared by the app menu (shown in the web player) and the command bar.
function serviceItems() {
  return [
    ...Object.keys(SERVICES).map((id) => ({
      label: SERVICES[id], type: 'radio', checked: settings.service === id, click: () => setService(id),
    })),
    { type: 'separator' },
    { label: `Sign Out of ${SERVICES[settings.service]}…`, click: signOut },
  ];
}

function lookItems() {
  return [
    { label: THEMES.wmp, type: 'radio', checked: settings.mode !== 'web', click: () => setMode('custom') },
    { type: 'separator' },
    {
      label: `${SERVICES[settings.service]} Web Player`, type: 'radio', checked: settings.mode === 'web',
      click: () => setMode('web'),
    },
  ];
}

function zoomItems() {
  return [{ role: 'reload' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'resetZoom' }, { role: 'toggleDevTools' }];
}

function helpItems() {
  return [
    {
      label: 'DRM Status',
      click: () => dialog.showMessageBox(uiWindow, {
        type: 'info', title: 'DRM Status', message: 'Widevine', detail: drmStatusText(),
      }),
    },
    { label: 'Open Log Folder', click: () => shell.openPath(userData()) },
    {
      label: 'Player Developer Tools',
      click: () => playerWindow && playerWindow.webContents.openDevTools({ mode: 'detach' }),
    },
    { label: 'DRM Setup (castLabs Signing)…', click: runDrmSetup },
    { type: 'separator' },
    { label: 'About Wave7', click: showAbout },
  ];
}

// The WMP look's command bar: Organize (Look), Stream (the music service), view options
// (song layout and the View items) and ? (Help), opened under the button at (x, y).
function commandMenu(name, x, y, layout) {
  const toUi = (msg) => () => sendToUi('app-event', msg);
  const template = {
    organize: [
      { label: 'Refresh Library', click: toUi({ type: 'refresh' }) },
      { type: 'separator' },
      { label: 'Look', submenu: lookItems() },
    ],
    stream: serviceItems(),
    view: [
      { label: 'Details (Grouped by Album)', type: 'radio', checked: layout !== 'list', click: toUi({ type: 'layout', layout: 'details' }) },
      { label: 'List', type: 'radio', checked: layout === 'list', click: toUi({ type: 'layout', layout: 'list' }) },
      { type: 'separator' },
      ...zoomItems(),
    ],
    help: helpItems(),
  }[name];
  return template ? showNativeMenu(Menu.buildFromTemplate(template), x, y) : null;
}

// Shows `menu` at (x, y) in the UI window; resolves once it closes. It is shown as a real
// Windows menu by native/xmenu.exe (Electron draws its own, unlike WMP); Electron's menu
// is the fallback if the helper can't run.
const MENU_HELPER = path.join(__dirname, 'native', 'xmenu.exe');
function showNativeMenu(menu, x, y) {
  if (!uiWindow) return null;
  const electronPopup = () => new Promise((resolve) => {
    menu.popup({ window: uiWindow, x: Math.round(x), y: Math.round(y), callback: () => resolve(null) });
  });
  if (!fs.existsSync(MENU_HELPER)) return electronPopup();

  // Flatten the menu into the helper's lines; ids index `items`.
  const items = [];
  const lines = [];
  const walk = (m, depth) => m.items.forEach((it) => {
    if (!it.visible) return;
    if (it.type === 'separator') { lines.push(`${depth}\t0\ts\t`); return; }
    const id = items.push(it);
    const flags = (it.enabled ? '' : 'd') + (it.checked ? 'c' : '') + (it.type === 'radio' ? 'r' : '') + (it.submenu ? 'u' : '');
    const accel = typeof it.accelerator === 'string' ? '\t' + it.accelerator.replace(/CommandOrControl|CmdOrCtrl/g, 'Ctrl') : '';
    lines.push(`${depth}\t${id}\t${flags}\t${it.label}${accel}`);
    if (it.submenu) walk(it.submenu, depth + 1);
  });
  walk(menu, 0);

  const bounds = uiWindow.getContentBounds();
  const scale = screen.getDisplayMatching(bounds).scaleFactor;
  const sx = Math.round((bounds.x + x) * scale);
  const sy = Math.round((bounds.y + y) * scale);
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawn(MENU_HELPER, [String(sx), String(sy)], { windowsHide: true });
    } catch (err) {
      log('menu helper failed:', err.message);
      electronPopup().then(resolve);
      return;
    }
    child.on('error', (err) => {
      log('menu helper failed:', err.message);
      electronPopup().then(resolve);
    });
    child.stdout.on('data', (d) => { out += d; });
    child.on('close', () => {
      const chosen = items[Number(out) - 1];
      if (chosen) chosen.click(undefined, uiWindow, uiWindow.webContents);
      resolve(null);
    });
    child.stdin.end(lines.join('\n'), 'utf8');
  });
}

// The Wave7 icon, shipped as app/icon.ico (the same file the build puts into Wave7.exe).
const APP_ICON = path.join(__dirname, 'icon.ico');

async function createTray() {
  // The .ico itself, so Windows picks its sharp 16px frame; asking Windows for the exe's
  // icon can come back as the generic program icon on Windows 7.
  const icon = fs.existsSync(APP_ICON) ? APP_ICON : await app.getFileIcon(process.execPath, { size: 'small' });
  tray = new Tray(icon);
  tray.setToolTip('Wave7');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Wave7', click: showUi },
    { type: 'separator' },
    { label: 'Play / Pause', click: () => player('toggle') },
    { label: 'Next', click: () => player('next') },
    { label: 'Previous', click: () => player('previous') },
    { type: 'separator' },
    { label: 'Quit', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('click', showUi);
}

function registerMediaKeys() {
  const keys = {
    MediaPlayPause: 'toggle',
    MediaNextTrack: 'next',
    MediaPreviousTrack: 'previous',
    MediaStop: 'stop',
  };
  for (const key of Object.keys(keys)) {
    if (!globalShortcut.register(key, () => player(keys[key]))) {
      log('could not register media key', key);
    }
  }
}

// ---- IPC -----------------------------------------------------------------

ipcMain.handle('player-call', (_e, { method, args }) => callPlayer(method, args).catch((err) => {
  log('player call', method, 'failed:', err.message);
  throw err;
}));

ipcMain.handle('app-call', (_e, { cmd, args }) => {
  switch (cmd) {
    case 'settings': return settings;
    case 'playerStatus': return lastPlayerStatus;
    case 'showWebPlayer': showWebPlayer(args[0] !== false); return null;
    case 'signIn': signIn(); return null;
    case 'setService': setService(args[0]); return settings;
    case 'setMode': setMode(args[0]); return settings;
    case 'commandMenu': return commandMenu(args[0], args[1], args[2], args[3]);
    case 'nowPlaying': setNowPlayingWindow(!!args[0]); return null;
    case 'wmpAssets': return loadWmpAssets();
    default: throw new Error('unknown app command ' + cmd);
  }
});

ipcMain.on('player-event', (event, msg) => {
  // Only the player of the chosen service talks to the UI.
  const active = activePlayer();
  if (!active || event.sender !== active.webContents) return;
  if (msg.type === 'status') {
    log('player status', JSON.stringify(msg.data));
    // Apple's page can report "signed in" and then drop it again a moment later while it
    // finishes the flow, so only act on a status that has held for a few seconds.
    clearTimeout(signInTimer);
    signInTimer = setTimeout(() => {
      const wasAuthorized = lastPlayerStatus.authorized;
      lastPlayerStatus = msg.data;
      sendToUi('player-event', msg);
      if (msg.data.authorized && !wasAuthorized && settings.mode !== 'web') {
        if (settings.service === 'spotify') {
          spotify.hide();
        } else {
          showWebPlayer(false);
          playerWindow.setTitle('Apple Music (web player)');
        }
        showUi();
      }
    }, msg.data.authorized ? 3000 : 0);
    return;
  } else if (msg.type === 'state') {
    if (msg.data.playing) drmProblem = null; // whatever it was, songs play now
    if (tray && msg.data.item) tray.setToolTip(`${msg.data.item.title} - ${msg.data.item.artist}`.slice(0, 127));
  } else if (msg.type === 'error') {
    log('playback error', msg.data.message);
    if (/MEDIA_LICENSE/i.test(msg.data.message)) noteDrmProblem('license');
  } else if (msg.type === 'debug') {
    log('debug:', msg.data.message);
    return;
  }
  sendToUi('player-event', msg);
});

// ---- startup -------------------------------------------------------------

// Windows taskbar identity. The installer stamps the same ID on its shortcuts (setup.cs
// AppUserModelId), so a pinned Wave7 button and the running window share one button.
app.setAppUserModelId('XMTLXY.Wave7');

if (!app.requestSingleInstanceLock()) {
  app.quit();   // a Wave7 is already running: it got our command line ('second-instance')
} else if (QUIT_ONLY) {
  app.quit();   // --quit with no Wave7 running: nothing to do
} else {
  app.on('second-instance', (_event, argv) => {
    const quitAsked = argv.some((a) => a.toLowerCase() === QUIT_FLAG);
    log('second instance:', quitAsked ? 'quit requested' : 'show window');
    if (quitAsked) { quitting = true; app.quit(); } else showUi();
  });

  // Widevine normally arrives through Chromium's component updater; on Windows 7 it has
  // to be imported from another browser before the component system registers it.
  importWidevine();
  settings = readJson(settingsFile(), settings);

  app.whenReady().then(async () => {
    log('starting', `electron ${process.versions.electron}`, `chrome ${process.versions.chrome}`,
      `os ${process.getSystemVersion()}`);
    session.fromPartition(PARTITION).setUserAgent(USER_AGENT);
    if (!settings.serviceChosen) await askForService();

    try {
      await components.whenReady();
      log('widevine ready:', drmStatusText().replace(/\n/g, '; '));
    } catch (err) {
      log('widevine failed:', err && err.message, drmStatusText().replace(/\n/g, '; '));
      dialog.showErrorBox('Wave7',
        'The Widevine DRM module could not be loaded, so Apple Music songs will not play.\n\n' +
        drmStatusText());
    }

    spotify = new SpotifyService({
      log, userAgent: USER_AGENT, quitting: () => quitting, onPageError: checkCdmFailure,
      preload: path.join(__dirname, 'preload-spotify.js'),
    });
    if (settings.service === 'spotify') spotify.ensureWindow();

    createPlayerWindow();
    createUiWindow();
    buildMenu();
    applyWindowIcon();
    if (settings.mode === 'web') {
      const web = webWindow();
      web.setTitle('Wave7');
      web.setBounds(uiWindow.getBounds());
      showWebPlayer(true);
    }
    await createTray();
    registerMediaKeys();
  });

  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => globalShortcut.unregisterAll());
  app.on('window-all-closed', () => app.quit());
}
