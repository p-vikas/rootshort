/*
 * engine.js — a self-contained chess engine.
 *
 * Responsibilities:
 *   - Board representation and FEN-like state
 *   - Legal move generation (incl. castling, en passant, promotion)
 *   - Check / checkmate / stalemate detection
 *   - Make / unmake moves
 *
 * The board is an array of 64 squares, index = rank * 8 + file.
 * Index 0 is a8 (top-left from White's view), index 63 is h1.
 * Pieces are single letters: uppercase = White, lowercase = Black.
 *   p n b r q k   (pawn, knight, bishop, rook, queen, king)
 * Empty squares are null.
 *
 * Works both in the browser (window.ChessEngine) and Node (module.exports).
 */
(function (root) {
  'use strict';

  const WHITE = 'w';
  const BLACK = 'b';

  // File/rank helpers ------------------------------------------------------
  const fileOf = (sq) => sq % 8;
  const rankOf = (sq) => Math.floor(sq / 8); // 0 = rank 8, 7 = rank 1
  const onBoard = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8;
  const sqIndex = (f, r) => r * 8 + f;

  function algebraic(sq) {
    const files = 'abcdefgh';
    const f = fileOf(sq);
    const r = rankOf(sq);
    return files[f] + (8 - r);
  }

  function fromAlgebraic(str) {
    const files = 'abcdefgh';
    const f = files.indexOf(str[0]);
    const r = 8 - parseInt(str[1], 10);
    return sqIndex(f, r);
  }

  const colorOf = (piece) =>
    piece === null ? null : piece === piece.toUpperCase() ? WHITE : BLACK;
  const isWhite = (piece) => piece !== null && piece === piece.toUpperCase();

  // Movement vectors -------------------------------------------------------
  const KNIGHT_DELTAS = [
    [1, 2], [2, 1], [2, -1], [1, -2],
    [-1, -2], [-2, -1], [-2, 1], [-1, 2],
  ];
  const KING_DELTAS = [
    [1, 0], [1, 1], [0, 1], [-1, 1],
    [-1, 0], [-1, -1], [0, -1], [1, -1],
  ];
  const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
  const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];

  const STARTING_FEN =
    'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

  class Chess {
    constructor(fen) {
      this.load(fen || STARTING_FEN);
    }

    load(fen) {
      const parts = fen.trim().split(/\s+/);
      const placement = parts[0];
      this.board = new Array(64).fill(null);
      let sq = 0;
      for (const ch of placement) {
        if (ch === '/') continue;
        if (/\d/.test(ch)) {
          sq += parseInt(ch, 10);
        } else {
          this.board[sq] = ch;
          sq += 1;
        }
      }
      this.turn = parts[1] === 'b' ? BLACK : WHITE;
      this.castling = parts[2] || '-';
      this.enPassant = parts[3] && parts[3] !== '-' ? fromAlgebraic(parts[3]) : null;
      this.halfmoves = parseInt(parts[4] || '0', 10);
      this.fullmoves = parseInt(parts[5] || '1', 10);
      this.history = [];
    }

    clone() {
      const c = new Chess(STARTING_FEN);
      c.board = this.board.slice();
      c.turn = this.turn;
      c.castling = this.castling;
      c.enPassant = this.enPassant;
      c.halfmoves = this.halfmoves;
      c.fullmoves = this.fullmoves;
      c.history = [];
      return c;
    }

    fen() {
      let out = '';
      for (let r = 0; r < 8; r++) {
        let empty = 0;
        for (let f = 0; f < 8; f++) {
          const piece = this.board[sqIndex(f, r)];
          if (piece === null) {
            empty += 1;
          } else {
            if (empty) { out += empty; empty = 0; }
            out += piece;
          }
        }
        if (empty) out += empty;
        if (r < 7) out += '/';
      }
      out += ' ' + this.turn;
      out += ' ' + (this.castling || '-');
      out += ' ' + (this.enPassant === null ? '-' : algebraic(this.enPassant));
      out += ' ' + this.halfmoves + ' ' + this.fullmoves;
      return out;
    }

    // --- Attack detection -------------------------------------------------
    // Is `sq` attacked by side `bySide`?
    isAttacked(sq, bySide) {
      const f0 = fileOf(sq);
      const r0 = rankOf(sq);

      // Pawn attacks. A pawn of `bySide` attacks `sq` if it sits diagonally
      // "behind" relative to its advance direction.
      const pawn = bySide === WHITE ? 'P' : 'p';
      // White pawns move toward rank 8 (decreasing r). A white pawn attacking
      // sq sits at r0+1.
      const pr = bySide === WHITE ? r0 + 1 : r0 - 1;
      for (const df of [-1, 1]) {
        const pf = f0 + df;
        if (onBoard(pf, pr) && this.board[sqIndex(pf, pr)] === pawn) return true;
      }

      // Knight attacks
      const knight = bySide === WHITE ? 'N' : 'n';
      for (const [df, dr] of KNIGHT_DELTAS) {
        const f = f0 + df, r = r0 + dr;
        if (onBoard(f, r) && this.board[sqIndex(f, r)] === knight) return true;
      }

      // King attacks
      const king = bySide === WHITE ? 'K' : 'k';
      for (const [df, dr] of KING_DELTAS) {
        const f = f0 + df, r = r0 + dr;
        if (onBoard(f, r) && this.board[sqIndex(f, r)] === king) return true;
      }

      // Sliding: bishop/queen on diagonals
      const bishop = bySide === WHITE ? 'B' : 'b';
      const queen = bySide === WHITE ? 'Q' : 'q';
      for (const [df, dr] of BISHOP_DIRS) {
        let f = f0 + df, r = r0 + dr;
        while (onBoard(f, r)) {
          const p = this.board[sqIndex(f, r)];
          if (p !== null) {
            if (p === bishop || p === queen) return true;
            break;
          }
          f += df; r += dr;
        }
      }

      // Sliding: rook/queen on ranks/files
      const rook = bySide === WHITE ? 'R' : 'r';
      for (const [df, dr] of ROOK_DIRS) {
        let f = f0 + df, r = r0 + dr;
        while (onBoard(f, r)) {
          const p = this.board[sqIndex(f, r)];
          if (p !== null) {
            if (p === rook || p === queen) return true;
            break;
          }
          f += df; r += dr;
        }
      }

      return false;
    }

    kingSquare(side) {
      const king = side === WHITE ? 'K' : 'k';
      for (let i = 0; i < 64; i++) if (this.board[i] === king) return i;
      return -1;
    }

    inCheck(side) {
      side = side || this.turn;
      const ks = this.kingSquare(side);
      if (ks === -1) return false;
      return this.isAttacked(ks, side === WHITE ? BLACK : WHITE);
    }

    // --- Pseudo-legal move generation -------------------------------------
    // Returns moves of form { from, to, piece, captured, promotion, flag }
    // flag: 'n' normal, 'c' capture, 'ep' en passant, 'p' double push,
    //       'k' kingside castle, 'q' queenside castle
    generatePseudoMoves(side) {
      side = side || this.turn;
      const moves = [];
      for (let sq = 0; sq < 64; sq++) {
        const piece = this.board[sq];
        if (piece === null || colorOf(piece) !== side) continue;
        const type = piece.toLowerCase();
        if (type === 'p') this._pawnMoves(sq, side, moves);
        else if (type === 'n') this._stepMoves(sq, side, KNIGHT_DELTAS, moves);
        else if (type === 'k') this._kingMoves(sq, side, moves);
        else if (type === 'b') this._slideMoves(sq, side, BISHOP_DIRS, moves);
        else if (type === 'r') this._slideMoves(sq, side, ROOK_DIRS, moves);
        else if (type === 'q')
          this._slideMoves(sq, side, BISHOP_DIRS.concat(ROOK_DIRS), moves);
      }
      return moves;
    }

    _pawnMoves(sq, side, moves) {
      const f = fileOf(sq), r = rankOf(sq);
      const piece = this.board[sq];
      const dir = side === WHITE ? -1 : 1; // white moves up (r decreases)
      const startRank = side === WHITE ? 6 : 1;
      const promoRank = side === WHITE ? 0 : 7;

      // Single push
      const r1 = r + dir;
      if (onBoard(f, r1) && this.board[sqIndex(f, r1)] === null) {
        this._addPawnMove(sq, sqIndex(f, r1), piece, null, 'n', promoRank, moves);
        // Double push
        const r2 = r + 2 * dir;
        if (r === startRank && this.board[sqIndex(f, r2)] === null) {
          moves.push({ from: sq, to: sqIndex(f, r2), piece, captured: null, promotion: null, flag: 'p' });
        }
      }

      // Captures
      for (const df of [-1, 1]) {
        const cf = f + df;
        if (!onBoard(cf, r1)) continue;
        const target = sqIndex(cf, r1);
        const tp = this.board[target];
        if (tp !== null && colorOf(tp) !== side) {
          this._addPawnMove(sq, target, piece, tp, 'c', promoRank, moves);
        } else if (target === this.enPassant && tp === null) {
          // En passant capture
          const capturedSq = sqIndex(cf, r);
          moves.push({ from: sq, to: target, piece, captured: this.board[capturedSq], promotion: null, flag: 'ep' });
        }
      }
    }

    _addPawnMove(from, to, piece, captured, flag, promoRank, moves) {
      if (rankOf(to) === promoRank) {
        const promos = isWhite(piece) ? ['Q', 'R', 'B', 'N'] : ['q', 'r', 'b', 'n'];
        for (const promo of promos) {
          moves.push({ from, to, piece, captured, promotion: promo, flag });
        }
      } else {
        moves.push({ from, to, piece, captured, promotion: null, flag });
      }
    }

    _stepMoves(sq, side, deltas, moves) {
      const f = fileOf(sq), r = rankOf(sq);
      const piece = this.board[sq];
      for (const [df, dr] of deltas) {
        const nf = f + df, nr = r + dr;
        if (!onBoard(nf, nr)) continue;
        const target = sqIndex(nf, nr);
        const tp = this.board[target];
        if (tp === null) {
          moves.push({ from: sq, to: target, piece, captured: null, promotion: null, flag: 'n' });
        } else if (colorOf(tp) !== side) {
          moves.push({ from: sq, to: target, piece, captured: tp, promotion: null, flag: 'c' });
        }
      }
    }

    _slideMoves(sq, side, dirs, moves) {
      const f = fileOf(sq), r = rankOf(sq);
      const piece = this.board[sq];
      for (const [df, dr] of dirs) {
        let nf = f + df, nr = r + dr;
        while (onBoard(nf, nr)) {
          const target = sqIndex(nf, nr);
          const tp = this.board[target];
          if (tp === null) {
            moves.push({ from: sq, to: target, piece, captured: null, promotion: null, flag: 'n' });
          } else {
            if (colorOf(tp) !== side) {
              moves.push({ from: sq, to: target, piece, captured: tp, promotion: null, flag: 'c' });
            }
            break;
          }
          nf += df; nr += dr;
        }
      }
    }

    _kingMoves(sq, side, moves) {
      this._stepMoves(sq, side, KING_DELTAS, moves);
      // Castling
      const opp = side === WHITE ? BLACK : WHITE;
      if (this.inCheck(side)) return;
      if (side === WHITE) {
        // White king on e1 = index 60
        if (this.castling.includes('K') &&
            this.board[61] === null && this.board[62] === null &&
            this.board[63] === 'R' &&
            !this.isAttacked(61, opp) && !this.isAttacked(62, opp)) {
          moves.push({ from: 60, to: 62, piece: 'K', captured: null, promotion: null, flag: 'k' });
        }
        if (this.castling.includes('Q') &&
            this.board[59] === null && this.board[58] === null && this.board[57] === null &&
            this.board[56] === 'R' &&
            !this.isAttacked(59, opp) && !this.isAttacked(58, opp)) {
          moves.push({ from: 60, to: 58, piece: 'K', captured: null, promotion: null, flag: 'q' });
        }
      } else {
        // Black king on e8 = index 4
        if (this.castling.includes('k') &&
            this.board[5] === null && this.board[6] === null &&
            this.board[7] === 'r' &&
            !this.isAttacked(5, opp) && !this.isAttacked(6, opp)) {
          moves.push({ from: 4, to: 6, piece: 'k', captured: null, promotion: null, flag: 'k' });
        }
        if (this.castling.includes('q') &&
            this.board[3] === null && this.board[2] === null && this.board[1] === null &&
            this.board[0] === 'r' &&
            !this.isAttacked(3, opp) && !this.isAttacked(2, opp)) {
          moves.push({ from: 4, to: 2, piece: 'k', captured: null, promotion: null, flag: 'q' });
        }
      }
    }

    // --- Legal moves: filter pseudo-legal by king safety ------------------
    legalMoves(side) {
      side = side || this.turn;
      const pseudo = this.generatePseudoMoves(side);
      const legal = [];
      for (const m of pseudo) {
        this.makeMove(m);
        if (!this.inCheck(side)) legal.push(m);
        this.undoMove();
      }
      return legal;
    }

    // --- Make / unmake ----------------------------------------------------
    makeMove(m) {
      const snapshot = {
        move: m,
        castling: this.castling,
        enPassant: this.enPassant,
        halfmoves: this.halfmoves,
        fullmoves: this.fullmoves,
        turn: this.turn,
        capturedPiece: null,
        capturedSquare: null,
      };

      const side = colorOf(m.piece);

      // En passant: remove the captured pawn from its actual square
      if (m.flag === 'ep') {
        const capRank = rankOf(m.from);
        const capSq = sqIndex(fileOf(m.to), capRank);
        snapshot.capturedPiece = this.board[capSq];
        snapshot.capturedSquare = capSq;
        this.board[capSq] = null;
      } else if (m.captured) {
        snapshot.capturedPiece = m.captured;
        snapshot.capturedSquare = m.to;
      }

      // Move the piece
      this.board[m.to] = m.promotion ? m.promotion : m.piece;
      this.board[m.from] = null;

      // Castling: move the rook
      if (m.flag === 'k') {
        if (side === WHITE) { this.board[61] = 'R'; this.board[63] = null; }
        else { this.board[5] = 'r'; this.board[7] = null; }
      } else if (m.flag === 'q') {
        if (side === WHITE) { this.board[59] = 'R'; this.board[56] = null; }
        else { this.board[3] = 'r'; this.board[0] = null; }
      }

      // Update castling rights
      let castling = this.castling;
      const removeRight = (ch) => { castling = castling.replace(ch, ''); };
      if (m.piece === 'K') { removeRight('K'); removeRight('Q'); }
      if (m.piece === 'k') { removeRight('k'); removeRight('q'); }
      if (m.from === 63 || m.to === 63) removeRight('K');
      if (m.from === 56 || m.to === 56) removeRight('Q');
      if (m.from === 7 || m.to === 7) removeRight('k');
      if (m.from === 0 || m.to === 0) removeRight('q');
      this.castling = castling === '' ? '-' : castling;

      // En passant target
      if (m.flag === 'p') {
        const epRank = (rankOf(m.from) + rankOf(m.to)) / 2;
        this.enPassant = sqIndex(fileOf(m.from), epRank);
      } else {
        this.enPassant = null;
      }

      // Move clocks
      if (m.piece.toLowerCase() === 'p' || m.captured || m.flag === 'ep') {
        this.halfmoves = 0;
      } else {
        this.halfmoves += 1;
      }
      if (this.turn === BLACK) this.fullmoves += 1;

      this.turn = this.turn === WHITE ? BLACK : WHITE;
      this.history.push(snapshot);
    }

    undoMove() {
      const snapshot = this.history.pop();
      if (!snapshot) return;
      const m = snapshot.move;
      const side = colorOf(m.piece);

      // Restore moving piece
      this.board[m.from] = m.piece;
      this.board[m.to] = null;

      // Restore captured piece
      if (snapshot.capturedPiece) {
        this.board[snapshot.capturedSquare] = snapshot.capturedPiece;
      }

      // Undo rook for castling
      if (m.flag === 'k') {
        if (side === WHITE) { this.board[63] = 'R'; this.board[61] = null; }
        else { this.board[7] = 'r'; this.board[5] = null; }
      } else if (m.flag === 'q') {
        if (side === WHITE) { this.board[56] = 'R'; this.board[59] = null; }
        else { this.board[0] = 'r'; this.board[3] = null; }
      }

      this.castling = snapshot.castling;
      this.enPassant = snapshot.enPassant;
      this.halfmoves = snapshot.halfmoves;
      this.fullmoves = snapshot.fullmoves;
      this.turn = snapshot.turn;
    }

    // --- Game status ------------------------------------------------------
    isCheckmate() {
      return this.inCheck(this.turn) && this.legalMoves(this.turn).length === 0;
    }
    isStalemate() {
      return !this.inCheck(this.turn) && this.legalMoves(this.turn).length === 0;
    }
    isGameOver() {
      return this.legalMoves(this.turn).length === 0 || this.halfmoves >= 100;
    }

    // --- Convenience: convert a move to Standard Algebraic Notation -------
    toSAN(m) {
      if (m.flag === 'k') return 'O-O';
      if (m.flag === 'q') return 'O-O-O';
      const type = m.piece.toLowerCase();
      let san = '';
      const isCapture = m.captured || m.flag === 'ep';
      if (type === 'p') {
        if (isCapture) san += 'abcdefgh'[fileOf(m.from)] + 'x';
        san += algebraic(m.to);
        if (m.promotion) san += '=' + m.promotion.toUpperCase();
      } else {
        san += m.piece.toUpperCase();
        san += this._disambiguation(m);
        if (isCapture) san += 'x';
        san += algebraic(m.to);
      }
      // Check / checkmate suffix
      this.makeMove(m);
      if (this.inCheck(this.turn)) {
        san += this.legalMoves(this.turn).length === 0 ? '#' : '+';
      }
      this.undoMove();
      return san;
    }

    _disambiguation(m) {
      const others = this.legalMoves(colorOf(m.piece)).filter(
        (x) => x.piece === m.piece && x.to === m.to && x.from !== m.from
      );
      if (others.length === 0) return '';
      const sameFile = others.some((x) => fileOf(x.from) === fileOf(m.from));
      const sameRank = others.some((x) => rankOf(x.from) === rankOf(m.from));
      if (!sameFile) return 'abcdefgh'[fileOf(m.from)];
      if (!sameRank) return String(8 - rankOf(m.from));
      return algebraic(m.from);
    }
  }

  const api = {
    Chess,
    WHITE,
    BLACK,
    STARTING_FEN,
    algebraic,
    fromAlgebraic,
    colorOf,
    fileOf,
    rankOf,
    sqIndex,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.ChessEngine = api;
  }
})(typeof window !== 'undefined' ? window : this);
