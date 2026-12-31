// Routes the handful of URL patterns board.js/curriculum.js post to into
// local curriculum_runner.js function calls instead of the network --
// the only "transport" this static pilot has. No request ever leaves
// the browser; see index.html's own verification note.
import * as runner from "./curriculum_runner.js";

const SESSION_LESSON_RE = /^\/session\/\d+\/lesson\/(.+)$/;

const LESSON_HANDLERS = {
  advance: runner.advance,
  viewed: runner.markViewed,
  find: runner.findSquare,
  "drill/move": runner.drillMove,
  "drill/reset": runner.drillReset,
  "play/move": runner.playMove,
  "play/reset": runner.playReset,
  predict: runner.predict,
  explain: runner.explain,
  retry: runner.retry,
  complete: runner.complete,
  finish_session: runner.finishSession,
  "aids/unlock": runner.aidsUnlock,
  "aids/onboarding/advance": runner.aidsOnboardingAdvance,
  "tester/jump": runner.testerJump,
  // WP13: Chapter 2's new kinds/accept-types.
  inspect: runner.inspectSquare,
  preview: runner.previewBranch,
  "guided/move": runner.guidedMove,
  "guided/reset": runner.guidedReset,
  // WP23 item 36: the unscored "הצגת תשובה" reveal-gate action.
  "guided/reveal": runner.guidedReveal,
  // WP24C: continue / find / choice stages of a guided_game.
  "guided/stage": runner.guidedStage,
  // WP24B item C: the unscored "try the other defense" bonus.
  "guided/bonus_start": runner.guidedBonusStart,
  "guided/bonus_move": runner.guidedBonusMove,
  "single_choice/submit": runner.singleChoiceSubmit,
  // WP22: the new multi_select kind's own two routes.
  "multiselect/toggle": runner.multiselectToggle,
  "multiselect/submit": runner.multiselectSubmit,
};

// /session/<num>/lesson/event (the analytics beacon) is deliberately
// unrouted: curriculum.js's own sendEvent/visible-time-tracking code was
// removed entirely for this pilot (see its header comment), so nothing
// ever calls this path -- it exists here only as documentation of that
// fact, not as a dead branch something could silently hit.

// Mirrors curriculum.js's own postLesson(url, body) contract exactly:
// returns {status, json} and never throws.
export async function postLesson(url, body) {
  const sessionMatch = SESSION_LESSON_RE.exec(url);
  if (sessionMatch) {
    const handler = LESSON_HANDLERS[sessionMatch[1]];
    if (handler) {
      try {
        return handler(body || {});
      } catch (exc) {
        return { status: 500, json: { error: String((exc && exc.message) || exc) } };
      }
    }
  }
  return { status: 404, json: { error: "unknown local route: " + url } };
}

// Mirrors board.js's own postJson(url, body) contract: resolves with the
// parsed body on success, throws an Error (with `.data`) otherwise.
export async function postJson(url, body) {
  let result;
  if (url === "/preview/api/chess/legal-moves") {
    result = { status: 200, json: runner.legalMovesChess(body) };
  } else if (url === "/preview/api/drill/legal-moves") {
    result = { status: 200, json: runner.legalMovesDrill(body) };
  } else {
    result = await postLesson(url, body);
  }
  if (result.status < 200 || result.status >= 300) {
    const err = new Error(result.json.error || "request failed");
    err.data = result.json;
    throw err;
  }
  return result.json;
}
