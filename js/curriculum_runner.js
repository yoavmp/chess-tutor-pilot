// Local, serverless port of app/curriculum_runner.py's route handlers.
// Same step kinds, same generic dispatch by `kind`, same JSON response
// shapes the (lightly adapted) curriculum.js expects -- but operating
// on in-browser state (persisted to sessionStorage, so a reload mid-
// lesson resumes correctly) instead of a database, and with every
// analytics/event-logging call removed per the pilot's own scope: this
// is a disposable play-and-feedback loop, not a research instrument.
import * as de from "./drill_engine.js";
import * as ce from "./chess_engine.js";
import * as ne from "./notation_explain.js";

const STORAGE_KEY = "chessTutorPilotState";
const EXPLAIN_SUFFIX = "_explain";
const FEEDBACK_SUFFIX = "_feedback";

let cur = null;
let state = null;

function nextStepAfter(step) {
  const idx = cur.STEP_ORDER.indexOf(step);
  if (idx === -1 || idx + 1 >= cur.STEP_ORDER.length) return null;
  return cur.STEP_ORDER[idx + 1];
}

function reflectionBase(step) {
  for (const base of cur.CHOICE_REFLECTION_STEPS) {
    if (step === base || step === `${base}${EXPLAIN_SUFFIX}` || step === `${base}${FEEDBACK_SUFFIX}`) return base;
  }
  return null;
}

function baseOfExplainStep(step) {
  if (!step.endsWith(EXPLAIN_SUFFIX)) return null;
  const base = step.slice(0, -EXPLAIN_SUFFIX.length);
  return cur.CHOICE_REFLECTION_STEPS.includes(base) ? base : null;
}

function baseOfFeedbackStep(step) {
  if (!step.endsWith(FEEDBACK_SUFFIX)) return null;
  const base = step.slice(0, -FEEDBACK_SUFFIX.length);
  return cur.CHOICE_REFLECTION_STEPS.includes(base) ? base : null;
}

function seededPlayFen(config) {
  let fen = config.fen;
  for (const pm of config.pre_moves || []) {
    fen = ce.applyMove(fen, pm.from, pm.to, pm.promotion || null).fen;
  }
  return fen;
}

// WP8A request 2: the last of a play_task's own `pre_moves` (e.g. the en
// passant demo's preceding double push) is a genuine "last move" the
// instant the task is (re)seeded -- shared by `seedPhaseState` (first
// entry) and `playReset` (a manual retry).
function preMovesLastMove(config) {
  const preMoves = config.pre_moves || [];
  if (!preMoves.length) return null;
  const last = preMoves[preMoves.length - 1];
  return { from: last.from, to: last.to };
}

function seedPhaseState(step) {
  const config = cur.STEPS[step];
  if (config.kind === "drill") {
    return {
      drill: de.newDrillState(config.piece, config.position, config.target, config.obstacles, {
        capturable: config.capturable,
        color: config.color || "white",
        obstacleColor: config.obstacle_color,
      }),
      run: 1,
      viewed: false,
    };
  }
  if (config.kind === "play_task") {
    return {
      play: { fen: seededPlayFen(config), completed: false, last_move: preMovesLastMove(config) },
      run: 1,
      viewed: false,
    };
  }
  if (config.kind === "intro") {
    return { viewed: false };
  }
  return {};
}

function whiteHasQueen(fen) {
  return fen.split(" ", 1)[0].includes("Q");
}

function terminalMessageHe(config, terminal) {
  if (terminal === "stalemate") return config.stalemate_message_he;
  if (terminal === "queen_lost") return config.queen_lost_message_he;
  return null;
}

function matchAcceptMove(accept, fromSq, toSq, promotion) {
  if (accept.type !== "exact") return false;
  for (const m of accept.moves) {
    if (m.from !== fromSq || m.to !== toSq) continue;
    if (m.any_promotion) return true;
    if ((promotion || null) === (m.promotion || null)) return true;
  }
  return false;
}

