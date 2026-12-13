'use strict';

// Spotify service, run the same way as Apple Music: Spotify's own web player
// (open.spotify.com) in a hidden window. The user signs in on Spotify's site; the page's
// own session drives library access and playback through spotify-bridge.js, which is
// injected into the page and offers the same window.__wave7 interface as the Apple
// Music bridge. Controlling playback this way needs Spotify Premium.

const { BrowserWindow, session, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const PARTITION = 'persist:spotify';
const START_URL = 'https://open.spotify.com/';
const LOGIN_URL = 'https://accounts.spotify.com/login?continue=' + encodeURIComponent(START_URL);
const INTERNAL_HOSTS = ['spotify.com', 'scdn.co', 'spotifycdn.com', 'spotilocal.com'];

function isInternal(url) {
  try {
    const host = new URL(url).hostname;
    return INTERNAL_HOSTS.some((h) => host === h || host.endsWith('.' + h));
  } catch (_) {
    return false;
  }
}

class SpotifyService {
  // opts: { log, userAgent, preload, quitting, onPageError(message), closeQuits(), quit(), zoomLevel() }
  constructor(opts) {
    this.opts = opts;
    this.window = null;
    this.bridgeSource = fs.readFileSync(path.join(__dirname, 'spotify-bridge.js'), 'utf8');
  }

  ensureWindow() {
    if (this.window && !this.window.isDestroyed()) return this.window;
    session.fromPartition(PARTITION).setUserAgent(this.opts.userAgent);
    const win = new BrowserWindow({
      width: 1100, height: 750, show: false, title: 'Spotify (web player) - Wave7', autoHideMenuBar: true,
      webPreferences: {
        partition: PARTITION, preload: this.opts.preload, contextIsolation: true, nodeIntegration: false,
        sandbox: true, backgroundThrottling: false,
      },
    });
    const wc = win.webContents;
    wc.setUserAgent(this.opts.userAgent);
    // Spotify's login can open popups (e.g. "Continue with Apple/Google"); keep Spotify
    // pages in-app and send anything else to the default browser.
    wc.setWindowOpenHandler(({ url }) => {
      if (isInternal(url)) return { action: 'allow', overrideBrowserWindowOptions: { autoHideMenuBar: true } };
      shell.openExternal(url);
      return { action: 'deny' };
    });
    wc.on('dom-ready', () => {
      wc.executeJavaScript(this.bridgeSource).catch((e) => this.opts.log('spotify bridge inject failed:', e.message));
    });
    wc.on('did-fail-load', (_e, code, desc, url) => this.opts.log('spotify load failed', code, desc, url));
    wc.on('console-message', (_e, level, message) => {
      if (level >= 3) {
        this.opts.log('spotify page:', message);
        if (this.opts.onPageError) this.opts.onPageError(message);
      }
    });
    // Like the Apple player, it only hides (it has to stay alive to keep playing), unless it's
    // the shown web player and closing is set to quit Wave7.
    win.on('close', (event) => {
      if (this.opts.quitting()) return;
      event.preventDefault();
      if (this.opts.closeQuits && this.opts.closeQuits()) this.opts.quit(); else win.hide();
    });
    win.on('closed', () => { this.window = null; });
    if (this.opts.zoomLevel) win.webContents.on('did-finish-load', () => win.webContents.setZoomLevel(this.opts.zoomLevel()));
    win.loadURL(START_URL);
    this.window = win;
    return win;
  }

  // Sign-in happens on Spotify's own login page, shown in the player window.
  signIn(bounds) {
    const win = this.ensureWindow();
    win.setTitle('Sign in to Spotify - Wave7');
    if (bounds) win.setBounds(bounds);
    win.show();
    win.focus();
    win.loadURL(LOGIN_URL);
  }

  hide() {
    if (this.window && !this.window.isDestroyed()) {
      this.window.hide();
      this.window.setTitle('Spotify (web player) - Wave7');
    }
  }

  // Signing out clears Spotify's cookies for this app and reloads the player.
  async signOut() {
    await session.fromPartition(PARTITION).clearStorageData();
    if (this.window && !this.window.isDestroyed()) this.window.loadURL(START_URL);
  }
}

module.exports = { SpotifyService };
