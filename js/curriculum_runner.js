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

// WP13: Chapter 1 keeps its original, unprefixed key unchanged (so an
// in-progress Chapter-1 session already in a learner's sessionStorage
// is unaffected and "remains reachable" exactly as before); Chapter 2
// gets its own distinct key so switching chapters never reads the
// other chapter's saved step/phase shape.
const STORAGE_KEY_CHAPTER1 = "chessTutorPilotState";
const STORAGE_KEY_CHAPTER2 = "chessTutorPilotState_chapter2";
// WP22: Chapter 3 gets its own distinct key, same rationale as Chapter 2's.
const STORAGE_KEY_CHAPTER3 = "chessTutorPilotState_chapter3";
// WP24: Chapter 4 gets its own distinct key, same rationale as Chapter
// 2's/Chapter 3's.
const STORAGE_KEY_CHAPTER4 = "chessTutorPilotState_chapter4";
// WP14 item 10: which chapter was active most recently -- app.js's own
// startLesson() consults this first (falling back to its original
// chapter1-then-chapter2-progress heuristic when absent), so that a
// tester-menu jump into the *other* chapter survives a refresh instead
// of always snapping back to chapter 1 just because it happens to have
// progress too.
const STORAGE_KEY_ACTIVE_CHAPTER = "chessTutorPilotActiveChapter";
const EXPLAIN_SUFFIX = "_explain";
const FEEDBACK_SUFFIX = "_feedback";

let cur = null;
// WP14 items 7-8: the full two-chapter bundle and which chapter is
// active -- `cur` alone (just the active chapter's own slice) can't
// answer "what did chapter 1 teach," which aid inheritance needs.
let allCurriculumData = null;
let activeChapter = "chapter1";
let state = null;
let storageKey = STORAGE_KEY_CHAPTER1;

function nextStepAfter(step) {
  const idx = cur.STEP_ORDER.indexOf(step);
  if (idx === -1 || idx + 1 >= cur.STEP_ORDER.length) return null;
  return cur.STEP_ORDER[idx + 1];
}

// WP11 #5 (extended by WP19 items 2/10 for the refresher block's own
// "1/5".."5/5", a second disjoint list): "1/5".."5/5" for one of the
// practice subchapter's seven scored items or one of the five
// refresher items, distinct from any instruction-card pager -- null
// for every other step. Mirrors app/curriculum.py's
// `practice_progress_of` exactly (chapter 1's `cur` has no
// REFRESHER_STEPS at all, so that check is simply never satisfied).
function practiceProgressOf(step) {
  const practiceIdx = cur.PRACTICE_STEPS.indexOf(step);
  if (practiceIdx !== -1) return { index: practiceIdx + 1, total: cur.PRACTICE_STEPS.length };
  const refresherSteps = cur.REFRESHER_STEPS || [];
  const refresherIdx = refresherSteps.indexOf(step);
  if (refresherIdx !== -1) return { index: refresherIdx + 1, total: refresherSteps.length };
  return null;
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
      play: {
        fen: seededPlayFen(config), completed: false, last_move: preMovesLastMove(config),
        // WP23 item 3: whether the learner has ever actually submitted
        // a move attempt on this run (set the instant playMove is
        // called, regardless of outcome). Distinct from `run > 1`:
        // selecting a piece, opening a hint, or paging between bubbles
        // never sets this. Only steps with `gate_controls_until_card_
        // index` read it at all.
        attempted: false,
        // WP23 item 32: a completed move can chain into a second,
        // click-to-find sub-stage on the same resulting board
        // (`then_find_square`) before Continue appears -- see
        // playMove/findSquare.
        then_found: false,
      },
      run: 1,
      viewed: false,
      hint_unlocked: false,
    };
  }
  if (config.kind === "intro") {
    return { viewed: false };
  }
  // WP13: see app/curriculum_runner.py's identically-named branches.
  if (config.kind === "piece_inspector") {
    return { viewed: false, inspected: [], previewed: [] };
  }
  if (config.kind === "single_choice") {
    return { viewed: false };
  }
  if (config.kind === "multi_select") {
    // WP22: a tap-to-toggle board-selection task -- mirrors
    // app/curriculum_runner.py's identically-named branch exactly.
    return {
      multi: { selected: [], completed: false, seed_fen: config.fen },
      run: 1, viewed: false, hint_unlocked: false,
    };
  }
  if (config.kind === "guided_game") {
    return {
      guided: {
        fen: config.fen, turn_index: 0, completed: false, last_move: null,
        // WP23 item 36: which first-turn branch (if any) was actually
        // taken -- persisted so later turns' own `branches`-tagged
        // accept entries can be filtered by it, and so a reveal-gated
        // turn's branch-specific answer text/arrows survive reload.
        // null for every guided_game step that never tags a branch.
        branch: null,
        // WP23 item 36: whether the current turn's own reveal gate (if
        // it has one) has been clicked open yet -- see guidedReveal.
        revealed: false,
        ...guidedSeedMarker(config),
      },
      run: 1, viewed: false, hint_unlocked: false,
    };
  }
  return {};
}

// WP24C: a guided_game that names a `state_version` stamps it on its
// own saved state, so a save made against an older script of the same
// step is recognised by `phaseMatchesConfig` and reopened. Mirrors
// app/curriculum_runner.py's `_guided_seed_marker`.
function guidedSeedMarker(config) {
  return config.state_version ? { state_version: config.state_version } : {};
}

// WP24C: does this saved phase still fit the step's current config?
// Mirrors the two WP24C cases of app/curriculum_runner.py's
// `_phase_matches_config` (a tab left open across a deploy keeps its
// sessionStorage state): a step that changed kind, and a guided_game
// whose script was rewritten.
function phaseMatchesConfig(step, phase) {
  const config = cur.STEPS[step];
  if (!config || !phase) return true;
  if (config.kind === "play_task" && !phase.play) return !("guided" in phase);
  if (config.kind === "multi_select") {
    const seedFen = (phase.multi || {}).seed_fen;
    return !seedFen || seedFen === config.fen;
  }
  if (config.kind === "guided_game") {
    if (!phase.guided) return !("play" in phase);
    if (config.state_version) return phase.guided.state_version === config.state_version;
  }
  return true;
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

// WP18 item 6: true if `result` (an applyMove result that just
// delivered checkmate) is the "kiss of death" pattern -- a queen
// landing adjacent to the enemy king. Mirrors
// app/curriculum_runner.py's `_is_kiss_of_death_mate` exactly
// (including its own "adjacent + checkmate already implies
// protected" reasoning for a lone king vs. king+queen ending).
function isKissOfDeathMate(result) {
  if (result.piece !== "Q") return false;
  const enemyColor = result.color === "white" ? "black" : "white";
  const kingSq = ce.kingSquare(result.fen, enemyColor);
  if (!kingSq) return false;
  const toFile = result.to.charCodeAt(0);
  const toRank = parseInt(result.to[1], 10);
  const kingFile = kingSq.charCodeAt(0);
  const kingRank = parseInt(kingSq[1], 10);
  return Math.abs(toFile - kingFile) <= 1 && Math.abs(toRank - kingRank) <= 1;
}

// WP19 #8: mirrors app/curriculum_runner.py's `_unmirror_square`/
// `_unmirror_fen` exactly -- case-swap + rank-reflection is its own
// inverse, so this one pair both mirrors and un-mirrors.
function unmirrorSquare(square) {
  return square[0] + String(9 - parseInt(square[1], 10));
}

function unmirrorFen(fen) {
  const [board, turn, castling, ep, half, full] = fen.split(" ");
  const rows = board
    .split("/")
    .reverse()
    .map((row) =>
      row
        .split("")
        .map((ch) => (/[a-zA-Z]/.test(ch) ? (ch === ch.toUpperCase() ? ch.toLowerCase() : ch.toUpperCase()) : ch))
        .join("")
    );
  const newTurn = turn === "w" ? "b" : "w";
  const newCastling =
    castling === "-"
      ? "-"
      : castling
          .split("")
          .map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()))
          .join("");
  const newEp = ep === "-" ? "-" : unmirrorSquare(ep);
  return `${rows.join("/")} ${newTurn} ${newCastling} ${newEp} ${half} ${full}`;
}

// WP19 #8: the king's own arrow alone (the rook arrow is dropped),
// un-mirrored back to the canonical e1-side squares -- mirrors
// app/curriculum_runner.py's `_castling_arrows` exactly.
function castlingArrows(config) {
  const kingMove = config.kind === "play_task" ? config.accept.moves[0] : config.last_move;
  return [{ from: unmirrorSquare(kingMove.from), to: unmirrorSquare(kingMove.to) }];
}

// WP24B item 25: a guided_game move's own `post_success_pager`
// (authored in curriculum_data.js in the same snake_case as every
// other step field) rendered into the camelCase shape every other
// structured payload this module sends already uses -- `from`/`to`
// inside `arrows`/`lastMove` have no underscore to convert, so only
// each frame's own two renamed keys need touching. Mirrors
// app/curriculum_runner.py's `_camelize_pager` exactly.
function camelizePager(pager, orientation = null) {
  if (!pager) return null;
  return {
    // WP24C item 2: every frame keeps the learner's own viewpoint.
    orientation,
    frames: pager.frames.map(function (frame) {
      return {
        fen: frame.fen,
        lastMove: frame.last_move || null,
        arrows: frame.arrows,
        captionHe: frame.caption_he || "",
      };
    }),
  };
}

// WP18: "allow inspecting the two captures in sequence" -- applies
// each of `moves` in turn starting from `fen`, mirrors
// app/curriculum_runner.py's `_reveal_move_sequence` exactly.
function revealMoveSequence(fen, moves) {
  const out = [];
  let stepFen = fen;
  for (const move of moves) {
    const result = ce.applyMove(stepFen, move.from, move.to, move.promotion || null);
    out.push({
      fen: result.fen, san: result.san, explanationHe: ne.explainMove(result),
      // WP22 §F item 2: a "prevent_mate" consequence animates this same
      // sequence ply by ply on the real board (lastMove highlight,
      // move/capture/check/checkmate sound cue) -- every pre-existing
      // caller only ever read the three fields above, so these
      // additions are purely additive. Mirrors
      // app/curriculum_runner.py's identical extension exactly.
      from: move.from, to: move.to,
      capture: result.capture, check: result.check, checkmate: result.checkmate,
    });
    stepFen = result.fen;
  }
  return out;
}

const ATTACKER_PIECE_HE = { K: "המלך", Q: "המלכה", R: "הצריח", B: "הרץ", N: "הפרש", P: "הרגלי" };

// WP22 §D/§E: generic, chapter-agnostic Hebrew vocabulary for a
// multi_select task's own wrong-click message -- mirrors
// app/curriculum_runner.py's identical small, self-contained dict
// exactly.
const PIECE_NAME_HE = { K: "מלך", Q: "מלכה", R: "צריח", B: "רץ", N: "פרש", P: "רגלי" };
const FEMININE_PIECE_TYPES = new Set(["Q"]);
const COLOR_ADJ_HE = { white: "לבן", black: "שחור" };
const COLOR_ADJ_HE_FEMININE = { white: "לבנה", black: "שחורה" };

// WP22 §D: the position a multi_select task's own clicks/submission
// are actually graded against -- `config.fen` with `grading_pre_moves`
// (optional) applied once, never shown until success. Mirrors
// app/curriculum_runner.py's `_multi_select_grading_fen` exactly.
function multiSelectGradingFen(config) {
  let fen = config.fen;
  for (const pm of config.grading_pre_moves || []) {
    fen = ce.applyMove(fen, pm.from, pm.to, pm.promotion || null).fen;
  }
  return fen;
}

// WP22 §B item 4 / WP23 item 11 ("fix generated Hebrew for every piece
// and both colors... use להגן על הכלי or לתקוף את הכלי; eliminate the
// malformed להגן על את; prefer the actual target"): an exact per-square
// override takes priority; otherwise a generic sentence naming the
// actual occupant (piece/gender/color/square). Two independent grammar
// facts, each applied regardless of the other: (1) "לתקוף" (not the
// WP22-era "להתקיף") is the verb for attacking, and takes "את" before
// its definite object; "להגן על" never takes "את" at all. (2) the
// object named is the step's own `target_piece_name_he` when the task
// is "who attacks/defends this piece" (with "שב-<target_square>"
// appended), or else plainly "המשבצת <target_square>" when the task
// has no piece at the target at all (`attacker_color` is never set in
// that case). Reused verbatim at submit time for a deferred-grading
// step's own "report one extra piece" rule (see multiselectSubmit).
// Mirrors app/curriculum_runner.py's
// `_multi_select_wrong_click_message_he` exactly.
function multiSelectWrongClickMessageHe(config, gradingFen, square) {
  const override = (config.wrong_click_message_he_by_square || {})[square];
  if (override !== undefined) return override;
  // WP24 §B item 1: a templated fallback (a literal "{square}"
  // placeholder) for a task about a piece's own legal destinations
  // rather than an attacker/defender count -- mirrors
  // app/curriculum_runner.py's identical `wrong_click_message_he_template`
  // field exactly.
  if (config.wrong_click_message_he_template) {
    return config.wrong_click_message_he_template.replace("{square}", square);
  }
  const occupant = ce.pieceAt(gradingFen, square);
  if (!occupant) return config.empty_click_message_he || "זו לא משבצת רלוונטית לתרגיל הזה.";
  const { type: pieceType, color } = occupant;
  const feminine = FEMININE_PIECE_TYPES.has(pieceType);
  // WP23 item 11: the definite article belongs on *both* words --
  // "המלך הלבן", never the old "מלך הלבן".
  const pieceHe = "ה" + (PIECE_NAME_HE[pieceType] || pieceType);
  const colorHe = (feminine ? COLOR_ADJ_HE_FEMININE : COLOR_ADJ_HE)[color];
  const cantHe = feminine ? "יכולה" : "יכול";
  const targetSquare = config.target_square || "";
  const targetPieceNameHe = config.target_piece_name_he;
  const objectHe = targetPieceNameHe ? `${targetPieceNameHe} שב-${targetSquare}` : `המשבצת ${targetSquare}`;
  const verbPhraseHe =
    config.attacker_color !== undefined && config.attacker_color !== null && color === config.attacker_color
      ? `לתקוף את ${objectHe}`
      : `להגן על ${objectHe}`;
  return `לא בדיוק, ${pieceHe} ה${colorHe} שב-${square} לא ${cantHe} ${verbPhraseHe}.`;
}