function freshState() {
  const firstStep = cur.STEP_ORDER[0];
  return { step: firstStep, phase: seedPhaseState(firstStep), reflections: {}, finished: false };
}

function loadState() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // Private browsing / storage blocked: play continues for this one
    // page view, just starting over each reload.
  }
  return freshState();
}

function saveState() {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Same as above -- nothing to persist to, nothing breaks.
  }
}

export function init(curriculumData) {
  cur = curriculumData;
  state = loadState();
}

export function resetAll() {
  state = freshState();
  saveState();
}

export function isFinished() {
  return Boolean(state.finished);
}

function ok(json) {
  return { status: 200, json };
}
function bad(message) {
  return { status: 400, json: { error: message || "בקשה שגויה." } };
}

// --- Read-only bootstrap for the entry page -----------------------------

export function buildBootstrap() {
  const step = state.step;
  const phase = state.phase || {};
  const payload = { num: cur.REAL_SESSION_NUMBER || 1, attemptId: 1, step };

  const base = reflectionBase(step);
  const baseStep = base !== null ? base : step;
  const config = cur.STEPS[baseStep];
  if (!config) {
    payload.content = { unavailable: true };
    return payload;
  }

  const kind = config.kind;
  payload.kind = kind;

  if (kind === "intro") {
    const content = {
      cardsHe: config.cards_he,
      boardFen: config.board_fen,
      lastMove: config.last_move || null,
      viewed: Boolean(phase.viewed),
    };
    if ("find_square" in config) {
      content.found = Boolean((phase.intro || {}).found);
      content.findSquare = config.find_square;
      content.wrongMessageHe = config.wrong_message_he;
      content.foundMessageHe = config.found_message_he;
      content.foundSound = config.found_sound || "success_chime";
    }
    if ("demo_square" in config) {
      content.demoSquare = config.demo_square;
      content.demoSquareCardIndex = config.demo_square_card_index;
    }
    // WP8B request 7: shown throughout the step, not per-card.
    if ("material_table" in config) {
      content.materialTable = config.material_table;
    }
    payload.content = content;
  } else if (kind === "drill") {
    const drillState = phase.drill || seedPhaseState(step).drill;
    payload.content = {
      cardsHe: config.cards_he,
      hintHe: config.hint_he,
      state: drillState,
      run: typeof phase.run === "number" ? phase.run : 1,
      previewCardIndex: config.preview_card_index !== undefined ? config.preview_card_index : null,
      viewed: Boolean(phase.viewed),
    };
  } else if (kind === "choice_reflection") {
    const reflection = state.reflections[baseStep] || {};
    const tryNumber = typeof reflection.tryNumber === "number" ? reflection.tryNumber : 1;

    if (step === baseStep) {
      payload.content = {
        fen: config.fen,
        promptHe: config.prompt_a_he,
        options: config.options_a,
        lastMove: config.last_move || null,
      };
    } else if (step === `${baseStep}${EXPLAIN_SUFFIX}`) {
      const chosenTarget = "predictValue" in reflection ? reflection.predictValue : null;
      // WP8B request 4: resolve the internal option ID against the
      // original prediction options and display its Hebrew label -- the
      // ID itself is kept (above) for scoring/saved choices.
      const chosenTargetOpt = config.options_a.find((opt) => opt.id === chosenTarget);
      payload.content = {
        fen: config.fen,
        promptHe: config.prompt_b_he,
        options: config.options_b,
        chosenTarget,
        chosenTargetLabel: chosenTargetOpt ? chosenTargetOpt.label_he : null,
        tryNumber,
        lastMove: config.last_move || null,
      };
    } else {
      const predictCorrect = Boolean(reflection.predictCorrect);
      const explainCorrect = Boolean(reflection.explainCorrect);
      const reveal = config.reveal_move;
      let revealFen = config.fen;
      let revealSan = null;
      let revealExplanationHe = null;
      if (reveal) {
        const revealResult = ce.applyMove(config.fen, reveal.from, reveal.to);
        revealFen = revealResult.fen;
        revealSan = revealResult.san;
        revealExplanationHe = ne.explainMove(revealResult);
      }
      payload.content = {
        chosenTarget: "predictValue" in reflection ? reflection.predictValue : null,
        chosenOptionId: "explainValue" in reflection ? reflection.explainValue : null,
        predictCorrect,
        explainCorrect,
        feedbackHe: config.feedback_he[(predictCorrect ? "T" : "F") + (explainCorrect ? "T" : "F")],
        revealFen,
        revealSan,
        revealExplanationHe,
        tryNumber,
        isFinal: nextStepAfter(baseStep) === cur.STEP_DONE,
        // WP8A request 2: once revealed, the feedback board shows the
        // actual move that was just made (e.g. the en passant capture's
        // e5/d6), not the pre-reveal last move.
        lastMove: reveal || null,
      };
    }
  } else if (kind === "play_task") {
    const playState = phase.play || seedPhaseState(step).play;
    const completed = Boolean(playState.completed);
    const terminal = playState.terminal || null;
    payload.content = {
      cardsHe: config.cards_he,
      hintHe: config.hint_he,
      fen: playState.fen,
      completed,
      run: typeof phase.run === "number" ? phase.run : 1,
      successMessageHe: completed ? config.success_message_he : null,
      terminal,
      terminalMessageHe: terminal ? terminalMessageHe(config, terminal) : null,
      lastMove: playState.last_move || null,
      viewed: Boolean(phase.viewed),
    };
  } else if (kind === "done") {
    payload.content = { messageHe: config.message_he, isSessionFinish: nextStepAfter(step) === null };
  }

  return payload;
}

