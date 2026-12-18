// chess-trainer-core.js — game logic, DOM-injected so it can run under a test
// DOM as well as the real browser. See chess-trainer.js for the browser
// bootstrap that wires this up to the CDN chess.js, the Stockfish engine
// (js/engine.js; optional -- without it off-book play is unscored free play)
// and the real page.

/**
 * Everything below is a single factory so it can be exercised under a fake
 * DOM/fetch in tests without touching the CDN import above.
 */
export function initTrainer({ fetchImpl, ChessCtor, doc, engine, storage }) {
  const pickerView = doc.getElementById('picker-view');
  const boardView = doc.getElementById('board-view');
  const colorBtns = doc.querySelectorAll('.chess-color-btn');
  const openingListEl = doc.getElementById('opening-list');
  const pickerErrorEl = doc.getElementById('picker-error');
  const backBtn = doc.getElementById('back-btn');
  const resetBtn = doc.getElementById('reset-btn');
  const backMoveBtn = doc.getElementById('back-move-btn');
  const prevBtn = doc.getElementById('view-prev-btn');
  const nextBtn = doc.getElementById('view-next-btn');
  const reviewEl = doc.getElementById('chess-review');
  const ratingEl = doc.getElementById('rating-input');
  const ratingOutEl = doc.getElementById('rating-value');
  const ratingNoteEl = doc.getElementById('rating-note');
  const boardEl = doc.getElementById('chess-board');
  const statusEl = doc.getElementById('chess-status');
  const feedbackEl = doc.getElementById('chess-feedback');
  const scoreEl = doc.getElementById('chess-score');
  const titleEl = doc.getElementById('opening-title');

  const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  const WHITE_GLYPHS = { p: '♙', n: '♘', b: '♗', r: '♖', q: '♕', k: '♔' };
  const BLACK_GLYPHS = { p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚' };
  const BOT_MOVE_DELAY_MS = 450;

  // Points by rank within a player node's move list. The generator caps
  // player-turn alternatives at 4 (see build-openings.js DEFAULTS.playerBranches),
  // so there are exactly four tiers, not five -- a move outside this list has
  // no tree data at all, which is the same event as going off-book.
  const RANK_POINTS = [100, 75, 50, 25];
  const RANK_LABEL = ['the top book move', 'the 2nd most common move', 'the 3rd most common move', 'a playable but rare choice'];

  // Off-book, Stockfish grades your moves and plays the other side. Loss is in
  // centipawns versus the engine's own pick; same four tiers as the book ranks.
  // (Short searches wobble by ~10-15 cp, hence the wider top tier.)
  const ENGINE_BOT_MOVETIME_MS = 350;

  // Bot strength: a slider in steps of 100, remembered between visits.
  const RATING_KEY = 'chess-bot-rating';
  const RATING_MIN = 800;
  const RATING_MAX = 3000;
  const RATING_STEP = 100;
  const RATING_DEFAULT = 1600;
  const RATING_APPROX_BELOW = 1300; // engine.js weak mode (below 1320) isn't a measured rating

  function clampRating(n) {
    const v = Math.round(Number(n) / RATING_STEP) * RATING_STEP;
    if (!Number.isFinite(v)) return RATING_DEFAULT;
    return Math.min(RATING_MAX, Math.max(RATING_MIN, v));
  }

  // localStorage can be missing, blocked or full -- never let that break the page.
  function loadRating() {
    try {
      const v = storage && storage.getItem(RATING_KEY);
      return v == null ? RATING_DEFAULT : clampRating(v);
    } catch (err) {
      return RATING_DEFAULT;
    }
  }

  function saveRating(n) {
    try { if (storage) storage.setItem(RATING_KEY, String(n)); } catch (err) { /* not saved; fine */ }
  }
  const LOSS_TIERS = [
    { maxLoss: 15, points: 100, cls: 'feedback-best', label: 'a strong move' },
    { maxLoss: 35, points: 75, cls: 'feedback-partial', label: 'a good move' },
    { maxLoss: 80, points: 50, cls: 'feedback-partial', label: 'a small inaccuracy' },
    { maxLoss: 150, points: 25, cls: 'feedback-miss', label: 'a mistake' },
    { maxLoss: Infinity, points: 0, cls: 'feedback-miss', label: 'a blunder' },
  ];

  // Lichess (and so the opening trees) write castling as king-takes-rook,
  // e.g. e8h8; chess.js and Stockfish use the king's real destination, e8g8.
  // pathUci and the tree keys use the tree's form, the engine/chess.js the other.
  const CASTLE_TREE_TO_STD = { e1h1: 'e1g1', e1a1: 'e1c1', e8h8: 'e8g8', e8a8: 'e8c8' };
  const CASTLE_STD_TO_TREE = { e1g1: 'e1h1', e1c1: 'e1a1', e8g8: 'e8h8', e8c8: 'e8a8' };

  const state = {
    index: null,
    tree: null,
    opening: null,
    chess: null,
    pathUci: [],
    selectedSquare: null,
    draggedFrom: null,
    offBook: false,
    awaitingBot: false,
    score: { totalPoints: 0, gradedMoves: 0 },
    lastMove: null,
    // Bumped on every restart / leaving the board. Async work (bot timer,
    // engine searches) captures it up front and drops its result if it changed.
    gameId: 0,
    engineDown: false,
    engineWarm: false,
    // The grading line for your last move. The reply (book bot or Stockfish)
    // is shown underneath it instead of replacing it.
    verdict: '',
    botElo: loadRating(),
    // Every position so far (index 0 = the standard start, then each setup move
    // and each played move), for arrow-key review. viewIdx null = the live game.
    positions: [],
    viewIdx: null,
    // One snapshot per move of yours, taken just before you play it ("move back").
    history: [],
  };

  function engineUsable() {
    return !!engine && !state.engineDown;
  }

  // ------------------------------------------------------------------
  // Data loading
  // ------------------------------------------------------------------

  async function loadIndex() {
    const res = await fetchImpl('js/data/openings/index.json');
    if (!res.ok) throw new Error(`index.json: HTTP ${res.status}`);
    const data = await res.json();
    state.index = data.openings || [];
  }

  async function loadTree(id) {
    const res = await fetchImpl(`js/data/openings/${id}.json`);
    if (!res.ok) throw new Error(`${id}.json: HTTP ${res.status}`);
    return res.json();
  }

  // ------------------------------------------------------------------
  // Picker
  // ------------------------------------------------------------------

  function renderOpeningList(color) {
    const items = state.index.filter(o => o.playerColor === color);
    openingListEl.innerHTML = '';
    items.forEach(o => {
      const item = doc.createElement('div');
      item.className = 'chess-opening-item';
      item.setAttribute('role', 'button');
      item.tabIndex = 0;

      const name = doc.createElement('span');
      name.className = 'name';
      name.textContent = o.name;

      const setup = doc.createElement('span');
      setup.className = 'setup';
      setup.textContent = o.setupSan.join(' ');

      item.appendChild(name);
      item.appendChild(setup);
      item.addEventListener('click', () => selectOpening(o.id));
      item.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectOpening(o.id); }
      });
      openingListEl.appendChild(item);
    });
    openingListEl.hidden = false;
  }

  colorBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      colorBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderOpeningList(btn.dataset.color);
    });
  });

  async function selectOpening(id) {
    pickerErrorEl.hidden = true;
    try {
      state.tree = await loadTree(id);
    } catch (err) {
      pickerErrorEl.hidden = false;
      pickerErrorEl.textContent = `couldn't load that opening: ${err.message}`;
      return;
    }
    const meta = state.index.find(o => o.id === id);
    state.opening = meta
      ? meta
      : { id: state.tree.id, name: state.tree.name, playerColor: state.tree.playerColor };

    titleEl.textContent = state.opening.name;
    pickerView.hidden = true;
    boardView.hidden = false;
    startGame();
  }

  backBtn.addEventListener('click', () => {
    abandonPendingWork();
    boardView.hidden = true;
    pickerView.hidden = false;
  });

  resetBtn.addEventListener('click', () => startGame());

  // ------------------------------------------------------------------
  // Game lifecycle
  // ------------------------------------------------------------------

  /** Invalidates any bot timer / engine search still in flight. */
  function abandonPendingWork() {
    state.gameId += 1;
    state.awaitingBot = false;
    if (engine) engine.cancel();
  }

  function startGame() {
    abandonPendingWork();
    state.lastMove = null;
    state.verdict = '';
    state.chess = new ChessCtor();
    state.positions = [{ fen: state.chess.fen(), lastMove: null, san: null }];
    state.tree.setup.san.forEach(san => recordPosition(state.chess.move(san)));
    state.history = [];
    state.viewIdx = null;
    state.pathUci = [...state.tree.setup.uci];
    state.offBook = false;
    state.selectedSquare = null;
    state.awaitingBot = false;
    state.score = { totalPoints: 0, gradedMoves: 0 };
    feedbackEl.className = 'chess-feedback';
    feedbackEl.textContent = '';
    renderScore();
    renderBoard();
    advance();
  }

  function nodeAt(path) {
    return state.tree.nodes[path.join(',')] || null;
  }

  function wantsColor() {
    return state.opening.playerColor === 'white' ? 'w' : 'b';
  }

  function isPlayerTurn() {
    return state.chess.turn() === wantsColor();
  }

  /** Once off-book there's no bot to move the other side (no tree data to
   *  draw from), so play becomes hotseat: whoever is actually to move can
   *  move, on either side. chess.js's own move generation already refuses a
   *  square that isn't the side to move, so this doesn't allow illegal play --
   *  it only lifts the "must be YOUR repertoire color" restriction. */
  function canInteract() {
    if (state.awaitingBot || state.viewIdx !== null) return false; // thinking, or reviewing a past position
    // With the engine playing the other side, you only move your own color.
    if (state.offBook && !engineUsable()) return true;
    return isPlayerTurn();
  }

  /** Weighted random pick from a bot node's move pool (weights sum to ~1). */
  function pickWeighted(moves) {
    const r = Math.random();
    let acc = 0;
    for (const m of moves) {
      acc += m.weight != null ? m.weight : 1 / moves.length;
      if (r <= acc) return m;
    }
    return moves[moves.length - 1];
  }

  /** Drives the game forward: plays the bot's move if it's the bot's turn,
   *  otherwise just updates the status line and waits for your input. */
  function advance() {
    if (state.chess.isGameOver()) { renderStatus(); return; }

    const node = state.offBook ? null : nodeAt(state.pathUci);

    if (!node) {
      state.offBook = true;
      if (engineUsable() && !isPlayerTurn()) { engineReply(); return; }
      // Engine unavailable, or it's your turn: plain status (and free play
      // for both sides if there's no engine -- see canInteract).
      renderStatus();
      return;
    }

    if (node.role === 'bot') {
      renderStatus('bot-thinking', 'bot is replying…');
      state.awaitingBot = true;
      renderBoard(); // pieces should stop being draggable while the bot "thinks"
      const gid = state.gameId;
      setTimeout(() => {
        if (gid !== state.gameId) return; // restarted / left the board meanwhile
        const choice = pickWeighted(node.moves);
        // Flip this BEFORE applying the move: applyUci() renders the board,
        // and draggable-eligibility is computed at render time. Flipping
        // after would bake "not your turn yet" into that render and nothing
        // would become interactive until some unrelated re-render happened.
        state.awaitingBot = false;
        if (!applyUci(choice.uci)) {
          // The tree's move isn't playable here. Don't retry it forever:
          // treat it as the end of the book and carry on from here.
          state.offBook = true;
          advance();
          return;
        }
        const pct = Math.round((choice.weight != null ? choice.weight : choice.freq) * 100);
        showBotText(`bot played ${choice.san} — around ${pct}% of club games go this way here`);
        advance();
      }, BOT_MOVE_DELAY_MS);
      return;
    }

    renderStatus('player-turn', 'your move — find the book continuation');
  }

  /** Shows the bot's move under your grading line (or alone if there is none). */
  function showBotText(text) {
    if (state.verdict) {
      feedbackEl.textContent = `${state.verdict}\n${text}`;
    } else {
      feedbackEl.className = 'chess-feedback feedback-bot';
      feedbackEl.textContent = text;
    }
  }

  /** Off-book bot turn: Stockfish, at a limited strength, answers. */
  function engineReply() {
    const gid = state.gameId;
    state.awaitingBot = true;
    renderStatus('bot-thinking', engineBusyText('stockfish is replying…'));
    renderBoard();
    engine.bestMove(state.chess.fen(), { elo: state.botElo, movetime: ENGINE_BOT_MOVETIME_MS }).then(res => {
      if (gid !== state.gameId) return;
      state.engineWarm = true;
      state.awaitingBot = false;
      const played = applyUci(res.uci);
      if (played) showBotText(`stockfish replied ${played.san}`);
      advance();
    }, err => engineFailed(gid, err));
  }

  /** First engine use also has to download/start the WASM; say so. */
  function engineBusyText(text) {
    return state.engineWarm ? text : `${text} (loading stockfish the first time)`;
  }

  /** Engine errors other than a deliberate cancel drop us back to free play. */
  function engineFailed(gid, err) {
    if (gid !== state.gameId || (err && err.name === 'EngineCancelled')) return;
    state.engineDown = true;
    state.awaitingBot = false;
    feedbackEl.className = 'chess-feedback feedback-miss';
    feedbackEl.textContent = "stockfish couldn't start, so off-book moves aren't scored — free play";
    renderBoard();
    renderStatus();
  }

  /** Applies a move already known to be legal & in the tree (the bot's). */
  function applyUci(uci) {
    // King-takes-rook castling from the tree -> the king's real destination.
    const mover = state.chess.get(uci.slice(0, 2));
    const std = mover && mover.type === 'k' && CASTLE_TREE_TO_STD[uci] ? CASTLE_TREE_TO_STD[uci] : uci;
    const from = std.slice(0, 2);
    const to = std.slice(2, 4);
    const promotion = std.length > 4 ? std.slice(4) : undefined;
    const result = state.chess.move({ from, to, promotion });
    if (!result) return null; // tree/engine disagreement; shouldn't happen, but don't crash the board
    state.pathUci = [...state.pathUci, uci];
    recordPosition(result);
    renderBoard(from, to);
    return result;
  }

  /** Remembers the position after a move so arrow-key review can show it. */
  function recordPosition(result) {
    state.positions.push({ fen: state.chess.fen(), lastMove: [result.from, result.to], san: result.san });
  }

  /** The move in the tree's UCI form (differs from chess.js only for castling). */
  function treeUciOf(result) {
    return /^O-O/.test(result.san) && CASTLE_STD_TO_TREE[result.lan] ? CASTLE_STD_TO_TREE[result.lan] : result.lan;
  }

  // ------------------------------------------------------------------
  // Move back (retry) and arrow-key review
  // ------------------------------------------------------------------

  /** Rewinds to just before your last move -- which also drops the reply it
   *  got -- so you can look for a better one. Points for the undone moves go
   *  with them, so retrying can't be used to farm score. */
  function moveBack() {
    if (!state.history.length) return;
    abandonPendingWork();
    const snap = state.history.pop();
    state.chess = new ChessCtor(snap.fen);
    state.positions.length = snap.posLen;
    state.pathUci = snap.pathUci;
    state.offBook = snap.offBook;
    state.score = snap.score;
    state.lastMove = snap.lastMove;
    state.verdict = snap.verdict;
    state.selectedSquare = null;
    state.viewIdx = null;
    feedbackEl.className = snap.fbCls;
    feedbackEl.textContent = snap.fbText;
    renderScore();
    renderBoard();
    advance();
  }

  /** Steps the read-only review view; stepping past the newest position
   *  returns to the live game. */
  function stepView(delta) {
    const last = state.positions.length - 1;
    const cur = state.viewIdx === null ? last : state.viewIdx;
    const next = Math.max(0, Math.min(last, cur + delta));
    setView(next === last ? null : next);
  }

  function setView(idx) {
    state.viewIdx = idx;
    state.selectedSquare = null;
    renderBoard();
  }

  /** "3. Bc4" / "4… Nf6" for the position after ply `i`. */
  function plyLabel(i) {
    if (i === 0) return 'the starting position';
    const san = state.positions[i].san;
    return `after ${Math.ceil(i / 2)}${i % 2 ? '.' : '…'} ${san}`;
  }

  function renderControls() {
    const viewing = state.viewIdx !== null;
    const last = state.positions.length - 1;
    backMoveBtn.disabled = !state.history.length;
    prevBtn.disabled = (viewing ? state.viewIdx : last) <= 0;
    nextBtn.disabled = !viewing;
    reviewEl.hidden = !viewing;
    if (viewing) {
      reviewEl.textContent = `reviewing ${plyLabel(state.viewIdx)} (${state.viewIdx} of ${last}) — → to step forward, Esc to return to the game`;
    }
  }

  backMoveBtn.addEventListener('click', moveBack);
  prevBtn.addEventListener('click', () => stepView(-1));
  nextBtn.addEventListener('click', () => stepView(1));

  doc.addEventListener('keydown', e => {
    if (boardView.hidden || !state.positions.length) return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    // Arrow keys belong to a focused slider/field -- don't hijack them.
    const t = e.target;
    const tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
    if (e.key === 'ArrowLeft') stepView(-1);
    else if (e.key === 'ArrowRight') stepView(1);
    else if (e.key === 'Home') setView(state.positions.length > 1 ? 0 : null);
    else if (e.key === 'End' || (e.key === 'Escape' && state.viewIdx !== null)) setView(null);
    else return;
    e.preventDefault();
  });

  // ------------------------------------------------------------------
  // Bot rating slider
  // ------------------------------------------------------------------

  function renderRating() {
    const v = clampRating(ratingEl.value);
    ratingOutEl.textContent = v;
    ratingNoteEl.hidden = v >= RATING_APPROX_BELOW;
  }

  ratingEl.min = RATING_MIN;
  ratingEl.max = RATING_MAX;
  ratingEl.step = RATING_STEP;
  ratingEl.value = state.botElo;
  renderRating();
  ratingEl.addEventListener('input', renderRating); // live readout while dragging
  ratingEl.addEventListener('change', () => {
    state.botElo = clampRating(ratingEl.value);
    saveRating(state.botElo);
    renderRating();
    ratingEl.blur(); // otherwise the arrow keys keep moving the slider instead of the review
  });

  /** Applies a move from user input (click or drag), after legality check. */
  function attemptMove(from, to) {
    if (!canInteract()) return false;

    const legal = state.chess.moves({ square: from, verbose: true });
    const match = legal.find(m => m.to === to);
    if (!match) return false;

    // Captured BEFORE the move: this is what we grade against. In-book
    // (a "player" node) the tree ranks your move; off-book there is no tree,
    // so Stockfish judges it instead.
    const preNode = !state.offBook ? nodeAt(state.pathUci) : null;
    const bookNode = preNode && preNode.role === 'player' ? preNode : null;
    const fenBefore = state.chess.fen();
    const snapshot = {
      fen: fenBefore,
      posLen: state.positions.length,
      pathUci: [...state.pathUci],
      offBook: state.offBook,
      score: { ...state.score },
      lastMove: state.lastMove,
      verdict: state.verdict,
      fbCls: feedbackEl.className,
      fbText: feedbackEl.textContent,
    };
    state.verdict = '';

    const promotion = match.promotion ? 'q' : undefined;
    const result = state.chess.move({ from, to, promotion });
    if (!result) return false;

    state.history.push(snapshot);
    recordPosition(result);
    const treeUci = treeUciOf(result);
    state.pathUci = [...state.pathUci, treeUci];
    state.selectedSquare = null;

    // A book move is ranked from the tree. Anything else -- a move the tree
    // doesn't list, or any move once off-book -- goes to Stockfish if we have it.
    const inBookList = bookNode && bookNode.moves.some(m => m.uci === treeUci);
    const needsEngine = engineUsable() && (state.offBook || (bookNode && !inBookList));
    if (bookNode && !needsEngine) gradeMove(bookNode, treeUci);

    if (needsEngine) {
      // Lock the board until the verdict is in, so you can't move twice.
      state.awaitingBot = true;
      renderStatus('bot-thinking', engineBusyText('stockfish is checking your move…'));
      renderBoard(from, to);
      gradeWithEngine(fenBefore, result, treeUci, bookNode).then(gid => {
        if (gid !== state.gameId) return;
        state.awaitingBot = false;
        renderBoard(from, to); // re-render so pieces are draggable again
        advance();
      });
      return true;
    }

    renderBoard(from, to);
    advance();
    return true;
  }

  /** "+0.4" / "-1.2" / "mate in 3" from a centipawn score. */
  function fmtEval(cp) {
    if (Math.abs(cp) >= 9000) return (cp > 0 ? 'mate in ' : 'getting mated in ') + (10000 - Math.abs(cp));
    return (cp >= 0 ? '+' : '') + (cp / 100).toFixed(1);
  }

  /** SAN for a UCI move in a given position (chess.js does the formatting). */
  function sanFor(fen, uci) {
    const probe = new ChessCtor(fen);
    const m = probe.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci.length > 4 ? uci.slice(4) : undefined });
    return m ? m.san : uci;
  }

  /** Stockfish grades the move you just played against its own best move in
   *  the position before it. Always resolves with the gameId it ran under (the
   *  caller drops the result if that no longer matches) -- never rejects. */
  function gradeWithEngine(fenBefore, played, treeUci, bookNode) {
    const gid = state.gameId;
    return engine.evaluate(fenBefore, { uci: played.lan }).then(ev => {
      if (gid !== state.gameId) return gid;
      state.engineWarm = true;
      const loss = Math.max(0, ev.bestCp - ev.playedCp);
      const tier = LOSS_TIERS.find(t => loss <= t.maxLoss);

      state.score.totalPoints += tier.points;
      state.score.gradedMoves += 1;
      renderScore();

      const lead = bookNode ? 'not in the book list — ' : 'off book — ';
      const mine = `${played.san} (${fmtEval(ev.playedCp)})`;
      const topChoice = ev.bestUci === played.lan;
      const bestSan = topChoice ? played.san : sanFor(fenBefore, ev.bestUci);
      feedbackEl.className = 'chess-feedback ' + tier.cls;
      feedbackEl.textContent = topChoice
        ? `${lead}${mine} is Stockfish's top choice (+${tier.points})`
        : `${lead}${mine} is ${tier.label} (+${tier.points}); Stockfish prefers ${bestSan} (${fmtEval(ev.bestCp)})`;
      state.verdict = feedbackEl.textContent;
      return gid;
    }, err => {
      engineFailed(gid, err);
      if (gid !== state.gameId || (err && err.name === 'EngineCancelled')) return gid;
      // Engine is gone: keep the old behaviour for a book miss.
      if (bookNode) {
        gradeMove(bookNode, treeUci);
        feedbackEl.textContent += "\nstockfish couldn't start, so off-book moves aren't scored";
      }
      return gid;
    });
  }

  /** Ranks the played move against a player node's book list and scores it.
   *  Not found in the list -> 0 points; this is the same condition that will
   *  send the game off-book on the very next lookup, so nothing extra needs
   *  flagging here beyond the feedback message itself. */
  function gradeMove(node, uci) {
    const idx = node.moves.findIndex(m => m.uci === uci);
    const found = idx !== -1 && idx < RANK_POINTS.length;
    const points = found ? RANK_POINTS[idx] : 0;
    const best = node.moves[0];

    state.score.totalPoints += points;
    state.score.gradedMoves += 1;
    renderScore();

    if (found) {
      const pct = Math.round(node.moves[idx].freq * 100);
      feedbackEl.className = 'chess-feedback ' + (idx === 0 ? 'feedback-best' : 'feedback-partial');
      feedbackEl.textContent = idx === 0
        ? `✓ best move (+${points}) — played in ${pct}% of games here`
        : `✓ ${RANK_LABEL[idx]} (+${points}) — played in ${pct}% of games here`;
    } else {
      const bestPct = Math.round(best.freq * 100);
      feedbackEl.className = 'chess-feedback feedback-miss';
      feedbackEl.textContent = `not a tracked continuation (+0) — the book move here was ${best.san} (${bestPct}% of games)`;
    }
    state.verdict = feedbackEl.textContent;
  }

  function renderScore() {
    const { totalPoints, gradedMoves } = state.score;
    if (!gradedMoves) { scoreEl.textContent = ''; return; }
    const avg = Math.round(totalPoints / gradedMoves);
    scoreEl.textContent = `${totalPoints} pts across ${gradedMoves} graded move${gradedMoves === 1 ? '' : 's'} — ${avg}% average`;
  }

  // ------------------------------------------------------------------
  // Rendering
  // ------------------------------------------------------------------

  function renderBoard(lastFrom, lastTo) {
    // A bare renderBoard() (e.g. when the bot starts thinking) keeps the
    // previous last-move highlight instead of dropping it.
    if (lastFrom === undefined) [lastFrom, lastTo] = state.lastMove || [];
    else state.lastMove = [lastFrom, lastTo];
    // While reviewing, draw the chosen past position instead of the live game
    // (async replies keep updating the live game underneath).
    let shown = state.chess;
    if (state.viewIdx !== null) {
      const pos = state.positions[state.viewIdx];
      shown = new ChessCtor(pos.fen);
      [lastFrom, lastTo] = pos.lastMove || [];
    }
    boardEl.innerHTML = '';
    const flip = state.opening.playerColor === 'black';
    const board = shown.board(); // row0=rank8..row7=rank1, col0=a..col7=h
    const own = wantsColor();
    const turnColor = shown.turn();

    for (let displayRow = 0; displayRow < 8; displayRow++) {
      for (let displayCol = 0; displayCol < 8; displayCol++) {
        const row = flip ? 7 - displayRow : displayRow;
        const col = flip ? 7 - displayCol : displayCol;
        const piece = board[row][col];
        const sq = FILES[col] + (8 - row);

        const sqEl = doc.createElement('div');
        sqEl.className = 'chess-square ' + ((row + col) % 2 === 0 ? 'light' : 'dark');
        sqEl.dataset.square = sq;
        if (sq === lastFrom || sq === lastTo) sqEl.classList.add('last-move');

        if (piece) {
          const pieceEl = doc.createElement('span');
          const isOwn = piece.color === own;
          pieceEl.className = 'chess-piece ' + (isOwn ? 'own' : 'opponent');
          pieceEl.textContent = (piece.color === 'w' ? WHITE_GLYPHS : BLACK_GLYPHS)[piece.type];
          pieceEl.dataset.square = sq;
          // Visual "own/opponent" coloring always reflects the opening's real
          // color; drag eligibility reflects who can actually move right now.
          const draggableNow = canInteract() && piece.color === turnColor;
          pieceEl.draggable = draggableNow;
          if (draggableNow) {
            // Highlighting here only ever toggles classes on existing nodes
            // (see highlightSquares/clearHighlights) -- it must never trigger
            // a renderBoard() call, or the node dragstart fired on would be
            // torn down mid-drag, which real browsers can treat as a
            // cancelled drag. jsdom's synthetic events wouldn't have caught
            // that, so this is enforced by keeping the two concerns apart.
            pieceEl.addEventListener('dragstart', e => {
              state.draggedFrom = sq;
              if (e.dataTransfer) {
                e.dataTransfer.setData('text/plain', sq);
                e.dataTransfer.effectAllowed = 'move';
              }
              pieceEl.classList.add('dragging');
              highlightSquares(sq);
            });
            pieceEl.addEventListener('dragend', () => {
              pieceEl.classList.remove('dragging');
              // Fires whether or not a valid drop occurred. If drop() already
              // resolved the move, draggedFrom is already null here, so this
              // only cleans up a drag that ended without landing on a valid
              // square (dropped outside the board, Esc, etc).
              if (state.draggedFrom) {
                state.draggedFrom = null;
                clearHighlights();
              }
            });
          }
          sqEl.appendChild(pieceEl);
        }

        sqEl.addEventListener('click', () => onSquareClick(sq));
        sqEl.addEventListener('dragover', e => e.preventDefault());
        sqEl.addEventListener('drop', e => { e.preventDefault(); onDrop(sq); });

        boardEl.appendChild(sqEl);
      }
    }

    renderControls();
    if (state.selectedSquare) highlightSquares(state.selectedSquare);
  }

  /** Toggles classes on the CURRENT square nodes -- never rebuilds them.
   *  Safe to call mid-drag; used by both click-select and drag hover so the
   *  two input methods share one visual language. */
  function highlightSquares(fromSquare) {
    clearHighlights();
    state.selectedSquare = fromSquare;
    const fromEl = boardEl.querySelector(`.chess-square[data-square="${fromSquare}"]`);
    if (fromEl) fromEl.classList.add('selected');
    state.chess.moves({ square: fromSquare, verbose: true }).forEach(m => {
      const targetEl = boardEl.querySelector(`.chess-square[data-square="${m.to}"]`);
      if (!targetEl) return;
      targetEl.classList.add(targetEl.querySelector('.chess-piece') ? 'legal-capture' : 'legal-target');
    });
  }

  function clearHighlights() {
    state.selectedSquare = null;
    boardEl.querySelectorAll('.selected, .legal-target, .legal-capture').forEach(el => {
      el.classList.remove('selected', 'legal-target', 'legal-capture');
    });
  }

  function onSquareClick(sq) {
    if (!canInteract()) return;

    if (state.selectedSquare === sq) {
      clearHighlights();
      return;
    }

    if (state.selectedSquare && attemptMove(state.selectedSquare, sq)) return;

    const piece = state.chess.get(sq);
    const selectable = piece && piece.color === state.chess.turn();
    if (selectable) highlightSquares(sq);
    else clearHighlights();
  }

  function onDrop(sq) {
    const from = state.draggedFrom;
    state.draggedFrom = null;
    if (!from) return;
    // A successful attemptMove() already rebuilds the board and leaves no
    // stale highlight. A failed one hasn't touched anything -- the drag's own
    // highlight is still showing from dragstart, so just clear it.
    if (!attemptMove(from, sq)) clearHighlights();
  }

  function renderStatus(cls, text) {
    if (state.chess.isCheckmate()) {
      statusEl.className = 'chess-status';
      statusEl.textContent = `checkmate — ${isPlayerTurn() ? 'the bot' : 'you'} won this line`;
      return;
    }
    if (state.chess.isStalemate() || state.chess.isDraw()) {
      statusEl.className = 'chess-status';
      statusEl.textContent = 'draw';
      return;
    }
    if (state.offBook && !text) {
      statusEl.className = 'chess-status off-book';
      statusEl.textContent = engineUsable()
        ? "you're off the studied line — stockfish is playing the other side and grading your moves"
        : "you're off the studied line — free play (not scored)";
      return;
    }
    statusEl.className = 'chess-status ' + (cls || '');
    statusEl.textContent = text || '';
  }

  // ------------------------------------------------------------------
  // Boot
  // ------------------------------------------------------------------

  return loadIndex()
    .then(() => {
      if (!state.index.length) throw new Error('no openings found in index.json');
    })
    .catch(err => {
      pickerErrorEl.hidden = false;
      pickerErrorEl.textContent = `couldn't load opening data: ${err.message}`;
    });
}