function terminalMessageHe(config, terminal, fen, piece, square, attacker = null, fromSquare = null) {
  if (terminal === "stalemate") return config.stalemate_message_he;
  if (terminal === "queen_lost") return config.queen_lost_message_he;
  if (terminal === "max_white_moves_reached") return config.max_white_moves_message_he;
  if (terminal === "learner_mated") return config.learner_mated_message_he;
  if (terminal === "draw") return config.draw_message_he || config.stalemate_message_he;
  if (terminal === "no_mate") {
    // WP22 §A item 5: a move-specific override (e.g. Qxe5+, whose
    // resulting king has zero legal escape squares) takes priority
    // over the generic computed message -- mirrors
    // app/curriculum_runner.py's identical override lookup exactly.
    const moveKey = fromSquare && square ? fromSquare + square : null;
    const nearMissOverrideHe = moveKey ? (config.near_miss_overrides_he || {})[moveKey] : undefined;
    if (nearMissOverrideHe !== undefined) return nearMissOverrideHe;
    return fen ? nearMissMessageHe(fen, config) : null;
  }
  // WP18: the fork/skewer/pin teaching and defense accept types' own
  // near-miss reasons -- mirrors app/curriculum_runner.py's identical
  // plain "config field" branches exactly.
  if (terminal === "no_fork") return config.no_fork_message_he;
  if (terminal === "queen_hangs" || terminal === "rook_hangs" || terminal === "fork_still_possible") {
    // WP19 #22-24 (generalized by WP20 §A.1): mirrors
    // app/curriculum_runner.py's identical branch exactly -- same
    // template mechanism as "unsafe_square". "fork_still_possible"
    // joins this branch so the message can name whichever knight/
    // landing square the grading loop actually found, instead of a
    // single fixed string.
    const templateKey = terminal + "_message_he_template";
    const template = config[templateKey];
    if (template && square && attacker) {
      return template
        .replace("{square}", square)
        .replace("{attacker_he}", ATTACKER_PIECE_HE[attacker.piece] || attacker.piece)
        .replace("{attacker_square}", attacker.square);
    }
    return config[templateKey.replace("_template", "")];
  }
  if (terminal === "no_skewer") return config.no_skewer_message_he;
  if (terminal === "skewer_still_possible") return config.skewer_still_possible_message_he;
  if (terminal === "skewer_hangs_still_possible" || terminal === "skewer_hangs_prevented") {
    // WP20 §B.3/4: mirrors app/curriculum_runner.py's identical
    // branch exactly -- `piece` here is the piece the learner just
    // moved (the one now hanging), supplying `victim_he`, while
    // `attacker` (the real capturer) supplies `attacker_he`.
    const templateKey = terminal === "skewer_hangs_still_possible"
      ? "skewer_persists_hangs_message_he_template"
      : "skewer_prevented_hangs_message_he_template";
    const template = config[templateKey];
    if (template && attacker && piece) {
      return template
        .replace("{attacker_he}", ATTACKER_PIECE_HE[attacker.piece] || attacker.piece)
        .replace("{victim_he}", ATTACKER_PIECE_HE[piece] || piece);
    }
    return null;
  }
  if (terminal === "no_pin") return config.no_pin_message_he;
  if (terminal === "still_pinned") return config.still_pinned_message_he;
  // WP13: dual-predicate / safe-square tasks -- mirrors
  // app/curriculum_runner.py's identically-named branches exactly.
  if (terminal === "not_developed") return config.not_developed_message_he;
  if (terminal === "no_new_threat") return config.no_new_threat_message_he;
  // WP15 item 4: mirrors _terminal_message_he's identical branch --
  // the submitted move's own exact from+to, looked up in the step's
  // own small table of position-specific wrong-move explanations.
  if (terminal === "move_specific") {
    const moveKey = fromSquare && square ? fromSquare + square : null;
    return (config.move_specific_feedback_he || {})[moveKey];
  }
  if (terminal === "unsafe_square") {
    // WP14 item 2: names the real attacker (type + origin) via
    // ce.legalCapturers -- mirrors _terminal_message_he's identical
    // branch exactly.
    const template = config.unsafe_message_he_template;
    if (template && square && attacker) {
      return template
        .replace("{square}", square)
        .replace("{attacker_he}", ATTACKER_PIECE_HE[attacker.piece] || attacker.piece)
        .replace("{attacker_square}", attacker.square);
    }
    return template && square ? template.replace("{square}", square) : config.unsafe_message_he;
  }
  if (terminal === "queen_still_threatened") {
    // WP17: "protect_piece"'s own miss -- same template mechanism as
    // "unsafe_square" above, mirrors app/curriculum_runner.py's
    // identically-named branch exactly.
    const template = config.queen_threatened_message_he_template;
    if (template && square && attacker) {
      return template
        .replace("{square}", square)
        .replace("{attacker_he}", ATTACKER_PIECE_HE[attacker.piece] || attacker.piece)
        .replace("{attacker_square}", attacker.square);
    }
    return config.queen_threatened_message_he;
  }
  // WP12 #2 ("give check in one move"): mirrors
  // app/curriculum_runner.py's `_terminal_message_he` exactly.
  if (terminal === "no_check") {
    return piece === "B" ? config.bishop_miss_message_he : config.king_miss_message_he;
  }
  return null;
}

