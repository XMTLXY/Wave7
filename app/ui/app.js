'use strict';

// Wave7 UI. All Apple Music data and playback go through window.md (preload-ui.js),
// which forwards to player-bridge.js running inside the hidden music.apple.com window.

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'i');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

function fmtTime(seconds) {
  if (!isFinite(seconds) || seconds < 0) seconds = 0;
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

const fmtMs = (ms) => (ms ? fmtTime(ms / 1000) : '');

function fmtTotal(items) {
  const ms = items.reduce((sum, i) => sum + (i.duration || 0), 0);
  const hours = ms / 3600000;
  const span = hours >= 24 ? `${(hours / 24).toFixed(1)} days` : hours >= 1
    ? `${hours.toFixed(1)} hours` : `${Math.round(ms / 60000)} minutes`;
  return `${items.length.toLocaleString()} ${items.length === 1 ? 'song' : 'songs'}, ${span}`;
}

// ---- talking to the player -----------------------------------------------

function cleanError(err) {
  return String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
}

async function call(method, ...args) {
  try {
    return await window.md.call(method, ...args);
  } catch (err) {
    toast(cleanError(err));
    throw err;
  }
}

const control = (action, value) => call('control', action, value).then(applyState).catch(() => {});

// Starts playback and remembers the request, for Now Playing's "Play previous list".
function lastPlay() {
  try { return JSON.parse(localStorage.getItem('lastPlay')); } catch (_) { return null; }
}
function playRequest(opts) {
  try { localStorage.setItem('lastPlay', JSON.stringify(opts)); } catch (_) { /* not remembered */ }
  return call('play', opts).then(applyState).catch(() => {});
}

let toastTimer = null;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 5000);
}

function setStatus(text) { $('#status-text').textContent = text || ''; }

// ---- library cache -------------------------------------------------------

const lib = { songs: null, albums: null, artists: null, playlists: null };
const pending = {};

function loadLibrary(kind) {
  if (lib[kind]) return Promise.resolve(lib[kind]);
  if (!pending[kind]) {
    pending[kind] = call('library', kind)
      .then((items) => {
        if (kind === 'albums') items.sort((a, b) => (b.dateAdded || '').localeCompare(a.dateAdded || ''));
        if (kind === 'artists' || kind === 'playlists') items.sort((a, b) => a.name.localeCompare(b.name));
        lib[kind] = items;
        return items;
      })
      .finally(() => { delete pending[kind]; });
  }
  return pending[kind];
}

// ---- player state / transport --------------------------------------------

let state = { playing: false, time: 0, duration: 0, volume: 1, shuffle: 0, repeat: 0, item: null };
let seeking = false;
let draggingVolume = false;
let activeTable = null;

function isNowPlaying(row) {
  const it = state.item;
  if (!it) return false;
  return row.id === it.id || (row.name === it.title && row.artist === it.artist);
}

function applyState(s) {
  if (!s) return;
  const itemChanged = JSON.stringify(s.item) !== JSON.stringify(state.item);
  state = s;

  const play = $('#btn-play');
  play.replaceChildren(icon(s.playing ? 'pause' : 'play'));
  play.title = s.playing ? 'Pause' : 'Play';
  play.classList.toggle('is-playing', !!s.playing);
  const mute = $('#btn-mute');
  const vol = s.volume == null ? 1 : s.volume;
  mute.classList.toggle('muted', vol === 0);
  const level = vol === 0 ? 0 : vol < 0.34 ? 1 : vol < 0.67 ? 2 : 3;
  mute.classList.remove('lvl0', 'lvl1', 'lvl2', 'lvl3');
  mute.classList.add('lvl' + level);

  if (itemChanged) {
    $('#lcd').classList.toggle('idle', !s.item);
    $('#np-title').textContent = s.item ? s.item.title : 'Wave7';
    $('#np-sub').textContent = s.item ? [s.item.artist, s.item.album].filter(Boolean).join(' — ') : ' ';
    const art = $('#np-art');
    if (s.item && s.item.artwork) {
      const img = el('img');
      img.src = s.item.artwork;
      img.alt = '';
      art.replaceChildren(img);
    } else {
      art.replaceChildren(icon('note'));
    }
    if (activeTable) activeTable.redraw();
  }

  const seek = $('#seek');
  seek.max = String(s.duration || 1);
  if (!seeking) {
    seek.value = String(s.time || 0);
    $('#t-cur').textContent = fmtTime(s.time);
    paintRange(seek);
  }
  $('#t-dur').textContent = s.duration ? '-' + fmtTime(s.duration - (s.time || 0)) : '0:00';
  // WMP shows zero-padded elapsed time ("00:22") beside the controls, and lights them up
  // (blue capsule, glyphs and stop) while something is loaded.
  $('#wmp-time').textContent = s.item ? fmtTime(s.time).padStart(5, '0') : '';
  $('.tp-center').classList.toggle('active', !!s.item);
  if (!draggingVolume) {
    $('#volume').value = String(s.volume == null ? 1 : s.volume);
    paintRange($('#volume'));
  }
  $('#btn-mute').replaceChildren(icon(s.volume === 0 ? 'mute' : 'vol'));
  $('#btn-shuffle').classList.toggle('on', !!s.shuffle);
  $('#btn-repeat').classList.toggle('on', !!s.repeat);
  $('#btn-repeat').classList.toggle('one', s.repeat === 1);
  document.title = s.item ? `${s.item.title} — Wave7` : 'Wave7';
  if (nowPlaying) updateNowPlaying(itemChanged);
}