// --- Mutating "routes" ---------------------------------------------------

export function advance({ from_step: fromStep }) {
  const currentStep = state.step;
  if (currentStep !== fromStep) return ok({ applied: false, step: currentStep });

  const config = cur.STEPS[currentStep];
  if (!config || !["intro", "drill", "play_task", "done"].includes(config.kind)) {
    return bad("no such transition");
  }

  // WP8A request 3: one progression rule, shared by the UI and this
  // actual advance operation -- every required bubble must have been
  // displayed, in order, before "המשך לשלב הבא" is honored, regardless
  // of whether the step also has its own task.
  if (["intro", "drill", "play_task"].includes(config.kind) && !state.phase.viewed) {
    return bad("instructions not yet viewed");
  }
  if (config.kind === "intro" && "find_square" in config) {
    if (!(state.phase.intro || {}).found) return bad("find the square first");
  }
  if (config.kind === "drill") {
    if (!(state.phase.drill || {}).reached) return bad("drill not finished yet");
  }
  if (config.kind === "play_task") {
    if (!(state.phase.play || {}).completed) return bad("task not finished yet");
  }

  const newStep = nextStepAfter(currentStep);
  if (newStep === null) return bad("already at the last step");

  state.step = newStep;
  state.phase = seedPhaseState(newStep);
  saveState();
  return ok({ applied: true, step: newStep });
}

// WP8A request 3: the one small checkpoint `advance()` relies on -- set
// once, idempotently, the first time the pager's own client-side
// `onLastReached` fires for the *current* step. A stale/mismatched
// `step` (the learner has already moved on) is a harmless no-op.
export function markViewed({ step }) {
  const current = state.step;
  if (step !== current) return ok({ applied: false, step: current });
  const config = cur.STEPS[current];
  if (!config || !["intro", "drill", "play_task"].includes(config.kind)) {
    return ok({ applied: false, step: current });
  }
  if (!state.phase.viewed) {
    state.phase = { ...state.phase, viewed: true };
    saveState();
  }
  return ok({ applied: true });
}

