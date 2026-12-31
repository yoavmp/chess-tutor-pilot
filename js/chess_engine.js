// Adapter over vendor/chess.esm.js (chess.js v1.4.0), matching the
// function shapes of app/chess_engine.py so curriculum_runner.js can
// stay a faithful port of curriculum_runner.py. This is the only place
// that decides legal destinations/accepted moves for the two-player
// board, exactly as the Python original is for the server.
import { Chess } from "../vendor/chess.esm.js";

const SAN_DISAMBIGUATION = /^[KQRBN]([a-h]?[1-8]?)x?[a-h][1-8](=[QRBN])?[+#]?$/;

export const PROMOTION_PIECES = { q: "q", r: "r", b: "b", n: "n" };

export class IllegalMoveError extends Error {}

export function initialFen() {
  return "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
}

function board(fen) {
  return new Chess(fen);
}

export function pieceAt(fen, square) {
  // python-chess's chess.Board(fen) tolerates a kingless/incomplete
  // board (used by this app only for read-only display, e.g. the
  // coordinate-reading demo's empty board); chess.js validates FEN
  // strictly by default and would throw on exactly that board, so this
  // one read-only occupancy query opts out of that check.
  let chess;
  try {
    chess = new Chess(fen, { skipValidation: true });
  } catch {
    return null;
  }
  let piece;
  try {
    piece = chess.get(square);
  } catch {
    return null;
  }
  if (!piece) return null;
  return { type: piece.type.toUpperCase(), color: piece.color === "w" ? "white" : "black" };
}

const ALL_SQUARES = (() => {
  const squares = [];
  for (const file of "abcdefgh") {
    for (let rank = 1; rank <= 8; rank++) squares.push(file + rank);
  }
  return squares;
})();

// WP11 #5: used by the "find mate in one" near-miss feedback to
// enumerate the checked king's own escape squares (via
// legalDestinations) without hand-listing them. chess.js has no direct
// "find the king" query, so this scans the board once.
export function kingSquare(fen, color) {
  const chess = board(fen);
  const wanted = color === "white" ? "w" : "b";
  for (const sq of ALL_SQUARES) {
    const piece = chess.get(sq);
    if (piece && piece.type === "k" && piece.color === wanted) return sq;
  }
  return null;
}

export function gameStatus(fen) {
  const chess = board(fen);
  return {
    turn: chess.turn() === "w" ? "white" : "black",
    check: chess.isCheck(),
    checkmate: chess.isCheckmate(),
    stalemate: chess.isStalemate(),
    game_over: chess.isGameOver(),
  };
}

export function legalDestinations(fen, fromSquare) {
  const chess = board(fen);
  let moves;
  try {
    moves = chess.moves({ square: fromSquare, verbose: true });
  } catch {
    return [];
  }
  const seen = new Map();
  for (const move of moves) {
    const dest = move.to;
    const isPromo = Boolean(move.promotion);
    let entry = seen.get(dest);
    if (!entry) {
      // chess.js's own isCapture() is false for en passant even though
      // a piece is actually captured (verified empirically against
      // this vendored build) -- treat isEnPassant() as a capture too,
      // matching python-chess's board.is_capture().
      entry = { square: dest, capture: move.isCapture() || move.isEnPassant(), promotion: isPromo };
      seen.set(dest, entry);
    }
    if (isPromo) entry.promotion = true;
  }
  return Array.from(seen.values());
}

export function moveRequiresPromotion(fen, fromSquare, toSquare) {
  const chess = board(fen);
  let piece;
  try {
    piece = chess.get(fromSquare);
  } catch {
    return false;
  }
  if (!piece || piece.type !== "p") return false;
  const rank = toSquare[1];
  return rank === "1" || rank === "8";
}

export function chooseLocalReply(fen) {
  const chess = board(fen);
  const moves = chess.moves({ verbose: true });
  if (moves.length === 0) {
    throw new IllegalMoveError("no legal move available for the side to move");
  }
  const captures = moves.filter((m) => m.isCapture() || m.isEnPassant());
  const chosen = captures.length ? captures[0] : moves[0];
  const promotion = chosen.promotion || null;
  return [chosen.from, chosen.to, promotion];
}

const ALL_SQUARES_LIST = ALL_SQUARES;

// WP13: every square the piece on `fromSquare` controls, matching
// app/chess_engine.py's `control_set` exactly -- verified against the
// same acceptance-key sets (see docs/work-packages/WP13-report.md).
// chess.js's public `attackers(square, color)` already computes raw
// attack patterns (sliding pieces stop at the first blocker, friendly
// or enemy; ignores whose actual turn it is) rather than legal moves,
// so scanning all 64 squares for "does fromSquare attack this one" is
// exactly python-chess's `board.attacks(square)`.
export function controlSet(fen, fromSquare, hypotheticalTo = null) {
  let chess;
  try {
    chess = board(fen);
  } catch {
    return [];
  }
  let piece = chess.get(fromSquare);
  if (!piece) return [];

  let origin = fromSquare;
  if (hypotheticalTo !== null) {
    let legalMoves;
    try {
      legalMoves = chess.moves({ square: fromSquare, verbose: true });
    } catch {
      legalMoves = [];
    }
    if (!legalMoves.some((m) => m.to === hypotheticalTo)) {
      throw new IllegalMoveError(`${fromSquare}-${hypotheticalTo} is not legal`);
    }
    // A fresh scratch board -- never the caller's own `chess` instance
    // -- relocated to the hypothetical destination only, never pushed
    // anywhere the real game state could pick it up.
    chess = new Chess(fen);
    chess.remove(fromSquare);
    chess.put({ type: piece.type, color: piece.color }, hypotheticalTo);
    origin = hypotheticalTo;
  }

  const out = [];
  for (const sq of ALL_SQUARES_LIST) {
    if (!chess.attackers(sq, piece.color).includes(origin)) continue;
    const occupant = chess.get(sq);
    out.push({
      square: sq,
      occupant: occupant ? { type: occupant.type.toUpperCase(), color: occupant.color === "w" ? "white" : "black" } : null,
      protected: Boolean(occupant) && occupant.color === piece.color,
    });
  }
  return out;
}

export function controlsSquare(fen, fromSquare, targetSquare, hypotheticalTo = null) {
  return controlSet(fen, fromSquare, hypotheticalTo).some((c) => c.square === targetSquare);
}

export function anyEnemyControls(fen, color, targetSquare) {
  const chess = board(fen);
  const enemy = color === "white" ? "b" : "w";
  return chess.attackers(targetSquare, enemy).length > 0;
}

// WP14 item 2: every piece of the side to move in `fen` that has an
// actual *legal* move capturing on `targetSquare` -- matches
// app/chess_engine.py's `legal_capturers` exactly. chess.js's own
// `moves({verbose:true})` (like python-chess's `legal_moves`) already
// accounts for pins/checks, unlike anyEnemyControls's pure attack-
// pattern check above, so this names a real attacker.
export function legalCapturers(fen, targetSquare) {
  const chess = board(fen);
  const moves = chess.moves({ verbose: true });
  const out = [];
  for (const move of moves) {
    if (move.to !== targetSquare) continue;
    const piece = chess.get(move.from);
    out.push({ square: move.from, piece: piece.type.toUpperCase() });
  }
  return out;
}

// WP18: true if the piece on `square` is absolutely pinned to its own
// king -- matches app/chess_engine.py's `is_pinned` (a thin wrapper
// over python-chess's own `Board.is_pinned`). chess.js has no direct
// equivalent, so this computes it the same way: removing the piece on
// a scratch board and checking whether the king becomes newly
// attacked by the opponent, which is exactly what an absolute pin
// means for every fixture this app ever authors (no pre-existing
// check on the board).
export function isPinned(fen, square) {
  let chess;
  try {
    chess = board(fen);
  } catch {
    return false;
  }
  const piece = chess.get(square);
  if (!piece) return false;
  const kingSq = kingSquare(fen, piece.color === "w" ? "white" : "black");
  if (!kingSq || kingSq === square) return false;
  const scratch = new Chess(fen, { skipValidation: true });
  scratch.remove(square);
  const enemyColor = piece.color === "w" ? "b" : "w";
  return scratch.attackers(kingSq, enemyColor).length > 0;
}

function signOf(n) {
  return n > 0 ? 1 : n < 0 ? -1 : 0;
}

function fileIndex(square) {
  return "abcdefgh".indexOf(square[0]);
}

function rankIndex(square) {
  return parseInt(square[1], 10) - 1;
}

function squareFromIndices(file, rank) {
  return "abcdefgh"[file] + (rank + 1);
}

// WP18: the first occupant strictly beyond `throughSquare`, along the
// straight line from `attackerSquare` through it -- matches
// app/chess_engine.py's `piece_beyond` exactly (same "remove the
// blocker on a scratch board, see what newly comes into view, walk
// outward from throughSquare in that same direction" algorithm, since
// chess.js has no built-in x-ray/skewer query either). Used by the
// "skewer"/"prevent_skewer" accept types.
export function pieceBeyond(fen, attackerSquare, throughSquare) {
  let chess;
  try {
    chess = board(fen);
  } catch {
    return null;
  }
  const attackerPiece = chess.get(attackerSquare);
  const throughPiece = chess.get(throughSquare);
  if (!attackerPiece || !throughPiece) return null;

  const oldAttacks = new Set(controlSet(fen, attackerSquare).map((c) => c.square));
  if (!oldAttacks.has(throughSquare)) return null;

  const scratch = new Chess(fen, { skipValidation: true });
  scratch.remove(throughSquare);
  const newAttacks = new Set();
  for (const sq of ALL_SQUARES_LIST) {
    if (oldAttacks.has(sq)) continue;
    if (scratch.attackers(sq, attackerPiece.color).includes(attackerSquare)) newAttacks.add(sq);
  }

  const df = signOf(fileIndex(throughSquare) - fileIndex(attackerSquare));
  const dr = signOf(rankIndex(throughSquare) - rankIndex(attackerSquare));
  let f = fileIndex(throughSquare) + df;
  let r = rankIndex(throughSquare) + dr;
  while (f >= 0 && f <= 7 && r >= 0 && r <= 7) {
    const sq = squareFromIndices(f, r);
    if (newAttacks.has(sq)) {
      const occupant = chess.get(sq);
      if (occupant) {
        return { square: sq, piece: occupant.type.toUpperCase(), color: occupant.color === "w" ? "white" : "black" };
      }
    }
    f += df;
    r += dr;
  }
  return null;
}

// WP24 §D/§H ("prevent_mate_search"): whether the side to move in `fen`
// (always White in this app's own usage) has a forced mate within
// `maxWhiteMoves` of its own moves against every reply -- and if so,
// one concrete line demonstrating it (a flat array of
// {from, to, promotion} move dicts, alternating sides, ending in
// checkmate), or null if no such forced mate exists. Mirrors
// app/chess_engine.py's `forced_mate_line` exactly -- a small,
// explicitly depth-bounded search (1 or 2 in practice), not a general
// chess engine. Builds a fresh `Chess` instance per branch (no
// move()/undo() mutation) to match this file's own existing style.
export function forcedMateLine(fen, maxWhiteMoves) {
  function solve(currentFen, movesLeft) {
    const chess = board(currentFen);
    // A side to move that is itself checkmated has no legal move, so the
    // loop below falls through to null: being mated is never reported as
    // a forced mate *for* that side.
    if (movesLeft === 0) return null;
    const moves = chess.moves({ verbose: true });
    for (const mv of moves) {
      const next = board(currentFen);
      next.move({ from: mv.from, to: mv.to, promotion: mv.promotion || undefined });
      if (next.isCheckmate()) {
        return [{ from: mv.from, to: mv.to, promotion: mv.promotion || null }];
      }
      // Not mate on the last available move: no reply can help.
      if (movesLeft === 1) continue;
      const replies = next.moves({ verbose: true });
      if (!replies.length) continue; // stalemate -- this try does not force mate
      let ok = true;
      let firstContinuation = null;
      for (const reply of replies) {
        const afterReply = board(next.fen());
        afterReply.move({ from: reply.from, to: reply.to, promotion: reply.promotion || undefined });
        const sub = solve(afterReply.fen(), movesLeft - 1);
        if (sub === null) {
          ok = false;
          break;
        }
        if (firstContinuation === null) {
          firstContinuation = [{ from: reply.from, to: reply.to, promotion: reply.promotion || null }].concat(sub);
        }
      }
      if (ok) {
        return [{ from: mv.from, to: mv.to, promotion: mv.promotion || null }].concat(firstContinuation);
      }
    }
    return null;
  }
  return solve(fen, maxWhiteMoves);
}

// WP24B item 31 ("free play" mate-in-two): the side to move in `fen`
// (always Black in this app's own usage) defends against a genuine
// forcedMateLine search rather than cooperating with it. Mirrors
// chooseLocalReply's own determinism (plain chess.js move order, never
// randomized), but prefers whichever legal reply does *not* walk into
// a forced mate within maxWhiteMoves of White's own moves (an
// "escape" -- capturing an undefended queen also ends up here, since
// the resulting position has no forced mate at all); only once every
// legal reply loses by that same measure does it fall back to the
// first one in that fixed order. Mirrors app/chess_engine.py's
// `best_mate_search_defense` exactly. Throws IllegalMoveError if the
// side to move has no legal reply at all (the caller must check for
// checkmate/stalemate itself first).
export function bestMateSearchDefense(fen, maxWhiteMoves) {
  const chess = board(fen);
  const moves = chess.moves({ verbose: true });
  if (moves.length === 0) {
    throw new IllegalMoveError("no legal move available for the side to move");
  }
  let chosen = moves[0];
  for (const mv of moves) {
    const next = board(fen);
    next.move({ from: mv.from, to: mv.to, promotion: mv.promotion || undefined });
    const escapes = forcedMateLine(next.fen(), maxWhiteMoves) === null;
    if (escapes) {
      chosen = mv;
      break;
    }
  }
  return [chosen.from, chosen.to, chosen.promotion || null];
}

// WP24B item B (final practice 7/8, the king-vs-pawn race): the one
// unambiguous "keep racing" move for the side whose only real try is
// pushing its lone passed pawn -- promotes to a queen the moment it
// reaches the back rank. Null if that color has no pawn left
// (captured, or already promoted) or the pawn has nowhere to go.
// Mirrors app/chess_engine.py's `deterministic_pawn_push` exactly.
export function deterministicPawnPush(fen, pawnColor) {
  const chess = board(fen);
  const color = pawnColor === "white" ? "w" : "b";
  let pawnSquare = null;
  for (const sq of ALL_SQUARES_LIST) {
    const piece = chess.get(sq);
    if (piece && piece.type === "p" && piece.color === color) {
      pawnSquare = sq;
      break;
    }
  }
  if (pawnSquare === null) return null;
  const pushes = chess.moves({ square: pawnSquare, verbose: true });
  if (!pushes.length) return null;
  const chosen = pushes.find((m) => m.promotion === "q") || pushes[0];
  return { from: chosen.from, to: chosen.to, promotion: chosen.promotion === "q" ? "q" : null };
}

// WP24B item B: from this exact position, can the side with the lone
// king (kingColor) still force at least a draw against the other
// side's sole passed pawn -- by capturing it, or capturing the queen
// the instant it promotes -- given the pawn's side always pushes it
// forward (deterministicPawnPush above, never a second,
// independently-moving piece)? A small forward search over the king's
// own legal moves at every ply (chess.js's own legality, not a
// hand-derived "square of the pawn" formula), used to grade *any*
// king move a learner tries against "does this still preserve the
// draw." Mirrors app/chess_engine.py's `king_can_still_catch_pawn`
// exactly.
export function kingCanStillCatchPawn(fen, kingColor = "white") {
  const kingColorChess = kingColor === "white" ? "w" : "b";
  const pawnColorLabel = kingColor === "white" ? "black" : "white";
  const pawnColorChess = kingColorChess === "w" ? "b" : "w";
  const seen = new Set();
  const stack = [fen];
  while (stack.length) {
    const curFen = stack.pop();
    if (seen.has(curFen)) continue;
    seen.add(curFen);
    const chess = board(curFen);
    if (chess.turn() === kingColorChess) {
      const kingSq = kingSquare(curFen, kingColor);
      const moves = chess.moves({ square: kingSq, verbose: true });
      for (const move of moves) {
        if (move.isCapture() || move.isEnPassant()) return true;
        const next = board(curFen);
        next.move({ from: move.from, to: move.to, promotion: move.promotion || undefined });
        stack.push(next.fen());
      }
    } else {
      let pawnSquare = null;
      for (const sq of ALL_SQUARES_LIST) {
        const piece = chess.get(sq);
        if (piece && piece.type === "p" && piece.color === pawnColorChess) {
          pawnSquare = sq;
          break;
        }
      }
      if (pawnSquare !== null) {
        const push = deterministicPawnPush(curFen, pawnColorLabel);
        if (push === null) return true; // genuinely stuck/blocked -- not a race loss.
        const next = board(curFen);
        next.move({ from: push.from, to: push.to, promotion: push.promotion || undefined });
        stack.push(next.fen());
      } else {
        let hasQueen = false;
        for (const sq of ALL_SQUARES_LIST) {
          const piece = chess.get(sq);
          if (piece && piece.type === "q" && piece.color === pawnColorChess) {
            hasQueen = true;
            break;
          }
        }
        if (!hasQueen) return true; // bare kings -- an outright draw.
        // else: an unchallenged queen already escaped capture on an
        // earlier move -- a dead end, not a success; nothing to push.
      }
    }
  }
  return false;
}

export function applyMove(fen, fromSquare, toSquare, promotion = null) {
  const chess = board(fen);

  let promotionPiece = null;
  if (promotion !== null) {
    promotionPiece = PROMOTION_PIECES[promotion.toLowerCase()];
    if (!promotionPiece) {
      throw new IllegalMoveError(`unknown promotion piece ${promotion}`);
    }
  }

  const pieceBefore = chess.get(fromSquare);
  if (!pieceBefore) {
    throw new IllegalMoveError(`${fromSquare}-${toSquare} (promotion=${promotion}) is not legal`);
  }
  const color = pieceBefore.color === "w" ? "white" : "black";

  let move;
  try {
    move = chess.move({ from: fromSquare, to: toSquare, promotion: promotionPiece || undefined });
  } catch {
    throw new IllegalMoveError(`${fromSquare}-${toSquare} (promotion=${promotion}) is not legal`);
  }

  const san = move.san;
  const disambigMatch = SAN_DISAMBIGUATION.exec(san);
  const disambiguation = Boolean(disambigMatch && disambigMatch[1]);

  return {
    fen: chess.fen(),
    san,
    piece: pieceBefore.type.toUpperCase(),
    color,
    from: fromSquare,
    to: toSquare,
    capture: move.isCapture() || move.isEnPassant(),
    en_passant: move.isEnPassant(),
    castle: move.isKingsideCastle() ? "kingside" : move.isQueensideCastle() ? "queenside" : null,
    promotion: promotion ? promotion.toLowerCase() : null,
    disambiguation,
    check: chess.isCheck(),
    checkmate: chess.isCheckmate(),
    stalemate: chess.isStalemate(),
    game_over: chess.isGameOver(),
  };
}