// ---- WMP Now Playing mode ------------------------------------------------
// The WMP look's bottom-right button shrinks the window into WMP 12's Now Playing view;
// "Go to Library" (or the library button in its control bar) brings the library back.
let nowPlaying = false;

function setNowPlaying(on) {
  if (on === nowPlaying) return;
  nowPlaying = on;
  $('#nowplaying').hidden = !on;
  window.md.app('nowPlaying', on);
  if (on) updateNowPlaying(true);
}

function updateNowPlaying(itemChanged) {
  const np = $('#nowplaying');
  const it = state.item;
  np.classList.toggle('has-item', !!it);
  if (it && itemChanged) {
    const cover = np.querySelector('.np-cover');
    if (it.artwork) {
      const img = el('img');
      img.src = it.artwork;
      img.alt = '';
      cover.replaceChildren(img);
    } else {
      cover.replaceChildren();
    }
    $('#np-big-title').textContent = it.title;
    $('#np-big-sub').textContent = [it.artist, it.album].filter(Boolean).join(' — ');
  }
  const play = np.querySelector('.np-ctl-play');
  play.replaceChildren(icon(state.playing ? 'pause' : 'play'));
  play.title = state.playing ? 'Pause' : 'Play';
  play.classList.toggle('is-playing', !!state.playing);
  np.querySelector('[data-np="previous"]').disabled = !lastPlay();
  // Seek bar and speaker, as in the main control bar.
  const seek = $('#np-seek');
  seek.max = String(state.duration || 1);
  if (!npSeeking) { seek.value = String(state.time || 0); paintRange(seek); }
  const vol = state.volume == null ? 1 : state.volume;
  const mute = np.querySelector('.np-mute');
  mute.classList.remove('lvl0', 'lvl1', 'lvl2', 'lvl3');
  mute.classList.add('lvl' + (vol === 0 ? 0 : vol < 0.34 ? 1 : vol < 0.67 ? 2 : 3));
  const volume = $('#np-volume');
  if (document.activeElement !== volume) volume.value = String(vol);
}
let npSeeking = false;

function wireNowPlaying() {
  $('#nowplaying').addEventListener('click', (e) => {
    const b = e.target.closest('[data-np]');
    if (!b) return;
    const action = b.dataset.np;
    if (action === 'library') setNowPlaying(false);
    else if (action === 'playall') loadLibrary('songs').then((rows) => playFromList(rows, 0)).catch(() => {});
    else if (action === 'previous') { const p = lastPlay(); if (p) playRequest(p); }
    else if (action === 'toggle') control('toggle');
    else if (action === 'prev') control('previous');
    else if (action === 'next') control('next');
    else if (action === 'stop') control('stop');
    else if (action === 'mute') $('#btn-mute').click();
    else if (action === 'volume') $('.np-volpop').hidden = !$('.np-volpop').hidden;
  });
  // Clicking anywhere else closes the volume pop-up.
  document.addEventListener('mousedown', (e) => {
    if (!e.target.closest('.np-volpop, .np-volarrow')) $('.np-volpop').hidden = true;
  });
  const seek = $('#np-seek');
  seek.addEventListener('input', () => { npSeeking = true; paintRange(seek); });
  seek.addEventListener('change', () => { control('seek', Number(seek.value)).finally(() => { npSeeking = false; }); });
  $('#np-volume').addEventListener('input', (e) => control('volume', Number(e.target.value)));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nowPlaying) setNowPlaying(false); });
}

// Range inputs have no native "filled" part; themes paint it from --pct.
function paintRange(input) {
  const max = Number(input.max) || 1;
  input.style.setProperty('--pct', `${(Number(input.value) / max) * 100}%`);
}

let volumeBeforeMute = 1;

function wireTransport() {
  // With nothing queued, Play starts the list on screen, as in WMP and iTunes.
  $('#btn-play').onclick = () => {
    if (!state.item && activeTable && activeTable.playAll) activeTable.playAll();
    else control('toggle');
  };
  $('#btn-stop').onclick = () => control('stop');
  $('#btn-mute').onclick = () => {
    if (state.volume > 0) {
      volumeBeforeMute = state.volume;
      control('volume', 0);
    } else {
      control('volume', volumeBeforeMute || 1);
    }
  };
  $('#btn-next').onclick = () => control('next');
  $('#btn-prev').onclick = () => control('previous');
  $('#btn-shuffle').onclick = () => control('shuffle', !state.shuffle);
  // Off -> all -> one -> off, as in iTunes.
  $('#btn-repeat').onclick = () => control('repeat', ({ 0: 2, 2: 1, 1: 0 })[state.repeat || 0]);

  const seek = $('#seek');
  seek.addEventListener('input', () => {
    seeking = true;
    $('#t-cur').textContent = fmtTime(Number(seek.value));
    paintRange(seek);
  });
  seek.addEventListener('change', () => {
    control('seek', Number(seek.value)).finally(() => { seeking = false; });
  });

  const vol = $('#volume');
  vol.addEventListener('input', () => {
    draggingVolume = true;
    paintRange(vol);
    control('volume', Number(vol.value));
  });
  vol.addEventListener('change', () => { draggingVolume = false; });
}

// ---- song table (virtualised) ---------------------------------------------

