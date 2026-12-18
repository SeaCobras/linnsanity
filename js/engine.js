// engine.js — thin promise wrapper around a Stockfish UCI worker.
//
// The worker is injected (workerFactory) so the trainer core can be exercised
// with a fake engine under a test DOM, the same way fetch/chess.js/document
// are injected. Nothing here touches the DOM.
//
// Jobs run strictly one at a time: UCI has a single search slot, and a
// `stop`ped search still prints its own `bestmove`, which must be consumed
// before the next `go` or it would be mistaken for that search's answer.

const MATE_CP = 10000;

// Stockfish's own strength limiter (UCI_Elo) bottoms out at 1320. Below that
// the bot plays "weak mode": it looks at Stockfish's top lines and picks one
// at random, favouring better moves less and less the lower the rating is.
// The numbers below are tuned by feel and checked for ordering with a
// self-play match -- they are NOT a calibrated rating.
export const ELO_FLOOR = 1320;      // UCI_Elo minimum
export const ELO_CEILING = 3190;    // UCI_Elo maximum
const WEAK_LINES = 8;               // how many candidate moves weak mode weighs
const WEAK_MOVETIME_MS = 150;       // short searches are noisier, which helps
const WEAK_TEMP_STRONG = 110;       // cp "temperature" just under the floor
const WEAK_TEMP_WEAKEST = 450;      // ... and at 800
const WEAK_MIN_ELO = 800;

/** Picks one of Stockfish's top lines for a sub-1320 bot. `lines` is
 *  [{ uci, cp }] best-first; `random` is injectable for tests. */
export function pickWeakMove(lines, elo, random = Math.random) {
  if (lines.length === 1) return lines[0];
  const t = Math.min(1, Math.max(0, (ELO_FLOOR - elo) / (ELO_FLOOR - WEAK_MIN_ELO)));
  const temp = WEAK_TEMP_STRONG + t * (WEAK_TEMP_WEAKEST - WEAK_TEMP_STRONG);
  const top = lines[0].cp;
  // Softmax over centipawn loss: a move `temp` cp worse is ~37% as likely.
  const weights = lines.map(l => Math.exp(-Math.min(1500, Math.max(0, top - l.cp)) / temp));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = random() * total;
  for (let i = 0; i < lines.length; i++) {
    r -= weights[i];
    if (r <= 0) return lines[i];
  }
  return lines[lines.length - 1];
}

export class EngineCancelled extends Error {
  constructor() { super('engine request cancelled'); this.name = 'EngineCancelled'; }
}

/** "score cp 43" / "score mate -3" -> centipawns from the side to move's view.
 *  Mates are folded onto the same scale (nearer mate = bigger number). */
function parseScore(line) {
  const m = / score (cp|mate) (-?\d+)/.exec(line);
  if (!m) return null;
  const n = parseInt(m[2], 10);
  if (m[1] === 'cp') return n;
  return n > 0 ? MATE_CP - n : -MATE_CP - n;
}