export function findSquare({ square }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "intro" || !("find_square" in config)) {
    return ok({ applied: false, step });
  }

  const correct = square === config.find_square;
  const occupant = square ? ce.pieceAt(config.board_fen, square) : null;

  let messageHe;
  if (correct) messageHe = config.found_message_he;
  else if (occupant) messageHe = describeWrongClick(occupant.type, occupant.color);
  else messageHe = config.wrong_message_he;

  if (correct) {
    state.phase = { ...state.phase, intro: { found: true } };
    saveState();
  }

  return ok({ correct, message_he: messageHe });
}

// Direct port of app/curriculum.py's describe_wrong_click -- names
// exactly what a wrong click on a "find this square" micro-check
// landed on, with correct Hebrew gender/color.
const PIECE_NAMES_HE = { K: "מלך", Q: "מלכה", R: "צריח", B: "רץ", N: "פרש", P: "רגלי" };
const FEMININE_PIECES = new Set(["Q"]);
const COLOR_WORD_HE = { white: "לבן", black: "שחור" };
const COLOR_WORD_HE_FEMININE = { white: "לבנה", black: "שחורה" };

function describeWrongClick(pieceType, color, targetPiece = "K", targetColor = "white") {
  const feminine = FEMININE_PIECES.has(pieceType);
  const colorWord = feminine ? COLOR_WORD_HE_FEMININE[color] : COLOR_WORD_HE[color];

  if (pieceType === targetPiece && color !== targetColor) {
    const targetName = PIECE_NAMES_HE[targetPiece];
    const targetColorWord = COLOR_WORD_HE[targetColor];
    return `זה אכן ${targetName}, אבל זה ה${targetName} ה${colorWord}. חפשו את ה${targetName} ה${targetColorWord}.`;
  }

  const name = PIECE_NAMES_HE[pieceType];
  const thisWord = feminine ? "זו" : "זה";
  const extra = pieceType === "Q" && color === targetColor ? " אתם קרובים מאוד!" : "";
  return `לא, ${thisWord} ה${name} ה${colorWord}.${extra} נסו שוב.`;
}

export function drillMove({ destination }) {
  if (!destination) return bad("destination is required");
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "drill") return ok({ applied: false, step });

  const drillState = state.phase.drill;
  if (!drillState) return bad("missing drill state");
  const run = typeof state.phase.run === "number" ? state.phase.run : 1;

  const wrongTaskDestinations = new Set(config.wrong_task_destinations || []);
  let newState, actions;
  if (wrongTaskDestinations.has(destination)) {
    newState = drillState;
    actions = [
      {
        type: "wrong_task",
        piece: drillState.piece,
        from: drillState.position,
        to: destination,
        message_he: config.wrong_task_message_he || "",
        cue: "corrective",
      },
    ];
  } else {
    try {
      [newState, actions] = de.attemptMove(drillState, destination);
    } catch (exc) {
      return bad(String(exc.message || exc));
    }
    const cueFor = { illegal_attempt: "corrective", legal_move: "move", target_reached: "success_chime" };
    for (const action of actions) {
      action.cue = cueFor[action.type];
    }
  }

  state.phase = { ...state.phase, drill: newState, run };
  saveState();
  return ok({ state: newState, actions });
}

export function drillReset({ from_run: fromRun }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "drill") return ok({ applied: false, step });

  const drillState = state.phase.drill;
  if (!drillState) return bad("missing drill state");
  const currentRun = typeof state.phase.run === "number" ? state.phase.run : 1;

  if (fromRun !== null && fromRun !== undefined && Number(fromRun) !== currentRun) {
    return ok({ applied: false, run: currentRun, state: drillState });
  }

  const newRun = currentRun + 1;
  const newDrill = de.newDrillState(config.piece, config.position, config.target, config.obstacles, {
    capturable: config.capturable,
    color: config.color || "white",
    obstacleColor: config.obstacle_color,
  });
  state.phase = { ...state.phase, drill: newDrill, run: newRun };
  saveState();
  return ok({ applied: true, run: newRun, state: newDrill });
}

