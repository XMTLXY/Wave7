// Injected into Spotify's web player (open.spotify.com) by Wave7, like player-bridge.js
// is into Apple's, offering the UI the same window.__wave7 interface.
//
// Spotify throttles the web player's token on its public Web API almost completely, so this
// uses the web player's own internals instead:
//  - its "Platform" services (found through React's internals): PlayerAPI for playback and
//    the queue, PlaybackAPI for volume, LibraryAPI for Liked Songs and the library,
//    PlaylistAPI / RootlistAPI for playlists, and its router.
//  - for album tracks, artist albums and search (which have no Platform service), the
//    page's own GraphQL queries ("pathfinder"), replayed with our own variables.
//    preload-spotify.js notes each query's hash as the page uses it; a query the page
//    hasn't made yet is learned by quietly opening the matching page in the hidden player.
// Results go back through executeJavaScript; events go out via postMessage.
(() => {
  if (window.__wave7) return;

  const PATHFINDER = 'https://api-partner.spotify.com/pathfinder';
  const post = (type, data) => window.postMessage({ __wave7: true, type, data }, location.origin);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---- the web player's Platform -------------------------------------------------

  // Walks up React's component tree from elements on the page until some component holds
  // the Platform object (it has getRegistry() and the get…API() accessors).
  let platform = null;
  function findPlatform() {
    if (platform) return platform;
    const isPlatform = (c) => c && typeof c === 'object' && typeof c.getRegistry === 'function' && typeof c.getHistory === 'function';
    const visited = new Set();
    const look = (o, depth) => {
      if (platform || !o || typeof o !== 'object' || depth > 2 || visited.has(o) || o instanceof Node) return;
      visited.add(o);
      if (isPlatform(o)) { platform = o; return; }
      let keys;
      try { keys = Object.keys(o); } catch (_) { return; }
      if (keys.length > 200) return;
      for (const k of keys) {
        let v;
        try { v = o[k]; } catch (_) { continue; }
        look(v, depth + 1);
      }
    };
    const els = document.querySelectorAll('*');
    const step = Math.max(1, Math.floor(els.length / 400));
    for (let n = 0; n < els.length && !platform; n += step) {
      const key = Object.keys(els[n]).find((k) => k.startsWith('__reactFiber$'));
      for (let f = key && els[n][key], i = 0; f && i < 800 && !platform; f = f.return, i++) {
        if (visited.has(f)) break;
        visited.add(f);
        look(f.memoizedProps, 0);
      }
    }
    return platform;
  }

  const services = {};
  function service(name) {
    if (services[name]) return services[name];
    const p = findPlatform();
    if (!p) throw new Error('Spotify is still loading');
    const reg = p.getRegistry();
    const sym = [...reg._map.keys()].find((s) => s.description === name);
    if (!sym) throw new Error(`Spotify’s ${name} isn’t available`);
    return (services[name] = reg.resolve(sym));
  }
  const player = () => service('PlayerAPI');

  // Opens a page in the hidden player, as clicking a link there would.
  function openPage(path) {
    if (location.pathname !== path) findPlatform().getHistory().push(path);
  }

  // ---- GraphQL queries (albums, artists, search) ------------------------------------

  const ops = () => window.__wave7Ops || {};

  // The first of `names` the page has used; if none yet, open `route` so it does.
  async function learn(names, route) {
    const find = () => names.find((n) => ops()[n]);
    let name = find();
    if (!name && route) {
      openPage(route);
      for (let i = 0; i < 60 && !(name = find()); i++) await sleep(250);
    }
    if (!name) throw new Error('Spotify didn’t load this list (' + names[0] + ')');
    return name;
  }

  async function query(name, variables) {
    if (!window.__wave7Token) throw new Error('Spotify is still loading');
    const op = ops()[name];
    const body = {
      variables: { ...op.variables, ...variables },
      operationName: name,
      extensions: { persistedQuery: { version: 1, sha256Hash: op.hash } },
    };
    const headers = {
      ...(window.__wave7Headers || {}),
      Authorization: 'Bearer ' + window.__wave7Token,
      'Content-Type': 'application/json;charset=UTF-8',
      Accept: 'application/json',
    };
    const res = op.v2
      ? await fetch(PATHFINDER + '/v2/query', { method: 'POST', headers, body: JSON.stringify(body) })
      : await fetch(PATHFINDER + '/v1/query?' + new URLSearchParams({
        operationName: name, variables: JSON.stringify(body.variables), extensions: JSON.stringify(body.extensions),
      }), { headers });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json || !json.data) {
      const why = (json && json.errors && json.errors[0] && json.errors[0].message) || 'error ' + res.status;
      throw new Error(`Spotify (${name}): ${why}`);
    }
    return json;
  }

  // Runs a paged GraphQL query until a page comes back short (or brings nothing new).
  async function allPages(name, variables, pick, limit) {
    const out = [];
    const seen = new Set();
    for (let offset = 0; offset < 20000; offset += limit) {
      const page = pick(await query(name, { ...variables, offset, limit }));
      const fresh = page.filter((x) => !seen.has(x.key));
      fresh.forEach((x) => seen.add(x.key));
      out.push(...fresh);
      if (page.length < limit || !fresh.length) break;
    }
    return out;
  }

  // Spotify reshapes its GraphQL answers now and then, so rather than following exact
  // paths, entities are found by their URIs (spotify:track:…, spotify:album:…): every
  // entity of `kind` under `root`, in order. Other entities are not looked inside (a
  // track's album isn't one of "the albums"), except `through`, the album or artist whose
  // contents are being read.
  const kindOf = (uri) => (typeof uri === 'string' && (uri.match(/^spotify:(track|album|playlist|artist):/) || [])[1]) || null;
  const idOf = (uri) => String(uri || '').split(':').pop();
  function entities(root, kind, through) {
    const out = [];
    const walk = (v, depth) => {
      if (!v || typeof v !== 'object' || depth > 16) return;
      if (Array.isArray(v)) { v.forEach((x) => walk(x, depth + 1)); return; }
      const node = v._uri && v.data && !v.data.uri ? { ...v.data, uri: v._uri } : v;
      const k = kindOf(node.uri);
      if (k && (node.name || node.profile) && node.uri !== through) {
        if (k === kind) out.push({ node, key: node.uri });
        return;
      }
      for (const key of Object.keys(v)) walk(v[key], depth + 1);
    };
    walk(root, 0);
    return out;
  }

  // ---- shaping results for the UI ----------------------------------------------------

  // Picks the smallest image at least 200px wide. Handles both the Platform's
  // [{url, width}] lists and GraphQL's {sources: […]} wrappers.
  function bestImage(list) {
    const all = (list || []).filter((s) => s && s.url);
    const fit = all.filter((s) => !s.width || s.width >= 200).sort((a, b) => (a.width || 0) - (b.width || 0));
    return (fit[0] || all[0] || {}).url || null;
  }
  function art(o, depth = 0) {
    if (!o || typeof o !== 'object' || depth > 5) return null;
    if (Array.isArray(o)) return o[0] && o[0].url ? bestImage(o) : art(o[0], depth + 1);
    if (Array.isArray(o.sources)) return bestImage(o.sources);
    for (const k of ['images', 'coverArt', 'album', 'albumOfTrack', 'visuals', 'avatarImage', 'image', 'items', 'data']) {
      const found = o[k] && art(o[k], depth + 1);
      if (found) return found;
    }
    return null;
  }
  function artistNames(o) {
    const out = [];
    const lists = [o.artists, o.firstArtist, o.otherArtists, o.artist && [o.artist]];
    for (const list of lists) {
      const items = list && (Array.isArray(list) ? list : list.items);
      (items || []).forEach((a) => {
        const p = a && (a.profile || (a.data && a.data.profile));
        const n = (p && p.name) || (a && a.name);
        if (n && !out.includes(n)) out.push(n);
      });
    }
    return out.join(', ');
  }
  const ms = (o) => (o.duration && (o.duration.milliseconds || o.duration.totalMilliseconds))
    || (o.trackDuration && o.trackDuration.totalMilliseconds) || 0;
  const year = (o) => {
    const d = o && (o.date || o.releaseDate);
    if (!d) return '';
    return typeof d === 'string' ? d.slice(0, 4) : String(d.year || String(d.isoString || '').slice(0, 4) || '');
  };

  // Platform track items and GraphQL track nodes both come through here.
  const track = (t, albumCtx) => {
    const al = t.album || t.albumOfTrack || albumCtx || {};
    return {
      id: t.uri, type: 'library-songs', name: t.name, artist: artistNames(t) || artistNames(al), album: al.name || '',
      duration: ms(t), track: t.trackNumber || 0, disc: t.discNumber || 0, genre: '', composer: '',
      year: year(al), dateAdded: t.addedAt || '', artwork: art(al) || art(t),
      playable: t.isPlayable !== false && !(t.playability && t.playability.playable === false),
    };
  };
  const album = (a, type = 'library-albums') => ({
    id: idOf(a.uri), type, name: a.name, artist: artistNames(a), year: year(a), dateAdded: a.addedAt || '',
    trackCount: (a.tracks && (a.tracks.totalCount || a.tracks.total)) || 0, artwork: art(a), playable: true, duration: 0,
  });
  const playlist = (p, type = 'library-playlists') => ({
    id: idOf(p.uri), type, name: p.name,
    artist: (p.owner && p.owner.name) || (p.ownerV2 && p.ownerV2.data && p.ownerV2.data.name) || '',
    artwork: art(p), trackCount: (p.content && p.content.totalCount) || p.totalLength || 0, playable: true, duration: 0,
  });
  const artist = (a) => ({
    id: idOf(a.uri), type: 'library-artists', name: (a.profile && a.profile.name) || a.name, artwork: art(a), playable: true, duration: 0,
  });

  // Pages through a Platform list ({items, totalLength}).
  async function platformPages(load, limit, progressKey) {
    const out = [];
    for (let offset = 0; offset < 50000; offset += limit) {
      const page = await load(offset, limit);
      const items = (page && page.items) || [];
      out.push(...items);
      if (progressKey) post('progress', { key: progressKey, count: out.length });
      if (items.length < limit || (page.totalLength && out.length >= page.totalLength)) break;
    }
    return out;
  }

  // Everything in Your Library (playlists, albums, artists), folders opened up.
  let contentsCache = null;
  async function libraryContents() {
    if (contentsCache && Date.now() - contentsCache.at < 30000) return contentsCache.items;
    const lib = service('LibraryAPI');
    const items = [];
    const folders = [undefined];
    while (folders.length) {
      const folderUri = folders.shift();
      const page = await platformPages((offset, limit) => lib.getContents({ offset, limit, ...(folderUri ? { folderUri } : {}) }), 100);
      for (const it of page) {
        if (it.type === 'folder') folders.push(it.uri);
        else items.push(it);
      }
    }
    contentsCache = { at: Date.now(), items };
    return items;
  }

  // ---- playback state ------------------------------------------------------------

  let volume = 1;
  let lastQueue = [];
  let likedSongs = new Set();

  function snapshot() {
    const s = player().getState() || {};
    const t = s.item;
    const playing = !!t && !s.isPaused;
    let pos = s.positionAsOfTimestamp || 0;
    if (playing && s.timestamp) pos += Math.max(0, Date.now() - s.timestamp);
    const duration = t ? ms(t) || s.duration || 0 : 0;
    return {
      playing,
      state: t ? (playing ? 2 : 3) : 0,
      time: Math.min(pos, duration || pos) / 1000,
      duration: duration / 1000,
      volume,
      shuffle: s.shuffle ? 1 : 0,
      // Spotify: 0 off, 1 context (all), 2 track (one). The UI uses 0 off, 1 one, 2 all.
      repeat: ({ 0: 0, 1: 2, 2: 1 })[s.repeat] || 0,
      item: t ? { id: t.uri, title: t.name, artist: artistNames(t), album: (t.album && t.album.name) || '', artwork: art(t.album) || art(t) } : null,
    };
  }

  async function afterControl() {
    await sleep(300);
    return snapshot();
  }

  // ---- the interface -------------------------------------------------------------

  // A logged-out web player still has a username and token (an anonymous one), so ask the
  // library service, which knows whether the session is anonymous.
  const signedIn = () => {
    if (!findPlatform()) return false;
    try {
      const anonymous = service('LibraryAPI')._isAnonymous;
      if (typeof anonymous === 'boolean') return !anonymous;
    } catch (_) { /* not ready yet */ }
    return window.__wave7Anon === false;
  };
  const status = () => ({ ready: true, authorized: signedIn(), storefront: '', service: 'spotify' });

  const api = {
    status,
    state: snapshot,

    async library(kind) {
      if (kind === 'songs') {
        const lib = service('LibraryAPI');
        const items = await platformPages((offset, limit) => lib.getTracks({ offset, limit }), 200, 'songs');
        const songs = items.filter((t) => t && t.uri).map((t) => track(t));
        likedSongs = new Set(songs.map((s) => s.id));
        return songs;
      }
      const type = { albums: 'album', playlists: 'playlist', artists: 'artist' }[kind];
      if (!type) return [];
      const items = (await libraryContents()).filter((it) => it.type === type);
      return items.map({ album: (a) => album(a), playlist: (p) => playlist(p), artist }[type]);
    },

    async tracks(kind, id) {
      if (kind === 'albums') {
        const uri = 'spotify:album:' + id;
        const name = await learn(['getAlbum'], '/album/' + id);
        let ctx = null;
        const items = await allPages(name, { uri, locale: '' }, (j) => {
          ctx = ctx || j.data.albumUnion;
          return entities(j.data, 'track', uri);
        }, 50);
        return items.map((e) => track(e.node, ctx));
      }
      const uri = 'spotify:playlist:' + id;
      const pl = service('PlaylistAPI');
      const items = await platformPages((offset, limit) => pl.getContents(uri, { offset, limit }), 100);
      return items.filter((t) => t && t.uri && /^spotify:track:/.test(t.uri)).map((t) => track(t));
    },
    catalogTracks(kind, id) { return api.tracks(kind, id); },

    async artistAlbums(id) {
      const uri = 'spotify:artist:' + id;
      const name = await learn(['queryArtistDiscographyAll', 'queryArtistDiscographyAlbums'], `/artist/${id}/discography/all`);
      const items = await allPages(name, { uri, order: 'DATE_DESC' }, (j) => entities(j.data, 'album', uri), 50);
      return items.map((e) => album(e.node, 'albums'));
    },

    async search(term) {
      const name = await learn(['searchDesktop'], '/search/' + encodeURIComponent(term));
      const j = await query(name, { searchTerm: term, offset: 0, limit: 20, numberOfTopResults: 5 });
      const s = j.data.searchV2 || j.data;
      const section = (re) => s[Object.keys(s).find((k) => re.test(k))];
      const uniq = (list) => list.filter((e, i) => list.findIndex((x) => x.key === e.key) === i);
      return {
        librarySongs: [], libraryAlbums: [], libraryPlaylists: [],
        songs: uniq(entities(section(/^tracks/i), 'track')).map((e) => track(e.node)),
        albums: uniq(entities(section(/^albums/i), 'album')).map((e) => album(e.node, 'albums')),
        playlists: uniq(entities(section(/^playlists/i), 'playlist')).map((e) => playlist(e.node, 'playlists')),
      };
    },

    // opts: { album | playlist: id, startWith } or { songs: [track uris] }.
    async play(opts) {
      const origin = { featureIdentifier: 'wave7' };
      if (opts.album || opts.playlist) {
        const uri = `spotify:${opts.album ? 'album' : 'playlist'}:${opts.album || opts.playlist}`;
        await player().play({ uri }, origin, { skipTo: { index: opts.startWith || 0 } });
      } else {
        const first = (opts.songs || [])[0];
        if (!first) return snapshot();
        // Songs from Liked Songs play on through Liked Songs; anything else plays on its own.
        let liked = null;
        try { liked = likedSongs.has(first) && service('LibraryLikedSongsUri'); } catch (_) { /* not available */ }
        if (typeof liked === 'string') await player().play({ uri: liked }, origin, { skipTo: { uri: first } });
        else await player().play({ uri: first }, origin, {});
      }
      return afterControl();
    },

    async control(action, value) {
      const p = player();
      const playing = snapshot().playing;
      switch (action) {
        case 'toggle': await (playing ? p.pause() : p.resume()); break;
        case 'play': if (!playing) await p.resume(); break;
        case 'pause': if (playing) await p.pause(); break;
        case 'stop':
          if (playing) await p.pause();
          await p.seekTo(0);
          break;
        case 'next': await p.skipToNext(); break;
        case 'previous': await p.skipToPrevious(); break;
        case 'seek': await p.seekTo(Math.round(value * 1000)); break;
        case 'volume':
          volume = value;
          await service('PlaybackAPI').setVolume(value);
          break;
        case 'shuffle': await p.setShuffle(!!value); break;
        case 'repeat': await p.setRepeat(({ 0: 0, 1: 2, 2: 1 })[value] || 0); break;
        default: throw new Error('unknown control ' + action);
      }
      return afterControl();
    },

    async queue() {
      const q = (await player().getQueue()) || {};
      lastQueue = [q.current, ...(q.queued || []), ...(q.nextUp || [])].filter((t) => t && t.uri && t.provider !== 'unavailable');
      return {
        position: 0,
        items: lastQueue.map((t) => ({ title: t.name, artist: artistNames(t), duration: ms(t) })),
      };
    },

    async jump(index) {
      const t = lastQueue[index];
      if (t && index > 0) await player().skipTo({ uri: t.uri, uid: t.uid });
      return afterControl();
    },

    async createPlaylist(name) {
      const uri = await service('RootlistAPI').createPlaylist(name, { before: 'start' });
      contentsCache = null;
      return playlist({ uri: typeof uri === 'string' ? uri : (uri && uri.uri) || '', name, owner: { name: findPlatform().username } });
    },

    goTo() { return false; },
  };

  // Errors cannot cross executeJavaScript intact, so every call resolves to {ok, value|error}.
  window.__wave7 = {
    call(method, args) {
      if (!api[method]) return Promise.resolve({ ok: false, error: 'Not available for Spotify' });
      return Promise.resolve()
        .then(() => api[method](...(args || [])))
        .then((value) => ({ ok: true, value: JSON.parse(JSON.stringify(value === undefined ? null : value)) }))
        .catch((err) => {
          post('debug', { message: `${method} failed: ${(err && err.message) || err}` });
          return { ok: false, error: String((err && err.message) || err) };
        });
    },
  };

  // Report sign-in changes, and playback state while something is loaded (every second
  // while playing, and whenever it changes).
  (async () => {
    let lastStatus = null;
    let lastState = '';
    for (let tick = 0; ; tick++) {
      try {
        const st = JSON.stringify(status());
        if (st !== lastStatus) { lastStatus = st; post('status', status()); }
        if (signedIn() && findPlatform()) {
          if (tick % 5 === 0) service('PlaybackAPI').getVolume().then((v) => { if (typeof v === 'number') volume = v; }).catch(() => {});
          const s = snapshot();
          const key = JSON.stringify({ ...s, time: 0 });
          if (key !== lastState || s.playing) { lastState = key; post('state', s); }
        }
      } catch (_) { /* the page is still starting up */ }
      await sleep(1000);
    }
  })();
})();