const COLUMNS = {
  playing: { label: '', width: '22px', cls: 'c-np', get: (r) => (isNowPlaying(r) ? '♪' : '') },
  index: { label: '#', width: '36px', cls: 'c-num', get: (r, i) => String(i + 1) },
  track: { label: '#', width: '36px', cls: 'c-num', key: 'track', get: (r) => (r.track ? String(r.track) : '') },
  name: { label: 'Name', wmp: 'Title', width: 'minmax(160px, 3fr)', key: 'name', get: (r) => r.name },
  time: { label: 'Time', wmp: 'Length', width: '56px', cls: 'c-time', key: 'duration', get: (r) => fmtMs(r.duration) },
  artist: { label: 'Artist', wmp: 'Contributing artist', width: 'minmax(110px, 2fr)', key: 'artist', get: (r) => r.artist },
  album: { label: 'Album', width: 'minmax(110px, 2fr)', key: 'album', get: (r) => r.album },
  composer: { label: 'Composer', width: 'minmax(100px, 1.6fr)', key: 'composer', get: (r) => r.composer },
  genre: { label: 'Genre', width: 'minmax(70px, 1fr)', key: 'genre', get: (r) => r.genre },
};

const colLabel = (c) => (theme === 'wmp' && c.wmp) || c.label;

function rowHeight() {
  return parseInt(getComputedStyle(document.body).getPropertyValue('--row-h'), 10) || 20;
}

// Builds a song list. `onPlay(rows, index)` starts playback; `static` renders every row
// with no inner scrolling, for short lists inside a scrolling page (search results).
function songTable(items, { columns, onPlay, sortable, isStatic }) {
  const cols = columns.map((c) => COLUMNS[c]);
  const template = cols.map((c) => c.width).join(' ');
  const wrap = el('div', 'songlist' + (isStatic ? ' static' : ''));
  wrap.tabIndex = 0;
  const head = el('div', 'sl-head');
  const body = el('div', 'sl-body');
  const inner = el('div', 'sl-inner');
  body.appendChild(inner);
  head.style.gridTemplateColumns = template;

  let rows = items.slice();
  let sortKey = null;
  let sortDir = 1;
  let selected = -1;

  cols.forEach((c) => {
    const h = el('div', 'sl-cell ' + (c.cls || ''), colLabel(c));
    if (sortable && c.key) {
      h.classList.add('sortable');
      h.onclick = () => {
        sortDir = sortKey === c.key ? -sortDir : 1;
        sortKey = c.key;
        rows.sort((a, b) => {
          const x = a[c.key];
          const y = b[c.key];
          return (typeof x === 'number' ? x - y : String(x).localeCompare(String(y))) * sortDir;
        });
        head.querySelectorAll('.sorted').forEach((n) => n.classList.remove('sorted', 'desc'));
        h.classList.add('sorted');
        h.classList.toggle('desc', sortDir < 0);
        selected = -1;
        draw();
      };
    }
    head.appendChild(h);
  });

  function draw() {
    const h = rowHeight();
    inner.style.height = rows.length * h + 'px';
    let first = 0;
    let last = rows.length;
    if (!isStatic) {
      first = Math.max(0, Math.floor(body.scrollTop / h) - 10);
      last = Math.min(rows.length, Math.ceil((body.scrollTop + body.clientHeight) / h) + 10);
    }
    const frag = document.createDocumentFragment();
    for (let i = first; i < last; i++) {
      const r = rows[i];
      let cls = 'sl-row' + (i % 2 ? ' odd' : '');
      if (i === selected) cls += ' sel';
      if (isNowPlaying(r)) cls += ' playing';
      if (!r.playable) cls += ' unplayable';
      const row = el('div', cls);
      row.style.top = i * h + 'px';
      row.style.gridTemplateColumns = template;
      row.dataset.i = String(i);
      for (const c of cols) row.appendChild(el('div', 'sl-cell ' + (c.cls || ''), c.get(r, i)));
      frag.appendChild(row);
    }
    inner.replaceChildren(frag);
  }

  const rowIndex = (e) => {
    const row = e.target.closest('.sl-row');
    return row ? Number(row.dataset.i) : -1;
  };
  const select = (i) => {
    selected = Math.max(0, Math.min(rows.length - 1, i));
    const h = rowHeight();
    if (!isStatic) {
      if (selected * h < body.scrollTop) body.scrollTop = selected * h;
      else if ((selected + 1) * h > body.scrollTop + body.clientHeight) body.scrollTop = (selected + 1) * h - body.clientHeight;
    }
    draw();
  };

  // A click must not rebuild the rows: the second click of a double-click would land on
  // a new element, and the browser would never fire dblclick.
  const markSelected = () => {
    inner.querySelectorAll('.sl-row').forEach((r) => r.classList.toggle('sel', Number(r.dataset.i) === selected));
  };

  body.addEventListener('scroll', () => requestAnimationFrame(draw));
  inner.addEventListener('mousedown', (e) => { const i = rowIndex(e); if (i >= 0) { selected = i; markSelected(); } });
  inner.addEventListener('dblclick', (e) => { const i = rowIndex(e); if (i >= 0) onPlay(rows, i); });
  wrap.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { select(selected + 1); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { select(selected - 1); e.preventDefault(); }
    else if (e.key === 'Enter' && selected >= 0) onPlay(rows, selected);
  });

  wrap.append(head, body);
  wrap.redraw = draw;
  wrap.rows = () => rows;
  wrap.playAll = () => onPlay(rows, 0);
  requestAnimationFrame(draw);
  return wrap;
}

// Plays a run of songs from a flat list (library, search). Apple caps queue sizes,
// so queue the chosen song and the 99 after it.
function playFromList(rows, i) {
  const ids = rows.slice(i).filter((r) => r.playable).slice(0, 100).map((r) => r.id);
  if (ids.length) playRequest({ songs: ids });
}

// ---- WMP-style album groups ------------------------------------------------
// "All music" in WMP 12: a blue heading per album artist, the album art and details on
// the left, its tracks beside it. Virtualised by group, since libraries can be large.

