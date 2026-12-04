// Chat and name filter. Shared so the server (which enforces it) and the
// browser (which can warn early) agree. Catches common tricks like "sh1t",
// "f.u.c.k" and "shiiit" without blocking innocent words like "class".

// Slurs and the worst words: blocked anywhere, even inside other words.
const STRONG = [
  'nigger', 'nigga', 'faggot', 'retard', 'tranny', 'kike', 'spic', 'chink', 'wetback', 'raghead',
  'coon', 'dyke', 'rape', 'rapist', 'pedo', 'paedo', 'nazi', 'hitler', 'kys', 'killyourself',
];
// Swear words: blocked as whole words only.
const WORDS = [
  'fuck', 'fucker', 'fucking', 'fucked', 'motherfucker', 'shit', 'shitty', 'bullshit', 'bitch', 'bitches',
  'cunt', 'dick', 'dickhead', 'cock', 'pussy', 'asshole', 'ass', 'arse', 'arsehole', 'bastard', 'slut',
  'whore', 'wanker', 'twat', 'prick', 'porn', 'sex', 'penis', 'vagina', 'boobs', 'tits', 'cum',
];
// Names nobody can take, so no one can pretend to be staff
const RESERVED = ['admin', 'administrator', 'moderator', 'mod', 'staff', 'system', 'server', 'pinerush', 'official', 'support', 'owner', 'dev', 'developer'];

const LEET = { 0: 'o', 1: 'i', 2: 'z', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', 9: 'g', '@': 'a', $: 's', '!': 'i', '|': 'i', '+': 't' };

// lower case, numbers and symbols read as letters, repeats squashed ("shiiit" -> "shit")
function norm(s) {
  let out = '';
  for (const ch of String(s).toLowerCase()) out += LEET[ch] ?? ch;
  return out.replace(/[^a-z]/g, '').replace(/(.)\1+/g, '$1');
}
// the same, but keeping word breaks
const normWords = (s) => String(s).split(/[\s,.;:?"'()[\]{}<>/\\-]+/).map(norm).filter(Boolean);

const STRONG_N = STRONG.map(norm);
const WORDS_N = new Set(WORDS.map(norm));

function hasStrong(n) { return STRONG_N.some((w) => n.includes(w)); }

// Is this chat message OK as it is?
export function isClean(text) {
  const whole = norm(text);
  if (hasStrong(whole)) return false;
  // also catch spaced-out words like "f u c k" by joining single letters
  const joined = norm(String(text).replace(/\b(\w)\s+(?=\w\b)/g, '$1'));
  if (hasStrong(joined)) return false;
  return !normWords(text).some((w) => WORDS_N.has(w)) && !normWords(String(text).replace(/\b(\w)[\s.*_-]+(?=\w\b)/g, '$1')).some((w) => WORDS_N.has(w));
}

// Chat with bad words starred out (whole message starred if it has a slur)
export function cleanChat(text) {
  const s = String(text);
  if (hasStrong(norm(s)) || hasStrong(norm(s.replace(/\b(\w)\s+(?=\w\b)/g, '$1')))) return '*'.repeat(Math.min(12, s.length));
  const masked = s.replace(/[^\s]+/g, (tok) => (WORDS_N.has(norm(tok)) ? '*'.repeat(tok.length) : tok));
  // still not clean (a word spelled out with spaces): star the whole message
  return isClean(masked) ? masked : '*'.repeat(Math.min(12, s.length));
}
// words that are never fine at the start of a name ("fuckboy", "shitlord")
const NAME_STARTS = ['fuck', 'shit', 'cunt', 'bitch', 'whore', 'slut', 'porn', 'penis'].map(norm);

// Can someone use this as a username or room name? Returns null, or the reason it can't be used.
export function nameProblem(name) {
  const n = norm(name);
  if (hasStrong(n)) return 'That name is not allowed';
  // split "AssKicker" / "Sh1tDriver" / "ass_kicker" into words
  const parts = String(name).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9@$!|+]+/).map(norm).filter(Boolean);
  if (parts.some((p) => WORDS_N.has(p) || NAME_STARTS.some((w) => p.startsWith(w))) || WORDS_N.has(n) || NAME_STARTS.some((w) => n.startsWith(w))) return 'That name is not allowed';
  if (RESERVED.some((r) => n === r || n.startsWith(r) && n.length <= r.length + 3)) return 'That name is reserved';
  return null;
}
