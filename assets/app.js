(() => {
  'use strict';

  const DATA = window.NV_DATA;
  const BOOKS = DATA.books;
  const TRACKS = DATA.tracks;
  const STORIES = DATA.stories;
  const BOOK_BY_ID = new Map(BOOKS.map(b => [b.id, b]));
  const TRACK_BY_ID = new Map(TRACKS.map(t => [t.id, t]));
  const STORY_BY_ID = new Map(STORIES.map(s => [s.id, s]));
  const MAIN_TRACKS = TRACKS.filter(t => t.kind === 'testo').sort((a, b) => a.seq - b.seq);
  const STORE_KEY = 'nuova_vista_reader_v1';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
  const pad = n => String(n).padStart(2, '0');

  function defaultState() {
    return { v: 1, readTracks: {}, readStories: {}, last: null, lastBook: 'b1', rate: 1, showZh: true };
  }
  function normalizeState(raw) {
    const s = defaultState();
    if (!raw || typeof raw !== 'object') return s;
    for (const key of Object.keys(s)) {
      if (key === 'rate') continue;
      if (raw[key] !== undefined) s[key] = raw[key];
    }
    if (typeof raw.rate === 'number' && raw.rate > 0) s.rate = raw.rate;
    if (!s.lastBook || !BOOK_BY_ID.has(s.lastBook)) s.lastBook = 'b1';
    return s;
  }
  function loadState() {
    try { return normalizeState(JSON.parse(localStorage.getItem(STORE_KEY) || 'null')); }
    catch (e) { return defaultState(); }
  }
  let state = loadState();
  let saveTimer = null;
  function persist() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }
    catch (e) { showToast('浏览器没有保存进度。请别用无痕窗口。'); }
  }

  const ui = {
    view: 'home', book: null, kind: 'testo', trackId: null, storyId: null,
    openUnit: null, autoPlay: false, hideText: false, indexBook: 'b1', subtype: 'all'
  };

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${pad(s % 60)}`;
  }
  function fmtDuration(sec) { return fmtTime(sec); }
  function bookOfTrack(t) { return BOOK_BY_ID.get(t.book); }
  function mainOfBook(bookId) { return MAIN_TRACKS.filter(t => t.book === bookId); }
  function readMainOfBook(bookId) { return mainOfBook(bookId).filter(t => state.readTracks[t.id]).length; }
  function totalReadCount() { return Object.keys(state.readTracks).filter(k => state.readTracks[k]).length + Object.keys(state.readStories).filter(k => state.readStories[k]).length; }
  function firstUnreadMain(bookId) { return mainOfBook(bookId).find(t => !state.readTracks[t.id]) || null; }
  function nextReading() {
    const order = [state.lastBook, ...BOOKS.map(b => b.id).filter(x => x !== state.lastBook)];
    for (const bookId of order) { const t = firstUnreadMain(bookId); if (t) return t; }
    return null;
  }
  function nextMainAfter(t) {
    const list = mainOfBook(t.book);
    const i = list.findIndex(x => x.id === t.id);
    return i >= 0 ? list[i + 1] || null : null;
  }
  function prevMainBefore(t) {
    const list = mainOfBook(t.book);
    const i = list.findIndex(x => x.id === t.id);
    return i > 0 ? list[i - 1] : null;
  }
  function bookTracksForReader(t) {
    if (t.kind === 'testo') return MAIN_TRACKS;
    return TRACKS.filter(x => x.book === t.book).sort((a, b) => a.seq - b.seq);
  }
  function adjacentTrack(t, dir) {
    const list = bookTracksForReader(t);
    const i = list.findIndex(x => x.id === t.id);
    if (i < 0) return null;
    return list[i + dir] || null;
  }
  function adjacentStory(st, dir) {
    const i = STORIES.findIndex(x => x.id === st.id);
    return i >= 0 ? STORIES[i + dir] || null : null;
  }
  function trackDisplayTitle(t) {
    if (t.unit === 0) return t.code === 'Prima di cominciare' ? t.code : `${t.unitTheme || 'Unità introduttiva'} · ${t.code}`;
    return `Unità ${t.unit} · ${t.code}`;
  }
  function preview(t) {
    if (t.audioOnly) return '自动听写较少：可能是歌曲、广告或发音练习。点开直接听。';
    const s = String(t.previewText || t.text || '').replace(/\s+/g, ' ').trim();
    return s.length > 175 ? s.slice(0, 175).replace(/\s+\S*$/, '') + '…' : s;
  }

  // ---------------------------------------------------------------------------
  // Audio deck
  // ---------------------------------------------------------------------------
  let audioEl = null;
  let activeSegments = [];
  let segmentEnd = 0;

  function stopAudio() {
    segmentEnd = 0;
    if (!audioEl) return;
    try { audioEl.pause(); audioEl.removeAttribute('src'); audioEl.load(); } catch (e) {}
    audioEl = null;
    activeSegments = [];
    setPlayState(false);
  }

  function syncPlayButton(playing) {
    const b = $('[data-action="audio-toggle"]');
    if (!b) return;
    const use = $('use', b);
    if (use) use.setAttribute('href', playing ? '#i-pause' : '#i-play');
    b.classList.toggle('is-playing', playing);
    b.setAttribute('aria-label', playing ? '暂停' : '播放');
  }
  function setPlayState(playing) { syncPlayButton(!!playing); }

  function updateAudioTime() {
    if (!audioEl) return;
    const cur = audioEl.currentTime || 0;
    const dur = audioEl.duration && isFinite(audioEl.duration) ? audioEl.duration : 0;
    const curEl = $('#nvCurrent'); const durEl = $('#nvDuration'); const fill = $('#nvFill'); const seek = $('#nvSeek');
    if (curEl) curEl.textContent = fmtTime(cur);
    if (durEl && dur) durEl.textContent = fmtTime(dur);
    if (fill && dur) fill.style.width = Math.min(100, cur / dur * 100) + '%';
    if (seek && dur) seek.setAttribute('aria-valuenow', Math.round(cur / dur * 100));
    if (segmentEnd && cur >= segmentEnd) {
      audioEl.pause();
      segmentEnd = 0;
      return;
    }
    if (!audioEl.paused && activeSegments.length) {
      const i = activeSegments.findIndex(s => cur >= s.start && cur < s.end);
      $$('.seg').forEach((el, j) => el.classList.toggle('is-reading', j === i));
    }
  }

  function bindAudio() {
    const a = document.getElementById('nvAudio');
    if (!a) { audioEl = null; activeSegments = []; return; }
    audioEl = a;
    const t = ui.view === 'track' ? TRACK_BY_ID.get(ui.trackId) : null;
    activeSegments = t && t.segments ? t.segments : [];
    a.playbackRate = state.rate;
    a.addEventListener('loadedmetadata', updateAudioTime);
    a.addEventListener('durationchange', updateAudioTime);
    a.addEventListener('timeupdate', updateAudioTime);
    a.addEventListener('play', () => setPlayState(true));
    a.addEventListener('pause', () => setPlayState(false));
    a.addEventListener('ended', () => { segmentEnd = 0; setPlayState(false); $$('.seg.is-reading').forEach(el => el.classList.remove('is-reading')); });
    a.addEventListener('error', () => showToast('音频没加载出来。请再点一次，或重新打开页面。'));
    updateAudioTime();
    // progress bar: click to seek
    const bar = document.getElementById('nvSeek');
    if (bar) {
      bar.addEventListener('click', e => {
        if (!audioEl || !isFinite(audioEl.duration)) return;
        const r = bar.getBoundingClientRect();
        const p = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
        audioEl.currentTime = p * audioEl.duration;
        segmentEnd = 0;
        updateAudioTime();
      });
      bar.addEventListener('keydown', e => {
        if (!audioEl || !isFinite(audioEl.duration)) return;
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          audioEl.currentTime = Math.max(0, Math.min(audioEl.duration, audioEl.currentTime + (e.key === 'ArrowRight' ? 1 : -1) * 5));
          segmentEnd = 0;
        } else if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggleAudio(); }
      });
    }
    if (ui.autoPlay) {
      ui.autoPlay = false;
      a.play().catch(() => showToast('点一下大播放键就可以开始。'));
    }
  }

  function toggleAudio() {
    if (!audioEl) return;
    segmentEnd = 0;
    if (audioEl.paused) {
      if (audioEl.ended || (audioEl.duration && audioEl.currentTime >= audioEl.duration - .05)) audioEl.currentTime = 0;
      audioEl.play().catch(() => showToast('请再点一下播放键。'));
    } else audioEl.pause();
  }

  function playSegment(start, end) {
    if (!audioEl) return;
    const go = () => {
      audioEl.currentTime = Number(start) || 0;
      segmentEnd = Number(end) || 0;
      audioEl.play().catch(() => showToast('请再点一下这一句。'));
    };
    if (audioEl.readyState >= 1) go(); else audioEl.addEventListener('loadedmetadata', go, { once: true });
  }

  function seekAudioByClientX(x) {
    if (!audioEl || !isFinite(audioEl.duration)) return;
    const bar = document.getElementById('nvSeek'); if (!bar) return;
    const r = bar.getBoundingClientRect();
    audioEl.currentTime = Math.max(0, Math.min(1, (x - r.left) / r.width)) * audioEl.duration;
    segmentEnd = 0;
  }

  function setRate(rate) {
    state.rate = rate; persist();
    if (audioEl) audioEl.playbackRate = rate;
    $$('.nv-rate-switch button').forEach(b => b.classList.toggle('active', Math.abs(Number(b.dataset.rate) - rate) < .01));
  }

  // ---------------------------------------------------------------------------
  // Navigation & render
  // ---------------------------------------------------------------------------
  function goView(view) {
    stopAudio();
    ui.view = view;
    if (view === 'home') { ui.book = null; ui.trackId = null; ui.storyId = null; ui.autoPlay = false; }
    if (view === 'stories') { ui.storyId = null; }
    if (view === 'index') ui.indexBook = ui.indexBook || 'b1';
    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderApp();
  }

  function openBook(id) {
    stopAudio();
    const b = BOOK_BY_ID.get(id); if (!b) return;
    state.lastBook = id; persist();
    ui.view = 'book'; ui.book = id; ui.kind = 'testo'; ui.subtype = 'all'; ui.trackId = null; ui.storyId = null;
    const last = state.last && state.last.type === 'track' ? TRACK_BY_ID.get(state.last.id) : null;
    ui.openUnit = last && last.book === id ? last.unit : null;
    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderApp();
  }

  function openTrack(id, autoPlay = false) {
    const t = TRACK_BY_ID.get(id); if (!t) return;
    stopAudio();
    ui.view = 'track'; ui.trackId = id; ui.storyId = null; ui.autoPlay = !!autoPlay; ui.hideText = false;
    state.last = { type: 'track', id }; state.lastBook = t.book;
    const sameBookFlow = (ui.view === 'book' || ui.view === 'track') && ui.book === t.book;
    ui.book = t.book; ui.openUnit = t.unit;
    if (!sameBookFlow) { ui.kind = t.kind === 'testo' ? 'testo' : 'all'; ui.subtype = 'all'; }
    persist();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderApp();
  }

  function openStory(id) {
    const s = STORY_BY_ID.get(id); if (!s) return;
    stopAudio();
    ui.view = 'story'; ui.storyId = id; ui.trackId = null; ui.autoPlay = false; ui.hideText = false;
    state.last = { type: 'story', id }; state.lastBook = state.lastBook || 'b1';
    persist();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderApp();
  }

  function continueReading() {
    const t = nextReading();
    if (t) { openTrack(t.id); return; }
    goView('stories');
  }

  function renderApp() {
    const app = document.getElementById('app');
    let html = '';
    if (ui.view === 'home') html = renderHome();
    else if (ui.view === 'book') html = renderBook();
    else if (ui.view === 'track') html = renderTrack();
    else if (ui.view === 'stories') html = renderStories();
    else if (ui.view === 'story') html = renderStory();
    else if (ui.view === 'index') html = renderIndex();
    app.innerHTML = `<div class="view">${html}</div>`;
    syncLangButtons();
    updateHeader();
    bindAudio();
    updateDocTitle();
  }

  function updateHeader() {
    const n = totalReadCount();
    const h = document.getElementById('headerDone'); if (h) h.textContent = String(n);
    const active = ui.view === 'home' || ui.view === 'book' || ui.view === 'track' ? 'home'
      : ui.view === 'stories' || ui.view === 'story' ? 'stories'
      : ui.view === 'index' ? 'index' : 'home';
    $$('.main-nav .nav-btn').forEach(b => b.classList.toggle('active', b.dataset.nav === active));
  }

  function updateDocTitle() {
    if (ui.view === 'home') document.title = '新视线 · 听读';
    else if (ui.view === 'book') { const b = BOOK_BY_ID.get(ui.book); document.title = `${b ? b.name : '书架'} · 新视线`; }
    else if (ui.view === 'track') { const t = TRACK_BY_ID.get(ui.trackId); document.title = `${t ? trackDisplayTitle(t) : ''} · 新视线`; }
    else if (ui.view === 'stories') document.title = 'Undici racconti · 新视线';
    else if (ui.view === 'story') { const s = STORY_BY_ID.get(ui.storyId); document.title = `${s ? s.title : ''} · Undici racconti`; }
    else if (ui.view === 'index') document.title = '音轨对照 · 新视线';
  }

  // ---------------------------------------------------------------------------
  // Home / bookshelf
  // ---------------------------------------------------------------------------
  function bookCard(b) {
    const all = TRACKS.filter(t => t.book === b.id);
    const main = all.filter(t => t.kind === 'testo');
    const done = main.filter(t => state.readTracks[t.id]).length;
    const pct = main.length ? Math.round(done / main.length * 100) : 0;
    return `<button class="book-card" type="button" data-action="open-book" data-book="${b.id}">
      <span class="bc-cover-wrap"><img class="bc-cover" src="${b.cover}" alt="${esc(b.name)} 封面" loading="lazy">${done ? `<span class="bc-done">${icon('check')}已读 ${done}</span>` : ''}</span>
      <span class="bc-body">
        <span class="bc-kicker">${esc(b.levelLabel)}</span>
        <span class="bc-title">${esc(b.name)}</span>
        <span class="bc-sub">${esc(b.description)}</span>
        <span class="bc-meta"><span><strong>${done}</strong> / ${main.length} 主课文</span><span>${all.length} 条音频</span></span>
        <span class="bc-progress"><span style="width:${pct}%"></span></span>
      </span>
    </button>`;
  }

  function renderHome() {
    const storyRead = STORIES.filter(s => state.readStories[s.id]).length;
    const next = nextReading();
    const lastTrack = state.last && state.last.type === 'track' ? TRACK_BY_ID.get(state.last.id) : null;
    const lastStory = state.last && state.last.type === 'story' ? STORY_BY_ID.get(state.last.id) : null;
    const lastTitle = lastTrack ? `${bookOfTrack(lastTrack).name} · ${trackDisplayTitle(lastTrack)}` : (lastStory ? `Undici racconti · ${lastStory.title}` : '');
    const cta = next ? `继续下一篇` : (state.last ? '回到上次' : '从中级开始');
    const ctaAttr = next ? `data-action="continue-reading"` : (state.last ? `data-action="continue-last"` : `data-action="continue-reading"`);
    const heroLabel = lastTrack ? `${bookOfTrack(lastTrack).name} · ${trackDisplayTitle(lastTrack)}` : (lastStory ? `Undici racconti · ${lastStory.title}` : '从中级开始');
    return `
      <section class="hero home-hero" aria-labelledby="homeTitle">
        <div class="hero-copy">
          <div class="eyebrow">NUOVO PROGETTO ITALIANO · 听读库</div>
          <h1 id="homeTitle">听一遍。<br>读一遍。</h1>
          <p class="hero-lead">三册《新视线》学生用书，加上 11 篇 Undici racconti。每篇的音频和全文都摆在一起；点开就听，读完再下一篇。不用再对文件名。</p>
          <div class="hero-actions">
            <button class="btn primary" type="button" ${ctaAttr}>${cta} ${icon('arrow')}</button>
            <button class="btn ghost" type="button" data-nav="stories">11 篇故事 ${icon('arrow')}</button>
          </div>
          <div class="hero-meta">
            <span class="hero-pill">${icon('headphones')}140 条官方音频</span>
            <span class="hero-pill">${icon('book')}82 篇主课文 / 对话</span>
            <span class="hero-pill">${icon('spark')}11 篇故事</span>
          </div>
        </div>
      </section>
      ${lastTitle ? `<div class="continue-bar"><div><div class="cb-label">上次停在</div><div class="cb-title">${esc(lastTitle)}</div></div><div class="cb-actions">${next ? `<button class="btn green small-btn" type="button" data-action="continue-reading">继续下一篇 ${icon('arrow')}</button>` : ''}<button class="btn ghost small-btn" type="button" data-action="continue-last">打开上次</button></div></div>` : ''}
      <div class="shelf-title-row"><h2>书架</h2><p>已读 <strong>${totalReadCount()}</strong> 篇 · 选一册开始</p></div>
      <div class="shelf">
        ${BOOKS.map(bookCard).join('')}
        <button class="book-card stories-card" type="button" data-nav="stories">
          <span class="bc-cover-wrap"><img class="bc-cover" src="assets/covers/st.jpg" alt="Undici racconti 封面" loading="lazy">${storyRead ? `<span class="bc-done">${icon('check')}已读 ${storyRead}</span>` : ''}</span>
          <span class="bc-body">
            <span class="bc-kicker">B1–B2 · 阅读故事</span>
            <span class="bc-title">Undici racconti</span>
            <span class="bc-sub">11 篇短故事，和《新视线 2》的单元主题相连。</span>
            <span class="bc-meta"><span><strong>${storyRead}</strong> / 11 已读</span><span>合成语音</span></span>
            <span class="bc-progress"><span style="width:${Math.round(storyRead / STORIES.length * 100)}%"></span></span>
          </span>
        </button>
      </div>
      <div class="home-note">${icon('spark')}<span>每篇课文默认只显示“主课文 / 对话”；热身、练习册音轨收在“全部官方音轨”里。官方音轨的编号、文件和时长都可以在“音轨对照”核对。正文右上角有“中文：开 / 关”，关掉后只显示意大利语。</span></div>`;
  }

  // ---------------------------------------------------------------------------
  // Book / unit list
  // ---------------------------------------------------------------------------
  const KIND = {
    testo: { label: '主课文', cls: '' },
    riscaldamento: { label: '热身', cls: 'warm' },
    esercizi: { label: '练习册', cls: 'ex' }
  };
  function kindInfo(k) { return KIND[k] || KIND.testo; }
  function kindLabel(k) { return kindInfo(k).label; }

  const SUBTYPE_ORDER = ['dialogo', 'intervista', 'testo', 'esercizio', 'pronuncia', 'canzone', 'pubblicita'];
  const SUBTYPE = {
    dialogo: { label: '对话', cls: 'form-dialog' },
    intervista: { label: '采访', cls: 'form-interview' },
    testo: { label: '短文 / 广播', cls: 'form-text' },
    esercizio: { label: '听力练习', cls: 'form-exercise' },
    pronuncia: { label: '发音 / 词汇', cls: 'form-pron' },
    canzone: { label: '歌曲', cls: 'form-song' },
    pubblicita: { label: '广告', cls: 'form-ad' }
  };
  function subtypeInfo(s) { return SUBTYPE[s] || { label: '其他', cls: 'form-other' }; }

  function trackRow(t) {
    const k = kindInfo(t.kind);
    return `<div class="track-row">
      <button class="track-open" type="button" data-action="open-track" data-id="${esc(t.id)}">
        <span class="to-code ${String(t.code).length > 6 ? 'long' : ''}">${esc(t.code)}</span>
        <span class="to-body">
          <span class="to-meta"><span>${esc(t.tracciaLabel)}</span><span>${fmtDuration(t.duration)}</span><span class="kind-tag ${k.cls}">${k.label}</span><span class="form-tag ${subtypeInfo(t.subtype).cls}">${subtypeInfo(t.subtype).label}</span></span>
          <span class="to-preview">${esc(preview(t))}</span>
        </span>
      </button>
      <button class="track-play" type="button" data-action="open-track" data-id="${esc(t.id)}" data-autoplay="1" aria-label="打开并播放 ${esc(trackDisplayTitle(t))}">${icon('play')}</button>
    </div>`;
  }

  function renderBook() {
    const b = BOOK_BY_ID.get(ui.book);
    if (!b) { ui.view = 'home'; return renderHome(); }
    const all = TRACKS.filter(t => t.book === b.id);
    const base = all.filter(t => ui.kind === 'all' || t.kind === ui.kind);
    const subPresent = SUBTYPE_ORDER.filter(x => base.some(t => t.subtype === x));
    if (ui.subtype !== 'all' && !subPresent.includes(ui.subtype)) ui.subtype = 'all';
    const list = base.filter(t => ui.subtype === 'all' || t.subtype === ui.subtype).sort((a, c) => a.seq - c.seq);
    const main = all.filter(t => t.kind === 'testo');
    const done = main.filter(t => state.readTracks[t.id]).length;
    const pct = main.length ? Math.round(done / main.length * 100) : 0;
    const units = [...new Set(list.map(t => t.unit))].sort((a, c) => a - c);
    let openUnit = ui.openUnit;
    if (openUnit === null || !units.includes(openUnit)) openUnit = units[0];
    const counts = { testo: all.filter(t => t.kind === 'testo').length, riscaldamento: all.filter(t => t.kind === 'riscaldamento').length, esercizi: all.filter(t => t.kind === 'esercizi').length, all: all.length };
    const filterBtn = (id, label, count) => `<button class="filter-btn ${ui.kind === id ? 'active' : ''}" type="button" data-action="set-kind" data-kind="${id}">${label}<span class="fb-count">${count}</span></button>`;
    const subBtn = (id, label, count) => `<button class="form-btn ${ui.subtype === id ? 'active' : ''}" type="button" data-action="set-subtype" data-subtype="${id}">${label}<span class="fb-count">${count}</span></button>`;
    const subtitleRow = `<div class="subtype-row" aria-label="按内容形式筛选"><span class="subtype-label">内容形式</span>${subBtn('all', '全部形式', base.length)}${subPresent.map(x => subBtn(x, subtypeInfo(x).label, base.filter(t => t.subtype === x).length)).join('')}</div>`;
    const unitBlocks = units.map(n => {
      const ts = list.filter(t => t.unit === n);
      const theme = (ts[0] && ts[0].unitTheme) || '';
      return `<details class="unit-block" ${n === openUnit ? 'open' : ''}>
        <summary class="unit-head"><span class="uh-num">${n === 0 ? 'INTRO' : 'Unità ' + pad(n)}</span><h3 class="uh-theme">${esc(theme)}</h3><span class="uh-count">${ts.length} ${ts.length === 1 ? '篇' : '篇'}</span></summary>
        <div class="track-list">${ts.map(trackRow).join('')}</div>
      </details>`;
    }).join('');
    return `
      <button class="book-back" type="button" data-nav="home">${icon('back')} 书架</button>
      <header class="book-head">
        <div class="bh-cover"><img src="${b.cover}" alt="${esc(b.name)} 封面"></div>
        <div class="bh-copy">
          <div class="eyebrow">${esc(b.levelLabel)}</div>
          <h1 class="bh-title">${esc(b.name)}</h1>
          <p class="bh-sub">${esc(b.description)}</p>
          <div class="bh-stats"><span class="bh-stat"><strong>${main.length}</strong>篇主课文</span><span class="bh-stat"><strong>${all.length}</strong>条官方音轨</span><span class="bh-stat"><strong>${b.unitCount}</strong>个单元</span><span class="bh-stat"><strong>${Math.round(b.totalDuration / 60)}</strong>分钟音频</span></div>
          <div class="book-progress-row"><span>主课文已读 ${done} / ${main.length}</span><span class="bpr-track"><span style="width:${pct}%"></span></span></div>
        </div>
      </header>
      <div class="book-filters">
        ${filterBtn('testo', '主课文', counts.testo)}
        ${counts.riscaldamento ? filterBtn('riscaldamento', '热身', counts.riscaldamento) : ''}
        ${counts.esercizi ? filterBtn('esercizi', '练习册', counts.esercizi) : ''}
        ${filterBtn('all', '全部官方音轨', counts.all)}
        <span class="filter-hint">上面按用途筛；下面按内容形式再筛；点单元标题展开</span>
      </div>
      ${subtitleRow}
      ${unitBlocks || '<div class="empty-state">这一类里没有音轨。</div>'}
      <div class="book-foot">
        <span>教材内音频的轨迹名称和文件：在“音轨对照”里可核对。</span>
        <div class="bf-actions"><button class="btn ghost small-btn" type="button" data-nav="index">音轨对照 ${icon('arrow')}</button></div>
      </div>`;
  }

  // ===== PART 1 END =====

  // ---------------------------------------------------------------------------
  // Reader — official audio track
  // ---------------------------------------------------------------------------
  function readerAudioDeck(src, duration, label) {
    return `<div class="audio-deck">
      <button class="nv-play" type="button" data-action="audio-toggle" aria-label="播放">
        ${icon('play')}
      </button>
      <div class="nv-middle">
        <div class="nv-titleline">
          <span class="nv-label">${esc(label)}</span>
          <span class="nv-time"><span id="nvCurrent">0:00</span> / <span id="nvDuration">${fmtDuration(duration || 0)}</span></span>
        </div>
        <div class="nv-track" id="nvSeek" tabindex="0" role="slider" aria-label="音频进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span class="nv-fill" id="nvFill"></span></div>
      </div>
      <div class="nv-deck-side">
        <span class="nv-rate-switch" role="group" aria-label="语速">
          ${[0.85, 1, 1.15].map(r => `<button type="button" data-action="audio-rate" data-rate="${r}" class="${Math.abs(state.rate - r) < .01 ? 'active' : ''}">${r}×</button>`).join('')}
        </span>
      </div>
    </div>
    <audio id="nvAudio" preload="metadata" src="${esc(src)}"></audio>`;
  }

  function readButton(read, type, id, extra = '') {
    return `<button class="btn ghost small-btn mark-read-btn ${read ? 'is-read' : ''}" type="button" data-action="toggle-read" data-type="${type}" data-id="${esc(id)}" aria-pressed="${read ? 'true' : 'false'}">${read ? icon('check') + ' 已读' : '标记为已读'} ${extra}</button>`;
  }

  function renderTrack() {
    const t = TRACK_BY_ID.get(ui.trackId);
    if (!t) { ui.view = 'home'; return renderHome(); }
    const b = bookOfTrack(t);
    const read = !!state.readTracks[t.id];
    const isMain = t.kind === 'testo';
    const prev = isMain ? prevMainBefore(t) : adjacentTrack(t, -1);
    const next = isMain ? nextMainAfter(t) : adjacentTrack(t, 1);
    const segs = (t.segments || []).map((s, i) => `<button class="seg" type="button" data-action="play-seg" data-start="${s.start}" data-end="${s.end}" data-i="${i}"><span class="seg-it">${esc(s.text)}</span><span class="seg-play">${icon('play')}</span>${s.zh ? `<span class="seg-zh zh" lang="zh-CN">${esc(s.zh)}</span>` : ''}</button>`).join('');
    const body = segs || (t.text ? `<p>${esc(t.text)}</p>` : `<p>这条音轨没有可用的自动听写，直接点播放即可。</p>`);
    const audioOnlyNote = t.audioOnly ? `<div class="note-box"><p><strong>这条音频可能是歌曲、广告或纯发音练习。</strong> 自动听写不完整；直接点播放，跟着原声听就好。</p></div>` : '';
    return `
      <div class="reader-top">
        <button class="reader-back" type="button" data-action="back-book" data-book="${b.id}">${icon('back')} ${esc(b.name)}</button>
        <div class="reader-tools"><span class="nv-chip">${esc(b.levelLabel)}</span><span class="nv-chip">${kindInfo(t.kind).label}</span><span class="nv-chip">${subtypeInfo(t.subtype).label}</span><span class="nv-chip">${t.wordCount || 0} 词</span></div>
      </div>
      <header class="reader-head">
        <div class="eyebrow">${esc(t.kind === 'testo' ? 'TESTI & DIALOGHI' : kindInfo(t.kind).label)} · ${esc(b.name)}</div>
        <h1>${esc(trackDisplayTitle(t))}</h1>
        <p class="rh-theme">${esc(t.unitTheme)}${t.unitThemeZh ? `<span class="theme-zh zh" lang="zh-CN">${esc(t.unitThemeZh)}</span>` : ''}</p>
        <p class="rh-sub">${esc(t.tracciaLabel)} · 书内活动 <strong>${esc(t.code)}</strong></p>
      </header>
      ${readerAudioDeck(t.audio, t.duration, `官方音频 · ${t.tracciaLabel} · ${t.code}`)}
      <p class="audio-tip">点大播放键听全文；<strong>点任意一句</strong>从那里开始，播到那句结束会停。当前句会变成暖色。语速 0.85× 适合只查听不清的句子，整段先用 1×。</p>
      <div class="reader-paper">
        <div class="reading-mode-bar"><span class="reader-note">${icon('headphones')}自动听写（Whisper）· 中文为口语化参考译文 · 以原书 / 音频为准。</span><span class="mode-links"><button class="text-link" type="button" data-action="toggle-zh" aria-pressed="${state.showZh ? 'true' : 'false'}">${state.showZh ? '中文：开' : '中文：关'}</button><button class="text-link" type="button" data-action="toggle-hide">${ui.hideText ? '显示原文' : '遮住原文'}</button></span></div>
        ${audioOnlyNote}
        <div class="reader-text ${ui.hideText ? 'is-hidden' : ''}" id="readerText">${body}</div>
      </div>
      <div class="reader-actions">
        ${readButton(read, 'track', t.id)}
        <button class="btn ghost small-btn" type="button" data-action="copy-text">${icon('book')} 复制全文</button>
        <a class="btn ghost small-btn" href="${esc(t.audio)}" download>${icon('download')} 下载音频</a>
      </div>
      <div class="reader-map">
        <div><strong>音轨</strong> ${esc(t.tracciaLabel)} · ${esc(t.code)}</div>
        <div><strong>原文件</strong> <code>${esc(t.sourceRel)}</code></div>
        <div><strong>站内文件</strong> <code>${esc(t.audio)}</code></div>
        <div><strong>时长</strong> ${fmtDuration(t.duration)} · ${esc(t.kind === 'testo' ? '教材主课文/对话' : kindInfo(t.kind).label)}</div>
      </div>
      <nav class="reader-nav" aria-label="上一篇 / 下一篇">
        ${prev ? `<button class="rn-btn" type="button" data-action="open-track" data-id="${esc(prev.id)}"><small>← 上一篇</small><strong>${esc(bookOfTrack(prev).name)} · ${esc(trackDisplayTitle(prev))}</strong></button>` : '<span></span>'}
        ${next ? `<button class="rn-btn right" type="button" data-action="open-track" data-id="${esc(next.id)}"><small>下一篇 →</small><strong>${esc(bookOfTrack(next).name)} · ${esc(trackDisplayTitle(next))}</strong></button>` : '<span></span>'}
      </nav>`;
  }

  // ---------------------------------------------------------------------------
  // Stories
  // ---------------------------------------------------------------------------
  function renderStories() {
    const read = STORIES.filter(s => state.readStories[s.id]).length;
    return `<header class="stories-head">
        <div>
          <div class="eyebrow">UNDICI RACCONTI · B1–B2 · 11 篇</div>
          <h1 class="page-title">先听一遍，<br>再自己读。</h1>
          <p class="stories-intro">《Undici racconti》是《新视线 2》的配套短故事：同一个语法和词汇，换成一个完整的故事。原书没有官方录音，这里的朗读由系统意大利语语音合成；文本来自扫描页 OCR，少量错字以原书为准。</p>
        </div>
        <span class="nv-chip"><strong>${read}</strong> / ${STORIES.length} 已读</span>
      </header>
      <div class="story-grid">
        ${STORIES.map(s => `<button class="story-card ${state.readStories[s.id] ? 'is-read' : ''}" type="button" data-action="open-story" data-id="${esc(s.id)}">
          <span class="sc-no">${pad(s.n)}</span>
          <span><span class="sc-title">${esc(s.title)}</span>${s.titleZh ? `<span class="sc-title-zh zh" lang="zh-CN">${esc(s.titleZh)}</span>` : ''}<span class="sc-meta">${s.wordCount} 词 · 约 ${Math.max(1, Math.round(s.wordCount / 160))} 分钟 · 原书 p.${esc(s.pages)}</span></span>
          <span class="sc-state">${icon('check')}</span>
        </button>`).join('')}
      </div>
      <div class="story-tip"><strong>读法：</strong>先点播放键听一遍，再跟着读；想背时点“遮住原文”，只看标题把故事讲出来。不要一次做练习，先让故事自己进去。</div>`;
  }

  function renderStory() {
    const s = STORY_BY_ID.get(ui.storyId);
    if (!s) { ui.view = 'stories'; return renderStories(); }
    const read = !!state.readStories[s.id];
    const prev = adjacentStory(s, -1);
    const next = adjacentStory(s, 1);
    return `
      <div class="reader-top">
        <button class="reader-back" type="button" data-nav="stories">${icon('back')} 11 篇故事</button>
        <div class="reader-tools"><span class="nv-chip">B1–B2</span><span class="nv-chip">原书 p.${esc(s.pages)}</span><span class="nv-chip">${s.wordCount} 词</span></div>
      </div>
      <header class="reader-head story-page-body">
        <div class="eyebrow">RACCONTO ${pad(s.n)} / 11 · UNDICI RACCONTI</div>
        <h1>${esc(s.title)}</h1>
        ${s.titleZh ? `<div class="story-title-zh zh" lang="zh-CN">${esc(s.titleZh)}</div>` : ''}
        <div class="story-hero-line"><span class="nv-chip">约 ${Math.max(1, Math.round(s.wordCount / 160))} 分钟</span><span class="nv-chip">合成语音 · 非官方录音</span></div>
      </header>
      <div class="story-page-body">
        ${readerAudioDeck(s.audio, s.duration || 0, '系统意大利语合成语音 · 全文朗读')}
        <p class="audio-tip">扫描书没有配套音频；这一段是 macOS 意大利语语音合成，不是真人录音。先听一遍，再阅读；句读停顿可能与纸书不完全一致。</p>
        ${s.intro ? `<div class="reader-cover-note"><strong>Prima di leggere</strong>${esc(s.intro)}${s.introZh ? `<span class="intro-zh zh" lang="zh-CN">${esc(s.introZh)}</span>` : ''}</div>` : ''}
        <div class="reader-paper">
          <div class="reading-mode-bar"><span class="reader-note">${icon('book')}扫描 OCR 文本 · 中文为口语化参考译文 · 以原书为准（p.${esc(s.pages)}）</span><span class="mode-links"><button class="text-link" type="button" data-action="toggle-zh" aria-pressed="${state.showZh ? 'true' : 'false'}">${state.showZh ? '中文：开' : '中文：关'}</button><button class="text-link" type="button" data-action="toggle-hide">${ui.hideText ? '显示原文' : '遮住原文'}</button></span></div>
          <div class="story-text ${ui.hideText ? 'is-hidden' : ''}" id="storyText">${(s.paragraphs || [s.text]).map((p, i) => `<p class="story-para"><span class="story-it">${esc(p)}</span>${s.paragraphsZh && s.paragraphsZh[i] ? `<span class="story-zh zh" lang="zh-CN">${esc(s.paragraphsZh[i])}</span>` : ''}</p>`).join('')}</div>
        </div>
        <div class="reader-actions">
          ${readButton(read, 'story', s.id)}
          <button class="btn ghost small-btn" type="button" data-action="copy-text">${icon('book')} 复制全文</button>
          <a class="btn ghost small-btn" href="${esc(s.audio)}" download>${icon('download')} 下载音频</a>
        </div>
        <div class="reader-map">
          <div><strong>来源</strong> Undici racconti · 原书 p.${esc(s.pages)}</div>
          <div><strong>站内音频</strong> <code>${esc(s.audio)}</code>（合成）</div>
        </div>
        <nav class="reader-nav" aria-label="上一篇 / 下一篇">
          ${prev ? `<button class="rn-btn" type="button" data-action="open-story" data-id="${esc(prev.id)}"><small>← 上一篇</small><strong>${esc(prev.title)}</strong></button>` : '<span></span>'}
          ${next ? `<button class="rn-btn right" type="button" data-action="open-story" data-id="${esc(next.id)}"><small>下一篇 →</small><strong>${esc(next.title)}</strong></button>` : '<span></span>'}
        </nav>
      </div>`;
  }

  // ---------------------------------------------------------------------------
  // Audio mapping index
  // ---------------------------------------------------------------------------
  function renderIndex() {
    const blocks = BOOKS.map(b => {
      const list = TRACKS.filter(t => t.book === b.id).sort((a, c) => a.seq - c.seq);
      const rows = list.map(t => `<tr>
        <td>${esc(t.tracciaLabel)}</td>
        <td>${t.unit === 0 ? 'Intro' : 'U' + pad(t.unit)} · <span class="mt-code">${esc(t.code)}</span></td>
        <td>${esc(kindLabel(t.kind))}</td>
        <td class="mt-dur">${fmtDuration(t.duration)}</td>
        <td class="mt-file">${esc(t.sourceRel)}<br>→ ${esc(t.audio)}</td>
        <td><button class="mt-open" type="button" data-action="open-track" data-id="${esc(t.id)}">打开</button></td>
      </tr>`).join('');
      return `<details class="mapping-book" ${b.id === ui.indexBook ? 'open' : ''}>
        <summary>${esc(b.name)} · ${esc(b.levelLabel)}<span class="mb-count">${list.length} 条</span></summary>
        <div class="mapping-wrap"><table class="mapping-table">
          <thead><tr><th>Traccia</th><th>Unità / codice</th><th>类型</th><th>时长</th><th>原文件 → 站内</th><th></th></tr></thead>
          <tbody>${rows}</tbody>
        </table></div>
      </details>`;
    }).join('');
    return `<header class="index-head">
        <div class="eyebrow">INDICE DEI CD AUDIO · 140 条</div>
        <h1>每一段音频，<br>都能追到原文件。</h1>
        <p>这里的对应关系不是猜的：A1、B1 两册按书末的 “Indice del CD audio” 逐条套用；C1 的 CD1 1–16 对应 <code>NPI3 - 01…16.mp3</code>，CD2 1–18 对应 <code>17…34.mp3</code>。时长取自实际音频文件，书末索引可对照。</p>
      </header>
      <div class="index-controls">
        <button class="filter-btn ${ui.indexBook === 'b1' ? 'active' : ''}" type="button" data-action="index-book" data-book="b1">新视线 2 · 中级</button>
        <button class="filter-btn ${ui.indexBook === 'a1' ? 'active' : ''}" type="button" data-action="index-book" data-book="a1">新视线 1 · 初级</button>
        <button class="filter-btn ${ui.indexBook === 'c1' ? 'active' : ''}" type="button" data-action="index-book" data-book="c1">新视线 3 · 高级</button>
      </div>
      <p class="index-note">“主课文”= 单元里带耳机标记的正文/对话（82 条）；“热身”= Per cominciare 等导入音轨（39 条）；“练习册”= Quaderno degli esercizi 音轨（19 条）。三类都保留，可在每本书里切换。</p>
      ${blocks}
      <div class="mapping-footnote">如果你只想要一个顺序：进入“新视线 2 · 中级” → 选“主课文” → 从上到下读。想背一整篇时，先点“遮住原文”，再把整篇说一遍。</div>`;
  }

  // ===== PART 2 END =====

  // ---------------------------------------------------------------------------
  // Misc / help / progress export
  // ---------------------------------------------------------------------------
  let toastTimer = null;
  function showToast(text) {
    const el = document.getElementById('toast'); if (!el) return;
    el.textContent = text; el.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function openHow() {
    const d = document.getElementById('howDialog'); if (!d) return;
    if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
  }
  function closeHow() {
    const d = document.getElementById('howDialog'); if (!d) return;
    if (typeof d.close === 'function') d.close(); else d.removeAttribute('open');
  }

  function exportProgress() {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = document.createElement('a'); const url = URL.createObjectURL(blob);
    a.href = url; a.download = `NuovaVista-progress-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('进度文件已下载。');
  }

  function importProgress(file) {
    const r = new FileReader();
    r.onload = () => {
      try {
        const raw = JSON.parse(String(r.result));
        if (!raw || typeof raw !== 'object' || (!raw.readTracks && !raw.readStories)) throw new Error('bad');
        if (!window.confirm('导入会覆盖当前这台浏览器里的已读进度。继续吗？')) return;
        state = normalizeState(raw); persist(); closeHow(); goView('home'); showToast('进度已导入。');
      } catch (e) { showToast('这个文件不是本网站的进度备份。'); }
    };
    r.readAsText(file);
  }

  function toggleRead(type, id) {
    const map = type === 'story' ? state.readStories : state.readTracks;
    if (map[id]) delete map[id]; else map[id] = true;
    persist(); updateHeader();
    const btn = $('.mark-read-btn');
    const read = !!map[id];
    if (btn) {
      btn.classList.toggle('is-read', read);
      btn.setAttribute('aria-pressed', read ? 'true' : 'false');
      btn.innerHTML = read ? icon('check') + ' 已读' : '标记为已读';
    }
    showToast(read ? '已标记为已读。' : '已取消已读。');
  }

  function toggleHideText() {
    const el = document.getElementById(ui.view === 'track' ? 'readerText' : 'storyText');
    if (!el) return;
    ui.hideText = !ui.hideText;
    el.classList.toggle('is-hidden', ui.hideText);
    const b = $('[data-action="toggle-hide"]');
    if (b) b.textContent = ui.hideText ? '显示原文' : '遮住原文';
  }

  function syncLangButtons() {
    document.body.classList.toggle('hide-zh', !state.showZh);
    $$('[data-action="toggle-zh"]').forEach(b => {
      b.textContent = state.showZh ? '中文：开' : '中文：关';
      b.setAttribute('aria-pressed', state.showZh ? 'true' : 'false');
    });
  }

  function toggleZh() {
    state.showZh = !state.showZh;
    persist();
    syncLangButtons();
    showToast(state.showZh ? '已显示中文。' : '已关闭中文，只显示意大利语。');
  }

  async function copyTextForCurrent() {
    let txt = '';
    if (ui.view === 'track') {
      const t = TRACK_BY_ID.get(ui.trackId);
      if (t) txt = (t.segments && t.segments.length ? t.segments.map(s => s.text).join('\n') : t.text);
    } else if (ui.view === 'story') {
      const s = STORY_BY_ID.get(ui.storyId);
      if (s) txt = s.paragraphs.join('\n\n');
    }
    if (!txt) { showToast('没有可复制的内容。'); return; }
    try { await navigator.clipboard.writeText(txt); showToast('全文已复制。'); }
    catch (e) { showToast('复制失败，请手动选择文字。'); }
  }

  function goBackBook() {
    const t = TRACK_BY_ID.get(ui.trackId);
    if (!t) { goView('home'); return; }
    stopAudio();
    ui.view = 'book'; ui.book = t.book; ui.openUnit = t.unit; ui.trackId = null;
    window.scrollTo({ top: 0, behavior: 'smooth' }); renderApp();
  }

  function goLast() {
    if (!state.last) { goView('home'); return; }
    if (state.last.type === 'story') openStory(state.last.id);
    else openTrack(state.last.id);
  }

  // ---------------------------------------------------------------------------
  // Events
  // ---------------------------------------------------------------------------
  document.addEventListener('click', e => {
    const nav = e.target.closest && e.target.closest('[data-nav]');
    if (nav) { e.preventDefault(); goView(nav.dataset.nav); return; }
    const closeD = e.target.closest && e.target.closest('[data-close-dialog]');
    if (closeD) { closeHow(); return; }
    const el = e.target.closest && e.target.closest('[data-action]');
    if (!el) return;
    const a = el.dataset.action;
    switch (a) {
      case 'open-book': openBook(el.dataset.book); break;
      case 'continue-reading': continueReading(); break;
      case 'continue-last': goLast(); break;
      case 'open-track': openTrack(el.dataset.id, el.dataset.autoplay === '1'); break;
      case 'open-story': openStory(el.dataset.id); break;
      case 'set-kind': ui.kind = el.dataset.kind; ui.subtype = 'all'; ui.openUnit = null; renderApp(); break;
      case 'set-subtype': ui.subtype = el.dataset.subtype; ui.openUnit = null; renderApp(); break;
      case 'back-book': goBackBook(); break;
      case 'audio-toggle': toggleAudio(); break;
      case 'audio-rate': setRate(Number(el.dataset.rate)); break;
      case 'play-seg': playSegment(el.dataset.start, el.dataset.end); break;
      case 'toggle-hide': toggleHideText(); break;
      case 'toggle-zh': toggleZh(); break;
      case 'toggle-read': toggleRead(el.dataset.type, el.dataset.id); break;
      case 'copy-text': copyTextForCurrent(); break;
      case 'index-book': ui.indexBook = el.dataset.book; renderApp(); break;
      default: break;
    }
  });

  document.addEventListener('input', e => {
    const el = e.target.closest && e.target.closest('[data-input]');
    if (!el) return;
    // reserved for future fields
  });

  const howDialog = document.getElementById('howDialog');
  if (howDialog) howDialog.addEventListener('click', e => { if (e.target === howDialog) closeHow(); });
  const openHowBtn = document.getElementById('openHow'); if (openHowBtn) openHowBtn.addEventListener('click', openHow);
  const exportBtn = document.getElementById('exportProgress'); if (exportBtn) exportBtn.addEventListener('click', exportProgress);
  const importBtn = document.getElementById('importProgressBtn');
  const importFile = document.getElementById('importFile');
  if (importBtn && importFile) importBtn.addEventListener('click', () => importFile.click());
  if (importFile) importFile.addEventListener('change', e => { if (e.target.files && e.target.files[0]) { importProgress(e.target.files[0]); e.target.value = ''; } });

  window.addEventListener('beforeunload', () => { try { persist(); } catch (e) {} });

  // first paint
  renderApp();

})();