const GROUP_HEAD_H = 30;
const ART_BLOCK_H = 104;
const GROUP_PAD = 8;
const GROUP_COLS = ['track', 'name', 'time', 'artist', 'composer', 'genre'];

function groupByAlbum(items) {
  const groups = [];
  const byKey = new Map();
  for (const s of items) {
    // Same album name + same artwork image = same album (the size suffix is dropped).
    const key = `${s.album}\u0000${(s.artwork || '').replace(/\/[^/]*$/, '')}`;
    let g = byKey.get(key);
    if (!g) {
      g = { album: s.album || 'Unknown Album', artists: new Set(), genre: s.genre, year: s.year, artwork: s.artwork, tracks: [] };
      byKey.set(key, g);
      groups.push(g);
    }
    g.artists.add(s.artist);
    g.tracks.push(s);
  }
  for (const g of groups) {
    g.artist = g.artists.size > 1 ? 'Various Artists' : [...g.artists][0] || 'Unknown Artist';
    g.tracks.sort((a, b) => (a.disc - b.disc) || (a.track - b.track));
  }
  return groups.sort((a, b) => a.artist.localeCompare(b.artist) || a.album.localeCompare(b.album));
}

// onPlay(groups, groupIndex, trackIndex)
function groupedList(groups, { onPlay }) {
  const cols = GROUP_COLS.map((c) => COLUMNS[c]);
  const trackTemplate = cols.map((c) => c.width).join(' ');
  const wrap = el('div', 'songlist grouped');
  wrap.tabIndex = 0;
  const head = el('div', 'sl-head');
  head.style.gridTemplateColumns = `var(--album-col) ${trackTemplate}`;
  head.appendChild(el('div', 'sl-cell', 'Album'));
  cols.forEach((c) => head.appendChild(el('div', 'sl-cell ' + (c.cls || ''), colLabel(c))));
  const body = el('div', 'sl-body');
  const inner = el('div', 'sl-inner');
  body.appendChild(inner);

  let tops = [];
  let selected = null;

  function layout() {
    const h = rowHeight();
    let y = 0;
    tops = groups.map((g) => {
      const top = y;
      y += GROUP_HEAD_H + Math.max(ART_BLOCK_H, g.tracks.length * h) + GROUP_PAD;
      return top;
    });
    inner.style.height = y + 'px';
  }

  function firstGroupAt(y) {
    let lo = 0;
    let hi = tops.length - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid] <= y) { ans = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return ans;
  }

  function draw() {
    const h = rowHeight();
    const bottom = body.scrollTop + body.clientHeight + 300;
    const frag = document.createDocumentFragment();
    for (let gi = Math.max(0, firstGroupAt(body.scrollTop) - 1); gi < groups.length && tops[gi] < bottom; gi++) {
      const g = groups[gi];
      const box = el('div', 'grp');
      box.style.top = tops[gi] + 'px';
      const gh = el('div', 'grp-head');
      gh.appendChild(el('span', 'grp-title', g.artist));
      box.appendChild(gh);

      const gb = el('div', 'grp-body');
      const info = el('div', 'grp-info');
      if (g.artwork) {
        const img = el('img');
        img.src = g.artwork;
        img.alt = '';
        info.appendChild(img);
      } else {
        info.appendChild(el('div', 'ph', g.album.charAt(0).toUpperCase()));
      }
      const lines = el('div', 'grp-lines');
      [g.album, g.artist, g.genre, g.year].filter(Boolean).forEach((t) => lines.appendChild(el('div', 'grp-line', t)));
      info.appendChild(lines);
      gb.appendChild(info);

      const rows = el('div', 'grp-rows');
      rows.style.height = g.tracks.length * h + 'px';
      g.tracks.forEach((r, ti) => {
        let cls = 'sl-row';
        if (selected && selected.g === gi && selected.t === ti) cls += ' sel';
        if (isNowPlaying(r)) cls += ' playing';
        if (!r.playable) cls += ' unplayable';
        const row = el('div', cls);
        row.style.top = ti * h + 'px';
        row.style.gridTemplateColumns = trackTemplate;
        row.dataset.g = String(gi);
        row.dataset.t = String(ti);
        cols.forEach((c) => row.appendChild(el('div', 'sl-cell ' + (c.cls || ''), c.get(r, ti))));
        rows.appendChild(row);
      });
      gb.appendChild(rows);
      box.appendChild(gb);
      frag.appendChild(box);
    }
    inner.replaceChildren(frag);
  }

  const pick = (e) => {
    const row = e.target.closest('.sl-row');
    return row ? { g: Number(row.dataset.g), t: Number(row.dataset.t) } : null;
  };
  // Re-mark rather than redraw on click, or dblclick never fires (see songTable).
  const markSelected = () => {
    inner.querySelectorAll('.sl-row').forEach((r) => {
      r.classList.toggle('sel', !!selected && Number(r.dataset.g) === selected.g && Number(r.dataset.t) === selected.t);
    });
  };
  inner.addEventListener('mousedown', (e) => { const p = pick(e); if (p) { selected = p; markSelected(); } });
  inner.addEventListener('dblclick', (e) => { const p = pick(e); if (p) onPlay(groups, p.g, p.t); });
  wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter' && selected) onPlay(groups, selected.g, selected.t); });
  body.addEventListener('scroll', () => requestAnimationFrame(draw));

  wrap.append(head, body);
  wrap.redraw = () => { layout(); draw(); };
  wrap.playAll = () => { if (groups.length) onPlay(groups, 0, 0); };
  requestAnimationFrame(wrap.redraw);
  return wrap;
}

