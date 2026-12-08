/* HIIT audio test: pure logic, no page code. Tested by `npm test`. */
(function (root) {
  'use strict';

  // ---------- the scripted run (seconds from Start) ----------
  // Get ready 10 s, work 40 s, rest 60 s, work 10 s, finish at 2:00, then 10 s to hear the music recover.
  const RUN_LENGTH = 130;
  const FINISH_AT = 120;
  const LOCK_PROMPT_AT = 52; // lock-screen run: "lock the phone now" shows here (early in the rest)

  const PHASES = [
    { name: 'Get ready', from: 0, to: 10, kind: 'ready' },
    { name: 'Work', from: 10, to: 50, kind: 'work' },
    { name: 'Rest', from: 50, to: 110, kind: 'rest' },
    { name: 'Work', from: 110, to: 120, kind: 'work' },
    { name: 'Listen: does the music come back?', from: 120, to: RUN_LENGTH, kind: 'done' },
  ];

  const CUES = [
    { t: 0, chime: 'getReady', say: 'Get ready' },
    { t: 7, chime: 'tick' }, { t: 8, chime: 'tick' }, { t: 9, chime: 'tick' },
    { t: 10, chime: 'start', say: 'Work' },
    { t: 30, chime: 'halfway', say: 'Halfway' },
    { t: 40, chime: 'tenSeconds', say: 'Ten seconds' },
    { t: 47, chime: 'tick' }, { t: 48, chime: 'tick' }, { t: 49, chime: 'tick' },
    { t: 50, chime: 'rest', say: 'Rest, one minute' },
    { t: 80, chime: 'halfway', say: 'Halfway' },
    { t: 100, chime: 'tenSeconds', say: 'Ten seconds' },
    { t: 107, chime: 'tick' }, { t: 108, chime: 'tick' }, { t: 109, chime: 'tick' },
    { t: 110, chime: 'start', say: 'Work' },
    { t: 117, chime: 'tick' }, { t: 118, chime: 'tick' }, { t: 119, chime: 'tick' },
    { t: 120, chime: 'finish', say: 'Workout complete' },
  ].map((c, i) => Object.assign({ id: i }, c));

  const CHIME_LABEL = {
    getReady: 'Get-ready tone', tick: 'Countdown tick', start: 'Start chime', rest: 'Rest chime',
    halfway: 'Halfway bell', tenSeconds: '10-second warning', finish: 'Finish chime',
  };
  const PHRASES = ['Get ready', 'Work', 'Halfway', 'Ten seconds', 'Rest, one minute', 'Workout complete'];
  const VERSION = '6';
  const VOICE_STYLES = [
    { id: 'samantha', label: 'Samantha, calm' },
    { id: 'samantha-energetic', label: 'Samantha, energetic' },
    { id: 'reed', label: 'Reed (man), energetic' },
    { id: 'karen', label: 'Karen (Australian)' },
  ];
  /** File of the recorded clip, e.g. ("Rest, one minute", "reed") -> "voice/reed/rest-one-minute.wav". */
  function clipFile(phrase, style) {
    return 'voice/' + (style || 'samantha') + '/' + phrase.toLowerCase().replace(/[^a-z ]/g, '').trim().replace(/ +/g, '-') + '.wav';
  }

  // A cue more than this late is treated as missed (the page was paused) and is not played,
  // so a locked phone doesn't blast a pile of stale cues the moment it wakes.
  const STALE_MS = 2000;

  function phaseAt(sec) {
    for (const p of PHASES) if (sec >= p.from && sec < p.to) return p;
    return null;
  }

  /** Cues whose time has come (t*1000 <= elapsedMs) and that are not in `done` (a Set of ids). */
  function dueCues(elapsedMs, done) {
    return CUES.filter((c) => c.t * 1000 <= elapsedMs && !done.has(c.id));
  }

  /** Classify a cue by how late it fired. */
  function lateness(cue, elapsedMs) {
    const lateMs = Math.max(0, elapsedMs - cue.t * 1000);
    return { lateMs, stale: lateMs > STALE_MS };
  }

  /** Seconds left in the current phase, rounded up, for the big readout. */
  function remainingInPhase(sec) {
    const p = phaseAt(sec);
    if (!p) return 0;
    return Math.max(0, Math.ceil(p.to - sec - 1e-9));
  }

  function fmtClock(sec) {
    const s = Math.max(0, Math.floor(sec));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function stats(values) {
    if (!values.length) return { n: 0, avg: 0, max: 0 };
    let sum = 0, max = -Infinity;
    for (const v of values) { sum += v; if (v > max) max = v; }
    return { n: values.length, avg: sum / values.length, max };
  }

  // ---------- chime synthesis (same notes as the shelved native app) ----------
  const NOTES = {
    start: [[659.25, 0, 0.22, 0.55], [987.77, 0.12, 0.45, 0.6]],
    rest: [[783.99, 0, 0.25, 0.45], [523.25, 0.14, 0.5, 0.45]],
    tick: [[1318.5, 0, 0.09, 0.5]],
    halfway: [[1046.5, 0, 0.7, 0.45]],
    tenSeconds: [[1174.7, 0, 0.1, 0.45], [1174.7, 0.16, 0.1, 0.45]],
    getReady: [[587.33, 0, 0.5, 0.45]],
    finish: [[523.25, 0, 0.5, 0.45], [659.25, 0.15, 0.5, 0.45], [783.99, 0.3, 0.5, 0.45], [1046.5, 0.45, 1.0, 0.55]],
  };

  function chimeLength(name) {
    const notes = NOTES[name];
    if (!notes) throw new Error('unknown chime ' + name);
    return Math.max(...notes.map((n) => n[1] + n[2])) + 0.02;
  }

  /** Render a chime to mono samples in -1..1. */
  function renderChime(name, rate) {
    const notes = NOTES[name];
    if (!notes) throw new Error('unknown chime ' + name);
    const frames = Math.ceil(chimeLength(name) * rate);
    const out = new Float32Array(frames);
    for (const [freq, start, length, gain] of notes) {
      const first = Math.floor(start * rate), count = Math.floor(length * rate);
      for (let k = 0; k < count && first + k < frames; k++) {
        const t = k / rate;
        const attack = Math.min(1, t / 0.006);
        const decay = Math.exp((-t * 5.5) / length);
        const release = Math.min(1, (length - t) / 0.02);
        const w = 2 * Math.PI * freq * t;
        const tone = Math.sin(w) + 0.25 * Math.sin(2 * w) + 0.08 * Math.sin(3 * w);
        out[first + k] += tone * gain * attack * decay * release * 0.75;
      }
    }
    for (let i = 0; i < frames; i++) out[i] = Math.max(-1, Math.min(1, out[i]));
    return out;
  }

  /** 16-bit mono PCM WAV bytes from samples. */
  function encodeWav(samples, rate) {
    const n = samples.length;
    const buf = new ArrayBuffer(44 + n * 2);
    const v = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE');
    str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
    str(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Uint8Array(buf);
  }

  // ---------- results ----------
  const SESSION_TYPES = ['default', 'auto', 'ambient', 'playback', 'transient', 'transient-solo'];

  const CHECKLIST = [
    { id: 'overApple', q: 'Chimes and voice play over Apple Music without stopping it' },
    { id: 'overAmazon', q: 'Chimes and voice play over Amazon Music without stopping it' },
    { id: 'dips', q: 'The music dips (gets quieter) during cues' },
    { id: 'comesBack', q: 'The music comes back to full volume after every cue' },
    { id: 'leftPaused', q: 'Something left my music paused at least once' },
    { id: 'homeScreen', q: 'It works from the Home Screen icon' },
    { id: 'safariTab', q: 'It works in a Safari tab' },
    { id: 'awake', q: 'The screen stayed awake for the whole run' },
    { id: 'timing', q: 'The timing looked accurate (drift numbers small)' },
    { id: 'locked', q: 'Cues kept playing with the screen locked' },
  ];

  const RUN_QUESTIONS = [
    { id: 'chimes', q: 'Heard the chimes?' },
    { id: 'voice', q: 'Heard the voice?' },
    { id: 'dipped', q: 'Music dipped during cues?' },
    { id: 'back', q: 'Music came back every time?' },
    { id: 'paused', q: 'Music ever left paused?' },
  ];

  function describeSettings(s) {
    const parts = ['session ' + (!s.session || s.session === 'default' ? 'not set' : s.session), 'chimes ' + ({ webaudio: 'Web Audio', element: 'audio element', off: 'off' }[s.chimes] || s.chimes), 'voice ' + ({ speech: 'speech', recorded: 'recorded clips' + (s.voiceStyle ? ' (' + s.voiceStyle + ')' : ''), off: 'off' }[s.voice] || s.voice)];
    if (s.loud) parts.push('loud chimes');
    if (s.release) parts.push('release after cue');
    if (s.keepAlive) parts.push('silent loop on');
    if (s.lockRun) parts.push('lock-screen run');
    return parts.join(', ');
  }

  function summarizeRun(run) {
    const late = run.cues.filter((c) => !c.missed).map((c) => c.lateMs);
    const st = stats(late);
    const missed = run.cues.filter((c) => c.missed).length;
    return {
      fired: late.length,
      missed,
      avgLateMs: Math.round(st.avg),
      maxLateMs: Math.round(st.max),
      clockGapMs: Math.round(run.clockGapMs || 0),
    };
  }

  function answerText(a) {
    return a === 'yes' ? 'Yes' : a === 'no' ? 'No' : a === 'mixed' ? 'Mixed' : a === 'na' ? 'n/a' : '-';
  }

  function formatResults(data) {
    const lines = [];
    lines.push('HIIT audio test results (page version ' + VERSION + ')');
    lines.push('Device: ' + (data.device || 'unknown'));
    lines.push('Opened from: ' + (data.standalone ? 'Home Screen icon' : 'Safari tab'));
    lines.push('');
    lines.push('Checklist');
    for (const item of CHECKLIST) {
      const a = (data.checklist || {})[item.id] || {};
      lines.push('- ' + item.q + ': ' + answerText(a.answer) + (a.note ? ' (' + a.note + ')' : ''));
    }
    lines.push('');
    lines.push('Runs (newest first)');
    const runs = data.runs || [];
    if (!runs.length) lines.push('- none yet');
    runs.forEach((r, i) => {
      const s = summarizeRun(r);
      lines.push((i + 1) + '. ' + (r.when || '') + ', ' + (r.from || '') + ', ' + (r.music || 'music app not set'));
      lines.push('   ' + describeSettings(r.settings));
      lines.push('   cues played: ' + s.fired + ', missed: ' + s.missed + ', avg late ' + s.avgLateMs + ' ms, max late ' + s.maxLateMs + ' ms, clock gap ' + s.clockGapMs + ' ms');
      if (r.events && r.events.length) lines.push('   events: ' + r.events.join('; '));
      const ans = RUN_QUESTIONS.map((q) => q.q.replace('?', '') + ' ' + answerText((r.answers || {})[q.id])).join(', ');
      lines.push('   ' + ans);
      if (r.note) lines.push('   note: ' + r.note);
    });
    return lines.join('\n');
  }

  function isValidStore(d) {
    return !!d && typeof d === 'object' && d.v === 1 && Array.isArray(d.runs) && typeof d.checklist === 'object' && d.checklist !== null;
  }

  const api = {
    VERSION, VOICE_STYLES, clipFile, RUN_LENGTH, FINISH_AT, LOCK_PROMPT_AT, PHASES, CUES, CHIME_LABEL, PHRASES, STALE_MS, NOTES,
    SESSION_TYPES, CHECKLIST, RUN_QUESTIONS,
    phaseAt, dueCues, lateness, remainingInPhase, fmtClock, stats,
    chimeLength, renderChime, encodeWav, describeSettings, summarizeRun, formatResults, isValidStore,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.HAT = api;
})(this);
