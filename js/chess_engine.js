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
