// Direct port of app/drill_engine.py. Movement-to-target exercise: a
// single piece moves across geometric rules only (its own shape,
// blocked by stated obstacles) -- no side-to-move/check/castling
// semantics. Deliberately independent of chess.js, for the same reason
// the Python original is independent of python-chess.

export const FILES = "abcdefgh";

const SLIDING_DIRECTIONS = {
  R: [[1, 0], [-1, 0], [0, 1], [0, -1]],
  B: [[1, 1], [1, -1], [-1, 1], [-1, -1]],
  Q: [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]],
};
const STEP_OFFSETS = {
  K: [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]],
  N: [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]],
};

export const PIECE_NAMES_HE = { R: "צריח", N: "פרש", B: "רץ", Q: "מלכה", K: "מלך", P: "רגלי" };

const HOME_RANK_IDX = { white: 1, black: 6 };

export class IllegalDrillMoveError extends Error {}

export function squareToCoords(square) {
  if (square.length !== 2 || !FILES.includes(square[0]) || !"12345678".includes(square[1])) {
    throw new Error(`not a square: ${square}`);
  }
  return [FILES.indexOf(square[0]), parseInt(square[1], 10) - 1];
}

export function coordsToSquare(fileIdx, rankIdx) {
  return `${FILES[fileIdx]}${rankIdx + 1}`;
}

function onBoard(fileIdx, rankIdx) {
  return fileIdx >= 0 && fileIdx < 8 && rankIdx >= 0 && rankIdx < 8;
}

function pawnDestinations(position, obstacleSet, capturableSet, color, start) {
  const direction = color === "white" ? 1 : -1;
  const [fileIdx, rankIdx] = squareToCoords(position);
  const destinations = [];

  const oneStep = [fileIdx, rankIdx + direction];
  const oneStepOnBoard = onBoard(oneStep[0], oneStep[1]);
  const oneStepClear = oneStepOnBoard && !obstacleSet.has(coordsToSquare(...oneStep)) && !capturableSet.has(coordsToSquare(...oneStep));
  if (oneStepOnBoard && oneStepClear) {
    destinations.push(coordsToSquare(...oneStep));

    if (position === start && rankIdx === HOME_RANK_IDX[color]) {
      const twoStep = [fileIdx, rankIdx + 2 * direction];
      if (onBoard(twoStep[0], twoStep[1]) && !obstacleSet.has(coordsToSquare(...twoStep)) && !capturableSet.has(coordsToSquare(...twoStep))) {
        destinations.push(coordsToSquare(...twoStep));
      }
    }
  }

  for (const df of [-1, 1]) {
    const diag = [fileIdx + df, rankIdx + direction];
    if (onBoard(diag[0], diag[1])) {
      const square = coordsToSquare(...diag);
      if (capturableSet.has(square)) {
        destinations.push(square);
      }
    }
  }

  return destinations;
}

export function legalDestinations(piece, position, obstacles, options = {}) {
  const { capturable = null, color = "white", start = null } = options;
  piece = piece.toUpperCase();
  const obstacleSet = new Set(obstacles || []);

  if (piece === "P") {
    return pawnDestinations(position, obstacleSet, new Set(capturable || []), color, start);
  }

  const [fileIdx, rankIdx] = squareToCoords(position);
  const destinations = [];

  if (SLIDING_DIRECTIONS[piece]) {
    for (const [df, dr] of SLIDING_DIRECTIONS[piece]) {
      let f = fileIdx + df;
      let r = rankIdx + dr;
      while (onBoard(f, r)) {
        const square = coordsToSquare(f, r);
        if (obstacleSet.has(square)) break;
        destinations.push(square);
        f += df;
        r += dr;
      }
    }
  } else if (STEP_OFFSETS[piece]) {
    for (const [df, dr] of STEP_OFFSETS[piece]) {
      const f = fileIdx + df;
      const r = rankIdx + dr;
      if (onBoard(f, r)) {
        const square = coordsToSquare(f, r);
        if (!obstacleSet.has(square)) destinations.push(square);
      }
    }
  } else {
    throw new Error(`unknown drill piece ${piece}`);
  }

  return destinations;
}

export function applyMove(piece, position, destination, obstacles, options = {}) {
  const destinations = legalDestinations(piece, position, obstacles, options);
  if (!destinations.includes(destination)) {
    throw new IllegalDrillMoveError(`${position}-${destination} is not a legal ${piece} move here`);
  }
  return destination;
}

// WP9A item 1: every field here mirrors app/drill_engine.py's own state
// dict exactly, snake_case included -- board.js (shared, unchanged
// logic in both the private app and this pilot) reads `obstacle_color`,
// and curriculum.js's `hasProgress` fallback reads `illegal_attempts`.
// A prior version of this port used JS-idiomatic camelCase for these
// three fields instead, which is what produced the mismatch ("a white
// blocker renders black" -- board.js's `state.obstacle_color` read
// nothing from a state that only ever set `state.obstacleColor`).
export function newDrillState(piece, position, target, obstacles, options = {}) {
  let { capturable = [], color = "white", obstacle_color: obstacleColor = null } = options;
  piece = piece.toUpperCase();
  obstacles = [...(obstacles || [])];
  capturable = [...(capturable || [])];
  if (position === target) {
    throw new Error("a drill's target must not already be the piece's starting square");
  }
  if (obstacles.includes(position) || obstacles.includes(target)) {
    throw new Error("a drill's start/target must not coincide with an obstacle");
  }
  if (obstacles.some((o) => capturable.includes(o))) {
    throw new Error("a square cannot be both a blocking obstacle and a capturable one");
  }
  const state = {
    piece,
    position,
    start: position,
    target,
    obstacles,
    capturable,
    color,
    legal_moves: 0,
    illegal_attempts: 0,
    reached: false,
    history: [position],
  };
  if (obstacleColor !== null) {
    state.obstacle_color = obstacleColor;
  }
  return state;
}

function destinationsForState(state, position) {
  return legalDestinations(state.piece, position, state.obstacles, {
    capturable: state.capturable,
    color: state.color || "white",
    start: state.start,
  });
}

export function select(state, square) {
  if (square !== state.position) return [];
  return destinationsForState(state, state.position);
}

export function attemptMove(state, destination) {
  const origin = state.position;
  const destinations = destinationsForState(state, origin);

  if (!destinations.includes(destination)) {
    const newState = { ...state, illegal_attempts: state.illegal_attempts + 1 };
    return [newState, [{ type: "illegal_attempt", piece: state.piece, from: origin, to: destination }]];
  }

  const reached = destination === state.target;
  const newState = {
    ...state,
    position: destination,
    legal_moves: state.legal_moves + 1,
    reached: state.reached || reached,
    history: [...state.history, destination],
  };
  const actions = [{ type: "legal_move", piece: state.piece, from: origin, to: destination }];
  if (reached && !state.reached) {
    actions.push({ type: "target_reached", piece: state.piece, at: destination });
  }
  return [newState, actions];
}
