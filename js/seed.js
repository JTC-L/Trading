// Seeded sessions. A scripted session's every random choice — the market, the story, which puzzles come up,
// how customers behave — comes from a generator seeded by the session's code, reseeded at the start of every
// step. So the same session played the same way always goes the same way, a session can be replayed, and two
// people can play the same one (with the same configuration) by sharing its code.
//
// While a scripted session runs, Math.random is the seeded generator; it's put back when the session stops.

const NATIVE_RANDOM = Math.random;

// mulberry32: small, fast, and good enough for a game.
function seededRandom(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function useSeed(seed) { Math.random = seededRandom(seed); }
function useNativeRandom() { Math.random = NATIVE_RANDOM; }

// A step's own seed: the same for the same session and step, whatever happened before it.
function stepSeed(seed, step) { return (Math.imul(seed ^ 0x9E3779B9, 2654435761) + Math.imul(step + 1, 40503)) >>> 0; }

// Session codes: the seed in base 36, six or seven characters ("k3f9a2").
function newSessionSeed() { return Math.floor(NATIVE_RANDOM() * 4294967296) >>> 0; }
function sessionCode(seed) { return (seed >>> 0).toString(36); }

// What the user types in the session box: a code the app gave out (the seed in base 36), or any name at all
// (answers of 2026-12-01), e.g. "Tuesday PCP mock #2". Case and the spaces around it don't count. A name is folded
// onto 30 characters (the 31st is added to the 1st, the 32nd to the 2nd...) and hashed into a seed, so any name
// works, and different names can share a game (there are only 2^32 seeds). Blank: null (a new session).
const SESSION_NAME_FOLD = 30;

// What the session is called on screen: the name typed for it, if that's what gave this seed; else its code.
function sessionLabel() {
  const typed = String(APP.config.sessionCode || '').trim();
  return typed && parseSessionCode(typed) === APP.script.seed ? typed : sessionCode(APP.script.seed);
}
const escapeHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function parseSessionCode(code) {
  const s = String(code || '').trim().toLowerCase();
  if (!s) return null;
  if (/^[0-9a-z]{1,7}$/.test(s)) { // a code the app gave out keeps its game
    const n = parseInt(s, 36);
    if (n <= 4294967295) return n;
  }
  const chars = [...s], slots = new Array(Math.min(chars.length, SESSION_NAME_FOLD)).fill(0);
  chars.forEach((ch, i) => { slots[i % SESSION_NAME_FOLD] += ch.codePointAt(0); });
  let h = 0x811C9DC5; // FNV-1a over the folded characters
  slots.forEach(v => { for (let k = 0; k < 4; k++) { h ^= (v >>> (8 * k)) & 0xFF; h = Math.imul(h, 0x01000193); } });
  return h >>> 0;
}
