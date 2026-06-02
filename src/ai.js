/*
 * ai.js — the computer opponent and position evaluator.
 *
 * Provides:
 *   - evaluate(game): static evaluation in centipawns (positive = good for White)
 *   - search(game, depth): minimax with alpha-beta, returns
 *       { move, score, pv } from the side-to-move's perspective.
 *
 * The same machinery powers the coach: it lets us score candidate moves and
 * extract a principal variation ("what the engine expects to follow").
 *
 * Works in browser (window.ChessAI) and Node (module.exports).
 */
(function (root) {
  'use strict';

  const E =
    typeof module !== 'undefined' && module.exports
      ? require('./engine.js')
      : root.ChessEngine;

  const { WHITE, BLACK, fileOf, rankOf, colorOf } = E;

  const PIECE_VALUE = { p: 100, n: 320, b: 330, r: 500, q: 900, k: 20000 };

  // Piece-square tables (from White's perspective, index 0 = a8).
  // Encourage central control, development, and sensible king safety.
  // prettier-ignore
  const PST = {
    p: [
       0,  0,  0,  0,  0,  0,  0,  0,
      50, 50, 50, 50, 50, 50, 50, 50,
      10, 10, 20, 30, 30, 20, 10, 10,
       5,  5, 10, 25, 25, 10,  5,  5,
       0,  0,  0, 20, 20,  0,  0,  0,
       5, -5,-10,  0,  0,-10, -5,  5,
       5, 10, 10,-20,-20, 10, 10,  5,
       0,  0,  0,  0,  0,  0,  0,  0,
    ],
    n: [
      -50,-40,-30,-30,-30,-30,-40,-50,
      -40,-20,  0,  0,  0,  0,-20,-40,
      -30,  0, 10, 15, 15, 10,  0,-30,
      -30,  5, 15, 20, 20, 15,  5,-30,
      -30,  0, 15, 20, 20, 15,  0,-30,
      -30,  5, 10, 15, 15, 10,  5,-30,
      -40,-20,  0,  5,  5,  0,-20,-40,
      -50,-40,-30,-30,-30,-30,-40,-50,
    ],
    b: [
      -20,-10,-10,-10,-10,-10,-10,-20,
      -10,  0,  0,  0,  0,  0,  0,-10,
      -10,  0,  5, 10, 10,  5,  0,-10,
      -10,  5,  5, 10, 10,  5,  5,-10,
      -10,  0, 10, 10, 10, 10,  0,-10,
      -10, 10, 10, 10, 10, 10, 10,-10,
      -10,  5,  0,  0,  0,  0,  5,-10,
      -20,-10,-10,-10,-10,-10,-10,-20,
    ],
    r: [
       0,  0,  0,  0,  0,  0,  0,  0,
       5, 10, 10, 10, 10, 10, 10,  5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
      -5,  0,  0,  0,  0,  0,  0, -5,
       0,  0,  0,  5,  5,  0,  0,  0,
    ],
    q: [
      -20,-10,-10, -5, -5,-10,-10,-20,
      -10,  0,  0,  0,  0,  0,  0,-10,
      -10,  0,  5,  5,  5,  5,  0,-10,
       -5,  0,  5,  5,  5,  5,  0, -5,
        0,  0,  5,  5,  5,  5,  0, -5,
      -10,  5,  5,  5,  5,  5,  0,-10,
      -10,  0,  5,  0,  0,  0,  0,-10,
      -20,-10,-10, -5, -5,-10,-10,-20,
    ],
    k: [
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -30,-40,-40,-50,-50,-40,-40,-30,
      -20,-30,-30,-40,-40,-30,-30,-20,
      -10,-20,-20,-20,-20,-20,-20,-10,
       20, 20,  0,  0,  0,  0, 20, 20,
       20, 30, 10,  0,  0, 10, 30, 20,
    ],
  };

  // For black pieces we mirror the square vertically.
  const mirror = (sq) => {
    const f = fileOf(sq);
    const r = rankOf(sq);
    return (7 - r) * 8 + f;
  };

  const MATE = 1000000;

  function evaluate(game) {
    let score = 0;
    for (let sq = 0; sq < 64; sq++) {
      const piece = game.board[sq];
      if (piece === null) continue;
      const type = piece.toLowerCase();
      const val = PIECE_VALUE[type];
      const pst = PST[type];
      if (piece === piece.toUpperCase()) {
        score += val + pst[sq];
      } else {
        score -= val + pst[mirror(sq)];
      }
    }
    return score; // positive favours White
  }

  // Order moves so captures (esp. winning ones) come first — improves pruning.
  function orderMoves(game, moves) {
    return moves
      .map((m) => {
        let s = 0;
        if (m.captured) {
          s += 10 * PIECE_VALUE[m.captured.toLowerCase()] -
            PIECE_VALUE[m.piece.toLowerCase()];
        }
        if (m.promotion) s += PIECE_VALUE[m.promotion.toLowerCase()];
        if (m.flag === 'ep') s += 100;
        return { m, s };
      })
      .sort((a, b) => b.s - a.s)
      .map((x) => x.m);
  }

  // Quiescence search: at the leaves, keep resolving captures so we don't
  // stop counting in the middle of a trade (the "horizon effect"). This is
  // what stops the engine — and therefore the coach — from recommending moves
  // that hang material just past the normal search depth.
  function quiesce(game, alpha, beta) {
    const standPat = game.turn === WHITE ? evaluate(game) : -evaluate(game);
    if (standPat >= beta) return beta;
    if (standPat > alpha) alpha = standPat;

    const captures = orderMoves(
      game,
      game.legalMoves().filter((m) => m.captured || m.flag === 'ep' || m.promotion)
    );
    for (const m of captures) {
      game.makeMove(m);
      const score = -quiesce(game, -beta, -alpha);
      game.undoMove();
      if (score >= beta) return beta;
      if (score > alpha) alpha = score;
    }
    return alpha;
  }

  // Negamax with alpha-beta. Returns score from the side-to-move's view.
  function negamax(game, depth, alpha, beta, pvOut) {
    if (depth === 0) {
      return quiesce(game, alpha, beta);
    }
    const moves = orderMoves(game, game.legalMoves());
    if (moves.length === 0) {
      // Checkmate or stalemate
      if (game.inCheck(game.turn)) return -MATE - depth; // prefer faster mates
      return 0; // stalemate
    }

    let best = -Infinity;
    let bestLine = [];
    for (const m of moves) {
      game.makeMove(m);
      const childLine = [];
      const score = -negamax(game, depth - 1, -beta, -alpha, childLine);
      game.undoMove();
      if (score > best) {
        best = score;
        bestLine = [m].concat(childLine);
      }
      if (best > alpha) alpha = best;
      if (alpha >= beta) break; // beta cutoff
    }
    if (pvOut) {
      pvOut.length = 0;
      Array.prototype.push.apply(pvOut, bestLine);
    }
    return best;
  }

  // Top-level search. Returns the best move plus the scores of every root move
  // (handy for the coach, which wants to compare candidates).
  function search(game, depth) {
    const moves = orderMoves(game, game.legalMoves());
    if (moves.length === 0) return { move: null, score: 0, pv: [], candidates: [] };

    const candidates = [];
    let best = -Infinity;
    let bestMove = null;
    let bestPv = [];
    let alpha = -Infinity;
    const beta = Infinity;

    for (const m of moves) {
      game.makeMove(m);
      const line = [];
      const score = -negamax(game, depth - 1, -beta, -alpha, line);
      game.undoMove();
      candidates.push({ move: m, score, pv: [m].concat(line) });
      if (score > best) {
        best = score;
        bestMove = m;
        bestPv = [m].concat(line);
      }
      if (best > alpha) alpha = best;
    }

    candidates.sort((a, b) => b.score - a.score);
    return { move: bestMove, score: best, pv: bestPv, candidates };
  }

  // Pick a move for the computer with a difficulty level.
  // Higher levels search deeper and play more accurately; lower levels
  // occasionally choose a slightly weaker move so beginners can compete.
  function chooseMove(game, level) {
    const depthByLevel = { 1: 2, 2: 3, 3: 3, 4: 4 };
    const depth = depthByLevel[level] || 3;
    const result = search(game, depth);
    if (!result.move) return result;

    // Add a little human-like imperfection at lower levels: among moves close
    // to the best score, pick randomly.
    if (level <= 2 && result.candidates.length > 1) {
      const slack = level === 1 ? 90 : 40; // centipawns
      const near = result.candidates.filter(
        (c) => result.score - c.score <= slack
      );
      const pick = near[Math.floor(Math.random() * near.length)];
      return { move: pick.move, score: pick.score, pv: pick.pv, candidates: result.candidates };
    }
    return result;
  }

  const api = { evaluate, search, chooseMove, negamax, PIECE_VALUE, MATE };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChessAI = api;
  }
})(typeof window !== 'undefined' ? window : this);
