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

// WP11 #5: "1/5".."5/5" for the practice subchapter's five scored
// items, distinct from any instruction-card pager -- null for every
// other step (including cur_practice_done itself). Mirrors
// app/curriculum.py's `practice_progress_of`.
function practiceProgressOf(step) {
  const idx = cur.PRACTICE_STEPS.indexOf(step);
  if (idx === -1) return null;
  return { index: idx + 1, total: cur.PRACTICE_STEPS.length };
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
        obstacle_color: config.obstacle_color,
      }),
      run: 1,
      viewed: false,
      // WP10 #3: locked on every fresh seed -- a successful
      // drillReset/playReset is the one and only thing that ever
      // flips this true.
      hint_unlocked: false,
    };
  }
  if (config.kind === "play_task") {
    return {
      play: { fen: seededPlayFen(config), completed: false, last_move: preMovesLastMove(config) },
      run: 1,
      viewed: false,
      hint_unlocked: false,
    };
  }
  if (config.kind === "intro") {
    return { viewed: false };
  }
  return {};
}

// WP10 #15: the learner's own queen is 'Q' or 'q' depending on this
// subchapter's assigned orientation, not always White's -- checking
// the wrong case would silently treat every opponent reply as an
// (incorrect) queen loss, or never detect a real one at all.
function learnerStillHasQueen(fen, step) {
  const queenChar = learnerColorOf(step) === "white" ? "Q" : "q";
  return fen.split(" ", 1)[0].includes(queenChar);
}

// WP11 #5 item 5 ("find mate in one"): differentiated feedback for a
// legal move that does not deliver mate, computed from the resulting
// position itself (chess.js) rather than hand-listing every possible
// wrong move. Mirrors app/curriculum_runner.py's
// `_near_miss_message_he` exactly.
function nearMissMessageHe(fen, config) {
  const status = ce.gameStatus(fen);
  if (status.check) {
    const kingSq = ce.kingSquare(fen, status.turn);
    const escapes = kingSq
      ? ce.legalDestinations(fen, kingSq).map((d) => d.square).sort()
      : [];
    const squaresHe = escapes.join(" או ");
    const colorWord = sideToMoveHe(fen);
    return `זה שח, אבל לא שח ומט -- למלך ה${colorWord} יש דרך מילוט אל ${squaresHe}. עיינו בלוח ונסו שוב.`;
  }
  return config.no_check_message_he || "זה מהלך חוקי, אבל הוא אינו נותן שח ומט. עיינו בלוח ונסו שוב.";
}