export function playMove({ from: fromSq, to: toSq, promotion }) {
  if (!fromSq || !toSq) return bad("from and to are required");
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "play_task") return ok({ applied: false, step });

  const playState = state.phase.play;
  if (!playState) return bad("missing play state");
  const run = typeof state.phase.run === "number" ? state.phase.run : 1;
  const fen = playState.fen;
  const accept = config.accept;

  if (accept.type === "exact" && !matchAcceptMove(accept, fromSq, toSq, promotion)) {
    try {
      ce.applyMove(fen, fromSq, toSq, promotion || null);
    } catch (exc) {
      return { status: 409, json: { legal: false, error: String(exc.message || exc) } };
    }
    return ok({ applied: false, wrongTask: true, message_he: config.wrong_task_message_he || "", fen });
  }

  let result;
  try {
    result = ce.applyMove(fen, fromSq, toSq, promotion || null);
  } catch (exc) {
    return { status: 409, json: { legal: false, error: String(exc.message || exc) } };
  }

  const learnerFen = result.fen;
  let newFen = result.fen;
  let opponentMove = null;
  let completed = false;
  let terminalReason = null;

  if (accept.type === "checkmate") {
    if (result.checkmate) {
      completed = true;
    } else if (result.stalemate) {
      terminalReason = "stalemate";
    } else if (config.opponent_reply) {
      const [oppFrom, oppTo, oppPromo] = ce.chooseLocalReply(newFen);
      const oppResult = ce.applyMove(newFen, oppFrom, oppTo, oppPromo);
      newFen = oppResult.fen;
      opponentMove = {
        from: oppFrom, to: oppTo, san: oppResult.san,
        capture: oppResult.capture, check: oppResult.check, checkmate: oppResult.checkmate,
      };
      if (config.retry_if === "stalemate_or_queen_lost" && !whiteHasQueen(newFen)) {
        terminalReason = "queen_lost";
      }
    }
  } else {
    completed = true;
    if (config.opponent_reply) {
      const [oppFrom, oppTo, oppPromo] = ce.chooseLocalReply(newFen);
      const oppResult = ce.applyMove(newFen, oppFrom, oppTo, oppPromo);
      newFen = oppResult.fen;
      opponentMove = {
        from: oppFrom, to: oppTo, san: oppResult.san,
        capture: oppResult.capture, check: oppResult.check, checkmate: oppResult.checkmate,
      };
    }
  }

  const lastMove = opponentMove || { from: fromSq, to: toSq };
  const pauseMs = opponentMove ? 750 : null;

  if (terminalReason) {
    state.phase = {
      ...state.phase,
      play: { fen: newFen, completed: false, terminal: terminalReason, last_move: lastMove },
      run,
    };
    saveState();
    return ok({
      applied: true,
      terminal: terminalReason,
      message_he: terminalMessageHe(config, terminalReason) || "",
      fen: newFen,
      learnerFen,
      run,
      san: result.san,
      capture: result.capture,
      check: result.check,
      opponentMove,
      pauseMs,
    });
  }

  state.phase = { ...state.phase, play: { fen: newFen, completed, last_move: lastMove }, run };
  saveState();

  return ok({
    applied: true,
    legal: true,
    fen: newFen,
    learnerFen,
    san: result.san,
    capture: result.capture,
    check: result.check,
    completed,
    opponentMove,
    pauseMs,
    checkmate: Boolean(result.checkmate),
    successMessageHe: completed ? config.success_message_he : null,
  });
}