export function createEngine({ workerFactory }) {
  let worker = null;
  let readyPromise = null;
  let listener = null;      // current line handler, or null when idle
  let strengthElo = undefined; // last strength sent: a number (limited) or null (full)
  let multiPv = 1;             // last MultiPV sent
  let chain = Promise.resolve();
  let epoch = 0;
  let active = false;

  function send(cmd) { worker.postMessage(cmd); }

  /** Resolves once the engine answered `uci` and `isready`. Rejects (and keeps
   *  rejecting) if the worker can't be created or errors -- the caller treats
   *  that as "no engine" and falls back to plain free play. */
  function init() {
    if (readyPromise) return readyPromise;
    readyPromise = new Promise((resolve, reject) => {
      try {
        worker = workerFactory();
      } catch (err) {
        reject(err);
        return;
      }
      worker.onerror = ev => reject(new Error((ev && ev.message) || 'stockfish worker failed to load'));
      worker.onmessage = ev => {
        const line = typeof ev.data === 'string' ? ev.data : '';
        if (listener) listener(line);
      };
      let stage = 'uci';
      listener = line => {
        if (stage === 'uci' && line === 'uciok') { stage = 'ready'; send('isready'); }
        else if (stage === 'ready' && line === 'readyok') { listener = null; resolve(); }
      };
      send('uci');
    });
    return readyPromise;
  }

  /** Queues a job. A job that was queued before cancel() is dropped when its
   *  turn comes; the one already searching ends via `stop` -> `bestmove`. */
  function enqueue(job) {
    const myEpoch = epoch;
    const run = chain.then(async () => {
      if (myEpoch !== epoch) throw new EngineCancelled();
      await init();
      if (myEpoch !== epoch) throw new EngineCancelled();
      return job(myEpoch);
    });
    chain = run.catch(() => {});
    return run;
  }

  function setStrength(elo) {
    if (strengthElo === elo) return;
    strengthElo = elo;
    if (elo == null) {
      send('setoption name UCI_LimitStrength value false');
    } else {
      send('setoption name UCI_LimitStrength value true');
      send(`setoption name UCI_Elo value ${elo}`);
    }
  }

  function setMultiPv(n) {
    if (multiPv === n) return;
    multiPv = n;
    send(`setoption name MultiPV value ${n}`);
  }

  /** One search. Resolves { uci, cp, lines } from the last full (non-bound)
   *  info lines; `lines` has one { uci, cp } per MultiPV rank, best first. */
  function search(myEpoch, fen, movetime, searchMoves) {
    return new Promise((resolve, reject) => {
      let cp = null;
      const byRank = [];
      active = true;
      listener = line => {
        if (line.startsWith('info')) {
          // Bound lines are a partial result mid-aspiration-window; only a
          // full line is a real score for the position.
          if (/ (lowerbound|upperbound)/.test(line)) return;
          const s = parseScore(line);
          if (s == null) return;
          const rank = /multipv (\d+)/.exec(line);
          const pv = / pv (\S+)/.exec(line);
          if (!rank || parseInt(rank[1], 10) === 1) cp = s;
          if (rank && pv) byRank[parseInt(rank[1], 10) - 1] = { uci: pv[1], cp: s };
        } else if (line.startsWith('bestmove')) {
          listener = null;
          active = false;
          const uci = line.split(/\s+/)[1];
          if (myEpoch !== epoch) reject(new EngineCancelled());
          else if (!uci || uci === '(none)') reject(new Error('engine found no legal move'));
          else resolve({ uci, cp, lines: byRank.filter(Boolean) });
        }
      };
      send(`position fen ${fen}`);
      send(`go movetime ${movetime}` + (searchMoves ? ` searchmoves ${searchMoves}` : ''));
    });
  }

  /** Grades one move: how good was `uci` in `fen` versus the engine's pick?
   *  Scores are centipawns from the mover's point of view. */
  function evaluate(fen, { uci, movetime = 400 }) {
    return enqueue(async myEpoch => {
      setStrength(null);
      setMultiPv(1);
      const best = await search(myEpoch, fen, movetime);
      if (best.uci === uci) {
        return { bestUci: best.uci, bestCp: best.cp, playedCp: best.cp };
      }
      const played = await search(myEpoch, fen, movetime, uci);
      return { bestUci: best.uci, bestCp: best.cp, playedCp: played.cp };
    });
  }

  /** The bot's reply, at a deliberately limited strength. At or above the
   *  UCI_Elo floor that is Stockfish's own limiter; below it, weak mode. */
  function bestMove(fen, { elo = 1500, movetime = 300, random = Math.random } = {}) {
    return enqueue(async myEpoch => {
      if (elo >= ELO_FLOOR) {
        setMultiPv(1);
        setStrength(Math.min(ELO_CEILING, elo));
        const res = await search(myEpoch, fen, movetime);
        return { uci: res.uci, cp: res.cp };
      }
      setStrength(null);
      setMultiPv(WEAK_LINES);
      const res = await search(myEpoch, fen, Math.min(movetime, WEAK_MOVETIME_MS));
      const pick = res.lines.length ? pickWeakMove(res.lines, elo, random) : { uci: res.uci, cp: res.cp };
      return { uci: pick.uci, cp: pick.cp };
    });
  }

  /** Drops queued work and stops the running search. Callers waiting on a
   *  cancelled job get an EngineCancelled rejection. */
  function cancel() {
    epoch += 1;
    if (active && worker) send('stop');
  }

  return { init, evaluate, bestMove, cancel };
}
