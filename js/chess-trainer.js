// chess-trainer.js — browser bootstrap.
//
// chess.js is loaded from jsDelivr as a plain ES module -- pinned to an exact
// version and the literal dist file (confirmed dependency-free) so this stays
// a static import with no bundler, matching the rest of the site.
//
// Stockfish is self-hosted (js/vendor/stockfish, single-threaded lite build, so
// no special headers needed) and only started on the first off-book move:
// createEngine() does not touch the Worker until something asks it to search.
import { Chess } from 'https://cdn.jsdelivr.net/npm/chess.js@1.4.0/dist/esm/chess.js';
import { initTrainer } from './chess-trainer-core.js';
import { createEngine } from './engine.js';

const engine = createEngine({
  workerFactory: () => new Worker('js/vendor/stockfish/stockfish-19-lite-single.js'),
});

initTrainer({
  fetchImpl: (...args) => fetch(...args),
  ChessCtor: Chess,
  doc: document,
  engine,
  // Reading window.localStorage itself can throw when site data is blocked.
  storage: (() => { try { return window.localStorage; } catch (err) { return null; } })(),
});