// Queues the chosen track and the ones after it, across album boundaries.
function playFromGroups(groups, gi, ti) {
  const flat = [];
  for (let g = gi; g < groups.length && flat.length < 100; g++) {
    const tracks = groups[g].tracks;
    for (let t = g === gi ? ti : 0; t < tracks.length && flat.length < 100; t++) flat.push(tracks[t]);
  }
  playFromList(flat, 0);
}

// ---- grids ---------------------------------------------------------------

function grid(items, { onOpen, sub, round }) {
  const g = el('div', 'grid');
  for (const it of items) {
    const card = el('div', 'card' + (round ? ' round' : ''));
    card.tabIndex = 0;
    if (it.artwork) {
      const img = el('img');
      img.loading = 'lazy';
      img.src = it.artwork;
      img.alt = '';
      card.appendChild(img);
    } else {
      card.appendChild(el('div', 'ph', (it.name || '?').trim().charAt(0).toUpperCase()));
    }
    card.appendChild(el('div', 't1', it.name));
    if (sub) card.appendChild(el('div', 't2', sub(it)));
    card.onclick = () => onOpen(it);
    card.onkeydown = (e) => { if (e.key === 'Enter') onOpen(it); };
    g.appendChild(card);
  }
  return g;
}

// ---- views & navigation --------------------------------------------------

const navHistory = [];
let navHistoryPos = -1;
let viewToken = 0;

function navigate(view, push = true) {
  if (push) {
    navHistory.splice(navHistoryPos + 1);
    navHistory.push(view);
    navHistoryPos = navHistory.length - 1;
  }
  $('#btn-back').disabled = navHistoryPos <= 0;
  $('#btn-fwd').disabled = navHistoryPos >= navHistory.length - 1;
  document.querySelectorAll('.sb-item').forEach((a) => {
    a.classList.toggle('active', a.dataset.view === view.type || (!!a.dataset.id && a.dataset.id === view.id));
  });
  // In WMP the "Music" tree node itself is All music.
  document.querySelectorAll('.sb-head[data-view-wmp]').forEach((h) => {
    h.classList.toggle('active', theme === 'wmp' && h.dataset.viewWmp === view.type);
  });
  render(view);
}

function goBack() { if (navHistoryPos > 0) navigate(navHistory[--navHistoryPos], false); }
function goForward() { if (navHistoryPos < navHistory.length - 1) navigate(navHistory[++navHistoryPos], false); }

function setHead({ title, sub, art, actions, crumbs }) {
  $('#view-title').textContent = title || '';
  $('#view-sub').textContent = sub || '';
  const artBox = $('#view-art');
  artBox.replaceChildren();
  artBox.hidden = !art;
  if (art) {
    const img = el('img');
    img.src = art;
    img.alt = '';
    artBox.appendChild(img);
  }
  // Actions sit in the view header (iTunes) and in the command bar (WMP).
  for (const box of [$('#view-actions'), $('#cmd-actions')]) {
    box.replaceChildren();
    for (const a of actions || []) {
      const b = el('button', box.id === 'cmd-actions' ? 'cmd-btn' : 'act-btn', a.label);
      b.onclick = a.run;
      box.appendChild(b);
    }
  }
  // Breadcrumb: every crumb but the last opens its view, as in WMP's address bar.
  const crumbViews = {
    Library: 'songs', Music: 'songs', 'All music': 'songs', Album: 'albums', Artist: 'artists',
    Genre: 'genres', 'Recently added': 'recent',
  };
  const bc = $('#breadcrumb');
  bc.replaceChildren();
  const all = ['Library'].concat(crumbs || [title]);
  all.forEach((c, i) => {
    if (i) bc.appendChild(el('span', 'bc-sep', '▸'));
    const item = el('span', 'bc-item', c);
    if (i < all.length - 1 && crumbViews[c]) {
      item.classList.add('link');
      item.onclick = () => navigate({ type: crumbViews[c] });
    }
    bc.appendChild(item);
  });
}

function setBody(node, isList) {
  const body = $('#view-body');
  body.classList.toggle('has-list', !!isList);
  body.replaceChildren(node);
  body.scrollTop = 0;
  activeTable = isList ? node : null;
}

function loadingBody(text) {
  setBody(el('div', 'empty', text));
}

// WMP's "View options": Details groups songs by album; List is the flat table.
let songLayout = 'details';
try { songLayout = localStorage.getItem('songLayout') || 'details'; } catch (_) { /* storage unavailable */ }

function songsBody(songs) {
  if (theme === 'wmp' && songLayout === 'details') return groupedList(groupByAlbum(songs), { onPlay: playFromGroups });
  return songTable(songs, {
    columns: ['playing', 'name', 'time', 'artist', 'album', 'genre'], sortable: true, onPlay: playFromList,
  });
}