function terminalMessageHe(config, terminal, fen, piece) {
  if (terminal === "stalemate") return config.stalemate_message_he;
  if (terminal === "queen_lost") return config.queen_lost_message_he;
  if (terminal === "no_mate") return fen ? nearMissMessageHe(fen, config) : null;
  // WP12 #2 ("give check in one move"): mirrors
  // app/curriculum_runner.py's `_terminal_message_he` exactly.
  if (terminal === "no_check") {
    return piece === "B" ? config.bishop_miss_message_he : config.king_miss_message_he;
  }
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

// --- WP9B: progressive Hebrew reference pages (עזרים) -------------------
// Mirrors app/curriculum_runner.py's identically-named helpers exactly
// -- see that module's own comments for the reasoning (why the
// derivation alone is correct for everything except the one live,
// mid-step-before-viewed case; why aid/onboarding state lives in its
// own `state.aids`, never reseeded by a step transition).

function subchapterOf(step) {
  return cur.SUBCHAPTERS.find((sub) => sub.steps.includes(step)) || null;
}

// WP10 #15: "white" (the pre-WP10 default, White at the bottom) or
// "black" -- every step belongs to exactly one subchapter, so this
// never falls back silently.
function learnerColorOf(step) {
  const sub = subchapterOf(step);
  if (!sub) throw new Error(`no subchapter for step ${step}`);
  return sub.learner_color;
}

function aidById(id) {
  return cur.AIDS.find((aid) => aid.id === id);
}

function deriveUnlockedAidIds(step, phase, storedUnlocked) {
  const currentIdx = cur.STEP_ORDER.indexOf(step);
  const unlocked = new Set(storedUnlocked || []);
  cur.AIDS.forEach((aid) => {
    if (unlocked.has(aid.id)) return;
    const unlockIdx = cur.STEP_ORDER.indexOf(aid.unlock_step);
    if (unlockIdx < currentIdx || (unlockIdx === currentIdx && phase.viewed)) {
      unlocked.add(aid.id);
    }
  });
  return cur.AIDS.filter((aid) => unlocked.has(aid.id)).map((aid) => aid.id);
}

function sideToMoveHe(fen) {
  return fen.split(" ")[1] === "w" ? "לבן" : "שחור";
}

function aidContent(aidId) {
  // Derived from each aid's own declared `unlock_step` (cur.AIDS),
  // never a second, hand-copied step name -- a future rename/reorder
  // of the AIDS catalog cannot drift from which step it actually
  // reads. WP10: each aid's own short `bullets_he` (also in cur.AIDS)
  // replaces the old derived prose explanation, except en passant,
  // which keeps its existing prose verbatim -- sourced from
  // cur.EN_PASSANT_REFERENCE (the canonical White example), not from
  // STEP_EN_PASSANT_DEMO (now the Black-mirrored live exercise).
  const aid = aidById(aidId);
  const bulletsHe = aid.bullets_he;
  const config = cur.STEPS[aid.unlock_step];
  if (aidId === "mate") {
    return { kind: "board", boardFen: config.board_fen, bulletsHe };
  }
  if (aidId === "stalemate") {
    return { kind: "board", boardFen: config.board_fen, bulletsHe };
  }
  if (aidId === "en_passant") {
    const ref = cur.EN_PASSANT_REFERENCE;
    return {
      kind: "board",
      boardFen: seededPlayFen(ref),
      lastMove: preMovesLastMove(ref),
      explanationHe: ref.cards_he.slice(0, 2).join(" "),
      // WP10: the empty square the white pawn on e5 would land on
      // (d6) -- shown immediately whenever the page opens.
      captureRingSquare: ref.accept.moves[0].to,
    };
  }
  if (aidId === "material") {
    return { kind: "material_table", materialTable: config.material_table, bulletsHe };
  }
  throw new Error(`unknown aid id ${aidId}`);
}

// WP11 #4: flat list, no subchapter grouping.
function buildAidsPayload(step, phase) {
  const aidsState = state.aids || {};
  const unlockedIds = deriveUnlockedAidIds(step, phase, aidsState.unlocked || []);
  const pages = unlockedIds.map((aidId) => {
    const aid = aidById(aidId);
    return {
      id: aidId,
      titleHe: aid.title_he,
      ...aidContent(aidId),
    };
  });
  return {
    unlocked: pages,
    onboarding: unlockedIds.length ? aidsState.onboarding || null : null,
  };
}

function freshState() {
  const firstStep = cur.STEP_ORDER[0];
  return { step: firstStep, phase: seedPhaseState(firstStep), reflections: {}, finished: false, aids: {} };
}

// WP9A item 1: "normalize old and current saved drill shapes" -- a
// session already mid-drill when this fix ships has a persisted
// `phase.drill` in the pre-fix camelCase shape (`legalMoves`,
// `illegalAttempts`, `obstacleColor`). Migrate it to the current
// snake_case shape on load; a state already in the current shape is
// returned unchanged (every snake_case key is already present, so
// every `=== undefined` check below is false).
function normalizeLegacyDrillState(drillState) {
  if (!drillState) return drillState;
  const normalized = { ...drillState };
  if (normalized.legal_moves === undefined && normalized.legalMoves !== undefined) {
    normalized.legal_moves = normalized.legalMoves;
  }
  if (normalized.illegal_attempts === undefined && normalized.illegalAttempts !== undefined) {
    normalized.illegal_attempts = normalized.illegalAttempts;
  }
  if (normalized.obstacle_color === undefined && normalized.obstacleColor !== undefined) {
    normalized.obstacle_color = normalized.obstacleColor;
  }
  delete normalized.legalMoves;
  delete normalized.illegalAttempts;
  delete normalized.obstacleColor;
  return normalized;
}

function loadState() {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.phase && parsed.phase.drill) {
        parsed.phase = { ...parsed.phase, drill: normalizeLegacyDrillState(parsed.phase.drill) };
      }
      return parsed;
    }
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
  // WP12 #3: a retired checkpoint (e.g. the removed knight
  // introduction) resolves transparently to its replacement, persisted
  // right away -- mirrors app/curriculum_runner.py's
  // `resolve_checkpoint`/`_require_real_attempt` redirect.
  const redirects = cur.RETIRED_CHECKPOINT_REDIRECTS || {};
  if (redirects[state.step]) {
    state.step = redirects[state.step];
    saveState();
  }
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

  // WP9B: computed once, generically, independent of `kind`.
  payload.aids = buildAidsPayload(baseStep, phase);

  // WP10 #15: the board orientation for this whole subchapter --
  // derived from the checkpoint alone.
  payload.orientation = learnerColorOf(baseStep);

  // WP11 #5: see practiceProgressOf's own comment.
  payload.practiceProgress = practiceProgressOf(baseStep);

  // WP9C item 11: the tester menu's own static catalog -- subchapter
  // titles/first steps and the named exercise shortcuts -- plus which
  // subchapter the learner is in right now. Pilot-only data; the
  // private lab app's bootstrap carries none of this.
  const currentSub = subchapterOf(baseStep);
  payload.tester = {
    currentSubchapterId: currentSub ? currentSub.id : null,
    subchapters: cur.SUBCHAPTERS.map((sub) => ({ id: sub.id, titleHe: sub.title_he, firstStep: sub.steps[0] })),
    exercises: cur.TESTER_EXERCISES.map((ex) => ({ id: ex.id, titleHe: ex.title_he, step: ex.step })),
  };

  const kind = config.kind;
  payload.kind = kind;

  if (kind === "intro") {
    const content = {
      cardsHe: config.cards_he,
      boardFen: config.board_fen,
      lastMove: config.last_move || null,
      viewed: Boolean(phase.viewed),
      // WP9A item 9: an intro step can promise a hint on its own cards
      // with no board task of its own -- shown the same way a
      // drill/play_task's hint already is.
      hintHe: config.hint_he || null,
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
    // WP10 #1-2: a visual-only sample of a piece already on the board.
    if ("sample_piece" in config) {
      content.samplePiece = config.sample_piece;
      content.samplePieceAltHe = config.sample_piece_alt_he;
      content.samplePieceCardIndex = config.sample_piece_card_index;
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
      // WP10 #3: locked until a deliberate restart.
      hintUnlocked: Boolean(phase.hint_unlocked),
      // WP10 #4: counted from the drill's own committed history; the
      // minimum stays undisclosed until the target is actually reached.
      moveCount: (drillState.history || []).length - 1,
      minMoves: drillState.reached ? cur.EXPECTED_MIN_DISTANCE[step] : null,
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
        // WP11 #5 item 2: a rule reflection with no move to reveal
        // instead marks a fixed square pair (e.g. the bishop's own
        // diagonal to f1) -- shown only once this review is reached.
        revealDiagonal: config.reveal_diagonal || null,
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
      // WP12 #2: see app/curriculum_runner.py's identical field.
      revealDiagonal: completed ? config.reveal_diagonal || null : null,
      terminal,
      terminalMessageHe: terminal
        ? terminalMessageHe(config, terminal, playState.fen, playState.terminal_piece)
        : null,
      lastMove: playState.last_move || null,
      viewed: Boolean(phase.viewed),
      // WP9A item 2: the play_task counterpart of a drill's own preview
      // card (WP8A request 1).
      previewCardIndex: config.preview_card_index !== undefined ? config.preview_card_index : null,
      // WP10 #3: locked until a deliberate restart.
      hintUnlocked: Boolean(phase.hint_unlocked),
    };
  } else if (kind === "done") {
    payload.content = {
      messageHe: config.message_he,
      isSessionFinish: nextStepAfter(step) === null,
      // WP11 #5: cur_session_done's own continue button reads "מעבר
      // לתרגול" instead of the generic default.
      continueLabelHe: config.continue_label_he || null,
    };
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

// WP9B: mirrors app/curriculum_runner.py's `aids_unlock` route exactly
// -- see its own docstring. Returns the newly unlocked page's own
// content inline so the client never needs a full bootstrap refetch.
export function aidsUnlock({ step, card_index: cardIndex }) {
  const current = state.step;
  const base = reflectionBase(current);
  const baseCurrent = base !== null ? base : current;
  if (step !== baseCurrent) return ok({ applied: false });

  const aidsState = state.aids || {};
  const unlocked = [...(aidsState.unlocked || [])];
  const match = cur.AIDS.find(
    (aid) => aid.unlock_step === step && aid.unlock_card_index === cardIndex && !unlocked.includes(aid.id)
  );
  if (!match) return ok({ applied: false });

  const firstEver = unlocked.length === 0;
  unlocked.push(match.id);
  const newAidsState = { ...aidsState, unlocked };
  if (firstEver && !newAidsState.onboarding) newAidsState.onboarding = "prompted";
  state.aids = newAidsState;
  saveState();

  const page = {
    id: match.id,
    titleHe: match.title_he,
    ...aidContent(match.id),
  };
  return ok({ applied: true, page, onboarding: newAidsState.onboarding });
}

// WP9B: mirrors app/curriculum_runner.py's `aids_onboarding_advance`
// route exactly -- see its own docstring.
export function aidsOnboardingAdvance() {
  const aidsState = state.aids || {};
  const current = aidsState.onboarding;
  let next;
  if (current === "prompted") next = "acknowledged";
  else if (current === "acknowledged") next = "done";
  else return ok({ applied: false, onboarding: current || null });

  state.aids = { ...aidsState, onboarding: next };
  saveState();
  return ok({ applied: true, onboarding: next });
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
      // WP10 #4: revealed only at the exact instant the target is
      // actually reached -- never sent any earlier.
      if (action.type === "target_reached") {
        action.min_moves = cur.EXPECTED_MIN_DISTANCE[step];
      }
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
    obstacle_color: config.obstacle_color,
  });
  // WP10 #3: a genuine, applied reset is the one action that unlocks
  // רמז for the new run; once unlocked it stays unlocked.
  state.phase = { ...state.phase, drill: newDrill, run: newRun, hint_unlocked: true };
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
      if (config.retry_if === "stalemate_or_queen_lost" && !learnerStillHasQueen(newFen, step)) {
        terminalReason = "queen_lost";
      }
    } else {
      // WP11 #5 item 5: a single-move mate puzzle with no opponent
      // reply -- any other legal move is applied (not intercepted,
      // unlike an "exact" accept) so the learner can inspect what
      // actually happened, then must retry manually.
      terminalReason = "no_mate";
    }
  } else if (accept.type === "check") {
    // WP12 #2 ("give check in one move"): any legal move is applied;
    // success is simply "does the resulting position give check" --
    // no opponent reply, no stalemate possible from this fixture.
    if (result.check) {
      completed = true;
    } else {
      terminalReason = "no_check";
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
      play: {
        fen: newFen, completed: false, terminal: terminalReason, last_move: lastMove,
        // WP12 #2: which piece the learner just moved -- so a
        // resumed/refreshed page's terminal message matches the live one.
        terminal_piece: result.piece,
      },
      run,
    };
    saveState();
    return ok({
      applied: true,
      terminal: terminalReason,
      message_he: terminalMessageHe(config, terminalReason, newFen, result.piece) || "",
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
    // WP12 #2: see build_bootstrap's identical field.
    revealDiagonal: completed ? config.reveal_diagonal || null : null,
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
  // WP10 #3: see drillReset's identical comment.
  state.phase = {
    ...state.phase,
    play: { fen: newFen, completed: false, last_move: preMovesLastMove(config) },
    run: newRun,
    hint_unlocked: true,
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

// --- WP9C item 11: the online tester menu -- exclusively this static
// pilot, never the private lab app (see that course's own
// curriculum.js, which carries none of this). ---------------------------

// WP9C: a jump initializes a playable, coherent checkpoint at the named
// step using the exact same seeding every ordinary transition already
// uses (`seedPhaseState`) -- no fabricated completion, responses, or
// events (there are none to fabricate: this pilot logs none at all).
// aids/onboarding are *replaced*, not merged -- "the previous
// subchapter can be selected again" and "reproduce an earlier learner
// experience" both mean a backward jump must reset forward progress
// exactly as if arriving fresh, not accumulate it. Any aid whose own
// unlock point is strictly before the destination is instantly
// available (`deriveUnlockedAidIds`'s existing rule, computed eagerly
// here instead of lazily at bootstrap time); the destination's *own*
// aid, if any, unlocks on its normal teaching card exactly like
// ordinary play, the moment the learner actually reaches it. Onboarding
// is decided consistently with that: nothing to onboard if nothing is
// unlocked yet, and already "done" (no belated first-use nudge) if one
// or more aids are already unlocked by the jump itself.
export function testerJump({ step }) {
  if (typeof step !== "string" || !cur.STEP_ORDER.includes(step)) {
    return bad("unknown step");
  }
  const phase = seedPhaseState(step);
  const unlocked = deriveUnlockedAidIds(step, phase, []);
  state = {
    step,
    phase,
    reflections: {},
    finished: false,
    aids: { unlocked, onboarding: unlocked.length ? "done" : null },
  };
  saveState();
  return ok({ applied: true, step });
}

// --- Board-preview helpers (the two /preview/api/* endpoints curriculum.js
// and board.js's play_task rendering actually call) ----------------------

export function legalMovesChess({ fen, square }) {
  return { destinations: ce.legalDestinations(fen, square) };
}

export function legalMovesDrill({ state: drillState }) {
  return { destinations: de.select(drillState, drillState.position) };
}
