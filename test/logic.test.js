const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../logic.js');

test('sequence finishes at 2:00 and every cue is inside the run', () => {
  assert.equal(H.FINISH_AT, 120);
  for (const c of H.CUES) assert.ok(c.t >= 0 && c.t <= H.FINISH_AT, 'cue at ' + c.t);
  assert.equal(H.CUES.at(-1).chime, 'finish');
  assert.equal(H.CUES.at(-1).say, 'Workout complete');
});

test('cues are in time order with unique ids', () => {
  for (let i = 1; i < H.CUES.length; i++) assert.ok(H.CUES[i].t >= H.CUES[i - 1].t);
  assert.equal(new Set(H.CUES.map((c) => c.id)).size, H.CUES.length);
});

test('every required chime and phrase is used', () => {
  const chimes = new Set(H.CUES.map((c) => c.chime));
  for (const c of ['start', 'tick', 'halfway', 'tenSeconds', 'finish']) assert.ok(chimes.has(c), c);
  const said = new Set(H.CUES.map((c) => c.say).filter(Boolean));
  for (const p of H.PHRASES) assert.ok(said.has(p), p);
});

test('3-2-1 ticks come right before each start and the finish', () => {
  for (const at of [10, 50, 110, 120]) {
    for (const k of [1, 2, 3]) assert.ok(H.CUES.some((c) => c.t === at - k && c.chime === 'tick'), 'tick at ' + (at - k));
  }
});

test('halfway and 10-second cues land where they should', () => {
  // work 10..50: halfway 30, ten-second 40. Rest 50..110: halfway 80, ten-second 100.
  for (const t of [30, 80]) assert.ok(H.CUES.some((c) => c.t === t && c.chime === 'halfway'));
  for (const t of [40, 100]) assert.ok(H.CUES.some((c) => c.t === t && c.chime === 'tenSeconds' && c.say === 'Ten seconds'));
});

test('phases cover the whole run without gaps', () => {
  assert.equal(H.PHASES[0].from, 0);
  assert.equal(H.PHASES.at(-1).to, H.RUN_LENGTH);
  for (let i = 1; i < H.PHASES.length; i++) assert.equal(H.PHASES[i].from, H.PHASES[i - 1].to);
  assert.equal(H.phaseAt(0).name, 'Get ready');
  assert.equal(H.phaseAt(49.99).kind, 'work');
  assert.equal(H.phaseAt(50).kind, 'rest');
  assert.equal(H.phaseAt(H.RUN_LENGTH), null);
});

test('lock prompt falls in the rest, before the rest halfway cue', () => {
  assert.equal(H.phaseAt(H.LOCK_PROMPT_AT).kind, 'rest');
  assert.ok(H.LOCK_PROMPT_AT < 80);
});

test('dueCues follows elapsed time, not ticks, and skips done cues', () => {
  const done = new Set();
  assert.deepEqual(H.dueCues(0, done).map((c) => c.t), [0]);
  done.add(0);
  assert.deepEqual(H.dueCues(6999, done), []);
  assert.deepEqual(H.dueCues(9000, done).map((c) => c.t), [7, 8, 9]);
  // a big jump (page was paused) returns everything that came due
  assert.equal(H.dueCues(200000, new Set()).length, H.CUES.length);
});

test('lateness marks cues over 2 seconds late as stale', () => {
  const cue = { t: 40 };
  assert.deepEqual(H.lateness(cue, 40030), { lateMs: 30, stale: false });
  assert.equal(H.lateness(cue, 42000).stale, false);
  assert.equal(H.lateness(cue, 42001).stale, true);
  assert.equal(H.lateness(cue, 39000).lateMs, 0);
});

test('remaining time counts down within each phase', () => {
  assert.equal(H.remainingInPhase(0), 10);
  assert.equal(H.remainingInPhase(9.2), 1);
  assert.equal(H.remainingInPhase(10), 40);
  assert.equal(H.remainingInPhase(50), 60);
  assert.equal(H.fmtClock(75), '1:15');
  assert.equal(H.fmtClock(0), '0:00');
});