// Genres from the song library, each with its songs and the first artwork found.
function genresOf(songs) {
  const map = new Map();
  for (const s of songs) {
    const name = s.genre || 'Unknown Genre';
    if (!map.has(name)) map.set(name, { name, songs: [], artwork: null });
    const g = map.get(name);
    g.songs.push(s);
    if (!g.artwork && s.artwork) g.artwork = s.artwork;
  }
  return [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
}

async function render(view) {
  const token = ++viewToken;
  const stale = () => token !== viewToken;
  try {
    switch (view.type) {
      case 'songs': {
        setHead({ title: 'Songs', crumbs: ['Music', 'All music'] });
        loadingBody('Loading your songs…');
        const songs = await loadLibrary('songs');
        if (stale()) return;
        setHead({ title: 'Songs', sub: fmtTotal(songs), crumbs: ['Music', 'All music'],
          actions: [{ label: 'Shuffle All', run: () => shuffleList(songs) }] });
        setBody(songsBody(songs), true);
        setStatus(fmtTotal(songs));
        break;
      }
      case 'genres': {
        setHead({ title: 'Genres', crumbs: ['Music', 'Genre'] });
        loadingBody('Loading your songs…');
        const songs = await loadLibrary('songs');
        if (stale()) return;
        const genres = genresOf(songs);
        setHead({ title: 'Genres', sub: `${genres.length} genres`, crumbs: ['Music', 'Genre'] });
        setBody(grid(genres, {
          sub: (g) => `${g.songs.length.toLocaleString()} songs`,
          onOpen: (g) => navigate({ type: 'genre', id: g.name }),
        }));
        setStatus(`${genres.length} genres`);
        break;
      }
      case 'genre': {
        setHead({ title: view.id, crumbs: ['Music', 'Genre', view.id] });
        const songs = (await loadLibrary('songs')).filter((s) => (s.genre || 'Unknown Genre') === view.id);
        if (stale()) return;
        setHead({ title: view.id, sub: fmtTotal(songs), crumbs: ['Music', 'Genre', view.id],
          actions: [{ label: 'Shuffle', run: () => shuffleList(songs) }] });
        setBody(songsBody(songs), true);
        setStatus(fmtTotal(songs));
        break;
      }
      case 'albums':
      case 'recent': {
        const recent = view.type === 'recent';
        const title = recent ? 'Recently Added' : 'Albums';
        const crumbs = ['Music', recent ? 'Recently added' : 'Album'];
        setHead({ title, crumbs });
        loadingBody('Loading your albums…');
        let albums = await loadLibrary('albums');
        if (stale()) return;
        if (recent) albums = albums.slice(0, 60);
        else albums = albums.slice().sort((a, b) => a.name.localeCompare(b.name));
        setHead({ title, sub: `${albums.length.toLocaleString()} albums`, crumbs });
        setBody(grid(albums, { sub: (a) => a.artist, onOpen: (a) => navigate({ type: 'album', id: a.id, data: a }) }));
        setStatus(`${lib.albums.length.toLocaleString()} albums`);
        break;
      }
      case 'artists': {
        setHead({ title: 'Artists', crumbs: ['Music', 'Artist'] });
        loadingBody('Loading your artists…');
        const artists = await loadLibrary('artists');
        if (stale()) return;
        setHead({ title: 'Artists', sub: `${artists.length.toLocaleString()} artists`, crumbs: ['Music', 'Artist'] });
        setBody(grid(artists, { round: true, onOpen: (a) => navigate({ type: 'artist', id: a.id, data: a }) }));
        setStatus(`${artists.length.toLocaleString()} artists`);
        break;
      }
      case 'artist': {
        const a = view.data;
        setHead({ title: a.name, crumbs: ['Music', 'Artist', a.name] });
        loadingBody('Loading albums…');
        const albums = await call('artistAlbums', a.id);
        if (stale()) return;
        setHead({ title: a.name, sub: `${albums.length} albums`, crumbs: ['Music', 'Artist', a.name] });
        setBody(grid(albums, { sub: (x) => x.year, onOpen: (x) => navigate({ type: 'album', id: x.id, data: x }) }));
        break;
      }
      case 'album':
      case 'playlist': {
        const c = view.data;
        const kind = view.type === 'album' ? 'albums' : 'playlists';
        const isLibrary = c.type.startsWith('library-');
        const crumbs = view.type === 'album' ? ['Music', 'Album', c.name] : ['Playlists', c.name];
        setHead({ title: c.name, sub: c.artist, art: c.artwork, crumbs });
        loadingBody('Loading tracks…');
        const tracks = await call(isLibrary ? 'tracks' : 'catalogTracks', kind, c.id);
        if (stale()) return;
        const playAt = (rows, i) => playRequest({ [view.type]: c.id, startWith: i });
        setHead({
          title: c.name,
          sub: [c.artist, c.year, fmtTotal(tracks)].filter(Boolean).join(' · '),
          art: c.artwork,
          crumbs,
          actions: [
            { label: 'Play', run: () => control('shuffle', false).then(() => playAt(tracks, 0)) },
            { label: 'Shuffle', run: () => control('shuffle', true).then(() => playAt(tracks, 0)) },
          ],
        });
        if (theme === 'wmp' && view.type === 'album') {
          // One album group, as WMP shows an opened album.
          const group = { album: c.name, artist: c.artist, genre: (tracks[0] || {}).genre, year: c.year, artwork: c.artwork, tracks };
          setBody(groupedList([group], { onPlay: (_g, _gi, ti) => playAt(tracks, ti) }), true);
        } else {
          const columns = view.type === 'album'
            ? ['playing', 'track', 'name', 'time', 'artist']
            : ['playing', 'index', 'name', 'time', 'artist', 'album'];
          setBody(songTable(tracks, { columns, onPlay: playAt }), true);
        }
        setStatus(fmtTotal(tracks));
        break;
      }
      case 'search':
        await renderSearch(view.term, stale);
        break;
      default:
        break;
    }
  } catch (err) {
    if (!stale()) setBody(el('div', 'empty', 'Could not load this: ' + cleanError(err)));
  }
}

function shuffleList(songs) {
  const playable = songs.filter((s) => s.playable);
  for (let i = playable.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [playable[i], playable[j]] = [playable[j], playable[i]];
  }
  playFromList(playable, 0);
}

async function renderSearch(term, stale) {
  setHead({ title: `Search: ${term}`, crumbs: ['Search', term] });
  loadingBody('Searching…');
  const r = await call('search', term);
  if (stale()) return;
  const page = el('div', 'search-page');
  const section = (title, node) => {
    page.appendChild(el('h2', 'section-title', title));
    page.appendChild(node);
  };
  const openContainer = (type) => (x) => navigate({ type, id: x.id, data: x });
  const songCols = ['playing', 'name', 'time', 'artist', 'album'];

  if (r.librarySongs.length) section('Songs in Your Library', songTable(r.librarySongs, { columns: songCols, onPlay: playFromList, isStatic: true }));
  if (r.libraryAlbums.length) section('Albums in Your Library', grid(r.libraryAlbums, { sub: (a) => a.artist, onOpen: openContainer('album') }));
  if (r.libraryPlaylists.length) section('Your Playlists', grid(r.libraryPlaylists, { onOpen: openContainer('playlist') }));
  if (r.songs.length) section('Apple Music — Songs', songTable(r.songs, { columns: songCols, onPlay: playFromList, isStatic: true }));
  if (r.albums.length) section('Apple Music — Albums', grid(r.albums, { sub: (a) => a.artist, onOpen: openContainer('album') }));
  if (r.playlists.length) section('Apple Music — Playlists', grid(r.playlists, { sub: (p) => p.artist, onOpen: openContainer('playlist') }));
  if (!page.children.length) page.appendChild(el('div', 'empty', `No results for "${term}".`));

  setHead({ title: `Search: ${term}`, crumbs: ['Search', term] });
  setBody(page);
  // Static tables inside the page still need redrawing when the song changes.
  activeTable = { redraw: () => page.querySelectorAll('.songlist').forEach((t) => t.redraw()) };
  setStatus('');
}

async function loadPlaylists() {
  const box = $('#sb-playlists');
  try {
    const lists = await loadLibrary('playlists');
    box.replaceChildren();
    for (const p of lists) {
      const a = el('a', 'sb-item pl');
      a.append(icon('playlist'), el('span', null, p.name));
      a.dataset.id = p.id;
      a.title = p.name;
      a.onclick = () => navigate({ type: 'playlist', id: p.id, data: p });
      box.appendChild(a);
    }
  } catch (_) {
    box.replaceChildren(el('div', 'sb-note', 'Could not load playlists'));
  }
}

// ---- themes --------------------------------------------------------------

// The Windows Media Player 12 look is the only one. `theme` stays so layout code can
// still ask which look is on.
const theme = 'wmp';

function applyTheme() {
  document.body.classList.add('theme-wmp');
  document.body.classList.toggle('wmp-real', wmpArtworkLoaded);
  loadWmpArtwork();
  $('#search-slot-wmp').appendChild($('#search-box'));
  if (activeTable) requestAnimationFrame(() => activeTable.redraw());
}

// Real WMP 12 control images, read by the main process from this PC's wmploc.dll.
// Exposed to the stylesheet as --wmp-<id>; body.wmp-real switches the CSS over to them.
let wmpArtworkRequested = false;
let wmpArtworkLoaded = false;
async function loadWmpArtwork() {
  if (wmpArtworkRequested) return;
  wmpArtworkRequested = true;
  const assets = await window.md.app('wmpAssets').catch(() => null);
  if (!assets) return;
  for (const id of Object.keys(assets)) {
    // Named resources ("LIBRARY_BACKGROUND7.PNG") become --wmp-LIBRARY_BACKGROUND7_PNG.
    document.documentElement.style.setProperty(`--wmp-${id.replace(/[^A-Za-z0-9_-]/g, '_')}`, `url("${assets[id]}")`);
  }
  wmpArtworkLoaded = true;
  document.body.classList.add('wmp-real');
}

function refreshLibrary() {
  for (const k of Object.keys(lib)) lib[k] = null;
  loadPlaylists();
  if (navHistoryPos >= 0) navigate(navHistory[navHistoryPos], false);
}

function setSongLayout(layout) {
  songLayout = layout;
  try { localStorage.setItem('songLayout', songLayout); } catch (_) { /* not persisted */ }
  if (navHistoryPos >= 0) navigate(navHistory[navHistoryPos], false);
}

// Organize, view options and ? in the command bar: native Windows menus from the main
// process, opened under the button (which stays pressed while the menu is open).
async function openCommandMenu(button, name) {
  const r = button.getBoundingClientRect();
  button.classList.add('open');
  try {
    await window.md.app('commandMenu', name, r.left, r.bottom, songLayout);
  } finally {
    button.classList.remove('open');
  }
}

// ---- WMP list pane (the "Play" tab): the current queue ---------------------

function listPaneOpen() { return !$('#listpane').hidden; }

function toggleListPane() {
  const pane = $('#listpane');
  pane.hidden = !pane.hidden;
  $('#tab-play').classList.toggle('on', !pane.hidden);
  if (!pane.hidden) refreshListPane();
  if (activeTable) requestAnimationFrame(() => activeTable.redraw());
}

async function refreshListPane() {
  if (!listPaneOpen()) return;
  let q;
  try { q = await window.md.call('queue'); } catch (_) { return; }
  const list = $('#lp-list');
  list.replaceChildren();
  q.items.forEach((it, i) => {
    const row = el('div', 'lp-row' + (i === q.position ? ' current' : ''));
    row.append(el('span', 'lp-name', it.title), el('span', 'lp-time', fmtMs(it.duration)));
    row.title = `${it.title} — ${it.artist}`;
    row.ondblclick = () => call('jump', i).then(applyState).catch(() => {});
    list.appendChild(row);
  });
  if (!q.items.length) list.appendChild(el('div', 'lp-empty', 'Double-click a song to start a list.'));
  const ms = q.items.reduce((sum, it) => sum + (it.duration || 0), 0);
  $('#lp-sub').textContent = q.items.length ? `${q.items.length} items, ${fmtTime(ms / 1000)}` : '';
  const cur = list.querySelector('.current');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

// ---- Create playlist: an editable "Untitled playlist" entry, as in WMP -----

function startCreatePlaylist() {
  const box = $('#sb-playlists');
  $('#sb-playlists').hidden = false;
  const input = el('input', 'sb-newpl');
  input.value = 'Untitled playlist';
  box.prepend(input);
  input.focus();
  input.select();
  let done = false;
  const finish = async (save) => {
    if (done) return;
    done = true;
    const name = input.value.trim();
    input.remove();
    if (!save || !name) return;
    try {
      await call('createPlaylist', name);
      lib.playlists = null;
      await loadPlaylists();
      toast(`Created playlist "${name}"`);
    } catch (_) { /* call() already showed the error */ }
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    else if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

// ---- sign-in overlay -----------------------------------------------------

let started = false;
let service = 'apple';
const SERVICE_NAMES = { apple: 'Apple Music', spotify: 'Spotify' };

const OVERLAY_TEXT = {
  apple: {
    signin: 'Click Sign In, then use the Sign In button in the Apple Music window that opens. '
      + 'It closes by itself once you are signed in.',
  },
  spotify: {
    signin: 'Click Sign In, then log in on the Spotify page that opens. It closes by itself once you are '
      + 'signed in. Playing music in Wave7 needs Spotify Premium.',
  },
};

const otherService = () => (service === 'spotify' ? 'apple' : 'spotify');

// kind: 'none' | 'loading' | 'signin'
function showOverlay(kind) {
  const ov = $('#overlay');
  if (kind === 'none') { ov.hidden = true; return; }
  ov.hidden = false;
  const name = SERVICE_NAMES[service];
  $('#ov-spinner').hidden = kind !== 'loading';
  $('#ov-signin').hidden = kind !== 'signin';
  $('#ov-switch').hidden = kind === 'loading';
  $('#ov-switch').textContent = `Use ${SERVICE_NAMES[otherService()]} instead`;
  $('#ov-title').textContent = kind === 'loading' ? `Connecting to ${name}…` : `Sign in to ${name}`;
  $('#ov-text').textContent = kind === 'loading' ? `Loading the ${name} player.` : OVERLAY_TEXT[service].signin;
}

function onStatus(s) {
  if (!s || !s.ready) { showOverlay('loading'); return; }
  if (!s.authorized) { showOverlay('signin'); return; }
  showOverlay('none');
  if (!started) {
    started = true;
    loadPlaylists();
    navigate({ type: 'songs' });
    call('state').then(applyState).catch(() => {});
  }
}

// ---- startup -------------------------------------------------------------

async function main() {
  wireTransport();
  $('#btn-back').onclick = goBack;
  $('#btn-fwd').onclick = goForward;
  document.addEventListener('mouseup', (e) => {
    if (e.button === 3) goBack();
    if (e.button === 4) goForward();
  });
  document.querySelectorAll('.sb-item[data-view]').forEach((a) => {
    a.onclick = () => navigate({ type: a.dataset.view });
  });
  $('.sb-head[data-view-wmp]').onclick = () => navigate({ type: 'songs' });

  $('#cmd-organize').onclick = (e) => openCommandMenu(e.currentTarget, 'organize');
  $('#cmd-stream').onclick = (e) => openCommandMenu(e.currentTarget, 'stream');
  $('#cmd-view').onclick = (e) => openCommandMenu(e.currentTarget, 'view');
  $('#cmd-help').onclick = (e) => openCommandMenu(e.currentTarget, 'help');
  $('#cmd-newpl').onclick = startCreatePlaylist;
  $('#tab-play').onclick = toggleListPane;
  $('#btn-np-switch').onclick = () => setNowPlaying(true);
  wireNowPlaying();
  window.md.app('nowPlaying', false); // after a reload, the window is back to library size
  $('#sb-pls-head').onclick = () => {
    const box = $('#sb-playlists');
    box.hidden = !box.hidden;
    $('#sb-pls-head').classList.toggle('collapsed', box.hidden);
  };
  $('#search').addEventListener('keydown', (e) => {
    const term = e.target.value.trim();
    if (e.key === 'Enter' && term) navigate({ type: 'search', term });
  });
  $('#ov-signin').onclick = () => window.md.app('signIn');
  $('#ov-switch').onclick = () => window.md.app('setService', otherService());
  window.addEventListener('resize', () => { if (activeTable) activeTable.redraw(); });

  window.md.onApp((msg) => {
    if (msg.type === 'refresh') refreshLibrary();
    else if (msg.type === 'layout') setSongLayout(msg.layout);
    else if (msg.type === 'focus') document.body.classList.toggle('window-inactive', !msg.focused);
    // A different service means a different library: start the interface afresh.
    else if (msg.type === 'service') location.reload();
  });
  window.md.onPlayer((msg) => {
    if (msg.type === 'status') onStatus(msg.data);
    else if (msg.type === 'state') applyState(msg.data);
    else if (msg.type === 'queue') refreshListPane();
    else if (msg.type === 'progress') setStatus(`Loading ${msg.data.key}… ${msg.data.count.toLocaleString()}`);
    else if (msg.type === 'error') toast('Playback error: ' + msg.data.message);
  });

  const settings = await window.md.app('settings');
  service = settings.service || 'apple';
  document.body.classList.toggle('svc-spotify', service === 'spotify');
  $('.sb-account').lastChild.textContent = SERVICE_NAMES[service];
  applyTheme();
  onStatus(await window.md.app('playerStatus'));
}

main();
