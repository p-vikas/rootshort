/*
 * coach.js — the teaching brain.
 *
 * Turns raw engine output into human-friendly coaching:
 *   - explainComputerMove(): "what the computer thought" and why it moved.
 *   - analyzePlayerTurn(): "how you should think" + "what you should play".
 *
 * Everything is heuristic and explained in plain language so a learner can
 * follow the reasoning, not just see an arrow.
 *
 * Works in browser (window.ChessCoach) and Node (module.exports).
 */
(function (root) {
  'use strict';

  const isNode = typeof module !== 'undefined' && module.exports;
  const E = isNode ? require('./engine.js') : root.ChessEngine;
  const AI = isNode ? require('./ai.js') : root.ChessAI;

  const { WHITE, BLACK, fileOf, rankOf, sqIndex, colorOf, algebraic } = E;
  const { PIECE_VALUE, MATE } = AI;

  const PIECE_NAME = {
    p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king',
  };

  const CENTER = [27, 28, 35, 36]; // d5, e5, d4, e4

  const onBoard = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8;

  // --- Attacker / defender analysis --------------------------------------
  // Return the squares of pieces of `bySide` that attack square `sq`.
  function attackersOf(game, sq, bySide) {
    const board = game.board;
    const f0 = fileOf(sq), r0 = rankOf(sq);
    const result = [];

    const pawn = bySide === WHITE ? 'P' : 'p';
    const pr = bySide === WHITE ? r0 + 1 : r0 - 1;
    for (const df of [-1, 1]) {
      const pf = f0 + df;
      if (onBoard(pf, pr) && board[sqIndex(pf, pr)] === pawn) result.push(sqIndex(pf, pr));
    }

    const knight = bySide === WHITE ? 'N' : 'n';
    for (const [df, dr] of [[1,2],[2,1],[2,-1],[1,-2],[-1,-2],[-2,-1],[-2,1],[-1,2]]) {
      const f = f0 + df, r = r0 + dr;
      if (onBoard(f, r) && board[sqIndex(f, r)] === knight) result.push(sqIndex(f, r));
    }

    const king = bySide === WHITE ? 'K' : 'k';
    for (const [df, dr] of [[1,0],[1,1],[0,1],[-1,1],[-1,0],[-1,-1],[0,-1],[1,-1]]) {
      const f = f0 + df, r = r0 + dr;
      if (onBoard(f, r) && board[sqIndex(f, r)] === king) result.push(sqIndex(f, r));
    }

    const bishop = bySide === WHITE ? 'B' : 'b';
    const queen = bySide === WHITE ? 'Q' : 'q';
    for (const [df, dr] of [[1,1],[1,-1],[-1,1],[-1,-1]]) {
      let f = f0 + df, r = r0 + dr;
      while (onBoard(f, r)) {
        const p = board[sqIndex(f, r)];
        if (p !== null) {
          if (p === bishop || p === queen) result.push(sqIndex(f, r));
          break;
        }
        f += df; r += dr;
      }
    }

    const rook = bySide === WHITE ? 'R' : 'r';
    for (const [df, dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      let f = f0 + df, r = r0 + dr;
      while (onBoard(f, r)) {
        const p = board[sqIndex(f, r)];
        if (p !== null) {
          if (p === rook || p === queen) result.push(sqIndex(f, r));
          break;
        }
        f += df; r += dr;
      }
    }

    return result;
  }

  // Find pieces of `side` that are hanging (attacked and effectively winnable
  // by the opponent: undefended, or attacked by something cheaper).
  function findHangingPieces(game, side) {
    const opp = side === WHITE ? BLACK : WHITE;
    const hanging = [];
    for (let sq = 0; sq < 64; sq++) {
      const piece = game.board[sq];
      if (piece === null || colorOf(piece) !== side) continue;
      if (piece.toLowerCase() === 'k') continue; // king handled via check
      const attackers = attackersOf(game, sq, opp);
      if (attackers.length === 0) continue;
      const defenders = attackersOf(game, sq, side);
      const value = PIECE_VALUE[piece.toLowerCase()];
      const cheapestAttacker = Math.min(
        ...attackers.map((a) => PIECE_VALUE[game.board[a].toLowerCase()])
      );
      // Winnable if undefended, or a clearly favourable capture exists.
      if (defenders.length === 0 || cheapestAttacker < value) {
        hanging.push({ square: sq, piece, value, attackers, defenders });
      }
    }
    // Most valuable first
    hanging.sort((a, b) => b.value - a.value);
    return hanging;
  }

  // --- Move description (language) ---------------------------------------
  // Describe a move in plain English. `game` is the position BEFORE the move.
  function describeMove(game, m) {
    if (m.flag === 'k') return 'castles kingside, tucking the king to safety';
    if (m.flag === 'q') return 'castles queenside';

    const name = PIECE_NAME[m.piece.toLowerCase()];
    const to = algebraic(m.to);
    let phrase;

    if (m.flag === 'ep') {
      phrase = `the ${name} captures en passant on ${to}`;
    } else if (m.captured) {
      const capName = PIECE_NAME[m.captured.toLowerCase()];
      phrase = `the ${name} captures the ${capName} on ${to}`;
    } else {
      phrase = `the ${name} moves to ${to}`;
    }
    if (m.promotion) {
      phrase += ` and promotes to a ${PIECE_NAME[m.promotion.toLowerCase()]}`;
    }
    return phrase;
  }

  // Classify the strategic intent of a move (a short tag list).
  function moveTags(game, m) {
    const tags = [];
    const side = colorOf(m.piece);
    const type = m.piece.toLowerCase();

    if (m.captured || m.flag === 'ep') {
      const capVal = PIECE_VALUE[(m.captured || 'p').toLowerCase()];
      const myVal = PIECE_VALUE[type];
      // Was it defended? Check after-capture exposure.
      const opp = side === WHITE ? BLACK : WHITE;
      const recapture = attackersOf(game, m.to, opp).filter((a) => a !== m.from);
      if (recapture.length === 0) tags.push('wins material');
      else if (capVal > myVal) tags.push('wins material');
      else tags.push('trade / capture');
    }

    // Gives check?
    game.makeMove(m);
    const oppToMove = game.turn;
    if (game.inCheck(oppToMove)) {
      tags.push(game.legalMoves(oppToMove).length === 0 ? 'checkmate' : 'gives check');
    }
    game.undoMove();

    // Develops a minor piece from back rank in the opening
    if ((type === 'n' || type === 'b') && game.fullmoves <= 12) {
      const homeRank = side === WHITE ? 7 : 0;
      if (rankOf(m.from) === homeRank) tags.push('develops a piece');
    }

    // Central control
    if (CENTER.includes(m.to)) tags.push('fights for the center');

    // Castling already tagged above via flags
    return tags;
  }

  // --- What the computer thought -----------------------------------------
  // gameBefore: position before the computer moved (computer is side to move).
  // chosen: the move object the computer played.
  // searchResult: AI.search() output from the same position.
  function explainComputerMove(gameBefore, chosen, searchResult) {
    const san = gameBefore.toSAN(chosen);
    const desc = describeMove(gameBefore, chosen);
    const tags = moveTags(gameBefore, chosen);

    // Principal variation in SAN, played out on a clone.
    const pvSan = pvToSan(gameBefore, searchResult.pv || []);

    // Score is from computer's perspective (negamax root). Convert to a
    // human sentence.
    const score = searchResult.score || 0;
    const evalText = describeScore(score);

    let intent;
    if (tags.includes('checkmate')) {
      intent = 'It found a forced checkmate.';
    } else if (tags.includes('wins material')) {
      intent = 'It saw a chance to win material and grabbed it.';
    } else if (tags.includes('gives check')) {
      intent = 'It plays a check to seize the initiative and force your reply.';
    } else if (tags.includes('develops a piece')) {
      intent = 'It is developing its pieces and improving its position.';
    } else if (tags.includes('fights for the center')) {
      intent = 'It is staking a claim in the center.';
    } else if (chosen.flag === 'k' || chosen.flag === 'q') {
      intent = 'It safeguards its king before starting active play.';
    } else {
      intent = 'It chose the move its search rated highest for the long run.';
    }

    let threatLine = '';
    if (searchResult.pv && searchResult.pv.length >= 2) {
      threatLine =
        `It expects to continue with ${pvSan.slice(1, 3).join(' ') || '…'}.`;
    }

    return {
      san,
      description: `The computer plays ${san} — ${desc}.`,
      intent,
      tags,
      evalText,
      pvSan,
      threatLine,
    };
  }

  // --- How you should think + what you should play -----------------------
  // game: position with the human to move. level controls search depth.
  function analyzePlayerTurn(game, level) {
    const me = game.turn;
    const opp = me === WHITE ? BLACK : WHITE;
    const depth = level >= 4 ? 4 : 3;
    const result = AI.search(game, depth);

    const thinkingPoints = [];

    // 1. Check first.
    if (game.inCheck(me)) {
      thinkingPoints.push({
        icon: '⚠️',
        text: 'You are in check. You must respond: move your king, block the checking line, or capture the attacker.',
      });
    }

    // 2. Your hanging pieces.
    const myHanging = findHangingPieces(game, me);
    for (const h of myHanging.slice(0, 2)) {
      const def = h.defenders.length === 0 ? 'undefended' : 'under-defended';
      thinkingPoints.push({
        icon: '🛡️',
        text: `Your ${PIECE_NAME[h.piece.toLowerCase()]} on ${algebraic(h.square)} is ${def} and attacked. Defend it, move it, or make sure the trade favours you.`,
      });
    }

    // 3. Opponent hanging pieces (targets).
    const oppHanging = findHangingPieces(game, opp);
    for (const h of oppHanging.slice(0, 2)) {
      thinkingPoints.push({
        icon: '🎯',
        text: `The computer's ${PIECE_NAME[h.piece.toLowerCase()]} on ${algebraic(h.square)} looks loose. Look for a way to win it.`,
      });
    }

    // 4. General principles relevant to the phase.
    if (game.fullmoves <= 10) {
      if (!isCastled(game, me) && canStillCastle(game, me)) {
        thinkingPoints.push({
          icon: '♜',
          text: 'Early game: aim to develop your knights and bishops, control the center, and castle your king to safety soon.',
        });
      } else {
        thinkingPoints.push({
          icon: '♟️',
          text: 'Keep developing your pieces toward active squares and connect your rooks.',
        });
      }
    }

    // 5. Universal reminder.
    thinkingPoints.push({
      icon: '🔍',
      text: 'Before you commit: scan every check, capture, and threat — for both sides. Ask "if I play this, what is the computer\'s best reply?"',
    });

    // Build the recommendation.
    let recommendation = null;
    if (result.move) {
      const san = game.toSAN(result.move);
      const desc = describeMove(game, result.move);
      const tags = moveTags(game, result.move);
      const reason = buildRecommendationReason(game, result, tags, myHanging, oppHanging);
      const pvSan = pvToSan(game, result.pv || []);
      recommendation = {
        move: result.move,
        san,
        description: desc,
        tags,
        reason,
        pvSan,
        score: result.score,
        evalText: describeScore(result.score),
      };
    }

    // Alternative candidate moves to show.
    const alternatives = (result.candidates || [])
      .slice(0, 3)
      .map((c) => ({ san: game.toSAN(c.move), score: c.score }));

    return {
      thinkingPoints,
      recommendation,
      alternatives,
      myHanging,
      oppHanging,
      inCheck: game.inCheck(me),
    };
  }

  function buildRecommendationReason(game, result, tags, myHanging, oppHanging) {
    const parts = [];
    if (tags.includes('checkmate')) parts.push('it delivers checkmate');
    if (tags.includes('wins material')) parts.push('it wins material with little risk');
    if (tags.includes('gives check')) parts.push('the check forces the computer to react on your terms');
    if (tags.includes('develops a piece')) parts.push('it develops a piece to an active square');
    if (tags.includes('fights for the center')) parts.push('it strengthens your grip on the center');

    // If this move defends one of our hanging pieces, say so.
    if (myHanging.length > 0) {
      parts.push('it also helps deal with the pressure on your position');
    }

    if (parts.length === 0) {
      parts.push('it gives the healthiest position according to the engine');
    }
    const reason = parts.join(', and ');
    return reason.charAt(0).toUpperCase() + reason.slice(1) + '.';
  }

  // --- Helpers ------------------------------------------------------------
  function isCastled(game, side) {
    // Heuristic: king not on its original square and on the back rank near g/c.
    const ks = game.kingSquare(side);
    if (side === WHITE) return ks === 62 || ks === 58;
    return ks === 6 || ks === 2;
  }

  function canStillCastle(game, side) {
    if (side === WHITE) return game.castling.includes('K') || game.castling.includes('Q');
    return game.castling.includes('k') || game.castling.includes('q');
  }

  // Convert a PV (array of move objects valid from `startGame`) into SAN.
  function pvToSan(startGame, pv) {
    const g = startGame.clone();
    const out = [];
    for (const m of pv) {
      // Re-resolve the move object against the live board so SAN is correct.
      try {
        out.push(g.toSAN(m));
        g.makeMove(m);
      } catch (e) {
        break;
      }
    }
    return out;
  }

  // Turn a centipawn score (side-to-move perspective from negamax) into words.
  function describeScore(score) {
    if (score >= MATE - 1000) return 'a forced mate is on the board';
    if (score <= -MATE + 1000) return 'it is facing a forced mate';
    const pawns = score / 100;
    const abs = Math.abs(pawns);
    let mag;
    if (abs < 0.5) mag = 'roughly equal';
    else if (abs < 1.5) mag = 'a slight edge';
    else if (abs < 3) mag = 'a clear advantage';
    else if (abs < 6) mag = 'a winning advantage';
    else mag = 'a decisive advantage';
    if (mag === 'roughly equal') return 'the position is roughly equal';
    const who = pawns > 0 ? 'the side that just moved' : 'the opponent';
    return `${mag} (about ${abs.toFixed(1)} pawns) for ${who}`;
  }

  const api = {
    attackersOf,
    findHangingPieces,
    describeMove,
    moveTags,
    explainComputerMove,
    analyzePlayerTurn,
    pvToSan,
    describeScore,
  };

  if (isNode) {
    module.exports = api;
  } else {
    root.ChessCoach = api;
  }
})(typeof window !== 'undefined' ? window : this);
