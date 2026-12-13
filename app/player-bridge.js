// Injected into music.apple.com's page (main world) by Wave7.
// Wraps the page's own MusicKit instance so the Wave7 UI can browse and play.
// Results go back through executeJavaScript; state changes go out via postMessage,
// which preload-player.js forwards to the main process.
(() => {
  if (window.__wave7) return;

  let mk = null;
  const post = (type, data) => window.postMessage({ __wave7: true, type, data }, location.origin);

  const artUrl = (artwork, size) => (artwork && artwork.url
    ? artwork.url.replace('{w}', size).replace('{h}', size).replace('{f}', 'jpg')
    : null);

  // Flattens an Apple Music API resource into what the UI needs.
  function plain(res) {
    const a = res.attributes || {};
    return {
      id: res.id,
      type: res.type,
      name: a.name || a.title || '',
      artist: a.artistName || a.curatorName || '',
      album: a.albumName || '',
      duration: a.durationInMillis || 0,
      track: a.trackNumber || 0,
      disc: a.discNumber || 0,
      genre: (a.genreNames || [])[0] || '',
      composer: a.composerName || '',
      year: (a.releaseDate || '').slice(0, 4),
      dateAdded: a.dateAdded || '',
      trackCount: a.trackCount || 0,
      artwork: artUrl(a.artwork, 300),
      playable: !!a.playParams,
    };
  }

  async function get(path, params) {
    const res = await mk.api.music(path, params || {});
    return res.data;
  }

  // Follows `next` links until the whole collection is loaded.
  async function getAll(path, params, progressKey) {
    const items = [];
    let offset = 0;
    for (;;) {
      const page = await get(path, Object.assign({ limit: 100, offset }, params));
      items.push(...(page.data || []).map(plain));
      if (progressKey) post('progress', { key: progressKey, count: items.length });
      if (!page.next) break;
      offset = items.length;
    }
    return items;
  }

  function nowPlaying() {
    const it = mk.nowPlayingItem;
    if (!it) return null;
    const a = it.attributes || {};
    return {
      id: it.id,
      title: it.title || a.name || '',
      artist: it.artistName || a.artistName || '',
      album: it.albumName || a.albumName || '',
      artwork: artUrl(a.artwork, 300),
    };
  }

  function snapshot() {
    return {
      playing: !!mk.isPlaying,
      state: mk.playbackState,
      time: mk.currentPlaybackTime || 0,
      duration: mk.currentPlaybackDuration || 0,
      volume: mk.volume,
      shuffle: mk.shuffleMode,
      repeat: mk.repeatMode,
      item: nowPlaying(),
    };
  }

  const api = {
    status: () => ({ ready: !!mk, authorized: !!(mk && mk.isAuthorized), storefront: mk && mk.storefrontId }),
    authorize: () => mk.authorize().then(() => api.status()),

    // Starts sign-in the way a visitor would: press the page's own "Sign In" button
    // (searching shadow roots too). Falls back to MusicKit's authorize popup. Not awaited,
    // because the sign-in flow lasts as long as the user takes.
    signIn() {
      const find = (root) => {
        for (const n of root.querySelectorAll('button, a, [role="button"]')) {
          if (/^sign in$/i.test((n.textContent || '').trim())) return n;
        }
        for (const host of root.querySelectorAll('*')) {
          const hit = host.shadowRoot && find(host.shadowRoot);
          if (hit) return hit;
        }
        return null;
      };
      const button = find(document);
      if (button) {
        button.click();
        return 'page button';
      }
      mk.authorize().catch(() => {});
      return 'musickit authorize';
    },
    state: snapshot,

    library: (kind) => getAll(`/v1/me/library/${kind}`, kind === 'albums' ? { sort: '-dateAdded' } : {}, kind),
    tracks: (kind, id) => getAll(`/v1/me/library/${kind}/${id}/tracks`),
    catalogTracks: (kind, id) => getAll(`/v1/catalog/${mk.storefrontId}/${kind}/${id}/tracks`),
    artistAlbums: (id) => getAll(`/v1/me/library/artists/${id}/albums`),

    async search(term) {
      const [lib, cat] = await Promise.all([
        get('/v1/me/library/search', {
          term, limit: 25, types: 'library-songs,library-albums,library-playlists',
        }).catch(() => null),
        get(`/v1/catalog/${mk.storefrontId}/search`, {
          term, limit: 25, types: 'songs,albums,playlists',
        }).catch(() => null),
      ]);
      const pick = (r, key) => ((r && r.results && r.results[key] && r.results[key].data) || []).map(plain);
      return {
        librarySongs: pick(lib, 'library-songs'),
        libraryAlbums: pick(lib, 'library-albums'),
        libraryPlaylists: pick(lib, 'library-playlists'),
        songs: pick(cat, 'songs'),
        albums: pick(cat, 'albums'),
        playlists: pick(cat, 'playlists'),
      };
    },

    // The play queue, for the WMP list pane.
    queue() {
      const q = mk.queue;
      const items = (q && q.items) || [];
      return {
        position: q ? q.position : -1,
        items: items.slice(0, 500).map((it) => {
          const a = it.attributes || {};
          return {
            title: it.title || a.name || '',
            artist: it.artistName || a.artistName || '',
            duration: it.playbackDuration || a.durationInMillis || 0,
          };
        }),
      };
    },

    jump: (index) => mk.changeToMediaAtIndex(index).then(snapshot),

    // Opens a section of the web player through its own navigation links, so the page
    // (and whatever is playing) is not reloaded.
    goTo(section) {
      const paths = { foryou: ['/listen-now', '/home'], browse: ['/browse', '/new'], radio: ['/radio'] };
      for (const p of paths[section] || []) {
        const link = [...document.querySelectorAll('a[href]')].find((a) => new URL(a.href, location.href).pathname.endsWith(p));
        if (link) { link.click(); return true; }
      }
      return false;
    },

    async createPlaylist(name) {
      const res = await mk.api.music('/v1/me/library/playlists', {}, {
        fetchOptions: { method: 'POST', body: JSON.stringify({ attributes: { name } }) },
      });
      const created = res && res.data && res.data.data && res.data.data[0];
      return created ? plain(created) : null;
    },

    // opts: { album | playlist: id } or { songs: [ids] }, plus optional startWith index.
    async play(opts) {
      const q = {};
      if (opts.album) q.album = opts.album;
      else if (opts.playlist) q.playlist = opts.playlist;
      else q.songs = opts.songs;
      if (opts.startWith) q.startWith = opts.startWith;
      await mk.setQueue(q);
      await mk.play();
      return snapshot();
    },

    async control(action, value) {
      switch (action) {
        case 'toggle': await (mk.isPlaying ? mk.pause() : mk.play()); break;
        case 'play': await mk.play(); break;
        case 'pause': await mk.pause(); break;
        case 'stop': await mk.stop(); break;
        case 'next': await mk.skipToNextItem(); break;
        case 'previous':
          // Like iTunes: restart the song unless we are in its first few seconds.
          if ((mk.currentPlaybackTime || 0) > 3) await mk.seekToTime(0);
          else await mk.skipToPreviousItem();
          break;
        case 'seek': await mk.seekToTime(value); break;
        case 'volume': mk.volume = value; break;
        case 'shuffle': mk.shuffleMode = value ? 1 : 0; break;
        case 'repeat': mk.repeatMode = value; break;
        default: throw new Error('unknown control ' + action);
      }
      return snapshot();
    },
  };

  // Errors cannot cross executeJavaScript intact, so every call resolves to {ok, value|error}.
  window.__wave7 = {
    call(method, args) {
      if (!mk) return Promise.resolve({ ok: false, error: 'Apple Music is still loading' });
      if (!api[method]) return Promise.resolve({ ok: false, error: 'unknown method ' + method });
      return Promise.resolve()
        .then(() => api[method](...(args || [])))
        .then((value) => ({ ok: true, value: JSON.parse(JSON.stringify(value === undefined ? null : value)) }))
        .catch((err) => ({ ok: false, error: String((err && (err.message || err.errorCode)) || err) }));
    },
  };

  function attach(instance) {
    mk = instance;
    const E = window.MusicKit.Events || {};
    const sendState = () => post('state', snapshot());
    let lastTime = 0;
    const on = (name, fn) => { if (name) mk.addEventListener(name, fn); };
    on(E.playbackStateDidChange || 'playbackStateDidChange', sendState);
    on(E.nowPlayingItemDidChange || 'nowPlayingItemDidChange', sendState);
    on(E.playbackVolumeDidChange || 'playbackVolumeDidChange', sendState);
    on(E.shuffleModeDidChange || 'shuffleModeDidChange', sendState);
    on(E.repeatModeDidChange || 'repeatModeDidChange', sendState);
    on(E.playbackTimeDidChange || 'playbackTimeDidChange', () => {
      const now = Date.now();
      if (now - lastTime > 500) { lastTime = now; sendState(); }
    });
    on(E.queueItemsDidChange || 'queueItemsDidChange', () => post('queue', null));
    on(E.queuePositionDidChange || 'queuePositionDidChange', () => post('queue', null));
    on(E.authorizationStatusDidChange || 'authorizationStatusDidChange', () => post('status', api.status()));
    on(E.mediaPlaybackError || 'mediaPlaybackError', (e) => post('error', { message: String((e && (e.message || e.errorCode)) || e) }));
    post('status', api.status());
    sendState();
  }

  const timer = setInterval(() => {
    try {
      const instance = window.MusicKit && window.MusicKit.getInstance();
      if (instance) { clearInterval(timer); attach(instance); }
    } catch (_) { /* MusicKit not configured yet */ }
  }, 300);
})();