export function playReset({ from_run: fromRun }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "play_task") return ok({ applied: false, step });

  const playState = state.phase.play;
  if (!playState) return bad("missing play state");
  const currentRun = typeof state.phase.run === "number" ? state.phase.run : 1;

  if (fromRun !== null && fromRun !== undefined && Number(fromRun) !== currentRun) {
    return ok({ applied: false, run: currentRun, fen: playState.fen });
  }

  const newRun = currentRun + 1;
  const newFen = seededPlayFen(config);
  // WP8A request 2: re-derive the seeded last-move tint (if any) the
  // same way a fresh entry would, so a reset en passant demo still
  // shows the preceding double push.
  state.phase = {
    ...state.phase,
    play: { fen: newFen, completed: false, last_move: preMovesLastMove(config) },
    run: newRun,
  };
  saveState();
  return ok({ applied: true, run: newRun, fen: newFen });
}

export function predict({ option_id: optionId }) {
  const current = state.step;
  if (!cur.CHOICE_REFLECTION_STEPS.includes(current)) return ok({ applied: false, step: current });

  const config = cur.STEPS[current];
  if (!config.options_a.some((opt) => opt.id === optionId)) return bad("unknown option_id");

  const isCorrect = optionId === config.accepted_a;
  const prevTry = (state.reflections[current] || {}).tryNumber || 0;
  state.reflections = {
    ...state.reflections,
    [current]: { tryNumber: prevTry + 1, predictValue: optionId, predictCorrect: isCorrect },
  };
  const newStep = `${current}${EXPLAIN_SUFFIX}`;
  state.step = newStep;
  saveState();
  return ok({ applied: true, step: newStep });
}

export function explain({ option_id: optionId }) {
  const current = state.step;
  const base = baseOfExplainStep(current);
  if (base === null) return ok({ applied: false, step: current });

  const config = cur.STEPS[base];
  if (!config.options_b.some((opt) => opt.id === optionId)) return bad("unknown option_id");

  const reflection = state.reflections[base];
  if (!reflection) return bad("missing predict response");

  const isCorrect = optionId === config.accepted_b;
  state.reflections = {
    ...state.reflections,
    [base]: { ...reflection, explainValue: optionId, explainCorrect: isCorrect },
  };
  const predictCorrect = Boolean(reflection.predictCorrect);
  const newStep = `${base}${FEEDBACK_SUFFIX}`;
  state.step = newStep;
  saveState();

  return ok({
    predictCorrect,
    explainCorrect: isCorrect,
    feedbackHe: config.feedback_he[(predictCorrect ? "T" : "F") + (isCorrect ? "T" : "F")],
    cue: predictCorrect && isCorrect ? "success_chime" : "corrective",
  });
}

export function retry() {
  const current = state.step;
  const base = baseOfFeedbackStep(current);
  if (base === null) return ok({ applied: false, step: current });

  const reflections = { ...state.reflections };
  delete reflections[base];
  state.reflections = reflections;
  state.step = base;
  saveState();
  return ok({ applied: true, step: base });
}

export function complete() {
  const current = state.step;
  const base = baseOfFeedbackStep(current);
  if (base === null) return ok({ applied: false, step: current });

  const newStep = nextStepAfter(base);
  if (newStep === null) return bad("already at the last step");

  state.step = newStep;
  state.phase = seedPhaseState(newStep);
  saveState();
  return ok({ applied: true, step: newStep });
}

export function finishSession() {
  const current = state.step;
  const config = cur.STEPS[current];
  if (!config || config.kind !== "done" || nextStepAfter(current) !== null) {
    return ok({ applied: false, step: current });
  }
  state.finished = true;
  saveState();
  return ok({ applied: true });
}

// --- Board-preview helpers (the two /preview/api/* endpoints curriculum.js
// and board.js's play_task rendering actually call) ----------------------

export function legalMovesChess({ fen, square }) {
  return { destinations: ce.legalDestinations(fen, square) };
}

export function legalMovesDrill({ state: drillState }) {
  return { destinations: de.select(drillState, drillState.position) };
}
