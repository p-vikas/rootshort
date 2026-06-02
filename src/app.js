/*
 * app.js — UI and game flow.
 *
 * Wires the board, the human's clicks, the computer opponent, and the coach
 * panels together. Pure DOM; no framework.
 */
(function () {
  'use strict';

  const E = window.ChessEngine;
  const AI = window.ChessAI;
  const Coach = window.ChessCoach;
  const { Chess, WHITE, BLACK, fileOf, rankOf, sqIndex, colorOf, algebraic } = E;

  const GLYPH = {
    K: '♔', Q: '♕', R: '♖', B: '♗', N: '♘', P: '♙',
    k: '♚', q: '♛', r: '♜', b: '♝', n: '♞', p: '♟',
  };

  // --- State -------------------------------------------------------------
  let game = new Chess();
  let playerColor = WHITE;
  let level = 3;
  let autoReveal = false;

  let selected = null;        // selected source square (engine index)
  let legalForSelected = [];  // legal moves from selected
  let lastMove = null;        // { from, to }
  let analysis = null;        // current player-turn coach analysis
  let recoShownOnBoard = false;
  let busy = false;           // computer thinking / animating
  let pendingPromotion = null; // { from, to, candidates }
  let sanHistory = [];        // list of SAN strings in play order

  // --- DOM ---------------------------------------------------------------
  const boardEl = document.getElementById('board');
  const statusEl = document.getElementById('statusLine');
  const evalFillEl = document.getElementById('evalFill');
  const evalTextEl = document.getElementById('evalText');
  const computerThoughtEl = document.getElementById('computerThought');
  const thinkingPointsEl = document.getElementById('thinkingPoints');
  const recoContentEl = document.getElementById('recoContent');
  const revealBtn = document.getElementById('revealBtn');
  const moveListEl = document.getElementById('moveList');

  // --- Setup -------------------------------------------------------------
  function newGame() {
    game = new Chess();
    selected = null;
    legalForSelected = [];
    lastMove = null;
    analysis = null;
    recoShownOnBoard = false;
    busy = false;
    pendingPromotion = null;
    sanHistory = [];
    moveListEl.innerHTML = '';
    computerThoughtEl.className = 'panel-body muted';
    computerThoughtEl.textContent =
      "The computer hasn't moved yet. Make your move and I'll explain its reply.";
    hide('gameOverOverlay');
    render();
    updateEval();

    if (playerColor === BLACK) {
      // Computer (White) moves first.
      setStatus('The computer is thinking…', 'thinking');
      scheduleComputerMove();
    } else {
      refreshCoachForPlayer();
    }
  }

  // --- Rendering ---------------------------------------------------------
  function displayToEngine(displayIndex) {
    // White at bottom => engine index increases top-left to bottom-right.
    if (playerColor === WHITE) return displayIndex;
    return 63 - displayIndex;
  }

  function render() {
    boardEl.innerHTML = '';
    const checkSq = game.inCheck(game.turn) ? game.kingSquare(game.turn) : -1;

    for (let d = 0; d < 64; d++) {
      const sq = displayToEngine(d);
      const f = fileOf(sq), r = rankOf(sq);
      const sqEl = document.createElement('div');
      const isLight = (f + r) % 2 === 0;
      sqEl.className = 'square ' + (isLight ? 'light' : 'dark');
      sqEl.dataset.sq = sq;

      // Highlights
      if (sq === selected) sqEl.classList.add('sel');
      if (lastMove && (sq === lastMove.from || sq === lastMove.to)) sqEl.classList.add('last');
      if (sq === checkSq) sqEl.classList.add('check');
      if (recoShownOnBoard && analysis && analysis.recommendation) {
        const rm = analysis.recommendation.move;
        if (sq === rm.from || sq === rm.to) sqEl.classList.add('reco');
      }

      // Legal-target dots
      const legal = legalForSelected.find((m) => m.to === sq);
      if (legal) {
        sqEl.classList.add('legal');
        if (legal.captured || legal.flag === 'ep') sqEl.classList.add('capture');
        const dot = document.createElement('div');
        dot.className = 'dot';
        sqEl.appendChild(dot);
      }

      // Piece
      const piece = game.board[sq];
      if (piece) {
        const p = document.createElement('span');
        p.className = 'piece ' + (piece === piece.toUpperCase() ? 'white' : 'black');
        p.textContent = GLYPH[piece];
        sqEl.appendChild(p);
      }

      // Coordinates on the edges (relative to display)
      const onBottom = Math.floor(d / 8) === 7;
      const onLeft = d % 8 === 0;
      if (onBottom) {
        const c = document.createElement('span');
        c.className = 'coord file';
        c.textContent = 'abcdefgh'[f];
        sqEl.appendChild(c);
      }
      if (onLeft) {
        const c = document.createElement('span');
        c.className = 'coord rank';
        c.textContent = String(8 - r);
        sqEl.appendChild(c);
      }

      sqEl.addEventListener('click', () => onSquareClick(sq));
      boardEl.appendChild(sqEl);
    }
  }

  // --- Interaction -------------------------------------------------------
  function onSquareClick(sq) {
    if (busy || pendingPromotion) return;
    if (game.turn !== playerColor) return;

    const piece = game.board[sq];

    // If clicking a legal destination for the current selection, move.
    if (selected !== null) {
      const candidates = legalForSelected.filter((m) => m.to === sq);
      if (candidates.length === 1) {
        playPlayerMove(candidates[0]);
        return;
      }
      if (candidates.length > 1) {
        // Promotion: same from/to, different promotion piece.
        pendingPromotion = { candidates };
        showPromotionDialog(candidates);
        return;
      }
    }

    // Otherwise (re)select one of our pieces.
    if (piece && colorOf(piece) === playerColor) {
      selected = sq;
      legalForSelected = game.legalMoves(playerColor).filter((m) => m.from === sq);
    } else {
      selected = null;
      legalForSelected = [];
    }
    render();
  }

  function playPlayerMove(move) {
    pushMoveToList(game.toSAN(move));
    game.makeMove(move);
    lastMove = { from: move.from, to: move.to };
    selected = null;
    legalForSelected = [];
    recoShownOnBoard = false;
    analysis = null;
    render();
    updateEval();

    if (checkGameOver()) return;

    setStatus('The computer is thinking…', 'thinking');
    busy = true;
    scheduleComputerMove();
  }

  // --- Computer move -----------------------------------------------------
  function scheduleComputerMove() {
    busy = true;
    // Let the browser paint the "thinking" state before the (synchronous)
    // search runs.
    setTimeout(() => {
      const before = game.clone();
      const result = AI.chooseMove(game, level);
      if (!result.move) { busy = false; checkGameOver(); return; }

      const explanation = Coach.explainComputerMove(before, result.move, result);

      pushMoveToList(game.toSAN(result.move));
      game.makeMove(result.move);
      lastMove = { from: result.move.from, to: result.move.to };
      render();
      updateEval();
      renderComputerThought(explanation);

      busy = false;
      if (checkGameOver()) return;
      refreshCoachForPlayer();
    }, 220);
  }

  function renderComputerThought(ex) {
    computerThoughtEl.className = 'panel-body';
    const pv = ex.pvSan && ex.pvSan.length
      ? `<div class="ct-row"><span class="ct-label">Line it foresaw</span><br>` +
        `<span class="reco-pv">${ex.pvSan.slice(0, 5).join(' ')}</span></div>`
      : '';
    const threat = ex.threatLine
      ? `<div class="ct-row">${escapeHtml(ex.threatLine)}</div>` : '';
    computerThoughtEl.innerHTML =
      `<div class="ct-move">${escapeHtml(ex.san)}</div>` +
      `<div class="ct-row">${escapeHtml(ex.description)}</div>` +
      `<div class="ct-row"><span class="ct-label">Why</span> ${escapeHtml(ex.intent)}</div>` +
      threat +
      `<div class="ct-row"><span class="ct-label">Evaluation</span> ${escapeHtml(capitalize(ex.evalText))}.</div>` +
      pv;
  }

  // --- Coach for the player ----------------------------------------------
  function refreshCoachForPlayer() {
    if (game.turn !== playerColor) return;
    setStatus(game.inCheck(playerColor) ? 'You are in check — find a way out.' : 'Your move.');

    analysis = Coach.analyzePlayerTurn(game, level);

    // Thinking points (always visible).
    thinkingPointsEl.innerHTML = '';
    for (const tp of analysis.thinkingPoints) {
      const li = document.createElement('li');
      li.innerHTML = `<span class="ic">${tp.icon}</span><span>${escapeHtml(tp.text)}</span>`;
      thinkingPointsEl.appendChild(li);
    }

    // Recommendation (hidden until revealed, unless autoReveal).
    recoContentEl.classList.add('hidden');
    revealBtn.classList.remove('hidden');
    recoShownOnBoard = false;
    renderRecommendation();
    if (autoReveal) revealRecommendation();
    render();
  }

  function renderRecommendation() {
    const r = analysis && analysis.recommendation;
    if (!r) {
      recoContentEl.innerHTML = '<p class="muted">No legal moves.</p>';
      return;
    }
    const tags = (r.tags || []).map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join('');
    const pv = r.pvSan && r.pvSan.length
      ? `<div class="reco-pv">Likely continuation: ${escapeHtml(r.pvSan.slice(0, 5).join(' '))}</div>`
      : '';
    recoContentEl.innerHTML =
      `<div class="reco-move">${escapeHtml(r.san)}</div>` +
      `<div>${tags}</div>` +
      `<p class="reco-reason">${escapeHtml(capitalize(r.description))}. <strong>${escapeHtml(r.reason)}</strong></p>` +
      pv +
      `<div class="reco-actions">` +
      `<button id="showOnBoard">Show on board</button>` +
      `<button id="playReco" class="primary">Play this move</button>` +
      `</div>`;

    const showBtn = document.getElementById('showOnBoard');
    const playBtn = document.getElementById('playReco');
    if (showBtn) showBtn.addEventListener('click', () => { recoShownOnBoard = true; render(); });
    if (playBtn) playBtn.addEventListener('click', () => {
      if (busy || game.turn !== playerColor) return;
      playPlayerMove(r.move);
    });
  }

  function revealRecommendation() {
    recoContentEl.classList.remove('hidden');
    revealBtn.classList.add('hidden');
  }

  // --- Evaluation bar ----------------------------------------------------
  function updateEval() {
    const cp = AI.evaluate(game); // White-positive centipawns
    const prob = 1 / (1 + Math.pow(10, -cp / 400)); // white win-ish probability
    evalFillEl.style.width = (prob * 100).toFixed(1) + '%';
    const pawns = cp / 100;
    const sign = pawns > 0 ? '+' : '';
    evalTextEl.textContent =
      Math.abs(pawns) >= 0.05 ? `${sign}${pawns.toFixed(1)}` : '0.0';
  }

  // --- Move list ---------------------------------------------------------
  function pushMoveToList(san) {
    // White always moves first in a chess game, so even indices are White's.
    sanHistory.push(san);
    renderMoveList();
  }

  function renderMoveList() {
    moveListEl.innerHTML = '';
    for (let i = 0; i < sanHistory.length; i += 2) {
      const num = i / 2 + 1;
      const white = sanHistory[i];
      const black = sanHistory[i + 1] || '';
      const li = document.createElement('li');
      li.innerHTML =
        `<span class="mv-num">${num}.</span> ` +
        `<span class="mv">${escapeHtml(white)}</span> ` +
        `<span class="mv">${escapeHtml(black)}</span>`;
      moveListEl.appendChild(li);
    }
    moveListEl.scrollTop = moveListEl.scrollHeight;
  }

  // --- Game over ---------------------------------------------------------
  function checkGameOver() {
    const moves = game.legalMoves(game.turn);
    if (moves.length > 0 && game.halfmoves < 100) return false;

    let title, text, cls = '';
    if (game.isCheckmate()) {
      const loser = game.turn;
      const playerWon = loser !== playerColor;
      title = playerWon ? 'Checkmate — you win! 🎉' : 'Checkmate — the computer wins';
      cls = playerWon ? 'win' : 'lose';
      text = playerWon
        ? 'Well played! Review the moves to see how you got there.'
        : "The computer mated your king. Open the move list and the coach notes to see where it went wrong.";
    } else if (game.halfmoves >= 100) {
      title = 'Draw — 50-move rule';
      text = 'No captures or pawn moves for 50 moves.';
    } else {
      title = 'Stalemate — draw';
      text = 'No legal moves, but the king is not in check.';
    }

    setStatus(title, cls);
    document.getElementById('gameOverTitle').textContent = title;
    document.getElementById('gameOverText').textContent = text;
    show('gameOverOverlay');
    return true;
  }

  // --- Promotion ---------------------------------------------------------
  function showPromotionDialog(candidates) {
    const choicesEl = document.getElementById('promoChoices');
    choicesEl.innerHTML = '';
    for (const m of candidates) {
      const btn = document.createElement('button');
      btn.textContent = GLYPH[m.promotion];
      btn.addEventListener('click', () => {
        hide('promoOverlay');
        const chosen = pendingPromotion.candidates.find((c) => c.promotion === m.promotion);
        pendingPromotion = null;
        playPlayerMove(chosen);
      });
      choicesEl.appendChild(btn);
    }
    show('promoOverlay');
  }

  // --- Small helpers -----------------------------------------------------
  function setStatus(text, cls) {
    statusEl.textContent = text;
    statusEl.className = 'status' + (cls ? ' ' + cls : '');
  }
  function show(id) { document.getElementById(id).classList.remove('hidden'); }
  function hide(id) { document.getElementById(id).classList.add('hidden'); }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }

  // --- Event wiring ------------------------------------------------------
  document.getElementById('newGameBtn').addEventListener('click', newGame);
  document.getElementById('gameOverNew').addEventListener('click', newGame);
  document.getElementById('colorSelect').addEventListener('change', (e) => {
    playerColor = e.target.value === 'b' ? BLACK : WHITE;
    newGame();
  });
  document.getElementById('levelSelect').addEventListener('change', (e) => {
    level = parseInt(e.target.value, 10);
  });
  document.getElementById('autoReveal').addEventListener('change', (e) => {
    autoReveal = e.target.checked;
    if (autoReveal && analysis && game.turn === playerColor) revealRecommendation();
  });
  revealBtn.addEventListener('click', revealRecommendation);

  // Kick off.
  newGame();
})();
