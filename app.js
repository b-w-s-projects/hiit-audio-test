/* HIIT audio test: page code. All timing follows performance.now(), never tick counting. */
(function () {
  'use strict';
  const H = window.HAT;
  const $ = (id) => document.getElementById(id);
  const STORE_KEY = 'hiitAudioTest.v1';
  const SETTINGS_KEY = 'hiitAudioTest.settings';

  const hasSession = 'audioSession' in navigator && navigator.audioSession && 'type' in navigator.audioSession;
  const hasWake = 'wakeLock' in navigator;
  const hasSpeech = 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
  const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;

  const SESSION_LABEL = { default: 'Not set', auto: 'auto', ambient: 'ambient', playback: 'playback', transient: 'transient', 'transient-solo': 'transient-solo' };
  const SESSION_HELP = {
    default: 'Leaves Safari to decide (it starts out behaving like ambient).',
    auto: 'Safari picks per sound.',
    ambient: 'Meant to mix with your music. Obeys the silent switch.',
    playback: 'Plays even on silent. May dip or stop other music.',
    transient: 'For short alerts; should dip the music. Known bug: may play silently.',
    'transient-solo': 'Meant to pause other audio while it plays, then let it resume.',
  };
  const CHIMES_LABEL = { webaudio: 'Web Audio', element: 'audio element', off: 'chimes off' };

  // ---------- storage ----------
  function load(key) { try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; } }
  function save(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* storage full or blocked */ } }

  const defaults = { session: 'default', chimes: 'webaudio', voice: 'speech', music: 'Apple Music', wake: true, keepAlive: false, loud: false, release: false, voiceStyle: 'samantha-energetic' };
  let settings = Object.assign({}, defaults, load(SETTINGS_KEY) || {});
  if (!['Apple Music', 'Amazon Music', 'No music'].includes(settings.music)) settings.music = 'Apple Music';
  if (!H.SESSION_TYPES.includes(settings.session)) settings.session = 'default';
  if (!['webaudio', 'element', 'off'].includes(settings.chimes)) settings.chimes = 'webaudio';
  if (!['speech', 'recorded', 'off'].includes(settings.voice)) settings.voice = 'speech';
  if (!H.VOICE_STYLES.some((v) => v.id === settings.voiceStyle)) settings.voiceStyle = 'samantha-energetic';
  let store = load(STORE_KEY);
  if (!H.isValidStore(store)) store = { v: 1, runs: [], checklist: {} };

  // ---------- environment ----------
  function iosVersion() {
    const m = navigator.userAgent.match(/OS (\d+)[_.](\d+)(?:[_.](\d+))? like Mac OS X/);
    const v = navigator.userAgent.match(/Version\/([\d.]+)/);
    if (m) return 'iOS ' + m[1] + '.' + m[2] + (m[3] ? '.' + m[3] : '') + (v ? ' (Safari ' + v[1] + ')' : '');
    return v ? 'Safari ' + v[1] : 'not an iPhone';
  }
  function deviceText() {
    return iosVersion() + '; audio session ' + (hasSession ? 'yes' : 'no') + '; wake lock ' + (hasWake ? 'yes' : 'no') + '; speech ' + (hasSpeech ? 'yes' : 'no');
  }
  $('env').textContent = (standalone ? 'Home Screen app' : 'Safari tab') + ' · ' + iosVersion() +
    ' · Audio session ' + (hasSession ? 'supported' : 'not supported') + ' · Wake lock ' + (hasWake ? 'supported' : 'not supported');

  // ---------- audio session ----------
  let sessionTouched = false;
  function applySession() {
    if (!hasSession) return 'not supported';
    try {
      if (settings.session === 'default') {
        if (sessionTouched) navigator.audioSession.type = 'auto';
      } else {
        navigator.audioSession.type = settings.session;
        sessionTouched = true;
      }
    } catch (e) { return 'error: ' + e.message; }
    return navigator.audioSession.type;
  }
  function sessionNow() { return hasSession ? navigator.audioSession.type : 'not supported'; }
  if (hasSession) {
    navigator.audioSession.addEventListener && navigator.audioSession.addEventListener('statechange', () => {
      logEvent('audio session ' + (navigator.audioSession.state || '?'));
    });
  }

  // ---------- recorded voice clips: fetched once while the page loads, never later ----------
  const clipBytes = {};
  const clipBuffers = {};
  const clipEls = {};
  const clipKeys = [];
  for (const st of H.VOICE_STYLES) for (const p of H.PHRASES) clipKeys.push({ key: st.id + '|' + p, file: H.clipFile(p, st.id) });
  const clipsReady = Promise.all(clipKeys.map((c) =>
    fetch(c.file + '?v=' + H.VERSION).then((r) => r.arrayBuffer()).then((b) => { clipBytes[c.key] = b; }).catch(() => {})));
  function clipKey(p) { return settings.voiceStyle + '|' + p; }
  function clipSeconds(p) {
    const k = clipKey(p);
    if (clipBuffers[k]) return clipBuffers[k].duration;
    return clipBytes[k] ? (clipBytes[k].byteLength - 44) / (22050 * 2) : 1;
  }

  // ---------- Web Audio ----------
  let ctx = null;
  let out = null;
  const buffers = {};
  function ensureCtx() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
      for (const name of Object.keys(H.NOTES)) {
        const data = H.renderChime(name, ctx.sampleRate);
        const b = ctx.createBuffer(1, data.length, ctx.sampleRate);
        b.getChannelData(0).set(data);
        buffers[name] = b;
      }
      ctx.addEventListener('statechange', () => logEvent('Web Audio ' + ctx.state));
      clipsReady.then(() => {
        for (const { key } of clipKeys) {
          if (!clipBytes[key] || clipBuffers[key]) continue;
          decodeClip(key);
        }
      });
    }
    if (ctx.state !== 'running') ctx.resume().catch(() => {});
    return ctx;
  }
  function output() {
    // Loud chimes: boost, then a compressor so the boost doesn't distort.
    if (!settings.loud) return ctx.destination;
    if (!out) {
      const gain = ctx.createGain();
      gain.gain.value = 3;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -12; comp.knee.value = 6; comp.ratio.value = 12;
      comp.attack.value = 0.002; comp.release.value = 0.15;
      gain.connect(comp); comp.connect(ctx.destination);
      out = gain;
    }
    return out;
  }
  function playBuffer(buffer) {
    const c = ensureCtx();
    if (!c) return 'Web Audio missing';
    if (!buffer) return 'not ready';
    const state = c.state;
    const src = c.createBufferSource();
    src.buffer = buffer;
    src.connect(output());
    src.start();
    if (state === 'running' || (settings.release && state === 'suspended')) return 'ok'; // waking from a release is expected
    return 'context was ' + state;
  }
  function playWebAudio(name) { return playBuffer(buffers[name]); }

  // ---------- audio elements (WAV made on the phone, no downloads) ----------
  const els = {};
  let loopEl = null;
  let elsUnlocked = false;
  function wavUrl(samples) {
    return URL.createObjectURL(new Blob([H.encodeWav(samples, 44100)], { type: 'audio/wav' }));
  }
  function buildElements() {
    if (Object.keys(els).length) return;
    // (clips are added here too if they finished loading)
    for (const name of Object.keys(H.NOTES)) {
      const a = new Audio(wavUrl(H.renderChime(name, 44100)));
      a.preload = 'auto';
      a.setAttribute('playsinline', '');
      els[name] = a;
    }
    for (const { key } of clipKeys) {
      if (!clipBytes[key]) continue;
      const a = new Audio(URL.createObjectURL(new Blob([clipBytes[key]], { type: 'audio/wav' })));
      a.preload = 'auto';
      a.setAttribute('playsinline', '');
      els['clip:' + key] = a;
    }
    loopEl = new Audio(wavUrl(new Float32Array(44100)));
    loopEl.loop = true;
    loopEl.setAttribute('playsinline', '');
  }
  // iPhone only lets an audio element play on its own after it has played once from a tap.
  function unlockElements(except) {
    buildElements();
    if (elsUnlocked) return;
    elsUnlocked = true;
    for (const [name, a] of Object.entries(els)) {
      if (name === except) continue;
      a.muted = true;
      const p = a.play();
      const done = () => { a.pause(); a.currentTime = 0; a.muted = false; };
      if (p && p.then) p.then(done, done); else done();
    }
  }
  function playElement(name) {
    buildElements();
    const a = els[name];
    a.muted = false;
    try { a.currentTime = 0; } catch (e) { /* not loaded yet */ }
    const p = a.play();
    if (p && p.catch) p.catch((e) => logEvent('audio element refused: ' + e.name));
    return 'ok';
  }

  // ---------- speech ----------
  let speechPrimed = false;
  function primeSpeech() {
    if (!hasSpeech || speechPrimed) return;
    speechPrimed = true;
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
  }
  function speak(text) {
    if (!hasSpeech) { logEvent('speech not supported'); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'en-US';
    u.rate = 1;
    const asked = performance.now();
    let began = false;
    u.onstart = () => {
      began = true;
      $('now').textContent += ' (voice began ' + Math.round(performance.now() - asked) + ' ms after asked)';
      setStatus('"' + text + '" (built-in speech): playing');
    };
    u.onerror = (e) => { logEvent('speech error: ' + (e.error || '?')); setStatus('Built-in speech error: ' + (e.error || 'unknown')); };
    setTimeout(() => { if (!began) setStatus('Built-in speech did not start. Try Recorded instead.'); }, 2500);
    u.onend = () => scheduleRelease(0);
    speechSynthesis.speak(u);
  }

  const VOICE_NAME = () => (H.VOICE_STYLES.find((v) => v.id === settings.voiceStyle) || {}).label || settings.voiceStyle;
  function setStatus(text) { const el = $('quickStatus'); if (el) el.textContent = text; }

  // ---------- one cue ----------
  let releaseTimer = null;
  function wake() {
    // Undo a release before the next cue.
    clearTimeout(releaseTimer);
    if (!settings.release) return;
    applySession();
    if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
  }
  function releaseAudio() {
    // Cues close together (3-2-1, then Work) share one hold, like the native app did.
    if (run) {
      const next = H.CUES.find((c) => !run.done.has(c.id));
      if (next && next.t * 1000 - elapsedMs() < 2500) return;
    }
    if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
    for (const a of Object.values(els)) { if (!a.paused) a.pause(); }
    if (hasSpeech) speechSynthesis.cancel();
    if (hasSession) { try { navigator.audioSession.type = 'ambient'; sessionTouched = true; } catch (e) { /* ignore */ } }
    if (run) logEvent('released audio, session now ' + sessionNow());
  }
  function scheduleRelease(ms) {
    if (!settings.release) return;
    clearTimeout(releaseTimer);
    releaseTimer = setTimeout(releaseAudio, ms + 300);
  }

  // Decode a clip for Web Audio (callback form works on every Safari). Resolves to the buffer or null.
  const decoding = {};
  function decodeClip(key) {
    if (clipBuffers[key]) return Promise.resolve(clipBuffers[key]);
    if (!decoding[key]) {
      decoding[key] = clipsReady.then(() => new Promise((resolve) => {
        if (!clipBytes[key] || !ensureCtx()) { resolve(null); return; }
        try {
          ctx.decodeAudioData(clipBytes[key].slice(0), (b) => { clipBuffers[key] = b; resolve(b); }, () => resolve(null));
        } catch (e) { resolve(null); }
      })).then((b) => { if (!b) delete decoding[key]; return b; });
    }
    return decoding[key];
  }
  function playClipElement(key) {
    buildElements();
    let a = els['clip:' + key];
    if (!a && clipBytes[key]) {
      a = new Audio(URL.createObjectURL(new Blob([clipBytes[key]], { type: 'audio/wav' })));
      a.setAttribute('playsinline', '');
      els['clip:' + key] = a;
    }
    if (!a) return Promise.resolve('clip not loaded');
    try { a.currentTime = 0; } catch (e) { /* not loaded yet */ }
    a.muted = false;
    const p = a.play();
    return p && p.then ? p.then(() => 'ok', (e) => 'refused (' + e.name + ')') : Promise.resolve('ok');
  }
  async function playClip(phrase) {
    const key = clipKey(phrase);
    if (!clipBytes[key]) await clipsReady;
    if (!clipBytes[key]) return 'clip failed to load';
    if (settings.chimes === 'element') return playClipElement(key);
    const b = clipBuffers[key] || await decodeClip(key);
    if (!b) return playClipElement(key).then((r) => (r === 'ok' ? 'ok (fell back to audio element)' : r));
    return playBuffer(b);
  }


  function playCue(chime, say) {
    wake();
    const session = sessionNow();
    const parts = [];
    let delay = 0;
    if (chime && settings.chimes !== 'off') {
      const r = settings.chimes === 'webaudio' ? playWebAudio(chime) : playElement(chime);
      parts.push(CHIMES_LABEL[settings.chimes] + (r === 'ok' ? '' : ' (' + r + ')'));
      delay = H.chimeLength(chime) * 1000;
    }
    let total = delay;
    if (say && settings.voice === 'speech') {
      setTimeout(() => speak(say), delay);
      parts.push('speech');
      total = delay + 1500; // released for real when the speech ends
    } else if (say && settings.voice === 'recorded') {
      const via = settings.chimes === 'element' ? 'audio element' : 'Web Audio';
      setTimeout(() => {
        playClip(say).then((r) => {
          if (r !== 'ok') logEvent('recorded "' + say + '": ' + r);
          const secs = clipBuffers[clipKey(say)] ? ', ' + clipBuffers[clipKey(say)].duration.toFixed(2) + ' s clip' : '';
          setStatus('"' + say + '" (' + VOICE_NAME() + '): ' + (r === 'ok' ? 'played' + secs : r));
        });
      }, delay);
      parts.push('recorded voice (' + via + ')');
      total = delay + clipSeconds(say) * 1000;
    }
    if (!(say && settings.voice === 'speech')) scheduleRelease(total);
    const label = [chime ? H.CHIME_LABEL[chime] : '', say ? '"' + say + '"' : ''].filter(Boolean).join(' + ');
    const how = parts.length ? parts.join(' + ') : 'nothing (both off)';
    $('now').textContent = label + ' via ' + how + ', session ' + session;
    if (!(say && settings.voice === 'recorded')) setStatus(label + ': ' + how);
    return { how, session };
  }

  // ---------- wake lock ----------
  let wakeLock = null;
  let wantWake = false;
  async function requestWake() {
    if (!hasWake) { $('wakeState').textContent = 'Wake lock: not supported'; return; }
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      $('wakeState').textContent = 'Wake lock: on';
      wakeLock.addEventListener('release', () => {
        $('wakeState').textContent = 'Wake lock: released';
        if (run) logEvent('wake lock released');
      });
    } catch (e) {
      $('wakeState').textContent = 'Wake lock: refused';
      logEvent('wake lock refused: ' + e.name);
    }
  }
  function releaseWake() {
    wantWake = false;
    if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; }
    $('wakeState').textContent = 'Wake lock: off';
  }

  // ---------- the run ----------
  let run = null; // {lockRun, t0p, t0d, ctx0, done:Set, naive, record}
  let loopTimer = null, naiveTimer = null, cueTimer = null, raf = 0;

  function elapsedMs() { return run ? performance.now() - run.t0p : 0; }
  function stamp() { return H.fmtClock(elapsedMs() / 1000); }
  function logEvent(text) {
    if (run) run.record.events.push(stamp() + ' ' + text);
  }

  function startRun(lockRun) {
    if (run) return;
    // Everything audio-related happens inside this tap, which is what iPhone requires.
    const session = applySession();
    if (settings.chimes === 'webaudio' || settings.voice === 'recorded' || settings.loud) ensureCtx();
    if (settings.chimes === 'element' || settings.keepAlive) unlockElements();
    if (settings.voice === 'speech') primeSpeech();

    run = {
      lockRun,
      t0p: performance.now(),
      t0d: Date.now(),
      ctx0: ctx ? ctx.currentTime : null,
      done: new Set(),
      naive: 0,
      prompted: false,
      lates: [],
      record: {
        when: new Date().toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }),
        from: standalone ? 'Home Screen' : 'Safari tab',
        music: settings.music,
        settings: { session: settings.session, sessionActual: session, chimes: settings.chimes, voice: settings.voice, voiceStyle: settings.voice === 'recorded' ? settings.voiceStyle : null, keepAlive: settings.keepAlive, loud: settings.loud, release: settings.release, lockRun },
        cues: [],
        events: [],
        answers: {},
      },
    };
    if (settings.keepAlive && loopEl) {
      loopEl.currentTime = 0;
      const p = loopEl.play();
      if (p && p.catch) p.catch((e) => logEvent('silent loop refused: ' + e.name));
    }
    wantWake = settings.wake && !lockRun;
    if (wantWake) requestWake(); else $('wakeState').textContent = lockRun ? 'Wake lock: off for this run' : 'Wake lock: off';

    $('log').innerHTML = '';
    $('afterCard').hidden = true;
    document.body.classList.add('running');
    $('startBtn').hidden = $('lockBtn').hidden = true;
    $('stopBtn').hidden = false;
    $('runHint').textContent = lockRun ? 'Wait for the lock prompt, early in the rest.' : 'Keep the phone propped up and listen.';

    // The naive counter exists only to show how far tick counting would drift.
    // Start the clock last, so setup work above doesn't count as lateness.
    run.t0p = performance.now();
    run.t0d = Date.now();
    run.ctx0 = ctx ? ctx.currentTime : null;
    naiveTimer = setInterval(() => { if (run) run.naive += 100; }, 100);
    loopTimer = setInterval(step, 50); // safety net; the precise wake-up is set in step()
    step();
    draw();
  }

  function step() {
    if (!run) return;
    const el = elapsedMs();
    for (const cue of H.dueCues(el, run.done)) {
      run.done.add(cue.id);
      const { lateMs, stale } = H.lateness(cue, el);
      const entry = { t: cue.t, chime: cue.chime, say: cue.say || null, lateMs: Math.round(lateMs), missed: stale };
      if (stale) {
        entry.how = 'skipped, page was paused';
        entry.session = sessionNow();
      } else {
        const r = playCue(cue.chime, cue.say);
        entry.how = r.how;
        entry.session = r.session;
        run.lates.push(lateMs);
      }
      run.record.cues.push(entry);
      addLogRow(entry);
    }
    if (run.lockRun && !run.prompted && el >= H.LOCK_PROMPT_AT * 1000) {
      run.prompted = true;
      $('lockPrompt').hidden = false;
      $('runHint').textContent = 'Lock the phone now. Unlock after the finish chime, at about 2:10.';
      logEvent('lock prompt shown');
    }
    if (el >= H.RUN_LENGTH * 1000) { finishRun(false); return; }
    // Wake up exactly when the next cue is due, measured from the real clock.
    const next = H.CUES.find((c) => !run.done.has(c.id));
    clearTimeout(cueTimer);
    if (next) cueTimer = setTimeout(step, Math.max(0, next.t * 1000 - (performance.now() - run.t0p)));
  }

  function draw() {
    if (!run) return;
    const el = elapsedMs();
    const sec = el / 1000;
    const p = H.phaseAt(sec);
    $('runCard').dataset.kind = p ? p.kind : 'done';
    $('phase').textContent = p ? p.name : 'Done';
    $('big').textContent = sec < H.FINISH_AT ? H.fmtClock(H.remainingInPhase(sec)) : 'Done';
    $('elapsed').textContent = H.fmtClock(sec);
    const dateEl = Date.now() - run.t0d;
    $('dPerf').textContent = (el / 1000).toFixed(1) + ' s';
    $('dDate').textContent = (dateEl / 1000).toFixed(1) + ' s';
    $('dGap').textContent = fmtSigned(dateEl - el);
    $('dNaive').textContent = fmtSigned(run.naive - el);
    if (run.lates.length) {
      const st = H.stats(run.lates);
      $('dLast').textContent = Math.round(run.lates[run.lates.length - 1]) + ' ms';
      $('dMax').textContent = Math.round(st.max) + ' ms';
    }
    $('dAudio').textContent = ctx && run.ctx0 !== null ? fmtSigned((ctx.currentTime - run.ctx0) * 1000 - el) + (ctx.state !== 'running' ? ' (' + ctx.state + ')' : '') : 'not used';
    $('dMissed').textContent = String(run.record.cues.filter((c) => c.missed).length);
    raf = requestAnimationFrame(draw);
  }
  function fmtSigned(ms) {
    const r = Math.round(ms);
    if (Math.abs(r) >= 10000) return (r > 0 ? '+' : '') + (r / 1000).toFixed(1) + ' s';
    return (r > 0 ? '+' : '') + r + ' ms';
  }

  function finishRun(stoppedEarly) {
    if (!run) return;
    clearInterval(loopTimer); clearInterval(naiveTimer); clearTimeout(cueTimer); clearTimeout(releaseTimer); cancelAnimationFrame(raf);
    const el = elapsedMs();
    run.record.clockGapMs = (Date.now() - run.t0d) - el;
    run.record.naiveErrMs = Math.round(run.naive - el);
    if (stoppedEarly) logEvent('stopped early');
    draw();
    cancelAnimationFrame(raf);
    if (loopEl) loopEl.pause();
    releaseWake();
    $('lockPrompt').hidden = true;
    pending = run.record;
    run = null;
    document.body.classList.remove('running');
    $('startBtn').hidden = $('lockBtn').hidden = false;
    $('stopBtn').hidden = true;
    $('phase').textContent = stoppedEarly ? 'Stopped' : 'Finished';
    $('big').textContent = stoppedEarly ? 'Stopped' : 'Done';
    $('runCard').dataset.kind = 'idle';
    $('runHint').textContent = 'Answer the quick questions below, then run again with other settings.';
    showAfter();
  }

  function addLogRow(e) {
    const li = document.createElement('li');
    if (e.missed) li.className = 'miss';
    const what = [e.chime ? H.CHIME_LABEL[e.chime] : '', e.say ? '"' + e.say + '"' : ''].filter(Boolean).join(' + ');
    li.innerHTML = '<span class="t"></span><span class="w"></span><span class="h"></span>';
    li.children[0].textContent = H.fmtClock(e.t);
    li.children[1].textContent = what;
    li.children[2].textContent = e.missed
      ? 'Missed: page was paused, ' + (e.lateMs / 1000).toFixed(1) + ' s late'
      : e.how + ', session ' + e.session + ', ' + e.lateMs + ' ms late';
    $('log').appendChild(li);
    $('logCount').textContent = $('log').children.length + ' cues';
  }

  // ---------- after a run ----------
  let pending = null;
  function showAfter() {
    const r = pending;
    if (!r) return;
    const s = H.summarizeRun(r);
    $('afterSettings').textContent = r.music + ', ' + H.describeSettings(r.settings) +
      '. ' + s.fired + ' cues played, ' + s.missed + ' missed, worst ' + s.maxLateMs + ' ms late.' +
      (r.events.length ? ' Events: ' + r.events.join('; ') + '.' : '');
    const box = $('afterQs');
    box.innerHTML = '';
    for (const q of H.RUN_QUESTIONS) {
      box.appendChild(answerRow(q.q, ['yes', 'no', 'na'], r.answers[q.id], (v) => { r.answers[q.id] = v; }));
    }
    $('afterNote').value = '';
    $('afterCard').hidden = false;
    $('afterCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  $('saveRun').addEventListener('click', () => {
    if (!pending) return;
    pending.note = $('afterNote').value.trim();
    store.runs.unshift(pending);
    store.runs = store.runs.slice(0, 40);
    save(STORE_KEY, store);
    pending = null;
    $('afterCard').hidden = true;
    renderRuns();
  });

  function answerRow(label, values, current, onPick) {
    const names = { yes: 'Yes', no: 'No', mixed: 'Mixed', na: 'n/a' };
    const row = document.createElement('div');
    row.className = 'qrow';
    const l = document.createElement('div');
    l.className = 'q';
    l.textContent = label;
    const seg = document.createElement('div');
    seg.className = 'seg mini';
    for (const v of values) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = names[v];
      b.dataset.v = v;
      if (current === v) b.classList.add('on');
      b.addEventListener('click', () => {
        for (const x of seg.children) x.classList.toggle('on', x === b);
        onPick(v);
      });
      seg.appendChild(b);
    }
    row.append(l, seg);
    return row;
  }

  // ---------- checklist ----------
  function renderChecklist() {
    const box = $('checklist');
    box.innerHTML = '';
    for (const item of H.CHECKLIST) {
      const a = store.checklist[item.id] || {};
      const row = answerRow(item.q, ['yes', 'no', 'mixed'], a.answer, (v) => {
        store.checklist[item.id] = Object.assign({}, store.checklist[item.id], { answer: v });
        save(STORE_KEY, store);
      });
      const note = document.createElement('input');
      note.type = 'text';
      note.placeholder = 'Note (optional)';
      note.value = a.note || '';
      note.addEventListener('change', () => {
        store.checklist[item.id] = Object.assign({}, store.checklist[item.id], { note: note.value.trim() });
        save(STORE_KEY, store);
      });
      row.appendChild(note);
      box.appendChild(row);
    }
  }

  function renderRuns() {
    const box = $('runs');
    box.innerHTML = '';
    $('runCount').textContent = store.runs.length === 1 ? '1 run' : store.runs.length + ' runs';
    if (!store.runs.length) {
      const li = document.createElement('li');
      li.className = 'muted';
      li.textContent = 'No saved runs yet.';
      box.appendChild(li);
      return;
    }
    for (const r of store.runs) {
      const s = H.summarizeRun(r);
      const li = document.createElement('li');
      const ans = H.RUN_QUESTIONS.map((q) => {
        const v = r.answers[q.id];
        return q.q.replace('?', '') + ': ' + (v === 'yes' ? 'yes' : v === 'no' ? 'no' : v === 'na' ? 'n/a' : '-');
      }).join(' · ');
      li.innerHTML = '<span class="w"></span><span class="h"></span><span class="h"></span>';
      li.children[0].textContent = r.when + ' · ' + r.from + ' · ' + r.music;
      li.children[1].textContent = H.describeSettings(r.settings) + ' · ' + s.missed + ' missed, worst ' + s.maxLateMs + ' ms late';
      li.children[2].textContent = ans + (r.note ? ' · ' + r.note : '');
      box.appendChild(li);
    }
  }

  // ---------- settings UI ----------
  function bindSeg(id, key, after) {
    const seg = $(id);
    const sync = () => { for (const b of seg.children) b.classList.toggle('on', b.dataset.v === settings[key]); };
    seg.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b || b.disabled || run) return;
      settings[key] = b.dataset.v;
      save(SETTINGS_KEY, settings);
      sync();
      if (after) after();
    });
    sync();
  }
  for (const t of H.SESSION_TYPES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.v = t;
    b.textContent = SESSION_LABEL[t];
    if (!hasSession && t !== 'default') b.disabled = true;
    $('segSession').appendChild(b);
  }
  function sessionNote() {
    $('sessionNote').textContent = hasSession
      ? SESSION_HELP[settings.session] + ' Right now: ' + sessionNow() + '.'
      : 'This browser has no audio session control, so only "Not set" is possible.';
  }
  bindSeg('segSession', 'session', () => { applySession(); sessionNote(); });
  bindSeg('segChimes', 'chimes');
  for (const st of H.VOICE_STYLES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.v = st.id;
    b.textContent = st.label;
    $('segStyle').appendChild(b);
  }
  const syncStyle = () => { $('segStyle').hidden = settings.voice !== 'recorded'; };
  bindSeg('segVoice', 'voice', syncStyle);
  bindSeg('segStyle', 'voiceStyle');
  syncStyle();
  bindSeg('segMusic', 'music');
  sessionNote();
  if (!hasSpeech) $('segVoice').querySelector('[data-v="speech"]').disabled = true;

  $('optWake').checked = settings.wake;
  $('optLoop').checked = settings.keepAlive;
  $('optWake').addEventListener('change', (e) => { settings.wake = e.target.checked; save(SETTINGS_KEY, settings); });
  $('optLoop').addEventListener('change', (e) => { settings.keepAlive = e.target.checked; save(SETTINGS_KEY, settings); });
  $('optLoud').checked = settings.loud;
  $('optRelease').checked = settings.release;
  $('optLoud').addEventListener('change', (e) => { if (run) { e.target.checked = settings.loud; return; } settings.loud = e.target.checked; save(SETTINGS_KEY, settings); });
  $('optRelease').addEventListener('change', (e) => { if (run) { e.target.checked = settings.release; return; } settings.release = e.target.checked; save(SETTINGS_KEY, settings); });
  $('ver').textContent = H.VERSION;

  // quick sound check
  const quick = [
    ...Object.keys(H.CHIME_LABEL).map((c) => ({ label: H.CHIME_LABEL[c], chime: c })),
    ...H.PHRASES.map((p) => ({ label: '"' + p + '"', say: p })),
  ];
  for (const q of quick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (q.say ? ' voice' : '');
    b.textContent = q.label;
    b.addEventListener('click', () => {
      if (run) return;
      applySession();
      sessionNote();
      if (settings.chimes === 'webaudio' || settings.voice === 'recorded') ensureCtx();
      if (settings.chimes === 'element') unlockElements(q.chime);
      if (q.say && settings.voice === 'off') { $('now').textContent = 'Voice is off. Pick Built-in speech or Recorded above.'; return; }
      if (q.chime && settings.chimes === 'off') { $('now').textContent = 'Chimes are off. Pick Web Audio or Audio element above.'; return; }
      playCue(q.chime || null, q.say || null);
    });
    $('quick').appendChild(b);
  }

  // ---------- buttons ----------
  $('startBtn').addEventListener('click', () => startRun(false));
  $('lockBtn').addEventListener('click', () => startRun(true));
  $('stopBtn').addEventListener('click', () => finishRun(true));
  $('lockDismiss').addEventListener('click', () => { $('lockPrompt').hidden = true; });

  $('copyBtn').addEventListener('click', async () => {
    const text = H.formatResults({ device: deviceText(), standalone, checklist: store.checklist, runs: store.runs });
    const box = $('copyBox');
    box.value = text;
    try {
      await navigator.clipboard.writeText(text);
      $('copyBtn').textContent = 'Copied';
      setTimeout(() => { $('copyBtn').textContent = 'Copy results'; }, 1800);
    } catch (e) {
      box.hidden = false;
      box.focus();
      box.select();
      $('copyBtn').textContent = 'Select the text below and copy';
    }
  });
  $('clearBtn').addEventListener('click', () => { $('confirm').hidden = false; });
  $('confirmNo').addEventListener('click', () => { $('confirm').hidden = true; });
  $('confirmYes').addEventListener('click', () => {
    store = { v: 1, runs: [], checklist: {} };
    save(STORE_KEY, store);
    $('confirm').hidden = true;
    $('copyBox').hidden = true;
    renderChecklist();
    renderRuns();
  });

  // ---------- what happens when the screen locks or the app goes away ----------
  document.addEventListener('visibilitychange', () => {
    if (!run) return;
    logEvent(document.visibilityState === 'hidden' ? 'screen off / page hidden' : 'page visible again');
    if (document.visibilityState === 'visible') {
      if (ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
      if (wantWake && (!wakeLock || wakeLock.released)) requestWake();
      step();
    }
  });
  window.addEventListener('pagehide', () => logEvent('page hidden (pagehide)'));

  renderChecklist();
  renderRuns();
})();