test('stats handles empty and normal lists', () => {
  assert.deepEqual(H.stats([]), { n: 0, avg: 0, max: 0 });
  assert.deepEqual(H.stats([10, 20, 60]), { n: 3, avg: 30, max: 60 });
});

test('every chime renders, stays in range and starts and ends quietly', () => {
  for (const name of Object.keys(H.NOTES)) {
    const s = H.renderChime(name, 44100);
    assert.equal(s.length, Math.ceil(H.chimeLength(name) * 44100));
    let peak = 0;
    for (const v of s) peak = Math.max(peak, Math.abs(v));
    assert.ok(peak > 0.1 && peak <= 1, name + ' peak ' + peak);
    assert.ok(Math.abs(s[0]) < 0.01, name + ' clicks at start');
    assert.ok(Math.abs(s[s.length - 1]) < 0.01, name + ' clicks at end');
  }
  assert.throws(() => H.renderChime('nope', 44100));
});

test('WAV encoder writes a valid header and samples', () => {
  const samples = new Float32Array([0, 1, -1, 0.5]);
  const b = H.encodeWav(samples, 44100);
  const txt = (o, n) => String.fromCharCode(...b.slice(o, o + n));
  assert.equal(txt(0, 4), 'RIFF');
  assert.equal(txt(8, 4), 'WAVE');
  assert.equal(txt(36, 4), 'data');
  const v = new DataView(b.buffer);
  assert.equal(v.getUint32(24, true), 44100);
  assert.equal(v.getUint32(40, true), 8);
  assert.equal(b.length, 44 + 8);
  assert.equal(v.getInt16(46, true), 32767);
  assert.equal(v.getInt16(48, true), -32768);
});

test('summarizeRun separates played and missed cues', () => {
  const run = { cues: [{ lateMs: 10 }, { lateMs: 30 }, { lateMs: 45000, missed: true }], clockGapMs: 3.4 };
  assert.deepEqual(H.summarizeRun(run), { fired: 2, missed: 1, avgLateMs: 20, maxLateMs: 30, clockGapMs: 3 });
});

test('formatResults includes device, checklist answers and runs', () => {
  const text = H.formatResults({
    device: 'iOS 18.5', standalone: true,
    checklist: { awake: { answer: 'yes', note: 'all run' } },
    runs: [{ when: 'Sat 9:00 AM', from: 'Home Screen', music: 'Apple Music', settings: { session: 'playback', chimes: 'webaudio', voice: 'speech', keepAlive: false, lockRun: true }, cues: [{ lateMs: 5 }], events: ['0:53 screen off / page hidden'], answers: { chimes: 'yes', paused: 'no' }, note: 'great' }],
  });
  assert.match(text, /iOS 18\.5/);
  assert.match(text, /Home Screen icon/);
  assert.match(text, /screen stayed awake for the whole run: Yes \(all run\)/);
  assert.match(text, /session playback, chimes Web Audio, voice speech, lock-screen run/);
  assert.match(text, /Heard the chimes Yes/);
  assert.match(text, /Music ever left paused No/);
  assert.match(text, /screen off/);
  assert.ok(!text.includes('—'), 'no em dashes');
});

test('isValidStore rejects junk', () => {
  assert.equal(H.isValidStore(null), false);
  assert.equal(H.isValidStore({ v: 2, runs: [], checklist: {} }), false);
  assert.equal(H.isValidStore({ v: 1, runs: 'x', checklist: {} }), false);
  assert.equal(H.isValidStore({ v: 1, runs: [], checklist: {} }), true);
});

test('every phrase has a recorded clip file', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  assert.equal(H.clipFile('Rest, one minute', 'reed'), 'voice/reed/rest-one-minute.wav');
  for (const st of H.VOICE_STYLES) for (const p of H.PHRASES) assert.ok(fs.existsSync(path.join(__dirname, '..', H.clipFile(p, st.id))), st.id + ' ' + p);
});