// WP13: returns the matched move object (not just a bool) so a
// per-move `opponent_reply`/`success_message_he` override (the guided
// game's Bc4-or-Bb5 turn) can take priority over the step-level ones.
function matchAcceptMove(accept, fromSq, toSq, promotion) {
  if (accept.type !== "exact") return null;
  for (const m of accept.moves) {
    if (m.from !== fromSq || m.to !== toSq) continue;
    if (m.any_promotion || (promotion || null) === (m.promotion || null)) return m;
  }
  return null;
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
    if (unlockIdx < currentIdx) {
      unlocked.add(aid.id);
      return;
    }
    if (unlockIdx !== currentIdx) return;
    // WP19 #17: the fork aid's unlock step is now a guided_game with
    // no pager of its own -- `unlock_turn_index` names the turn that
    // must already be reached, instead of the generic `viewed` check
    // every other (pager-based) aid still uses. Mirrors
    // app/curriculum_runner.py's identical branch exactly.
    if (aid.unlock_turn_index !== undefined && aid.unlock_turn_index !== null) {
      if ((phase.guided || {}).turn_index >= aid.unlock_turn_index) unlocked.add(aid.id);
    } else if (phase.viewed) {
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
  // WP13: a boardless reference page ("עקרונות הפתיחה") -- checked
  // before the by-id chain below, which assumes a Chapter-1-only id.
  if (aid.kind === "bullets") {
    return { kind: "bullets", bulletsHe };
  }
  // WP18 items 3/5: a two-(or-more)-page arrow-paged pager -- mirrors
  // app/curriculum_runner.py's identically-named "board_pager" branch
  // exactly (show_result/card_index/derive_arrows all included).
  if (aid.kind === "board_pager") {
    const pages = aid.pages.map((page) => {
      const source = cur.STEPS[page.source_step];
      let boardFen, lastMove;
      if (source.kind === "guided_game") {
        if (page.apply_moves != null) {
          // WP24B item 41: an explicit move list (real line or a
          // labeled contrasting one), applied in order from the source
          // step's own starting `fen` -- still only ever
          // `ce.applyMove`, never a second hand-copied FEN. Mirrors
          // app/curriculum_runner.py's identical branch exactly.
          let fenCursor = source.fen;
          lastMove = null;
          for (const mv of page.apply_moves) {
            const result = ce.applyMove(fenCursor, mv.from, mv.to, mv.promotion || null);
            fenCursor = result.fen;
            lastMove = { from: mv.from, to: mv.to };
          }
          boardFen = fenCursor;
        } else if (page.show_start) {
          // WP24B item 40: the raw starting position, no move applied
          // at all -- paired with show_result below for a "before/
          // after" sequence comparison.
          boardFen = source.fen;
          lastMove = null;
        } else if (page.show_result) {
          // WP24B item 40: every turn's own first accept move (plus
          // its reply, if any), applied in full -- the fully completed
          // position, not just the first turn's own move.
          let fenCursor = source.fen;
          lastMove = null;
          for (const turn of source.turns) {
            const mv = turn.accept[0];
            let result = ce.applyMove(fenCursor, mv.from, mv.to);
            fenCursor = result.fen;
            lastMove = { from: mv.from, to: mv.to };
            const reply = mv.reply || turn.reply;
            if (reply) {
              result = ce.applyMove(fenCursor, reply.from, reply.to, reply.promotion || null);
              fenCursor = result.fen;
              lastMove = { from: reply.from, to: reply.to };
            }
          }
          boardFen = fenCursor;
        } else {
          // WP19 #17: the fork-creation moment -- right after the first
          // turn's own move, before the opponent's reply -- mirrors
          // app/curriculum_runner.py's identical guided_game branch.
          const firstAccept = source.turns[0].accept[0];
          const result = ce.applyMove(source.fen, firstAccept.from, firstAccept.to);
          boardFen = result.fen;
          lastMove = { from: firstAccept.from, to: firstAccept.to };
        }
      } else if (source.kind === "play_task") {
        if (page.show_result) {
          const move = source.accept.moves[0];
          const result = ce.applyMove(seededPlayFen(source), move.from, move.to);
          boardFen = result.fen;
          lastMove = { from: move.from, to: move.to };
        } else {
          boardFen = seededPlayFen(source);
          lastMove = preMovesLastMove(source);
        }
      } else if (source.kind === "multi_select") {
        // WP24: a multi_select source's own authored start state (its
        // own `fen`, like play_task's/guided_game's) -- mirrors
        // app/curriculum_runner.py's identical branch exactly.
        boardFen = source.fen;
        lastMove = source.last_move || null;
      } else if (page.card_index !== undefined && page.card_index !== null) {
        const key = String(page.card_index);
        boardFen = (source.card_board_fens || {})[key] || source.board_fen;
        lastMove = (source.card_last_moves || {})[key] || source.last_move || null;
      } else {
        boardFen = source.board_fen;
        lastMove = source.last_move || null;
      }
      // WP24B items 39/40: one further forced move applied *on top of*
      // the source step's own resolved position (never a second
      // hand-copied FEN) -- e.g. "the forced recapture" frame a
      // forcing-move aid shows after the check itself, which no single
      // real step's own board already is.
      if (page.then_move) {
        const mv = page.then_move;
        const result = ce.applyMove(boardFen, mv.from, mv.to, mv.promotion || null);
        boardFen = result.fen;
        lastMove = { from: mv.from, to: mv.to };
      }
      if (aid.derive_arrows === "castle") {
        // WP19 #8: canonical White-at-bottom position, no last-move
        // highlight -- mirrors app/curriculum_runner.py exactly.
        boardFen = unmirrorFen(boardFen);
        lastMove = null;
      }
      const entry = {
        boardFen, lastMove, nameHe: page.name_he, bulletsHe: page.bullets_he || null,
        // WP24B item 38: an explicit, opt-in override so a page can
        // match its own live exercise's board orientation (e.g. Black
        // at the bottom) instead of the buildAidsBoard default --
        // absent (undefined, meaning "white," the pre-existing
        // default) for every other page, unaffected.
        orientation: page.orientation_override,
      };
      if (aid.derive_arrows === "castle") {
        entry.arrows = castlingArrows(source);
      }
      // WP20 §D: a page can hand-list its own one arrow and/or red
      // outline circles directly -- mirrors
      // app/curriculum_runner.py's identical comment exactly.
      // WP23B §A: a page can also hand-list *two or more* arrows at
      // once via a plural "arrows" list -- mirrors
      // app/curriculum_runner.py's identical comment exactly.
      if (page.arrows) {
        entry.arrows = page.arrows;
      } else if (page.arrow) {
        entry.arrows = [page.arrow];
      }
      if (page.circles) {
        entry.circles = page.circles;
      }
      return entry;
    });
    return { kind: "board_pager", pages };
  }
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

// WP14 items 7-8: chapter 2 inherits chapter 1's own aids
// unconditionally (even for a fresh tester entering chapter 2 directly)
// -- mirrors app/curriculum_runner.py's _earlier_content_modules. This
// bundle only ever holds two chapters (chapter 1 at curriculumData's
// own top level, chapter 2 nested under .chapter2), so the check is
// direct rather than a generic registry; aidById/aidContent close over
// module-level `cur`, so it's swapped to chapter 1's data for this one
// pass rather than duplicating their content-rendering branches.
// WP14 item 10: one chapter's own tester-menu catalog, read directly
// off its data object (no `cur` swap needed -- this never calls
// aidById/aidContent, which are the only functions that actually
// close over `cur`).
function chapterRegistryEntry(id, titleHe, data) {
  if (!data) return { id, titleHe, subchapters: [], exercises: [] };
  return {
    id,
    titleHe,
    subchapters: (data.SUBCHAPTERS || []).map((sub) => ({ id: sub.id, titleHe: sub.title_he, firstStep: sub.steps[0] })),
    exercises: (data.TESTER_EXERCISES || []).map((ex) => ({ id: ex.id, titleHe: ex.title_he, step: ex.step })),
  };
}

// WP14 items 7-8 (extended by WP22 for Chapter 3): every chapter
// *earlier* than the active one has its own aids already fully
// accessible -- mirrors app/curriculum_runner.py's
// `_earlier_content_modules` exactly, generalized from "Chapter 2
// inherits Chapter 1's" to "Chapter 3 inherits both."
function earlierChapterData() {
  if (!allCurriculumData) return [];
  if (activeChapter === "chapter2") return [allCurriculumData];
  if (activeChapter === "chapter3") return [allCurriculumData, allCurriculumData.chapter2];
  // WP24: Chapter 4 inherits all three earlier chapters' aids.
  if (activeChapter === "chapter4") {
    return [allCurriculumData, allCurriculumData.chapter2, allCurriculumData.chapter3];
  }
  return [];
}

function earlierChapterAidPages() {
  const savedCur = cur;
  const pages = [];
  try {
    for (const data of earlierChapterData()) {
      cur = data;
      pages.push(...(cur.AIDS || []).map((aid) => ({ id: aid.id, titleHe: aid.title_he, ...aidContent(aid.id) })));
    }
  } finally {
    cur = savedCur;
  }
  return pages;
}

// WP11 #4: flat list, no subchapter grouping.
function buildAidsPayload(step, phase) {
  const aidsState = state.aids || {};
  const unlockedIds = deriveUnlockedAidIds(step, phase, aidsState.unlocked || []);
  const pages = earlierChapterAidPages();
  unlockedIds.forEach((aidId) => {
    const aid = aidById(aidId);
    pages.push({ id: aidId, titleHe: aid.title_he, ...aidContent(aidId) });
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
    const raw = sessionStorage.getItem(storageKey);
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
    sessionStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Same as above -- nothing to persist to, nothing breaks.
  }
}

// WP13: `chapter` selects both which content object populates `cur`
// (Chapter 1's own top-level fields, or `curriculumData.chapter2`) and
// which storage key this session's progress is kept under -- see the
// module-level constants' own comment on why Chapter 1's key is
// unchanged.
export function init(curriculumData, chapter = "chapter1") {
  allCurriculumData = curriculumData;
  activeChapter = chapter;
  cur =
    chapter === "chapter2" ? curriculumData.chapter2 :
    chapter === "chapter3" ? curriculumData.chapter3 :
    chapter === "chapter4" ? curriculumData.chapter4 :
    curriculumData;
  storageKey =
    chapter === "chapter2" ? STORAGE_KEY_CHAPTER2 :
    chapter === "chapter3" ? STORAGE_KEY_CHAPTER3 :
    chapter === "chapter4" ? STORAGE_KEY_CHAPTER4 :
    STORAGE_KEY_CHAPTER1;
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
  if (!phaseMatchesConfig(state.step, state.phase)) {
    state.phase = seedPhaseState(state.step);
    saveState();
  }
  // WP14 item 10: every entry into a chapter (an ordinary resume, the
  // chapter picker, or a tester-menu jump) keeps this marker current.
  try {
    sessionStorage.setItem(STORAGE_KEY_ACTIVE_CHAPTER, chapter);
  } catch {
    // Private browsing / storage blocked -- app.js's own original
    // progress-based heuristic is the fallback.
  }
}

// WP14 item 10: which chapter app.js's startLesson() should prefer,
// when it has progress -- see the module-level constant's own comment.
export function lastActiveChapter() {
  try {
    return sessionStorage.getItem(STORAGE_KEY_ACTIVE_CHAPTER);
  } catch {
    return null;
  }
}

// WP13: lets app.js's chapter picker decide, without guessing, whether
// an in-progress Chapter 1 or Chapter 2 session already exists in this
// browser tab (so a reload mid-lesson resumes directly, same as
// before the picker existed, instead of showing it again).
export function hasChapter2Progress() {
  try {
    return sessionStorage.getItem(STORAGE_KEY_CHAPTER2) !== null;
  } catch {
    return false;
  }
}

// WP22: see hasChapter2Progress's identical comment.
export function hasChapter3Progress() {
  try {
    return sessionStorage.getItem(STORAGE_KEY_CHAPTER3) !== null;
  } catch {
    return false;
  }
}

// WP24: see hasChapter2Progress's identical comment.
export function hasChapter4Progress() {
  try {
    return sessionStorage.getItem(STORAGE_KEY_CHAPTER4) !== null;
  } catch {
    return false;
  }
}

export function hasChapter1Progress() {
  try {
    return sessionStorage.getItem(STORAGE_KEY_CHAPTER1) !== null;
  } catch {
    return false;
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

// The full client content of a guided_game at its saved position --
// shared by buildBootstrap and by every staged response (WP24C), so the
// two can never disagree. Mirrors app/curriculum_runner.py's
// `_guided_content`.
function guidedContent(step, config, phase) {
  const game = phase.guided || seedPhaseState(step).guided;
  const turnIndex = game.turn_index || 0;
  const turns = config.turns;
  const currentTurn = turnIndex < turns.length ? turns[turnIndex] : null;
  const hints = config.hint_by_turn_he || [];
  // WP23 item 36: a turn can carry a branch-specific instruction
  // (e.g. "double check" vs "rook check" explanation, depending on
  // which first move was actually played) -- falls back to the
  // turn's own plain `instruction_he` for every pre-existing
  // guided_game step, which never sets `instruction_he_by_branch`.
  const branch = game.branch !== undefined ? game.branch : null;
  const revealed = Boolean(game.revealed);
  let instructionHe = null;
  if (currentTurn) {
    const byBranch = currentTurn.instruction_he_by_branch || {};
    instructionHe = byBranch[branch] !== undefined ? byBranch[branch] : currentTurn.instruction_he || null;
  }
  // WP23 item 36: an unscored, open reflection gate -- the turn's
  // own actionable instruction (and any branch-specific reveal
  // arrows) stay hidden behind "הצגת תשובה" until the learner clicks
  // it (see guidedReveal). A turn with no `reveal_gate_prompt_he`
  // has no gate at all -- `revealGate` is simply null, and
  // `instructionHe` above is used unchanged.
  let revealGate = null;
  if (currentTurn && currentTurn.reveal_gate_prompt_he && !revealed) {
    instructionHe = currentTurn.reveal_gate_prompt_he;
    revealGate = { promptHe: currentTurn.reveal_gate_prompt_he, revealed: false };
  } else if (currentTurn && currentTurn.reveal_gate_prompt_he) {
    // WP23 item 36: once revealed, the branch-specific answer
    // (explanation + the actionable prompt that follows it, one
    // combined string) becomes the turn's own displayed instruction,
    // so a reload right after reveal shows the identical text with
    // no extra round trip, and the board unlocks for the real move.
    const answer = (currentTurn.reveal_gate_answer_by_branch || {})[branch] || {};
    instructionHe = answer.text_he;
    revealGate = {
      promptHe: currentTurn.reveal_gate_prompt_he, revealed: true,
      answerTextHe: answer.text_he, answerDiagonals: answer.diagonals,
    };
  }
  const content = {
    fen: game.fen,
    completed: Boolean(game.completed),
    turnIndex,
    totalTurns: turns.length,
    instructionHe,
    // WP14 items 21-23/30: see app/curriculum_runner.py's identical field.
    targetSquares: currentTurn ? currentTurn.target_squares || null : null,
    // WP24B item 14: a static arrow shown for as long as the current
    // turn names one -- cleared the moment a later turn's own entry
    // simply doesn't set it, exactly like targetSquares above.
    displayArrow: currentTurn ? currentTurn.display_arrow || null : null,
    lastMove: game.last_move || null,
    // WP19 #17: the one fork-reveal arrow still relevant to the
    // current turn -- persisted on `game` so a reload between turns
    // still shows it. Mirrors app/curriculum_runner.py exactly.
    revealDiagonal: game.reveal_diagonal || null,
    // WP24 §G/§H: the sticky square-region overlay.
    revealSquareRegion: game.reveal_square_region || null,
    hintHe: turnIndex < hints.length ? hints[turnIndex] : null,
    run: typeof phase.run === "number" ? phase.run : 1,
    viewed: Boolean(phase.viewed),
    hintUnlocked: Boolean(phase.hint_unlocked),
    // WP23 item 35: suppress the generic "**נסו בעצמכם**. "
    // instruction prefix for this one step -- scoped via a step-
    // level flag, every other guided_game step unaffected.
    noTryYourselfPrefix: Boolean(config.no_try_yourself_prefix),
    // WP23 item 36: whether this turn is still gated behind an
    // unrevealed "הצגת תשובה" -- locks the board client-side until
    // it is clicked.
    revealGate,
    // WP24B item 25: an unscored board pager shown once the whole
    // guided_game is solved, walking back through a hypothetical
    // alternative line -- never re-applied to game.fen itself, which
    // stays the real solved position. Persisted on `game` so a
    // reload after completion still shows it; null for every step
    // without one.
    postSuccessPager: camelizePager(game.post_success_pager, learnerColorOf(step)),
  };
  return Object.assign(content, guidedStageContent(step, config, game, currentTurn));
}

// WP24C: everything the staged guided_game mechanisms add to the
// ordinary per-turn content, all derived from the saved game. Mirrors
// app/curriculum_runner.py's `_guided_stage_content`.
function guidedStageContent(step, config, game, currentTurn) {
  const turn = currentTurn || {};
  let stage = null;
  if (turn.kind === "continue") {
    stage = {
      kind: "continue",
      // null waits for the learner's own "הבא"; a number plays on by
      // itself after that many milliseconds of reading time.
      autoMs: turn.auto_ms !== undefined ? turn.auto_ms : null,
      labelHe: turn.continue_label_he || "הבא",
    };
  } else if (turn.kind === "find") {
    stage = { kind: "find" };
  } else if (turn.kind === "choice") {
    stage = {
      kind: "choice",
      options: turn.options,
      reasons: turn.reasons,
      reasonPromptHe: turn.reason_prompt_he || null,
      chosenMove: game.choice_move || null,
    };
  }
  const out = {
    stage,
    displayArrows: turn.display_arrows || game.arrows || null,
    turnPager: camelizePager(turn.pager, learnerColorOf(step)),
    failed: Boolean(game.failed),
    messageHe: null,
  };
  if (config.persist_feedback) {
    out.messageHe = game.message_he ?? null;
    // A finished (or failed) game keeps the last turn's own instruction
    // in the bubble, exactly as the live page does.
    if (!currentTurn) out.instructionHe = game.last_instruction_he || null;
  }
  return out;
}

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
    activeChapter,
    currentSubchapterId: currentSub ? currentSub.id : null,
    subchapters: cur.SUBCHAPTERS.map((sub) => ({ id: sub.id, titleHe: sub.title_he, firstStep: sub.steps[0] })),
    exercises: cur.TESTER_EXERCISES.map((ex) => ({ id: ex.id, titleHe: ex.title_he, step: ex.step })),
    // WP14 item 10: every playable chapter's own registry (title,
    // subchapters, exercises) -- read directly off the full bundle,
    // never off this request's own active `cur`, so choosing a
    // chapter in the menu never needs this attempt's own content
    // module to change first.
    chapters: [
      chapterRegistryEntry("chapter1", "פרק 1", allCurriculumData),
      chapterRegistryEntry("chapter2", "פרק 2", (allCurriculumData || {}).chapter2),
      chapterRegistryEntry("chapter3", "פרק 3", (allCurriculumData || {}).chapter3),
      chapterRegistryEntry("chapter4", "פרק 4", (allCurriculumData || {}).chapter4),
    ],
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
      // WP23 item 3: an unconditional reveal -- not gated by a find-
      // task or any per-card index, shown for the whole step -- works
      // whether this step uses card_board_fens or a plain board_fen
      // (curriculum.js draws it via a plain DOM lookup either way).
      revealDiagonal: config.reveal_diagonal || null,
      revealDiagonals: config.reveal_diagonals || null,
    };
    // WP15 item 1: some intro steps' hint is only meaningful once a
    // particular card's own click-task is active -- absent (null) for
    // every other intro step, which keeps showing its hint for the
    // whole step exactly as before. Mirrors app/curriculum_runner.py's
    // identical field exactly.
    if ("hint_active_card_index" in config) content.hintActiveCardIndex = config.hint_active_card_index;
    // WP13: a worked-example replay (or a static highlight-only card)
    // shows a different board per card index.
    if ("card_board_fens" in config) content.cardBoardFens = config.card_board_fens;
    if ("card_last_moves" in config) content.cardLastMoves = config.card_last_moves;
    // WP14 items 17-19: a per-card attack arrow, cleared the instant a
    // different card is shown.
    if ("card_reveal_diagonals" in config) content.cardRevealDiagonals = config.card_reveal_diagonals;
    if ("highlight_squares" in config) content.highlightSquares = config.highlight_squares;
    if ("find_square" in config || "find_file" in config) {
      content.found = Boolean((phase.intro || {}).found);
      content.findSquare = config.find_square || null;
      // WP22 §I item 2: a whole-file click target instead of one exact
      // square -- mirrors app/curriculum_runner.py's identical field.
      content.findFile = config.find_file || null;
      content.wrongMessageHe = config.wrong_message_he;
      content.foundMessageHe = config.found_message_he;
      content.foundSound = config.found_sound || "success_chime";
      if (config.found_reveal_diagonal) {
        content.foundRevealDiagonal = (phase.intro || {}).found ? config.found_reveal_diagonal : null;
      }
      // WP22 §G item 1: "show both arrows" once every find task on
      // this step has been satisfied.
      if (config.found_reveal_diagonals) {
        content.foundRevealDiagonals = (phase.intro || {}).found ? config.found_reveal_diagonals : null;
      }
      // WP24 §G item 1: the rule-of-the-square overlay, same found-
      // gated shape as the diagonal arrows above.
      if (config.found_reveal_square_region) {
        content.foundRevealSquareRegion = (phase.intro || {}).found ? config.found_reveal_square_region : null;
      }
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
        // WP23 item 7: an unscored context ring (e.g. "that's the
        // queen we're asking about") shown unconditionally through
        // predict/explain -- not an answer, so never gated the way a
        // reveal field is.
        circleSquare: config.circle_square || null,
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
        circleSquare: config.circle_square || null,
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
        // WP18: a small forward-only sub-pager over several moves
        // applied in sequence from this step's own `fen` -- withheld
        // until feedback, same as every other reveal field here.
        revealMoveSequence: config.reveal_move_sequence
          ? revealMoveSequence(config.fen, config.reveal_move_sequence)
          : null,
        // WP23 item 29: "show ...Nf6 Qxf7#, return to the same
        // position after ...Nf6, then show Bxf7+ separately" -- an
        // alternate single-ply continuation from the exact position
        // the main `revealMoveSequence`'s own first ply already
        // reached (never re-applied to the base `fen` directly),
        // explorable independently of the main line without affecting
        // scoring.
        revealMoveAltBranch: config.reveal_move_alt
          ? revealMoveSequence(
              revealMoveSequence(config.fen, config.reveal_move_sequence)[0].fen,
              config.reveal_move_alt
            )
          : null,
        circleSquare: config.circle_square || null,
        // WP14 items 5-6: two independent predictions never play the
        // corrective cue -- see curriculum.js's renderFeedback.
        neutralFeedback: Boolean(config.neutral_feedback),
      };
    }
  } else if (kind === "play_task") {
    const playState = phase.play || seedPhaseState(step).play;
    const completed = Boolean(playState.completed);
    const terminal = playState.terminal || null;
    // WP24B item A: once the one sanctioned experiment is behind us and
    // we're no longer looking at its own frozen demonstration,
    // explicitly ask for the real, graded defense instead of repeating
    // the original "try something unrelated first" cue.
    let cardsHe = config.cards_he;
    if (config.experimental_first_try && playState.experiment_done && !terminal) {
      cardsHe = config.cards_he_after_experiment || cardsHe;
    }
    payload.content = {
      cardsHe,
      hintHe: config.hint_he,
      fen: playState.fen,
      completed,
      run: typeof phase.run === "number" ? phase.run : 1,
      // WP13: prefer a persisted per-move override (the guided game's
      // Bc4-or-Bb5 turn) over the step-level default.
      successMessageHe: completed ? playState.success_message_he || config.success_message_he : null,
      // WP12 #2: see app/curriculum_runner.py's identical field.
      revealDiagonal: completed ? config.reveal_diagonal || null : null,
      // WP24B item 7: prefer a persisted per-move override (two
      // alternative solution squares, each uncovering a different
      // arrival-square arrow) over the step-level default -- mirrors
      // successMessageHe's identical preference above.
      revealDiagonals: completed ? playState.reveal_diagonals || config.reveal_diagonals || null : null,
      // WP23 item 6: a red target ring (e.g. the now-exposed queen),
      // shown alongside revealDiagonal(s) once completed.
      revealCircle: completed ? config.reveal_circle || null : null,
      // WP14 items 15-16: see app/curriculum_runner.py's identical field.
      revealControlSquare: completed ? config.reveal_control_square || null : null,
      terminal,
      terminalMessageHe: terminal
        ? playState.terminal_message_direct !== undefined && playState.terminal_message_direct !== null
          ? playState.terminal_message_direct
          : terminalMessageHe(
              config, terminal, playState.fen, playState.terminal_piece, playState.terminal_square,
              playState.terminal_attacker || null, playState.terminal_from_square || null
            )
        : null,
      // WP22 §F item 2: see playMove's identical field.
      consequenceSequence: terminal ? playState.terminal_consequence_sequence || null : null,
      // WP14 item 2: resuming a frozen "safe_square" miss must show the
      // same attacker arrow the live response did.
      terminalArrow:
        terminal && playState.terminal_attacker
          ? { from: playState.terminal_attacker.square, to: playState.terminal_square }
          : null,
      lastMove: playState.last_move || null,
      viewed: Boolean(phase.viewed),
      // WP9A item 2: the play_task counterpart of a drill's own preview
      // card (WP8A request 1).
      previewCardIndex: config.preview_card_index !== undefined ? config.preview_card_index : null,
      // WP10 #3: locked until a deliberate restart.
      hintUnlocked: Boolean(phase.hint_unlocked),
      // WP23 item 3: see seedPhaseState's identical comment.
      attempted: Boolean(playState.attempted),
      gateControlsUntilCardIndex: config.gate_controls_until_card_index,
      // WP23 item 32: a second, click-to-find sub-stage chained onto
      // this same completed board -- Continue stays hidden until it
      // too is satisfied (see the client's own matching check).
      thenFindSquare: completed ? config.then_find_square || null : null,
      thenFound: Boolean(playState.then_found),
      thenFoundMessageHe: config.then_found_message_he,
      thenWrongMessageHe: config.then_wrong_message_he,
      // WP23B §C.2: generalized from "intro" -- mirrors
      // app/curriculum_runner.py's identical comment exactly.
      cardBoardFens: config.card_board_fens || null,
      cardLastMoves: config.card_last_moves || null,
      // WP24B item 31: see playMove's identical field.
      ownMoveCount: playState.own_moves || 0,
      maxWhiteMoves: config.max_white_moves,
      // WP24C item 23: the unscored "try the other defense" offer.
      bonusDefense:
        completed && config.bonus_defense && bonusDefenseReply(config, playState)
          ? bonusDefensePayload(config, phase)
          : null,
    };
  } else if (kind === "piece_inspector") {
    const required = config.required_squares || [];
    const previewPairs = config.preview_pairs || {};
    const inspected = phase.inspected || [];
    const previewed = phase.previewed || [];
    const allPreviewTargets = new Set(Object.values(previewPairs).flat());
    payload.content = {
      cardsHe: config.cards_he,
      boardFen: config.board_fen,
      hintHe: config.hint_he || null,
      viewed: Boolean(phase.viewed),
      requiredSquares: required,
      inspected,
      allInspected: Boolean(required.length) && required.every((sq) => inspected.includes(sq)),
      previewPairs,
      previewed,
      allPreviewed: allPreviewTargets.size > 0 && [...allPreviewTargets].every((sq) => previewed.includes(sq)),
    };
  } else if (kind === "single_choice") {
    const reflection = state.reflections[step] || {};
    const answered = "chosenOptionId" in reflection;
    payload.content = {
      boardFen: config.board_fen || null,
      promptHe: config.prompt_he,
      options: config.options,
      answered,
      chosenOptionId: answered ? reflection.chosenOptionId : null,
      correct: answered ? reflection.correct : null,
      feedbackHe: answered ? config.feedback_he[reflection.correct ? "T" : "F"] : null,
      // WP14 items 12-13: "color a3 red and c3 green... with
      // cross/check plus accessible labels" needs to know which option
      // was actually correct -- withheld until answered.
      acceptedOptionId: answered ? config.accepted : null,
      highlightSquares: config.highlight_squares || null,
      // WP19 #36/37: shown only once answered -- mirrors
      // app/curriculum_runner.py's identical field exactly.
      revealDiagonal: answered ? config.reveal_diagonal || null : null,
      // WP22 §I item 1: a plural sibling of the field above.
      revealDiagonals: answered ? config.reveal_diagonals || null : null,
      // WP24 §G: the rule-of-the-square overlay, same withheld-until-
      // answered convention.
      revealSquareRegion: answered ? config.reveal_square_region || null : null,
      // WP23 item 1: swap to the actual post-move board once answered
      // (e.g. "show the knight physically on c6, b8 empty") --
      // regardless of which option was chosen, same withheld-until-
      // answered convention.
      answeredBoardFen: answered ? config.answered_board_fen || null : null,
      answeredLastMove: answered ? config.answered_last_move || null : null,
      // WP24B item 32: a second, static, read-only diagram shown below
      // the bubble regardless of `answered` -- the main board above
      // stays the real exercise position throughout.
      miniatureBoardFen: config.miniature_board_fen || null,
      miniatureLastMove: config.miniature_last_move || null,
    };
  } else if (kind === "multi_select") {
    // WP22 §D/§E: mirrors app/curriculum_runner.py's identically-named
    // branch exactly.
    const multiState = phase.multi || seedPhaseState(step).multi;
    const completed = Boolean(multiState.completed);
    const selected = multiState.selected || [];
    payload.content = {
      cardsHe: config.cards_he,
      hintHe: config.hint_he || null,
      fen: config.fen,
      displayArrow: config.display_arrow || null,
      selected,
      completed,
      run: typeof phase.run === "number" ? phase.run : 1,
      viewed: Boolean(phase.viewed),
      successMessageHe: completed ? multiState.success_message_he || null : null,
      revealFen: completed ? multiState.reveal_fen || null : null,
      revealDiagonals: completed ? multiState.reveal_diagonals || null : null,
      hintUnlocked: Boolean(phase.hint_unlocked),
      // WP23 items 13/16: "no correctness cues, sounds... during
      // selection" -- the client skips its own generic toggle sound
      // for a deferred-grading step; every pre-existing multi_select
      // step (still immediate-reject) is unaffected.
      deferredGrading: Boolean(config.deferred_grading),
    };
  } else if (kind === "guided_game") {
    payload.content = guidedContent(step, config, phase);
  } else if (kind === "done") {
    payload.content = {
      messageHe: config.message_he,
      isSessionFinish: nextStepAfter(step) === null,
      // WP11 #5: cur_session_done's own continue button reads "מעבר
      // לתרגול" instead of the generic default.
      continueLabelHe: config.continue_label_he || null,
    };
  }

  // WP24B item 1: a step's own registry of {san: explanation_he} for
  // every notation token its own text mentions, computed once
  // server-side (in generate_pilot_content.py's lab-side transcription,
  // never hand-typed) -- see app/notation.py's `notation_map`. Injected
  // generically here (the one place every kind's own `content` dict
  // converges) rather than duplicated into all ~11 kind-specific blocks
  // above. A step with no registry of its own (every pre-WP24B step)
  // gets an empty dict, which curriculum.js's notation renderer already
  // treats as "no token on this page is clickable" -- a no-op, not an
  // error.
  if (payload.content && typeof payload.content === "object") {
    payload.content.notationExplanations = config.notation_explanations || {};
  }

  return payload;
}

// --- Mutating "routes" ---------------------------------------------------

export function advance({ from_step: fromStep }) {
  const currentStep = state.step;
  if (currentStep !== fromStep) return ok({ applied: false, step: currentStep });

  const config = cur.STEPS[currentStep];
  const ADVANCING_KINDS = [
    "intro", "drill", "play_task", "done", "piece_inspector", "single_choice", "guided_game",
    "multi_select",
  ];
  if (!config || !ADVANCING_KINDS.includes(config.kind)) {
    return bad("no such transition");
  }

  // WP8A request 3: one progression rule, shared by the UI and this
  // actual advance operation -- every required bubble must have been
  // displayed, in order, before "המשך לשלב הבא" is honored, regardless
  // of whether the step also has its own task.
  if (
    ["intro", "drill", "play_task", "piece_inspector", "single_choice", "guided_game", "multi_select"].includes(
      config.kind
    ) &&
    !state.phase.viewed
  ) {
    return bad("instructions not yet viewed");
  }
  if (config.kind === "intro" && "find_square" in config) {
    if (!(state.phase.intro || {}).found) return bad("find the square first");
  }
  if (config.kind === "drill") {
    if (!(state.phase.drill || {}).reached) return bad("drill not finished yet");
  }
  if (config.kind === "play_task") {
    const playStateForAdvance = state.phase.play || {};
    if (!playStateForAdvance.completed) return bad("task not finished yet");
    // WP23 item 32: a chained then-find sub-stage must also be
    // satisfied before Continue is honored.
    if (config.then_find_square && !playStateForAdvance.then_found) return bad("then-find not finished yet");
  }
  if (config.kind === "piece_inspector") {
    const required = config.required_squares || [];
    const previewTargets = new Set(Object.values(config.preview_pairs || {}).flat());
    const inspected = state.phase.inspected || [];
    const previewed = state.phase.previewed || [];
    const inspectedOk = required.every((sq) => inspected.includes(sq));
    const previewedOk = [...previewTargets].every((sq) => previewed.includes(sq));
    if (!inspectedOk || !previewedOk) return bad("inspection not finished yet");
  }
  if (config.kind === "single_choice") {
    if (!("chosenOptionId" in (state.reflections[currentStep] || {}))) {
      return bad("question not answered yet");
    }
  }
  if (config.kind === "guided_game") {
    if (!(state.phase.guided || {}).completed) return bad("guided game not finished yet");
  }
  if (config.kind === "multi_select") {
    if (!(state.phase.multi || {}).completed) return bad("selection not finished yet");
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
  if (
    !config ||
    !["intro", "drill", "play_task", "piece_inspector", "single_choice", "guided_game", "multi_select"].includes(
      config.kind
    )
  ) {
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

// WP23 item 32: a play_task's own `then_find_square` chains a second,
// click-to-find sub-stage onto its *own* completed board (e.g.
// "immediately after ...Re8, click the bishop that blocks the other
// rook") -- reached only once the move itself is done, so this is
// otherwise identical to an ordinary intro find-task, just answered
// from the resulting position instead of a dedicated board. Mirrors
// app/curriculum_runner.py's identically-extended `find_square` route.
export function findSquare({ square }) {
  const step = state.step;
  const config = cur.STEPS[step];
  const thenFind = Boolean(config && config.kind === "play_task" && config.then_find_square);
  const isIntroFind = Boolean(config && config.kind === "intro" && ("find_square" in config || "find_file" in config));
  if (!config || (!isIntroFind && !thenFind)) {
    return ok({ applied: false, step });
  }

  let findSquareTarget, boardFen, findFile;
  if (thenFind) {
    const playState = state.phase.play || seedPhaseState(step).play;
    if (!playState.completed || playState.then_found) {
      return ok({ applied: false, step });
    }
    findSquareTarget = config.then_find_square;
    boardFen = playState.fen;
    findFile = null;
  } else {
    findSquareTarget = config.find_square || null;
    boardFen = config.board_fen;
    // WP22 §I item 2: a whole-file click target (any of its 8 squares,
    // including empty ones) instead of one exact square -- mirrors
    // app/curriculum_runner.py's identical generalization exactly.
    findFile = config.find_file || null;
  }

  const correct = findFile ? Boolean(square) && square[0] === findFile : square === findSquareTarget;
  const occupant = square ? ce.pieceAt(boardFen, square) : null;

  // WP13 (extended by WP22 for Chapter 3): neither Chapter 2 nor
  // Chapter 3 has a per-piece wrong-click catalog of its own -- their
  // own generic `wrong_message_he` always applies, mirroring
  // app/curriculum2.py's/app/curriculum3.py's own `describe_wrong_click`
  // stubs. A whole-file click target also never uses it (no single
  // "the" piece to describe for a wrong file).
  const hasNoWrongClickCatalog = cur.REAL_SESSION_NUMBER === 2 || cur.REAL_SESSION_NUMBER === 3;
  let messageHe;
  if (correct) {
    messageHe = thenFind ? config.then_found_message_he : config.found_message_he;
  } else if (thenFind) {
    messageHe = config.then_wrong_message_he || "";
  } else if (
    occupant && !findFile &&
    (config.wrong_click_message_he_by_square || {})[square] !== undefined
  ) {
    // WP24B items 2/11: an exact-square override (e.g. "that is the
    // king we're looking the attacker *of*," "that is White's own
    // queen") takes priority over the generic per-piece describer
    // below -- scoped to whichever one step actually sets it; every
    // other find_square task is unaffected.
    messageHe = config.wrong_click_message_he_by_square[square];
  } else if (occupant && !hasNoWrongClickCatalog && !findFile) {
    messageHe = describeWrongClick(occupant.type, occupant.color);
  } else {
    messageHe = config.wrong_message_he;
  }

  if (correct) {
    if (thenFind) {
      const playState = state.phase.play;
      state.phase = { ...state.phase, play: { ...playState, then_found: true } };
    } else {
      state.phase = { ...state.phase, intro: { found: true } };
    }
    saveState();
  }

  return ok({
    correct,
    message_he: messageHe,
    // WP13: the live success response carries its own reveal data --
    // see app/curriculum_runner.py's identical field. Never populated
    // for the then-find chain -- it has no reveal fields of its own
    // (the step's existing play_task reveal fields already fired when
    // the move itself completed).
    found_reveal_diagonal: correct && !thenFind ? config.found_reveal_diagonal || null : null,
    // WP22 §G item 1: see app/curriculum_runner.py's identical plural field.
    found_reveal_diagonals: correct && !thenFind ? config.found_reveal_diagonals || null : null,
    // WP24 §G item 1: see app/curriculum_runner.py's identical field.
    found_reveal_square_region: correct && !thenFind ? config.found_reveal_square_region || null : null,
  });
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

  // WP23 item 3: a submitted move attempt (legal-wrong, illegal, or
  // completing) is the one and only thing that flips this -- persisted
  // immediately, before any of this function's several early-return
  // branches, so every one of them (including a genuinely illegal
  // destination) counts.
  if (!playState.attempted) {
    state.phase = { ...state.phase, play: { ...playState, attempted: true } };
    saveState();
  }

  const matchedMove = matchAcceptMove(accept, fromSq, toSq, promotion);
  // WP13: "safe_square" can optionally pin the exercise to one named
  // piece -- a legal move of any *other* piece is the same "allow it,
  // then correct after the fact" wrong-task path as "exact".
  const wrongPiece = accept.type === "safe_square" && accept.from && fromSq !== accept.from;
  if ((accept.type === "exact" && matchedMove === null) || wrongPiece) {
    try {
      ce.applyMove(fen, fromSq, toSq, promotion || null);
    } catch (exc) {
      return { status: 409, json: { legal: false, error: String(exc.message || exc) } };
    }
    // WP14 item 31: inspect the submitted move's *origin* first -- a
    // legal move by any other piece gets the generic redirect; only a
    // legal move by the actually-named piece that still fails the
    // task gets the piece-specific feedback.
    // WP22 §A item 1: an exact from+to override takes priority over
    // both of the above -- mirrors app/curriculum_runner.py's
    // identical `wrong_task_overrides_he` lookup exactly.
    const expectedFrom = config.expected_from_square;
    const moveSpecificWrongTaskHe = (config.wrong_task_overrides_he || {})[fromSq + toSq];
    const messageHe = moveSpecificWrongTaskHe !== undefined
      ? moveSpecificWrongTaskHe
      : expectedFrom && fromSq !== expectedFrom
      ? config.wrong_piece_message_he || config.wrong_task_message_he || ""
      : config.wrong_task_message_he || "";
    return ok({ applied: false, wrongTask: true, message_he: messageHe, fen });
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
  let terminalAttacker = null; // WP14 item 2: see the "safe_square" branch below.
  let learnerAttackArrow = null; // WP14 items 17-19: see the "develop_and_attack" branch below.
  let developAttackTarget = null; // WP16 item 4.3: see the "develop_and_attack" branch below.
  let protectDefenseKind = null; // WP17: see the "protect_piece" branch below.
  let terminalSquareOverride = null; // WP17: see the "protect_piece" branch below.
  let matePatternKind = null; // WP18 item 6: see the "checkmate" branch below.
  let terminalMessageDirect = null; // WP22 §F item 2: see the "prevent_mate" branch below.
  let terminalConsequenceSequence = null; // WP22 §F item 2: see the "prevent_mate" branch below.
  // WP24B item 31: "מהלכים שבוצעו" -- counts only the learner's own
  // completed legal moves on this run (never an opponent reply, an
  // illegal destination, a wrong-task rejection, a hint, a reload, or a
  // replay, since none of those reach this line). Every other
  // play_task step simply never reads this field back.
  const ownMoveCount = (playState.own_moves || 0) + 1;
  let lastReplyFromFen = playState.last_reply_from_fen || null; // WP24C item 23
  let isExperimentalTry = false; // WP24B item A: see the "prevent_mate_retry" branch below.

  if (accept.type === "checkmate") {
    if (result.checkmate) {
      completed = true;
      // WP18 item 6: only computed for a step that actually
      // distinguishes the pattern (free play against a local reply
      // can end in any genuine mate, not just the one asked for).
      if (config.mate_pattern_success_message_he) {
        matePatternKind = isKissOfDeathMate(result) ? "kiss" : "other";
      }
    } else if (result.stalemate) {
      terminalReason = "stalemate";
    } else if (result.game_over) {
      // WP24C: any other drawn ending of the learner's own move.
      terminalReason = "draw";
      // WP24B item 31: "after White's second unsuccessful move, the
      // need for a third ends the attempt at 2" -- checked before any
      // opponent reply, since reaching the move limit without mate
      // ends the whole attempt right here, with no further reply to
      // compute.
    } else if (config.max_white_moves && ownMoveCount >= config.max_white_moves) {
      terminalReason = "max_white_moves_reached";
    } else if (config.opponent_reply) {
      // WP24B item 31: a genuine adversarial search (never
      // cooperative) in place of the generic local reply, only for a
      // step that opts in.
      // WP24C items 20/23: the defender looks exactly as far as the
      // learner's own remaining budget.
      const horizon = config.max_white_moves
        ? config.max_white_moves - ownMoveCount
        : config.mate_search_max_white_moves || 1;
      const searched = config.opponent_reply_mode === "mate_search_defense";
      if (searched) lastReplyFromFen = newFen;
      const [oppFrom, oppTo, oppPromo] = searched
        ? ce.bestMateSearchDefense(newFen, horizon)
        : ce.chooseLocalReply(newFen);
      const oppResult = ce.applyMove(newFen, oppFrom, oppTo, oppPromo);
      newFen = oppResult.fen;
      opponentMove = {
        from: oppFrom, to: oppTo, san: oppResult.san,
        capture: oppResult.capture, check: oppResult.check, checkmate: oppResult.checkmate,
      };
      if (config.retry_if === "stalemate_or_queen_lost" && !learnerStillHasQueen(newFen, step)) {
        terminalReason = "queen_lost";
        // WP24C: the opponent's own reply can also end the game.
      } else if (oppResult.checkmate) {
        terminalReason = "learner_mated";
      } else if (oppResult.game_over) {
        terminalReason = "draw";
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
  } else if (accept.type === "develop_and_attack") {
    // WP13: mirrors app/curriculum_runner.py's identically-named
    // branch exactly -- see chess_engine.js's controlsSquare.
    const homeSquares = new Set(accept.home_squares || []);
    const developed = homeSquares.has(fromSq);
    // WP16 item 4.3: a move can threaten any one of several named
    // squares, not just one fixed target -- mirrors
    // app/curriculum_runner.py's identical generalization exactly.
    const targetSquares = accept.target_squares || (accept.target_square ? [accept.target_square] : []);
    const matchedTarget = targetSquares.find((t) => ce.controlsSquare(newFen, toSq, t)) || null;
    const threatens = Boolean(matchedTarget);
    // WP15 item 4: mirrors app/curriculum_runner.py's identical
    // move-specific-feedback check exactly -- checked first.
    const moveSpecificHe = (config.move_specific_feedback_he || {})[fromSq + toSq];
    if (developed && threatens) {
      completed = true;
      developAttackTarget = matchedTarget;
      // WP14 items 17-19: "make the attack visible during the pause
      // before the queen retreats."
      learnerAttackArrow = { from: toSq, to: matchedTarget };
      if (config.opponent_reply) {
        const reply = config.opponent_reply;
        const oppResult = ce.applyMove(newFen, reply.from, reply.to, reply.promotion || null);
        newFen = oppResult.fen;
        opponentMove = {
          from: reply.from, to: reply.to, san: oppResult.san,
          capture: oppResult.capture, check: oppResult.check, checkmate: oppResult.checkmate,
        };
      }
    } else if (moveSpecificHe) {
      terminalReason = "move_specific";
    } else if (!developed) {
      terminalReason = "not_developed";
    } else {
      terminalReason = "no_new_threat";
    }
  } else if (accept.type === "safe_square") {
    // WP14 item 2: "move this piece somewhere the opponent cannot
    // immediately recapture it" -- graded by actually enumerating the
    // opponent's own *legal* captures of the landing square
    // (ce.legalCapturers, which accounts for pins, unlike WP13's
    // anyEnemyControls), so a real attacker can be named. When several
    // pieces could capture, one actual attacker is named/arrowed --
    // which one is not pedagogically significant.
    const capturers = ce.legalCapturers(newFen, toSq);
    if (capturers.length) {
      terminalReason = "unsafe_square";
      terminalAttacker = capturers[0];
    } else {
      completed = true;
    }
  } else if (accept.type === "protect_piece") {
    // WP17: mirrors app/curriculum_runner.py's identically-named
    // branch exactly -- any legal move is applied (any piece can save
    // the named one), then graded by locating that piece's own square
    // on the resulting board (its own landing square if it's the one
    // that moved, otherwise unchanged -- a different piece can never
    // land on an already-occupied square) and checking the same
    // legal-capturer predicate safe_square uses.
    const homeSquare = accept.home_square;
    const movedHomePiece = fromSq === homeSquare;
    const protectedSquare = movedHomePiece ? toSq : homeSquare;
    const capturers = ce.legalCapturers(newFen, protectedSquare);
    if (capturers.length) {
      terminalReason = "queen_still_threatened";
      terminalAttacker = capturers[0];
      terminalSquareOverride = protectedSquare;
    } else {
      completed = true;
      if (!movedHomePiece) {
        protectDefenseKind = "interpose";
      } else if (result.capture) {
        protectDefenseKind = "capture";
      } else {
        protectDefenseKind = "move";
      }
    }
  } else if (accept.type === "fork") {
    // WP18 מזלג: mirrors app/curriculum_runner.py's identically-named
    // branch exactly -- a genuine fork is landing on a square that
    // attacks two or more different enemy, non-king pieces at once.
    const enemyTargets = ce
      .controlSet(newFen, toSq)
      .filter((c) => c.occupant && !c.protected && c.occupant.type !== "K");
    if (enemyTargets.length >= 2) {
      completed = true;
    } else {
      terminalReason = "no_fork";
    }
  } else if (accept.type === "prevent_fork") {
    // WP18 מזלג הגנה (generalized by WP19 #22-24): mirrors
    // app/curriculum_runner.py's identically-named branch exactly --
    // (1) a move that drops the queen or rook to *any* legal capture
    // is an immediate failure, checked before (2) simulating every
    // legal destination of *every* named enemy knight; prevented
    // unless one of them still forks two (possibly-evacuated) targets
    // and that landing square isn't itself now defended by the
    // learner's own side.
    const knightSquares = accept.knight_squares || [accept.knight_square];
    const targetHomes = accept.target_squares;
    const targetRoles = accept.target_roles || targetHomes.map(() => null);
    const currentTargets = targetHomes.map((t) => (fromSq === t ? toSq : t));

    let hanging = null;
    for (let i = 0; i < currentTargets.length; i++) {
      const capturers = ce.legalCapturers(newFen, currentTargets[i]);
      if (capturers.length) {
        hanging = { square: currentTargets[i], role: targetRoles[i], attacker: capturers[0] };
        break;
      }
    }
    if (hanging) {
      terminalReason = hanging.role === "rook" ? "rook_hangs" : "queen_hangs";
      terminalAttacker = hanging.attacker;
      terminalSquareOverride = hanging.square;
    } else {
      let stillForks = false;
      // WP20 §A.1: unlike Python, a JS `for...of` loop variable is
      // block-scoped to each iteration, not left bound after a
      // `break` -- `forkKnightSquare`/`forkDestSq` are declared
      // outside both loops so the winning values survive to the
      // `if (stillForks)` branch below, which names them in the
      // message (mirrors app/curriculum_runner.py's own
      // `knight_square`/`dest_sq`, which *do* survive their `break`s).
      let forkKnightSquare = null;
      let forkDestSq = null;
      for (const knightSquare of knightSquares) {
        const knightPiece = ce.pieceAt(newFen, knightSquare);
        if (!knightPiece) continue;
        for (const dest of ce.legalDestinations(newFen, knightSquare)) {
          const destSq = dest.square;
          const hits = currentTargets.filter((t) => ce.controlsSquare(newFen, knightSquare, t, destSq)).length;
          if (hits >= 2 && !ce.anyEnemyControls(newFen, knightPiece.color, destSq)) {
            stillForks = true;
            forkKnightSquare = knightSquare;
            forkDestSq = destSq;
            break;
          }
        }
        if (stillForks) break;
      }
      if (stillForks) {
        terminalReason = "fork_still_possible";
        terminalAttacker = { piece: "N", square: forkKnightSquare };
        terminalSquareOverride = forkDestSq;
      } else {
        completed = true;
      }
    }
  } else if (accept.type === "skewer") {
    // WP18 שיפוד: mirrors app/curriculum_runner.py's identically-named
    // branch exactly -- a genuine skewer is a move that gives check
    // and has a further piece immediately behind the checked king on
    // the same line (ce.pieceBeyond already accounts for the king
    // itself as the blocker).
    const enemyColor = result.color === "white" ? "black" : "white";
    const enemyKingSq = ce.kingSquare(newFen, enemyColor);
    const beyond = result.check && enemyKingSq ? ce.pieceBeyond(newFen, toSq, enemyKingSq) : null;
    if (beyond !== null) {
      completed = true;
    } else {
      terminalReason = "no_skewer";
    }
  } else if (accept.type === "prevent_skewer") {
    // WP18 שיפוד הגנה: mirrors app/curriculum_runner.py's identically-
    // named branch exactly -- simulates every legal move the named
    // attacking line piece still has; prevented unless one of them
    // still gives check with a further piece exposed behind the king.
    const attackerSquare = accept.attacker_square;
    const attackerPiece = ce.pieceAt(newFen, attackerSquare);
    let stillSkewers = false;
    if (attackerPiece) {
      const defenderColor = attackerPiece.color === "white" ? "black" : "white";
      const kingSq = ce.kingSquare(newFen, defenderColor);
      if (kingSq) {
        for (const dest of ce.legalDestinations(newFen, attackerSquare)) {
          const destSq = dest.square;
          const hypo = ce.applyMove(newFen, attackerSquare, destSq);
          if (hypo.check && ce.pieceBeyond(hypo.fen, destSq, kingSq)) {
            stillSkewers = true;
            break;
          }
        }
      }
    }
    // WP20 §B.3/4: mirrors app/curriculum_runner.py's identical
    // comment exactly -- "check legal captures before awarding
    // success for breaking alignment," checked regardless of
    // `stillSkewers` (a move can hang *and* leave the skewer fully
    // live at once -- §B.3's …Qd2).
    const hangCapturers = ce.legalCapturers(newFen, toSq);
    if (hangCapturers.length) {
      terminalAttacker = hangCapturers[0];
      terminalReason = stillSkewers ? "skewer_hangs_still_possible" : "skewer_hangs_prevented";
    } else if (stillSkewers) {
      terminalReason = "skewer_still_possible";
    } else {
      completed = true;
    }
  } else if (accept.type === "pin") {
    // WP18 ריתוק: mirrors app/curriculum_runner.py's identically-named
    // branch exactly.
    if (ce.isPinned(newFen, accept.target_square)) {
      completed = true;
    } else {
      terminalReason = "no_pin";
    }
  } else if (accept.type === "unpin") {
    // WP18 ריתוק הגנה: mirrors app/curriculum_runner.py's identically-
    // named branch exactly (the pinned piece itself has zero legal
    // moves by definition, so it is never the one that moves).
    if (ce.isPinned(newFen, accept.pinned_square)) {
      terminalReason = "still_pinned";
    } else {
      completed = true;
    }
  } else if (accept.type === "prevent_mate") {
    // WP22 §F item 2 ("רץ במתנה"): mirrors app/curriculum_runner.py's
    // identically-named branch exactly -- any legal move is applied;
    // exactly one of `safe_moves` (completes the task, its own
    // success text authored in `success_message_he_by_move`) or
    // `consequence_moves` (a named, non-intended branch -- plays out
    // its own authored `sequence`, then freezes) matches the move's
    // own from+to; anything else falls through to the generic
    // fallback, which re-verifies live that `mating_move` still
    // delivers checkmate before showing it.
    const moveKey = fromSq + toSq;
    const consequence = (accept.consequence_moves || {})[moveKey];
    if ((accept.safe_moves || []).includes(moveKey)) {
      completed = true;
    } else if (consequence) {
      terminalReason = "prevent_mate_retry";
      terminalMessageDirect = consequence.message_he;
      terminalConsequenceSequence = revealMoveSequence(newFen, consequence.sequence);
    } else {
      const mating = accept.mating_move;
      const mateCheck = ce.applyMove(newFen, mating.from, mating.to);
      terminalReason = "prevent_mate_retry";
      terminalMessageDirect = accept.fallback_message_he || "";
      terminalConsequenceSequence = mateCheck.checkmate ? revealMoveSequence(newFen, [mating]) : [];
    }
  } else if (accept.type === "prevent_mate_search") {
    // WP24 §D/§H ("every legal defense against actual mate in at most
    // N White moves"): mirrors app/curriculum_runner.py's identically-
    // named branch exactly -- searches (via ce.forcedMateLine) rather
    // than checking a single named mating_move, so every genuine
    // defense completes the task without being individually named. A
    // move that still allows a forced mate demonstrates the engine's
    // own shortest such line as its refutation.
    const mateLine = ce.forcedMateLine(newFen, accept.max_white_moves || 1);
    if (mateLine === null) {
      completed = true;
    } else {
      terminalReason = "prevent_mate_retry";
      terminalMessageDirect = accept.fallback_message_he || "";
      terminalConsequenceSequence = revealMoveSequence(newFen, mateLine);
      // WP24B item A: a step that opts in (STEP_D17_DEFEND) explicitly
      // invites one unscored "try something unrelated first"
      // experiment before the real, graded defense -- the very first
      // failed attempt this run (whatever move it actually was) is
      // that sanctioned experiment, never a counted mistake.
      if (config.experimental_first_try && !playState.experiment_done) {
        isExperimentalTry = true;
      }
    }
  } else {
    completed = true;
    // WP13: a matched "exact" move's own per-move override takes
    // priority over the step-level `opponent_reply` (the guided game's
    // Bc4-or-Bb5 turn, each with its own distinct reply).
    const replyConfig = (matchedMove && matchedMove.opponent_reply) || config.opponent_reply;
    if (replyConfig) {
      let oppFrom, oppTo, oppPromo;
      if (replyConfig.from) {
        oppFrom = replyConfig.from;
        oppTo = replyConfig.to;
        oppPromo = replyConfig.promotion || null;
      } else {
        [oppFrom, oppTo, oppPromo] = ce.chooseLocalReply(newFen);
      }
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
  // WP17: "protect_piece"'s own unsafe square can be the piece's home
  // square (it never moved) rather than the submitted move's own
  // destination -- mirrors app/curriculum_runner.py's identical
  // `terminal_square` override exactly.
  const terminalSquare = terminalSquareOverride !== null ? terminalSquareOverride : toSq;
  // WP22 §F item 2: a "prevent_mate" consequence freezes on the
  // position *after* its own authored sequence has played out -- every
  // other terminal reason has no such sequence and freezes on `newFen`
  // unchanged, exactly as before.
  const frozenFen = terminalConsequenceSequence && terminalConsequenceSequence.length
    ? terminalConsequenceSequence[terminalConsequenceSequence.length - 1].fen
    : newFen;

  if (terminalReason) {
    state.phase = {
      ...state.phase,
      play: {
        fen: frozenFen, completed: false, terminal: terminalReason, last_move: lastMove,
        // WP23 item 3: a terminal (frozen) state is still "attempted"
        // -- this submission is exactly what produced it.
        attempted: true,
        // WP23 item 32: carried forward unchanged -- a terminal miss
        // never touches the then-find sub-stage.
        then_found: Boolean(playState.then_found),
        // WP12 #2: which piece the learner just moved -- so a
        // resumed/refreshed page's terminal message matches the live one.
        terminal_piece: result.piece,
        // WP13: the destination square, for `unsafe_square`'s own
        // templated message.
        terminal_square: terminalSquare,
        // WP14 item 2: the real attacker (type + origin) -- carried
        // forward so a refresh/resume shows the identical message/arrow.
        terminal_attacker: terminalAttacker,
        // WP15 item 4: the submitted move's own origin -- carried
        // forward so a resumed/refreshed "move_specific" message
        // (keyed by the exact from+to pair) matches the live one.
        terminal_from_square: fromSq,
        // WP22 §F item 2: a "prevent_mate" consequence's own fixed
        // message and already-resolved further sequence -- carried
        // forward so a resumed/refreshed page replays the identical
        // consequence instead of just the frozen final board.
        terminal_message_direct: terminalMessageDirect,
        terminal_consequence_sequence: terminalConsequenceSequence,
        // WP24B item A: persists forever once set -- the sanctioned
        // experiment is a one-time allowance per attempt, not per run.
        experiment_done: playState.experiment_done || isExperimentalTry,
        // WP24B item A: scoped to *this* terminal only (never carried
        // forward by a reset, unlike experiment_done above) -- the one
        // thing playReset checks to decide whether this specific reset
        // is the free one.
        terminal_was_experimental: isExperimentalTry,
        // WP24B item 31.
        own_moves: ownMoveCount,
      },
      run,
    };
    saveState();
    return ok({
      applied: true,
      terminal: terminalReason,
      // WP24B item 31.
      ownMoveCount,
      // WP24B item A: True only for the one sanctioned experimental
      // try this attempt ever gets.
      experimental: isExperimentalTry,
      message_he:
        terminalMessageDirect !== null
          ? terminalMessageDirect
          : terminalMessageHe(config, terminalReason, newFen, result.piece, terminalSquare, terminalAttacker, fromSq) ||
            "",
      fen: frozenFen,
      learnerFen,
      run,
      san: result.san,
      capture: result.capture,
      check: result.check,
      opponentMove,
      // WP22 §F item 2: the already-resolved further moves/positions
      // to animate before the board settles on `fen` above.
      consequenceSequence: terminalConsequenceSequence,
      // WP14 item 2: "keep the failed landing visible for inspection"
      // -- an arrow from the real attacker to the square it would
      // capture on.
      terminalArrow: terminalAttacker ? { from: terminalAttacker.square, to: terminalSquare } : null,
      pauseMs,
    });
  }

  // WP13: a matched "exact" move's own per-move success message (the
  // guided game's Bc4-or-Bb5 turn) takes priority over the step-level
  // one -- persisted so a refresh/resume after completion still shows
  // the branch-specific text.
  const successMessageHe = completed
    ? (matchedMove && matchedMove.success_message_he) ||
      // WP20 §A.2-5: a "prevent_fork" success whose own exact from+to
      // pair names a more specific explanation takes priority over
      // the step's generic success text -- mirrors
      // app/curriculum_runner.py's identical comment exactly.
      (config.success_message_he_by_move || {})[fromSq + toSq] ||
      // WP16 item 4.3: a "develop_and_attack" move that matched one of
      // several target squares can name the actual piece it attacked.
      (config.target_success_message_he || {})[developAttackTarget] ||
      // WP17: a "protect_piece" success names which of the three
      // defense methods was actually used.
      (config.protect_success_message_he || {})[protectDefenseKind] ||
      // WP18 item 6: a "checkmate" success names whether the mate was
      // the kiss-of-death pattern or some other genuine mate.
      (config.mate_pattern_success_message_he || {})[matePatternKind] ||
      config.success_message_he
    : null;
  // WP24B item 7: the equivalent per-move override for the reveal
  // arrow(s) -- see successMessageHe's identical preference order
  // above.
  const revealDiagonalsResult = completed
    ? (matchedMove && matchedMove.reveal_diagonals) || config.reveal_diagonals || null
    : null;
  state.phase = {
    ...state.phase,
    play: {
      fen: newFen, completed, last_move: lastMove, success_message_he: successMessageHe,
      reveal_diagonals: revealDiagonalsResult,
      attempted: true,
      // WP23 item 32: a *different* task completing (or re-completing
      // on a retry) always starts its own then-find sub-stage fresh.
      then_found: false,
      // WP24B item 31.
      own_moves: ownMoveCount,
      ...(config.bonus_defense
        ? { last_reply_from_fen: lastReplyFromFen, last_reply: opponentMove || playState.last_reply || null }
        : {}),
    },
    run,
  };
  saveState();
  const bonusDefense =
    completed && config.bonus_defense && bonusDefenseReply(config, state.phase.play)
      ? bonusDefensePayload(config, state.phase)
      : null;

  return ok({
    applied: true,
    legal: true,
    fen: newFen,
    learnerFen,
    san: result.san,
    capture: result.capture,
    check: result.check,
    completed,
    // WP24B item 31.
    ownMoveCount,
    opponentMove,
    pauseMs,
    checkmate: Boolean(result.checkmate),
    successMessageHe,
    // WP12 #2: see build_bootstrap's identical field.
    revealDiagonal: completed ? config.reveal_diagonal || null : null,
    // WP24B item 7: see the computation above.
    revealDiagonals: revealDiagonalsResult,
    // WP23 item 6: see build_bootstrap's identical field.
    revealCircle: completed ? config.reveal_circle || null : null,
    // WP14 items 15-16: see build_bootstrap's identical field.
    revealControlSquare: completed ? config.reveal_control_square || null : null,
    // WP23 item 32: see build_bootstrap's identical field.
    thenFindSquare: completed ? config.then_find_square || null : null,
    // WP14 items 17-19: a purely transient playback detail -- never
    // persisted.
    learnerAttackArrow,
    bonusDefense,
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
  // WP24B item A: the reset immediately following the one sanctioned,
  // unscored experiment must not itself unlock the hint -- every other
  // reset (including every one after a genuine scored miss) keeps
  // unlocking it exactly as before.
  const isExperimentalReset = Boolean(
    config.experimental_first_try &&
      playState.terminal === "prevent_mate_retry" &&
      playState.terminal_was_experimental
  );
  // WP8A request 2: re-derive the seeded last-move tint (if any) the
  // same way a fresh entry would, so a reset en passant demo still
  // shows the preceding double push.
  // WP10 #3: see drillReset's identical comment.
  state.phase = {
    ...state.phase,
    play: {
      fen: newFen, completed: false, last_move: preMovesLastMove(config),
      // WP23 item 3: a manual restart is itself only reachable once a
      // move has already been attempted (that's what unhid the
      // button) -- carried forward as True, never re-hidden by the
      // very button that exercises it.
      attempted: true,
      then_found: false,
      // WP24B item A: carried forward across the reset so a later real
      // miss is never mistaken for a second free experiment.
      experiment_done: playState.experiment_done || false,
    },
    run: newRun,
    hint_unlocked: isExperimentalReset ? Boolean(state.phase.hint_unlocked) : true,
    ...(state.phase.guided_bonus ? { guided_bonus: null } : {}),
  };
  saveState();
  return ok({ applied: true, run: newRun, fen: newFen });
}

// WP13: a `piece_inspector` card's "click a piece, see what it
// controls" action -- never mutates the actual board (this kind has
// no `play`/`drill` phase at all).
export function inspectSquare({ square }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "piece_inspector") return ok({ applied: false, step });

  const fen = config.board_fen;
  const occupant = square ? ce.pieceAt(fen, square) : null;
  if (!occupant) return bad("no piece on that square");

  const control = ce.controlSet(fen, square);
  const inspected = Array.from(new Set([...(state.phase.inspected || []), square]));
  state.phase = { ...state.phase, inspected };
  saveState();

  const required = config.required_squares || [];
  return ok({
    square, piece: occupant, control, inspected,
    allInspected: Boolean(required.length) && required.every((sq) => inspected.includes(sq)),
  });
}

// WP13: a `piece_inspector` card's non-committing branch preview --
// never applies a move, never advances anything scored; see
// chess_engine.js's `controlSet` hypothetical-move guarantee.
export function previewBranch({ from: fromSq, to: toSq }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "piece_inspector") return ok({ applied: false, step });

  const previewPairs = config.preview_pairs || {};
  const allowed = previewPairs[fromSq] || [];
  if (!allowed.includes(toSq)) return bad("not a previewable branch for this card");

  let control;
  try {
    control = ce.controlSet(config.board_fen, fromSq, toSq);
  } catch (exc) {
    return bad(String(exc.message || exc));
  }

  const previewed = Array.from(new Set([...(state.phase.previewed || []), toSq]));
  state.phase = { ...state.phase, previewed };
  saveState();

  const allTargets = new Set(Object.values(previewPairs).flat());
  return ok({
    from: fromSq, to: toSq, control, previewed,
    allPreviewed: allTargets.size > 0 && [...allTargets].every((sq) => previewed.includes(sq)),
  });
}

// WP22 §D/§E: a multi_select card's own tap-to-toggle click -- mirrors
// app/curriculum_runner.py's `multiselect_toggle` route exactly. Never
// mutates the live game state; only the learner's own running
// selection set.
export function multiselectToggle({ square }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "multi_select") return ok({ applied: false, step });

  const gradingFen = multiSelectGradingFen(config);
  const categories = config.categories || [];
  const allSquares = new Set(categories.flatMap((cat) => cat.squares));
  const targetSquare = config.target_square;

  const multiState = state.phase.multi || seedPhaseState(step).multi;
  let selected = [...(multiState.selected || [])];

  // WP23 items 13/16: a per-task selectable-color policy independent
  // of the answer set -- any occupied square of the configured color
  // (or, with no `selectable_color` at all, either color) toggles
  // freely, including the target square itself; wrongness is judged
  // only at submit time (see multiselectSubmit). An empty square does
  // nothing (no message, no state change) -- not a rejection.
  if (config.deferred_grading) {
    const occupant = square ? ce.pieceAt(config.fen, square) : null;
    if (!occupant) return ok({ toggled: false, rejected: false, selected });
    const selectableColor = config.selectable_color;
    if (selectableColor && occupant.color !== selectableColor) {
      return ok({
        toggled: false, rejected: true,
        message_he: config.deferred_wrong_color_message_he || "",
        selected,
      });
    }
    if (selected.includes(square)) {
      selected = selected.filter((sq) => sq !== square);
    } else {
      selected.push(square);
    }
    state.phase = { ...state.phase, multi: { ...multiState, selected } };
    saveState();
    return ok({ toggled: true, rejected: false, selected });
  }

  if (targetSquare && square === targetSquare) {
    return ok({ toggled: false, rejected: true, message_he: config.target_click_message_he || "", selected });
  }

  if (!allSquares.has(square)) {
    const messageHe = multiSelectWrongClickMessageHe(config, gradingFen, square);
    return ok({ toggled: false, rejected: true, message_he: messageHe, selected });
  }

  if (selected.includes(square)) {
    selected = selected.filter((sq) => sq !== square);
  } else {
    selected.push(square);
  }
  state.phase = { ...state.phase, multi: { ...multiState, selected } };
  saveState();

  return ok({ toggled: true, rejected: false, selected });
}

// WP22 §D/§E: "סיימתי" -- mirrors app/curriculum_runner.py's
// `multiselect_submit` route exactly. A wrong click never enters
// `selected` at all (see multiselectToggle above), so an incomplete
// submission can only ever be *missing* a category member, never
// carrying an extra wrong one.
export function multiselectSubmit() {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "multi_select") return ok({ applied: false, step });

  const multiState = state.phase.multi || seedPhaseState(step).multi;
  const selected = [...(multiState.selected || [])];
  const selectedSet = new Set(selected);
  const categories = config.categories || [];
  const expected = new Set(categories.flatMap((cat) => cat.squares));

  // WP23 item 13 ("ignore accidental duplicate submissions"): already
  // frozen done -- return the same verdict again rather than treating
  // it as a fresh grading pass.
  if (multiState.completed) {
    return ok({
      applied: true, completed: true,
      message_he: multiState.success_message_he || "",
      revealFen: multiState.reveal_fen,
      revealDiagonals: multiState.reveal_diagonals,
    });
  }

  // WP23 items 13/16 rule 1: under the deferred-grading policy, any
  // still-selected square outside the expected set is reported --
  // exactly one, the earliest still-selected (by toggle order, i.e.
  // `selected`'s own list order) -- *before* ever checking what's
  // missing. Never reached under the old policy: a wrong click there
  // is rejected at toggle time and can never enter `selected`.
  if (config.deferred_grading) {
    const extra = selected.filter((sq) => !expected.has(sq));
    if (extra.length) {
      const messageHe = multiSelectWrongClickMessageHe(config, multiSelectGradingFen(config), extra[0]);
      return ok({ applied: true, completed: false, message_he: messageHe, selected });
    }
  }

  const sameSet = selectedSet.size === expected.size && [...expected].every((sq) => selectedSet.has(sq));
  if (sameSet) {
    const gradingFen = multiSelectGradingFen(config);
    const targetSquare = config.target_square;
    const revealDiagonals = targetSquare
      ? [...selected].sort().map((sq) => ({ from: sq, to: targetSquare }))
      : null;
    const newMulti = {
      ...multiState,
      completed: true,
      success_message_he: config.success_message_he || "",
      reveal_fen: gradingFen !== config.fen ? gradingFen : null,
      reveal_diagonals: revealDiagonals,
    };
    state.phase = { ...state.phase, multi: newMulti };
    saveState();
    return ok({
      applied: true, completed: true,
      message_he: config.success_message_he || "",
      revealFen: newMulti.reveal_fen,
      revealDiagonals,
    });
  }

  const missingCategories = categories.filter((cat) => !cat.squares.every((sq) => selectedSet.has(sq)));
  let messageHe;
  if (missingCategories.length > 1 && config.both_missing_message_he) {
    messageHe = config.both_missing_message_he;
  } else if (missingCategories.length) {
    messageHe = missingCategories[0].missing_message_he || config.incomplete_message_he || "";
  } else {
    messageHe = config.incomplete_message_he || "";
  }
  return ok({ applied: true, completed: false, message_he: messageHe, selected });
}

// WP13: one-shot scored multiple choice with no separate reason phase.
export function singleChoiceSubmit({ option_id: optionId }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "single_choice") return ok({ applied: false, step });

  const existing = state.reflections[step];
  if (existing && "chosenOptionId" in existing) {
    return ok({
      applied: true, correct: existing.correct,
      feedback_he: config.feedback_he[existing.correct ? "T" : "F"],
      accepted_option_id: config.accepted,
      reveal_diagonal: config.reveal_diagonal || null,
      reveal_diagonals: config.reveal_diagonals || null,
      reveal_square_region: config.reveal_square_region || null,
      answered_board_fen: config.answered_board_fen || null,
      answered_last_move: config.answered_last_move || null,
    });
  }

  if (!config.options.some((opt) => opt.id === optionId)) return bad("unknown option_id");
  const correct = optionId === config.accepted;
  state.reflections = { ...state.reflections, [step]: { chosenOptionId: optionId, correct } };
  saveState();

  return ok({
    applied: true, correct,
    cue: correct ? "success_chime" : "corrective",
    feedback_he: config.feedback_he[correct ? "T" : "F"],
    accepted_option_id: config.accepted,
    reveal_diagonal: config.reveal_diagonal || null,
    reveal_diagonals: config.reveal_diagonals || null,
    reveal_square_region: config.reveal_square_region || null,
    answered_board_fen: config.answered_board_fen || null,
    answered_last_move: config.answered_last_move || null,
  });
}

// WP24B item B: grades *any* legal king move against "does this still
// preserve the draw" (ce.kingCanStillCatchPawn) instead of one fixed
// accepted square per ply -- null for an illegal move or one that
// leaves the race unwinnable, exactly like a scripted turn's own "no
// candidate matched" case. A move that captures the enemy pawn/queen
// outright always qualifies with no further search (and no reply --
// the race is over); otherwise the resulting reply is the opponent's
// own one real try (ce.deterministicPawnPush, never a second,
// independently-moving piece). Mirrors app/curriculum_runner.py's
// `_match_king_race_move` exactly.
function matchKingRaceMove(fen, fromSq, toSq, dynamicConfig) {
  const kingColor = dynamicConfig.king_color || "white";
  let result;
  try {
    result = ce.applyMove(fen, fromSq, toSq);
  } catch {
    return null;
  }
  if (result.capture) return { from: fromSq, to: toSq };
  if (!ce.kingCanStillCatchPawn(result.fen, kingColor)) return null;
  const pawnColor = kingColor === "white" ? "black" : "white";
  const reply = ce.deterministicPawnPush(result.fen, pawnColor);
  const accepted = { from: fromSq, to: toSq, reply };
  if (dynamicConfig.square_overlay && reply && !reply.promotion) {
    // Drawn with the pawn's own push, never before it.
    accepted.reply_keep_square_region = pawnSquareRegion(reply.to, toSq, pawnColor);
  }
  return accepted;
}

// WP24C item 15: the "square of the pawn" for a pawn standing on
// `pawnSquare`, drawn toward the defending king. Mirrors
// app/curriculum_runner.py's `_pawn_square_region`.
function pawnSquareRegion(pawnSquare, kingSquare, pawnColor) {
  const file = pawnSquare.charCodeAt(0) - 97;
  const goalRank = pawnColor === "white" ? 8 : 1;
  const steps = Math.abs(goalRank - Number(pawnSquare[1]));
  const side = kingSquare.charCodeAt(0) - 97 >= file ? 1 : -1;
  const corner = Math.min(7, Math.max(0, file + side * steps));
  return { from: pawnSquare, to: String.fromCharCode(97 + corner) + goalRank };
}

// WP24C item 25: an engine-verified answer set keyed by the exact board
// reached. Mirrors app/curriculum_runner.py's
// `_match_position_table_move`.
function matchPositionTableMove(fen, fromSq, toSq, dynamicConfig) {
  const entries = dynamicConfig.table[fen.split(" ")[0]] || [];
  return entries.find((m) => m.from === fromSq && m.to === toSq) || null;
}

// WP24D item 10: what a refused move is worth as chess, kept apart from
// the task verdict. Mirrors app/curriculum_runner.py's
// `_position_table_refusal`.
function positionTableRefusal(fen, fromSq, toSq, dynamicConfig) {
  if (!dynamicConfig || !dynamicConfig.detours) return null;
  if ((dynamicConfig.detours[fen.split(" ")[0]] || []).includes(fromSq + toSq)) {
    return { evaluation: "winning_detour", messageHe: dynamicConfig.detour_message_he };
  }
  return { evaluation: "win_lost", messageHe: dynamicConfig.tempo_loss_message_he };
}

// WP24B item C (final practice 8/8): accepts *any* legal move that
// delivers checkmate right now -- "accept equivalent mates," e.g. both
// …Qg2# (after White's Kh1) and …Qf2# (after White's Kf1) from the
// exact same learner-facing instruction, instead of one fixed accepted
// square naming only whichever reply the step happened to script.
// Mirrors app/curriculum_runner.py's `_match_immediate_mate_move`
// exactly.
function matchImmediateMateMove(fen, fromSq, toSq) {
  let result;
  try {
    result = ce.applyMove(fen, fromSq, toSq);
  } catch {
    return null;
  }
  if (!result.checkmate) return null;
  return { from: fromSq, to: toSq };
}

const DYNAMIC_ACCEPT_MATCHERS = {
  king_race_square: (fen, fromSq, toSq, cfg) => matchKingRaceMove(fen, fromSq, toSq, cfg),
  position_table: (fen, fromSq, toSq, cfg) => matchPositionTableMove(fen, fromSq, toSq, cfg),
  immediate_mate: (fen, fromSq, toSq) => matchImmediateMateMove(fen, fromSq, toSq),
};

// The position in which the defender has two real replies, replayed from
// this step's own `fen` -- never a second, hand-copied FEN. Mirrors
// app/curriculum_runner.py's `_bonus_defense_branch_fen`.
function bonusDefenseBranchFen(config) {
  return config.bonus_defense.line.reduce(
    (fen, mv) => ce.applyMove(fen, mv.from, mv.to, mv.promotion || null).fen,
    config.fen
  );
}

// WP24C item 23: the *other* reply the defender had in the game just
// won; null unless that free-play game really passed through the
// branching position. Mirrors `_bonus_defense_reply`.
function bonusDefenseReply(config, playState) {
  const fromFen = playState.last_reply_from_fen;
  const played = playState.last_reply;
  if (!fromFen || !played) return null;
  if (fromFen.split(" ")[0] !== bonusDefenseBranchFen(config).split(" ")[0]) return null;
  return config.bonus_defense.replies.find((alt) => alt.to !== played.to) || null;
}

// WP24B item C: the bonus board's own content -- not started (just the
// offer), in progress (its own live fen), or already solved, entirely
// independent of the real completion/score, which this
// never touches. Mirrors app/curriculum_runner.py's
// `_bonus_defense_payload` exactly.
function bonusDefensePayload(config, phase) {
  const alt = bonusDefenseReply(config, phase.play || {});
  const bonusState = phase.guided_bonus;
  return {
    promptHe: alt.prompt_he,
    instructionHe: alt.instruction_he,
    started: bonusState !== undefined && bonusState !== null,
    fen: (bonusState || {}).fen || null,
    lastMove: (bonusState || {}).last_move || null,
    done: Boolean((bonusState || {}).done),
  };
}

// WP13: one accepted move of the four-move guided opening -- see
// app/curriculum_runner.py's `guided_move` docstring for why this
// isn't just another `play_task` accept type (a turn can accept more
// than one named branch, each with its own reply/message, and the
// *next* turn continues from whichever branch was actually played).
// WP24C: what a step with `persist_feedback` keeps so a refresh shows
// the same feedback and bubble the live page does.
function persistedFeedback(config, turn, branch, messageHe) {
  if (!config.persist_feedback) return {};
  const byBranch = turn.instruction_he_by_branch || {};
  const instruction = byBranch[branch] !== undefined ? byBranch[branch] : turn.instruction_he || null;
  return { message_he: messageHe, last_instruction_he: instruction };
}

// Replays automatic `plies` one at a time, each with everything the
// client needs to animate it.
function applyPlies(fen, plies) {
  let current = fen;
  return plies.map((ply) => {
    const result = ce.applyMove(current, ply.from, ply.to, ply.promotion || null);
    current = result.fen;
    return {
      from: ply.from, to: ply.to, san: result.san, fen: current,
      capture: result.capture, check: result.check, checkmate: result.checkmate,
    };
  });
}

// WP24C: the one action for a guided_game turn that is not a board move
// -- `continue`, `find` and `choice`. Anything stale (a timer that
// outlived a reset, a double click) is a no-op. Mirrors
// app/curriculum_runner.py's `guided_stage` route exactly.
export function guidedStage({ turn_index: shownTurn, run: shownRun, square, option_id: optionId }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "guided_game") return ok({ applied: false, step });

  const game = state.phase.guided || seedPhaseState(step).guided;
  const turnIndex = game.turn_index || 0;
  const run = typeof state.phase.run === "number" ? state.phase.run : 1;
  const turns = config.turns;
  const turn = turnIndex < turns.length ? turns[turnIndex] : null;
  if (!turn || !turn.kind || game.completed || game.failed || shownTurn !== turnIndex || shownRun !== run) {
    return ok({ applied: false, step });
  }

  const response = { applied: true };
  let plies = [];
  let advanceTurn = true;
  let messageHe = turn.message_he || "";
  const newGame = { ...game };

  if (turn.kind === "find") {
    response.correct = square === turn.find_square;
    if (!response.correct) {
      advanceTurn = false;
      messageHe = turn.wrong_message_he;
    }
  } else if (turn.kind === "choice") {
    const choosingMove = !game.choice_move;
    const options = choosingMove ? turn.options : turn.reasons;
    if (!options.some((o) => o.id === optionId)) return bad("unknown option_id");
    if (choosingMove) {
      advanceTurn = false;
      messageHe = "";
      newGame.choice_move = optionId;
    } else {
      const chosen = turn.options.find((o) => o.id === game.choice_move);
      if (chosen.id !== turn.accepted_move) {
        // Shown, never committed: the saved position stays the
        // question's own, ready for a new choice.
        advanceTurn = false;
        response.correct = false;
        response.consequence = applyPlies(game.fen, chosen.consequence);
        messageHe = chosen.message_he;
        newGame.choice_move = null;
      } else if (optionId !== turn.accepted_reason) {
        advanceTurn = false;
        response.correct = false;
        messageHe = turn.wrong_reason_message_he;
      } else {
        response.correct = true;
        plies = turn.plies;
        newGame.choice_move = null;
      }
    }
  } else if (turn.kind === "continue") {
    plies = turn.plies || [];
  }

  const played = applyPlies(game.fen, plies);
  if (played.length) {
    const last = played[played.length - 1];
    newGame.fen = last.fen;
    newGame.last_move = { from: last.from, to: last.to };
  }
  if (advanceTurn) {
    if (turn.restore) {
      // Back to an earlier position of this same script.
      newGame.fen = turn.restore.fen;
      newGame.last_move = turn.restore.last_move || null;
    }
    newGame.turn_index = turnIndex + 1;
    newGame.arrows = turn.keep_arrows || null;
    if (newGame.turn_index >= turns.length) {
      newGame.completed = true;
      newGame.post_success_pager = config.post_success_pager || null;
    }
  }
  Object.assign(newGame, persistedFeedback(config, turn, game.branch !== undefined ? game.branch : null, messageHe));
  state.phase = { ...state.phase, guided: newGame, run };
  saveState();
  return ok({
    ...response,
    plies: played,
    messageHe,
    content: guidedContent(step, config, state.phase),
  });
}

export function guidedMove({ from: fromSq, to: toSq, promotion }) {
  if (!fromSq || !toSq) return bad("from and to are required");
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "guided_game") return ok({ applied: false, step });

  const game = state.phase.guided || seedPhaseState(step).guided;
  const turnIndex = game.turn_index || 0;
  const turns = config.turns;
  if (turnIndex >= turns.length || game.completed || game.failed) return ok({ applied: false, step });
  const turn = turns[turnIndex];
  // WP24C: a staged turn (continue/find/choice) takes no board move --
  // guidedStage is its only way forward.
  if (turn.kind) return ok({ applied: false, step });
  const fen = game.fen;
  const branch = game.branch !== undefined ? game.branch : null;

  // WP23 item 36: a turn gated behind an unrevealed "הצגת תשובה" is
  // not yet playable server-side either -- the client already hides
  // the board for this, this is just defense in depth.
  if (turn.reveal_gate_prompt_he && !game.revealed) {
    return ok({ applied: false, step });
  }

  // WP23 item 36: an entry tagged with `branches` is only a candidate
  // when the game's own persisted `branch` (set once, by whichever
  // turn-0 entry matched) is in that list -- every pre-existing entry
  // has no `branches` key at all and is always a candidate, unchanged.
  const candidates = turn.accept.filter(
    (m) => branch === null || !("branches" in m) || m.branches.includes(branch)
  );
  let accepted = candidates.find((m) => m.from === fromSq && m.to === toSq);
  // WP24B item B (final practice 7/8): a turn can replace the literal
  // from/to lookup above with dynamic grading -- synthesizes an
  // "accepted" dict in the exact same shape a scripted entry already
  // has (from/to/reply) whenever the submitted move is legal *and*
  // still preserves the race, so every line below (opponent reply,
  // persistence, response) runs completely unchanged for every other
  // kind of turn.
  if (!accepted && turn.accept_dynamic) {
    const dynamicConfig = turn.accept_dynamic;
    accepted = DYNAMIC_ACCEPT_MATCHERS[dynamicConfig.type](fen, fromSq, toSq, dynamicConfig);
  }
  if (!accepted) {
    try {
      ce.applyMove(fen, fromSq, toSq, promotion || null);
    } catch (exc) {
      return { status: 409, json: { legal: false, error: String(exc.message || exc) } };
    }
    // WP24B item 19: a specific wrong move within the same turn (e.g.
    // a premature capture) can carry its own feedback, distinct from
    // the turn's generic message.
    const byMove = turn.wrong_task_message_he_by_move || {};
    const refusal = positionTableRefusal(fen, fromSq, toSq, turn.accept_dynamic);
    const wrongTaskMessageHe =
      byMove[fromSq + toSq] || (refusal && refusal.messageHe) || (turn.wrong_task_message_he_by_branch || {})[branch] ||
      turn.wrong_task_message_he || config.wrong_task_message_he || "";
    return ok({
      applied: false, wrongTask: true,
      message_he: wrongTaskMessageHe, fen,
      // WP24B item 35: a wrong-task message can point back to an
      // earlier, already-taught position (e.g. "the two-move
      // smothered-mate setup you already saw") as a small, static,
      // read-only reminder diagram -- transient, like the message
      // itself, never persisted (a reload simply shows no miniature,
      // exactly like it shows no wrong-task message).
      wrongTaskMiniatureBoardFen: turn.wrong_task_miniature_board_fen || null,
      wrongTaskMiniatureLastMove: turn.wrong_task_miniature_last_move || null,
    });
  }

  const result = ce.applyMove(fen, fromSq, toSq, promotion || null);
  let newFen = result.fen;
  // WP14 item 24: the position right after the learner's own move,
  // before any opponent reply -- see app/curriculum_runner.py's
  // identical `learnerFen`/`newFen` split.
  const learnerFen = newFen;
  let opponentMove = null;
  const reply = accepted.reply || turn.reply;
  if (reply) {
    const oppResult = ce.applyMove(newFen, reply.from, reply.to, reply.promotion || null);
    newFen = oppResult.fen;
    opponentMove = {
      from: reply.from, to: reply.to, san: oppResult.san,
      capture: oppResult.capture, check: oppResult.check,
    };
  }

  let messageHe = accepted.message_he || turn.message_he || "";
  let newTurnIndex = turnIndex + 1;
  // WP22 §J item 1: a final turn's own branch can be legal and fully
  // played out, yet still not the intended solution -- `incomplete:
  // true` means the sequence still plays and shows its own message,
  // but the task itself is not marked done; with no further turn to
  // advance into, the only way forward is the existing guided/reset
  // action. Mirrors app/curriculum_runner.py's identical flag exactly.
  // WP24C: `failed` is a line that ends the game against the learner
  // (retry required); `finish` completes a race whose length depends on
  // the route taken.
  const failed = Boolean(accepted.failed);
  const finished =
    Boolean(accepted.finish) || (newTurnIndex >= turns.length && !accepted.incomplete && !failed);
  if (finished || failed) newTurnIndex = turns.length;
  if (finished && accepted.finish) messageHe = accepted.message_he || config.finish_message_he || "";

  // WP19 #17: the guided fork's own "show both fork arrows, then drop
  // the one whose target just moved away" -- mirrors
  // app/curriculum_runner.py's identical fields exactly.
  const revealDiagonals = accepted.reveal_diagonals || null;
  const replyKeepDiagonal = accepted.reply_keep_diagonal || null;
  // WP24 §G/§H ("rule of the square"): mirrors
  // app/curriculum_runner.py's identical field pair exactly.
  const revealSquareRegion = accepted.reveal_square_region || null;
  const replyKeepSquareRegion = accepted.reply_keep_square_region || null;
  // WP24B item 25: only meaningful once the game is actually finished
  // by this very move -- see build_bootstrap's identical
  // postSuccessPager.
  const postSuccessPager = finished ? accepted.post_success_pager || config.post_success_pager || null : null;

  const lastMove = opponentMove || { from: fromSq, to: toSq };
  // WP23 item 36: a matched entry's own `branch` tag (turn 0 only, in
  // practice) is persisted once and never overwritten by a later
  // turn's own branch-agnostic entries (which carry no `branch` key at
  // all).
  const newBranch = "branch" in accepted ? accepted.branch : branch;
  const newGame = {
    fen: newFen, turn_index: newTurnIndex, completed: finished, last_move: lastMove,
    reveal_diagonal: replyKeepDiagonal,
    reveal_square_region: replyKeepSquareRegion,
    post_success_pager: postSuccessPager,
    branch: newBranch,
    // WP23 item 36: the next turn's own reveal gate (if any) starts
    // closed again -- carried forward as already-revealed only if the
    // *same* turn index somehow repeats (it never does in practice).
    revealed: false,
    ...guidedSeedMarker(config),
    ...(failed ? { failed: true } : {}),
    ...persistedFeedback(config, turn, branch, messageHe),
  };
  state.phase = { ...state.phase, guided: newGame };
  saveState();

  const nextTurn = newTurnIndex < turns.length ? turns[newTurnIndex] : null;
  const stageContent = guidedStageContent(step, config, newGame, nextTurn);
  const hints = config.hint_by_turn_he || [];
  // WP23 item 36: mirror buildBootstrap's own branch/reveal-gate
  // resolution for the *next* turn's instruction, so a live move shows
  // exactly what a reload of the same state would.
  let nextInstructionHe = null;
  let nextRevealGate = null;
  if (nextTurn) {
    const byBranch = nextTurn.instruction_he_by_branch || {};
    nextInstructionHe = byBranch[newBranch] !== undefined ? byBranch[newBranch] : nextTurn.instruction_he || null;
    if (nextTurn.reveal_gate_prompt_he) {
      nextInstructionHe = nextTurn.reveal_gate_prompt_he;
      nextRevealGate = { promptHe: nextTurn.reveal_gate_prompt_he, revealed: false };
    }
  }
  return ok({
    applied: true, legal: true, fen: newFen, learnerFen, san: result.san,
    opponentMove, messageHe,
    turnIndex: newTurnIndex, totalTurns: turns.length, completed: finished,
    nextInstructionHe,
    nextRevealGate,
    nextHintHe: newTurnIndex < hints.length ? hints[newTurnIndex] : null,
    // WP14 items 21-23/30: see app/curriculum_runner.py's identical field.
    nextTargetSquares: nextTurn ? nextTurn.target_squares || null : null,
    // WP24B item 14: see build_bootstrap's identical field.
    nextDisplayArrow: nextTurn ? nextTurn.display_arrow || null : null,
    pauseMs: opponentMove ? 750 : null,
    // WP19 #17.
    revealDiagonals,
    replyKeepDiagonal,
    revealSquareRegion,
    replyKeepSquareRegion,
    // WP24B item 25.
    postSuccessPager: camelizePager(postSuccessPager, learnerColorOf(step)),
    // WP24C: the next turn's own staged content (see
    // `guidedStageContent`).
    stage: stageContent.stage,
    nextDisplayArrows: stageContent.displayArrows,
    turnPager: stageContent.turnPager,
    failed: stageContent.failed,
  });
}

// WP24B item C: the "try the other defense" click -- seeds the bonus
// board at the branching position with White's *other* real reply
// already played (bonusDefenseBranchFen), entirely independent of
// phase.guided's own already-recorded completion/score. Only reachable
// once the real task is actually complete. Mirrors
// app/curriculum_runner.py's `guided_bonus_start` route exactly.
export function guidedBonusStart() {
  const step = state.step;
  const config = cur.STEPS[step];
  const bonus = config ? config.bonus_defense : null;
  if (!config || !bonus) return ok({ applied: false, step });

  const playState = state.phase.play || {};
  const alt = playState.completed ? bonusDefenseReply(config, playState) : null;
  if (!alt) return ok({ applied: false, step });

  const reply = { from: alt.from, to: alt.to };
  const bonusFen = ce.applyMove(bonusDefenseBranchFen(config), reply.from, reply.to).fen;
  const bonusState = { fen: bonusFen, last_move: reply, done: false };
  state.phase = { ...state.phase, guided_bonus: bonusState };
  saveState();
  return ok({ applied: true, fen: bonusFen, lastMove: reply });
}

// WP24B item C: one move on the bonus board -- accepts any legal move
// that delivers checkmate right now ("accept equivalent mates," same
// as the real task's own final turn), and otherwise behaves exactly
// like any other wrong-task/illegal response. Never marks
// phase.guided's own completion/score. Mirrors
// app/curriculum_runner.py's `guided_bonus_move` route exactly.
export function guidedBonusMove({ from: fromSq, to: toSq, promotion }) {
  if (!fromSq || !toSq) return bad("from and to are required");
  const step = state.step;
  const config = cur.STEPS[step];
  const bonus = config ? config.bonus_defense : null;
  if (!config || !bonus) return ok({ applied: false, step });

  const bonusState = state.phase.guided_bonus;
  if (!bonusState || bonusState.done) return ok({ applied: false, step });
  const fen = bonusState.fen;

  let result;
  try {
    result = ce.applyMove(fen, fromSq, toSq, promotion || null);
  } catch (exc) {
    return { status: 409, json: { legal: false, error: String(exc.message || exc) } };
  }

  if (!result.checkmate) {
    return ok({ applied: false, wrongTask: true, message_he: bonus.wrong_message_he, fen });
  }

  const lastMove = { from: fromSq, to: toSq };
  state.phase = {
    ...state.phase,
    guided_bonus: { fen: result.fen, last_move: lastMove, done: true },
  };
  saveState();
  return ok({ applied: true, completed: true, fen: result.fen, san: result.san, message_he: bonus.success_message_he });
}

export function guidedReset({ from_run: fromRun }) {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "guided_game") return ok({ applied: false, step });

  const currentRun = typeof state.phase.run === "number" ? state.phase.run : 1;
  if (fromRun !== null && fromRun !== undefined && Number(fromRun) !== currentRun) {
    const game = state.phase.guided || {};
    return ok({ applied: false, run: currentRun, fen: game.fen });
  }

  const newRun = currentRun + 1;
  const newGame = {
    fen: config.fen, turn_index: 0, completed: false, last_move: null,
    // WP23 item 36: a full restart clears whichever branch was taken
    // and re-closes any reveal gate.
    branch: null, revealed: false,
    ...guidedSeedMarker(config),
  };
  state.phase = { ...state.phase, guided: newGame, run: newRun, hint_unlocked: true };
  saveState();
  return ok({ applied: true, run: newRun, fen: newGame.fen });
}

// WP23 item 36: "pause on the resulting board for an unscored open
// reflection... show הצגת תשובה... reveal the explanation and checker
// arrows only when clicked" -- the one action that flips the current
// turn's own `reveal_gate_prompt_he` open, never a move and never
// scored. A turn with no reveal gate at all (every pre-existing
// guided_game step) simply has nothing for this to do. Mirrors
// app/curriculum_runner.py's `guided_reveal` route exactly.
export function guidedReveal() {
  const step = state.step;
  const config = cur.STEPS[step];
  if (!config || config.kind !== "guided_game") return ok({ applied: false, step });

  const game = state.phase.guided || seedPhaseState(step).guided;
  const turnIndex = game.turn_index || 0;
  const turns = config.turns;
  if (turnIndex >= turns.length || !turns[turnIndex].reveal_gate_prompt_he) {
    return ok({ applied: false, step });
  }

  const turn = turns[turnIndex];
  const branch = game.branch !== undefined ? game.branch : null;
  const answer = (turn.reveal_gate_answer_by_branch || {})[branch] || {};
  state.phase = { ...state.phase, guided: { ...game, revealed: true } };
  saveState();

  return ok({
    applied: true,
    answerTextHe: answer.text_he || null,
    answerDiagonals: answer.diagonals || null,
    // WP23 item 36: see build_bootstrap's identical "once revealed"
    // resolution -- the answer text itself becomes the turn's own
    // displayed instruction from here on.
    instructionHe: answer.text_he || null,
  });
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
export function testerJump({ step, chapter }) {
  // WP14 item 10: "choose a chapter, then a subchapter or named
  // exercise." A cross-chapter jump switches `cur`/`storageKey`/
  // `state` and the active-chapter marker to the *target* chapter
  // first (reusing init() -- including its own retired-checkpoint
  // redirect and "load this chapter's own existing saved state if any"
  // behavior), then applies the exact same reseed this already did
  // for a same-chapter jump. The page reload the caller does next
  // re-inits fresh either way, so leaving `cur` pointed at the new
  // chapter here is never a stale/transient concern.
  if (chapter && chapter !== activeChapter) {
    // WP24B item 4: this whitelist was never extended when Chapter 4
    // shipped (WP24) -- `init()` itself (and every other chapter
    // registry below) already fully supports "chapter4"; only this
    // guard silently rejected it, so a tester-menu jump into Chapter 4
    // always failed while still navigating this far successfully.
    if (!["chapter1", "chapter2", "chapter3", "chapter4"].includes(chapter)) return bad("unknown chapter");
    init(allCurriculumData, chapter);
  }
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
  return ok({ applied: true, step, chapter: activeChapter });
}

// --- Board-preview helpers (the two /preview/api/* endpoints curriculum.js
// and board.js's play_task rendering actually call) ----------------------

export function legalMovesChess({ fen, square }) {
  return { destinations: ce.legalDestinations(fen, square) };
}

export function legalMovesDrill({ state: drillState }) {
  return { destinations: de.select(drillState, drillState.position) };
}
