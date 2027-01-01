/* Static-pilot port of app/static/js/curriculum.js (the WP7 real-
   curriculum lesson runner). Rendering/UI logic is unchanged from the
   original; what changed:

   - No server: `postLesson` calls local_api.js (curriculum_runner.js's
     in-browser state machine) instead of `fetch`.
   - `bootstrap`/`legend` come directly from curriculum_runner.js /
     notation_explain.js instead of a server-rendered JSON script tag.
   - Every sendEvent/visible-time-tracking call is removed: this pilot
     collects no analytics, timing, or event logs at all (the user's
     explicit scope for this build) -- only the sound-cue/UI-feedback
     logic that depended on an action's *type*, never its own logging,
     survives.
   - Asset URLs are resolved relative to this module's own location
     (via import.meta.url) instead of root-absolute "/static/..." paths,
     so the pilot works when published under a GitHub Pages subpath.
*/
import * as runner from "./curriculum_runner.js";
import * as ne from "./notation_explain.js";
import { postLesson as localPostLesson } from "./local_api.js";

(function () {
  "use strict";

  window.CHESS_TUTOR_LEGEND = ne.LEGEND;

  const bootstrap = runner.buildBootstrap();
  const attemptId = bootstrap.attemptId;
  const num = bootstrap.num;
  const step = bootstrap.step;
  const kind = bootstrap.kind;
  const content = bootstrap.content || {};
  // WP10 #15: the whole subchapter's own board orientation ("white" --
  // the pre-WP10 default -- or "black"), derived from the current
  // checkpoint alone; every renderer below threads it into board.js so
  // labels/keyboard navigation match, while every other concept
  // (selection, cues, arrows) stays keyed by algebraic square name and
  // needs no orientation awareness at all.
  const orientation = bootstrap.orientation || "white";

  const root = document.getElementById("curriculum-root");
  const staleBanner = document.getElementById("curriculum-stale-banner");

  function showStale(messageHe) {
    staleBanner.textContent =
      messageHe || "ההתקדמות המוצגת כבר אינה עדכנית. רענון הדף יציג את המצב הנכון.";
    staleBanner.hidden = false;
  }

  function showSaveError(container, messageHe) {
    let box = container.querySelector(".pilot-save-error");
    if (!box) {
      box = document.createElement("p");
      box.className = "pilot-save-error";
      box.setAttribute("role", "alert");
      container.appendChild(box);
    }
    box.textContent = messageHe;
  }

  async function postLesson(url, body) {
    return localPostLesson(url, Object.assign({ attempt_id: attemptId }, body));
  }

  function handledStale(result) {
    if (result.status === 409 && result.json && result.json.stale) {
      showStale(result.json.message_he);
      return true;
    }
    return false;
  }

  // WP8A request 3: the one small checkpoint behind "the instructional
  // sequence was viewed" -- called once, the first time a step's pager
  // reaches its last card (including immediately, for a single-bubble
  // step). Idempotent in curriculum_runner.js, so a stale/duplicate call
  // is harmless; callers still keep their own local flag to avoid
  // spamming it on every subsequent Back/Next visit to the last card.
  function markViewed(stepName) {
    postLesson("/session/" + num + "/lesson/viewed", { step: stepName }).then(function (result) {
      handledStale(result);
    });
  }

  // --- Mute control + local sound cues --------------------------------

  const MUTE_KEY = "chessTutorMuted";
  const ASSET_BASE = new URL(".", import.meta.url);
  function assetUrl(relativeToRoot) {
    return new URL(relativeToRoot, ASSET_BASE).href;
  }
  const SOUND_URLS = {
    success_chime: assetUrl("../audio/success_chime.wav"),
    move: assetUrl("../audio/move.wav"),
    capture: assetUrl("../audio/capture.wav"),
    check: assetUrl("../audio/check.wav"),
    checkmate: assetUrl("../audio/checkmate.wav"),
    corrective: assetUrl("../audio/corrective.wav"),
  };
  const audioCache = {};

  function isMuted() {
    try {
      return localStorage.getItem(MUTE_KEY) === "1";
    } catch (err) {
      return false;
    }
  }

  function setMuted(value) {
    try {
      localStorage.setItem(MUTE_KEY, value ? "1" : "0");
    } catch (err) {
      // Private browsing / storage blocked: the toggle still works for
      // this page view, it just won't be remembered next time.
    }
  }

  function playSound(name) {
    if (isMuted()) return;
    const url = SOUND_URLS[name];
    if (!url) return;
    let audio = audioCache[name];
    if (!audio) {
      audio = new Audio(url);
      audioCache[name] = audio;
    }
    try {
      audio.currentTime = 0;
      audio.play().catch(function () {});
    } catch (err) {
      // Playback can legitimately fail (autoplay policy before any
      // gesture, codec issue); scoring/progression never depends on it.
    }
  }

  // WP10 #16: a variant of playSound whose returned promise resolves
  // only once the clip has actually finished (or, so the course stays
  // playable regardless, as soon as it is clear it never will: muted,
  // no URL, a rejected/failed play() call, or a safety-net timeout for
  // a browser quirk that never fires "ended"). Used exactly where a
  // completing action is about to navigate away (location.reload()) --
  // every other playSound() call stays fire-and-forget, so an ordinary
  // non-completing move's sound is never artificially delayed.
  function playSoundToEnd(name) {
    return new Promise(function (resolve) {
      if (isMuted()) {
        resolve();
        return;
      }
      const url = SOUND_URLS[name];
      if (!url) {
        resolve();
        return;
      }
      let audio = audioCache[name];
      if (!audio) {
        audio = new Audio(url);
        audioCache[name] = audio;
      }
      let settled = false;
      function finish() {
        if (settled) return;
        settled = true;
        audio.removeEventListener("ended", finish);
        audio.removeEventListener("error", finish);
        resolve();
      }
      audio.addEventListener("ended", finish);
      audio.addEventListener("error", finish);
      try {
        audio.currentTime = 0;
        const playResult = audio.play();
        if (playResult && typeof playResult.catch === "function") playResult.catch(finish);
      } catch (err) {
        finish();
        return;
      }
      // Safety net: a corrupt file or an unusual browser quirk must
      // never hang the completion flow forever.
      setTimeout(finish, 4000);
    });
  }

  function pickMoveCue(flags) {
    flags = flags || {};
    if (flags.checkmate) return "checkmate";
    if (flags.check) return "check";
    if (flags.capture) return "capture";
    return "move";
  }

  const muteToggle = document.getElementById("lesson-mute-toggle");
  function refreshMuteToggle() {
    const muted = isMuted();
    muteToggle.setAttribute("aria-pressed", muted ? "true" : "false");
    muteToggle.textContent = muted ? "בטלו השתקת צלילים" : "השתיקו צלילים";
  }
  if (muteToggle) {
    refreshMuteToggle();
    muteToggle.addEventListener("click", function () {
      setMuted(!isMuted());
      refreshMuteToggle();
    });
  }

  // --- WP9B: progressive Hebrew reference pages (עזרים) ----------------
  // Mirrors app/static/js/curriculum.js's identical feature exactly,
  // minus every sendEvent call -- this pilot collects no analytics, the
  // same established scope every other WP7+ feature here already
  // follows (see this file's own header comment).

  // WP10 #12-14: the first-use *prompt* half ("נוסף עזר ראשון...") is
  // no longer client-injected text at all -- it is cur_mate_demo's own
  // real fifth card (see app/curriculum.py / build/curriculum_data.js),
  // so a pager showing it is simply showing its own authored content,
  // with no risk of ever clobbering a different card/question/
  // feedback's text. Only the *follow-up* ("more aids will be added"),
  // which can genuinely fire at an unpredictable moment (closing the
  // panel, from any screen), still needs its own dedicated banner --
  // see showAidsOnboardingBanner.
  const AIDS_ONBOARDING_FOLLOWUP_HE =
    "בהמשך הפרק יתווספו לכאן עזרים נוספים. תוכלו לפתוח אותם בכל שלב, גם בזמן שאלה.";

  const aidsToggle = document.getElementById("lesson-aids-toggle");
  const bootstrapAids = bootstrap.aids || { unlocked: [], onboarding: null };
  let aidsPages = bootstrapAids.unlocked.slice();
  let aidsOnboarding = bootstrapAids.onboarding;
  let aidsPanelEls = null;
  let aidsLastTrigger = null;
  let aidsPageShownDuringThisOpen = false;

  function aidById(id) {
    return aidsPages.find(function (p) {
      return p.id === id;
    });
  }

  function refreshAidsToggle() {
    if (!aidsToggle) return;
    aidsToggle.hidden = aidsPages.length === 0;
  }
  refreshAidsToggle();

  function buildAidsBoard(page) {
    const wrap = document.createElement("div");
    wrap.className = "aids-board-wrap";
    const boardDiv = document.createElement("div");
    boardDiv.className = "chess-board aids-board";
    wrap.appendChild(boardDiv);
    const B = window.ChessTutorBoard;
    // WP24B item 38: an explicit per-page override (e.g. Black at the
    // bottom, matching that page's own live exercise) -- every other
    // page leaves `page.orientation` unset and keeps the White-at-
    // bottom default `buildGrid` itself already falls back to.
    const squares = B.buildGrid(boardDiv, "דיאגרמה לעיון", page.orientation);
    const boardMap = B.parseFenBoard(page.boardFen);
    B.renderPieces(squares, boardMap);
    Object.entries(squares).forEach(function (entry) {
      entry[1].setAttribute("aria-label", B.squareAriaLabel(entry[0], boardMap));
      entry[1].tabIndex = -1;
    });
    if (page.lastMove) {
      const fromBtn = B.squareButton(squares, page.lastMove.from);
      const toBtn = B.squareButton(squares, page.lastMove.to);
      if (fromBtn) B.addCue(fromBtn, "cue-lastmove");
      if (toBtn) B.addCue(toBtn, "cue-lastmove");
    }
    // WP10: the en passant aid's own red capture ring on the empty
    // square the white pawn would land on -- shown immediately
    // whenever the page opens, not only on hover/selection (this
    // diagram has no selection at all).
    if (page.captureRingSquare) {
      const ringBtn = B.squareButton(squares, page.captureRingSquare);
      if (ringBtn) B.addCue(ringBtn, "cue-ring");
    }
    // WP18 item 5 (fixed by WP19 #8/#42): the castling pager page's own
    // king arrow, derived from curriculum_runner.js's castlingArrows.
    // `drawArrow` measures each square's live layout box
    // (getBoundingClientRect) to position the SVG -- `wrap`/`boardDiv`
    // are still detached from the document at this point (the caller
    // appends the value this function *returns*), so every square's
    // rect was zero and the arrow rendered as an invisible zero-length
    // line. Deferred one frame, by which point the caller's append has
    // already happened and layout has run. Mirrors
    // app/static/js/curriculum.js's identical fix exactly.
    // WP20 §D: a page can also hand-list red outline circles around
    // one or more occupied squares (`page.circles`), drawn in the
    // same deferred frame as the arrow(s) above. Mirrors
    // app/static/js/curriculum.js exactly.
    if (page.arrows || page.circles) {
      requestAnimationFrame(function () {
        if (page.arrows) {
          page.arrows.forEach(function (arrow, i) {
            B.drawArrow(boardDiv, squares, arrow.from, arrow.to, i > 0);
          });
        }
        if (page.circles) {
          B.drawCircles(boardDiv, squares, page.circles);
        }
      });
    }
    return wrap;
  }

  // WP10: the short, authored bullet list every reference page now
  // shows in place of a derived prose paragraph (except en passant,
  // which keeps its existing prose verbatim -- see renderAidsPage).
  function buildAidsBullets(bulletsHe) {
    const list = document.createElement("ul");
    list.className = "aids-page-bullets";
    bulletsHe.forEach(function (bulletHe) {
      const li = document.createElement("li");
      li.innerHTML = window.ChessNotation.wrapLtrTokens(bulletHe);
      list.appendChild(li);
    });
    return list;
  }

  function buildAidsPanel() {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop aids-backdrop";
    backdrop.hidden = true;

    const card = document.createElement("div");
    card.className = "modal-card aids-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "aids-panel-title");

    const headerRow = document.createElement("div");
    headerRow.className = "aids-panel-header";
    const title = document.createElement("h3");
    title.id = "aids-panel-title";
    title.textContent = "עזרים";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "secondary-button modal-close";
    closeBtn.textContent = "סגירה";
    headerRow.appendChild(title);
    headerRow.appendChild(closeBtn);

    const body = document.createElement("div");
    body.className = "aids-panel-body";

    card.appendChild(headerRow);
    card.appendChild(body);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", function (event) {
      if (event.target === backdrop) closeAidsPanel();
    });
    closeBtn.addEventListener("click", closeAidsPanel);

    return { backdrop: backdrop, body: body, closeBtn: closeBtn };
  }

  // WP11 #4: a flat list, in the catalog's own existing order -- no
  // subchapter grouping headings.
  function renderAidsIndex() {
    aidsPanelEls.body.innerHTML = "";
    const list = document.createElement("div");
    list.className = "aids-index";
    aidsPages.forEach(function (page) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "aids-index-item";
      btn.textContent = page.titleHe;
      btn.addEventListener("click", function () {
        openAidsPage(page.id);
      });
      list.appendChild(btn);
    });
    aidsPanelEls.body.appendChild(list);
  }

  function renderAidsPage(page) {
    aidsPanelEls.body.innerHTML = "";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "secondary-button aids-back";
    backBtn.textContent = "חזרה לאינדקס";
    backBtn.addEventListener("click", renderAidsIndex);
    aidsPanelEls.body.appendChild(backBtn);

    const title = document.createElement("h4");
    title.className = "aids-page-title";
    title.textContent = page.titleHe;
    aidsPanelEls.body.appendChild(title);

    if (page.kind === "board") {
      aidsPanelEls.body.appendChild(buildAidsBoard(page));
      if (page.bulletsHe) {
        aidsPanelEls.body.appendChild(buildAidsBullets(page.bulletsHe));
      } else if (page.explanationHe) {
        // en passant: preserve the existing prose verbatim.
        const explanation = document.createElement("p");
        explanation.className = "aids-page-explanation";
        explanation.innerHTML = window.ChessNotation.wrapLtrTokens(page.explanationHe);
        aidsPanelEls.body.appendChild(explanation);
      }
    } else if (page.kind === "material_table") {
      aidsPanelEls.body.appendChild(buildMaterialTable(page.materialTable));
      aidsPanelEls.body.appendChild(buildAidsBullets(page.bulletsHe));
    } else if (page.kind === "bullets") {
      // WP13: a boardless reference page ("עקרונות הפתיחה").
      aidsPanelEls.body.appendChild(buildAidsBullets(page.bulletsHe));
    } else if (page.kind === "board_pager") {
      // WP18 items 3/5: two (or more) arrow-paged screens, each the
      // actual final board of one example with its own name and short
      // explanation -- reuses the exact same pager (RTL arrows,
      // keyboard access, counter) every lesson card pager already has.
      const contentDiv = document.createElement("div");
      contentDiv.className = "aids-pager-content";
      function renderPagerPage(idx) {
        contentDiv.innerHTML = "";
        const sub = page.pages[idx];
        const name = document.createElement("h5");
        name.className = "aids-pager-name";
        name.textContent = sub.nameHe;
        contentDiv.appendChild(name);
        contentDiv.appendChild(buildAidsBoard(sub));
        if (sub.bulletsHe) contentDiv.appendChild(buildAidsBullets(sub.bulletsHe));
      }
      const pager = buildPager(
        page.pages.map(function (sub) {
          return sub.nameHe;
        }),
        { onCardChange: renderPagerPage }
      );
      pager.setSpeak(function () {}); // no bishop speech inside the aids modal
      aidsPanelEls.body.appendChild(pager);
      aidsPanelEls.body.appendChild(contentDiv);
    }

    const compulsory = aidsOnboarding === "prompted";
    if (compulsory && !aidsPageShownDuringThisOpen) {
      postLesson("/session/" + num + "/lesson/aids/onboarding/advance", {}).then(function (result) {
        if (result.json && result.json.onboarding) aidsOnboarding = result.json.onboarding;
      });
    }
    aidsPageShownDuringThisOpen = true;
  }

  function openAidsPage(aidId) {
    const page = aidById(aidId);
    if (page) renderAidsPage(page);
  }

  function openAidsPanel() {
    if (!aidsPanelEls) aidsPanelEls = buildAidsPanel();
    aidsLastTrigger = document.activeElement;
    aidsPageShownDuringThisOpen = false;
    renderAidsIndex();
    aidsPanelEls.backdrop.hidden = false;
    aidsPanelEls.closeBtn.focus();
    document.addEventListener("keydown", onAidsKeydown, true);
  }

  function closeAidsPanel() {
    if (!aidsPanelEls || aidsPanelEls.backdrop.hidden) return;
    aidsPanelEls.backdrop.hidden = true;
    document.removeEventListener("keydown", onAidsKeydown, true);
    if (aidsLastTrigger && typeof aidsLastTrigger.focus === "function") aidsLastTrigger.focus();

    if (aidsOnboarding === "acknowledged") {
      postLesson("/session/" + num + "/lesson/aids/onboarding/advance", {}).then(function (result) {
        if (result.json && result.json.onboarding) aidsOnboarding = result.json.onboarding;
      });
      // WP10 #12-14: its own dedicated banner, not the shared
      // .bishop-speech -- see showAidsOnboardingBanner's own comment.
      showAidsOnboardingBanner(AIDS_ONBOARDING_FOLLOWUP_HE);
    }
  }

  function onAidsKeydown(event) {
    if (event.key === "Escape") closeAidsPanel();
  }

  if (aidsToggle) {
    aidsToggle.addEventListener("click", function () {
      if (aidsPanelEls && !aidsPanelEls.backdrop.hidden) {
        closeAidsPanel();
      } else {
        openAidsPanel();
      }
    });
  }

  function registerAidUnlock(stepName, cardIndex) {
    postLesson("/session/" + num + "/lesson/aids/unlock", { step: stepName, card_index: cardIndex }).then(
      function (result) {
        if (!result.json || !result.json.applied || !result.json.page) return;
        if (aidById(result.json.page.id)) return;
        aidsPages.push(result.json.page);
        refreshAidsToggle();
        if (result.json.onboarding) aidsOnboarding = result.json.onboarding;
      }
    );
  }

  // WP10 #12-14: the follow-up's own dedicated, persistent element
  // (#curriculum-aids-onboarding-banner in index.html) -- never the
  // shared .bishop-speech a pager/question/feedback renderer is using
  // for its own real text (the pre-WP10 bug: "the mate conclusion, the
  // first stalemate card and a question with visible answer choices
  // can all lose their text"). See closeAidsPanel's own use of this.
  const aidsOnboardingBanner = document.getElementById("curriculum-aids-onboarding-banner");
  function showAidsOnboardingBanner(text) {
    if (!aidsOnboardingBanner) return;
    aidsOnboardingBanner.innerHTML = window.ChessNotation.wrapLtrTokens(text);
    aidsOnboardingBanner.hidden = false;
  }

  // --- WP9C item 11: online tester navigation (this static pilot only --
  // the private lab app's own curriculum.js carries none of this code). ---

  const testerMeta = bootstrap.tester || null;
  let testerFiveCount = 0;
  let testerPanelEls = null;
  let testerLastTrigger = null;
  // WP14 item 10: which chapter the menu is currently *browsing* --
  // starts on whichever chapter this session is actually in, but
  // choosing a different one here only changes what the menu shows
  // until an actual jump is made (cancel/close leaves the running
  // task, and this chapter selection, untouched).
  let testerBrowseChapterId = testerMeta ? testerMeta.activeChapter : null;

  function testerChapterData(id) {
    return (testerMeta.chapters || []).find(function (c) {
      return c.id === id;
    });
  }

  function testerSubchapterIndex(id) {
    const chapterData = testerChapterData(testerBrowseChapterId);
    return chapterData.subchapters.findIndex(function (s) {
      return s.id === id;
    });
  }

  function jumpTo(targetStep, targetChapter) {
    postLesson("/session/" + num + "/lesson/tester/jump", {
      step: targetStep,
      chapter: targetChapter || testerBrowseChapterId,
    }).then(function (result) {
      if (result.json && result.json.applied) location.reload();
    });
  }

  function buildTesterPanel() {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop aids-backdrop";
    backdrop.hidden = true;

    const card = document.createElement("div");
    card.className = "modal-card aids-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    card.setAttribute("aria-labelledby", "tester-panel-title");

    const headerRow = document.createElement("div");
    headerRow.className = "aids-panel-header";
    const title = document.createElement("h3");
    title.id = "tester-panel-title";
    title.textContent = "תפריט בודק";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "secondary-button modal-close";
    closeBtn.textContent = "סגירה";
    headerRow.appendChild(title);
    headerRow.appendChild(closeBtn);

    const body = document.createElement("div");
    body.className = "aids-panel-body";

    card.appendChild(headerRow);
    card.appendChild(body);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    backdrop.addEventListener("click", function (event) {
      if (event.target === backdrop) closeTesterMenu();
    });
    closeBtn.addEventListener("click", closeTesterMenu);

    return { backdrop: backdrop, body: body, closeBtn: closeBtn };
  }

  // WP14 item 10: "choose a chapter, then a subchapter or named
  // exercise" -- a row of chapter buttons above the existing
  // subchapter/exercise lists, which now source from whichever
  // chapter is being *browsed*, not always the running one.
  function renderChapterRow() {
    const row = document.createElement("div");
    row.className = "aids-index";
    (testerMeta.chapters || []).forEach(function (chapterEntry) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "aids-index-item";
      const isBrowsed = chapterEntry.id === testerBrowseChapterId;
      const isRunning = chapterEntry.id === testerMeta.activeChapter;
      btn.textContent = chapterEntry.titleHe + (isRunning ? " (פעיל)" : "");
      if (isBrowsed) btn.classList.add("is-explored");
      btn.addEventListener("click", function () {
        testerBrowseChapterId = chapterEntry.id;
        renderTesterMenu();
      });
      row.appendChild(btn);
    });
    return row;
  }

  function renderTesterMenu() {
    testerPanelEls.body.innerHTML = "";
    const browsingActive = testerBrowseChapterId === testerMeta.activeChapter;
    const chapterData = testerChapterData(testerBrowseChapterId);
    const currentIdx = browsingActive ? testerSubchapterIndex(testerMeta.currentSubchapterId) : -1;
    const current = browsingActive ? chapterData.subchapters[currentIdx] : null;

    const chapterHeading = document.createElement("p");
    chapterHeading.className = "aids-subchapter-title";
    chapterHeading.textContent = "פרק";
    testerPanelEls.body.appendChild(chapterHeading);
    testerPanelEls.body.appendChild(renderChapterRow());

    const currentLine = document.createElement("p");
    currentLine.className = "aids-page-explanation";
    currentLine.textContent = browsingActive
      ? "תת-פרק נוכחי: " + (current ? current.titleHe : "--")
      : "עוברים לפרק אחר -- אין מיקום נוכחי להציג.";
    testerPanelEls.body.appendChild(currentLine);

    // Prev/Next only make sense relative to a *running* position --
    // browsing a different chapter has none, so they're hidden there
    // rather than disabled-but-visible, which would wrongly imply a
    // "current" position still exists.
    if (browsingActive) {
      const navRow = document.createElement("div");
      navRow.className = "pager-nav";
      const prevBtn = document.createElement("button");
      prevBtn.type = "button";
      prevBtn.className = "secondary-button";
      prevBtn.textContent = "הקודם";
      prevBtn.disabled = currentIdx <= 0;
      prevBtn.addEventListener("click", function () {
        jumpTo(chapterData.subchapters[currentIdx - 1].firstStep);
      });
      const nextBtn = document.createElement("button");
      nextBtn.type = "button";
      nextBtn.className = "secondary-button";
      nextBtn.textContent = "הבא";
      nextBtn.disabled = currentIdx === -1 || currentIdx >= chapterData.subchapters.length - 1;
      nextBtn.addEventListener("click", function () {
        jumpTo(chapterData.subchapters[currentIdx + 1].firstStep);
      });
      navRow.appendChild(prevBtn);
      navRow.appendChild(nextBtn);
      testerPanelEls.body.appendChild(navRow);
    }

    const subHeading = document.createElement("p");
    subHeading.className = "aids-subchapter-title";
    subHeading.textContent = "תתי-פרקים";
    testerPanelEls.body.appendChild(subHeading);
    const subList = document.createElement("div");
    subList.className = "aids-index";
    chapterData.subchapters.forEach(function (sub, idx) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "aids-index-item";
      btn.textContent = sub.titleHe + (browsingActive && idx === currentIdx ? " (נוכחי)" : "");
      btn.addEventListener("click", function () {
        jumpTo(sub.firstStep);
      });
      subList.appendChild(btn);
    });
    testerPanelEls.body.appendChild(subList);

    const exHeading = document.createElement("p");
    exHeading.className = "aids-subchapter-title";
    exHeading.textContent = "תרגילים ספציפיים";
    testerPanelEls.body.appendChild(exHeading);
    const exList = document.createElement("div");
    exList.className = "aids-index";
    chapterData.exercises.forEach(function (ex) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "aids-index-item";
      btn.textContent = ex.titleHe;
      btn.addEventListener("click", function () {
        jumpTo(ex.step);
      });
      exList.appendChild(btn);
    });
    testerPanelEls.body.appendChild(exList);
  }

  function openTesterMenu() {
    if (!testerMeta) return;
    if (!testerPanelEls) testerPanelEls = buildTesterPanel();
    testerLastTrigger = document.activeElement;
    // WP14 item 10: always reopens on the chapter actually running --
    // "cancel leaves the current task intact" includes this choice.
    testerBrowseChapterId = testerMeta.activeChapter;
    renderTesterMenu();
    testerPanelEls.backdrop.hidden = false;
    testerPanelEls.closeBtn.focus();
    document.addEventListener("keydown", onTesterKeydown, true);
  }

  function closeTesterMenu() {
    if (!testerPanelEls || testerPanelEls.backdrop.hidden) return;
    testerPanelEls.backdrop.hidden = true;
    document.removeEventListener("keydown", onTesterKeydown, true);
    if (testerLastTrigger && typeof testerLastTrigger.focus === "function") testerLastTrigger.focus();
  }

  function onTesterKeydown(event) {
    if (event.key === "Escape") closeTesterMenu();
  }

  // WP9C item 11: five distinct, consecutive "5" key presses -- a held
  // key's own repeat events don't count (`event.repeat`), a modified
  // shortcut (Ctrl/Meta/Alt+5) is skipped the same way, and neither
  // resets the running count; any other *distinct* key does. No time
  // limit between presses. Entirely inert while focus is in a text
  // input, textarea, or editable content (there is none on these
  // lesson screens today, but this guards against one being added
  // later without this listener needing to change).
  function onGlobalKeydownForTester(event) {
    const target = event.target;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
      return;
    }
    if (event.repeat) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "5" || event.code === "Numpad5") {
      testerFiveCount += 1;
      if (testerFiveCount >= 5) {
        testerFiveCount = 0;
        openTesterMenu();
      }
    } else {
      testerFiveCount = 0;
    }
  }

  if (testerMeta) {
    document.addEventListener("keydown", onGlobalKeydownForTester);
  }

  // --- Shared scaffolding ----------------------------------------------

  function fitBoardSquare(colEl, wrapEl) {
    function update() {
      const w = colEl.clientWidth;
      const h = colEl.clientHeight;
      const size = Math.max(180, Math.floor(Math.min(w, h)) - 2);
      wrapEl.style.width = size + "px";
      wrapEl.style.height = size + "px";
    }
    update();
    window.addEventListener("resize", update);
    if (window.ResizeObserver) {
      new ResizeObserver(update).observe(colEl);
    }
    return update;
  }

  function buildBishopGuide() {
    const wrap = document.createElement("div");
    wrap.className = "bishop-guide";
    const img = document.createElement("img");
    img.src = assetUrl("../img/bishop.svg");
    img.alt = "";
    img.setAttribute("aria-hidden", "true");
    img.className = "bishop-avatar";
    const bubble = document.createElement("div");
    bubble.className = "bishop-bubble";
    const speech = document.createElement("p");
    speech.className = "bishop-speech";
    speech.setAttribute("role", "status");
    speech.setAttribute("aria-live", "polite");
    bubble.appendChild(speech);
    wrap.appendChild(img);
    wrap.appendChild(bubble);
    wrap.say = function (text, explanations) {
      // WP7 item 28: every bishop line is server-authored Hebrew prose
      // that can embed a bare coordinate/SAN token (e.g. "לחצו על e7")
      // -- isolate each such token in LTR so it doesn't reorder inside
      // the surrounding RTL sentence, including suffixes like +/#.
      // WP24B item 1: a token present in the step's own
      // `notationExplanations` registry (optional second argument)
      // additionally becomes clickable -- every pre-existing call site
      // that doesn't pass one keeps today's plain-isolation behavior.
      if (!text) {
        speech.innerHTML = "";
      } else if (explanations) {
        window.ChessNotation.renderExplainableText(speech, text, explanations);
      } else {
        window.ChessNotation.renderExplainableText(speech, text, content.notationExplanations);
      }
    };
    // WP8B request 5: the bishop's own bubble is the single review
    // message for a scored reflection -- a muted green fill/border when
    // both parts are correct, the default neutral one otherwise. Color
    // is supplementary to the (unchanged) explanatory text, never the
    // only signal.
    wrap.setTone = function (tone) {
      bubble.classList.toggle("is-correct", tone === "correct");
    };
    return wrap;
  }

  function buildPager(cardsHe, opts) {
    opts = opts || {};
    let idx = opts.startAtLast ? cardsHe.length - 1 : 0;

    const wrap = document.createElement("div");
    wrap.className = "lesson-pager";
    const indicator = document.createElement("p");
    indicator.className = "pager-indicator";
    const navRow = document.createElement("div");
    navRow.className = "pager-nav";
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "secondary-button pager-prev";
    prevBtn.textContent = "הקודם";
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "secondary-button pager-next";
    nextBtn.textContent = "הבא";
    navRow.appendChild(prevBtn);
    navRow.appendChild(nextBtn);
    wrap.appendChild(indicator);
    wrap.appendChild(navRow);

    let speak = null;

    function render() {
      if (speak) speak(cardsHe[idx]);
      // WP8A request 8: the whole current/total string is one isolated
      // LTR element inside the Hebrew pager (current first, total
      // second, no spaces) so it always reads left-to-right regardless
      // of the surrounding RTL panel.
      indicator.innerHTML =
        cardsHe.length > 1 ? '<bdi dir="ltr">' + (idx + 1) + "/" + cardsHe.length + "</bdi>" : "";
      prevBtn.disabled = idx === 0;
      nextBtn.disabled = idx === cardsHe.length - 1;
      if (typeof opts.onCardChange === "function") {
        opts.onCardChange(idx);
      }
      if (idx === cardsHe.length - 1 && typeof opts.onLastReached === "function") {
        opts.onLastReached();
      }
    }

    prevBtn.addEventListener("click", function () {
      if (idx > 0) {
        idx -= 1;
        render();
      }
    });
    nextBtn.addEventListener("click", function () {
      if (idx < cardsHe.length - 1) {
        idx += 1;
        render();
      }
    });

    wrap.setSpeak = function (fn) {
      speak = fn;
      render();
    };
    return wrap;
  }

  // WP24B item 25: an unscored, read-only board pager shown once a
  // guided_game's own final success message renders -- walks a
  // counterfactual alternative line frame by frame (prev/next/replay),
  // reusing `buildAidsBoard`'s exact same read-only diagram. Pure
  // client-side state: navigating it never calls the server and never
  // touches the real (solved) game board this sits below.
  function buildPostSuccessPager(pagerData, notationExplanations) {
    const frames = pagerData.frames;
    let idx = 0;

    const wrap = document.createElement("div");
    wrap.className = "post-success-pager";

    const indicator = document.createElement("p");
    indicator.className = "pager-indicator";

    const boardHost = document.createElement("div");
    boardHost.className = "post-success-pager-board";

    const caption = document.createElement("p");
    caption.className = "post-success-pager-caption";

    const navRow = document.createElement("div");
    navRow.className = "pager-nav";
    const prevBtn = document.createElement("button");
    prevBtn.type = "button";
    prevBtn.className = "secondary-button pager-prev";
    prevBtn.textContent = "הקודם";
    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "secondary-button pager-next";
    nextBtn.textContent = "הבא";
    const replayBtn = document.createElement("button");
    replayBtn.type = "button";
    replayBtn.className = "secondary-button pager-replay";
    replayBtn.textContent = "הצגה מההתחלה";
    navRow.appendChild(prevBtn);
    navRow.appendChild(nextBtn);
    navRow.appendChild(replayBtn);

    function renderFrame() {
      const frame = frames[idx];
      boardHost.innerHTML = "";
      boardHost.appendChild(
        buildAidsBoard({
          boardFen: frame.fen, lastMove: frame.lastMove, arrows: frame.arrows,
          // WP24C item 2: every frame keeps the learner's own viewpoint.
          orientation: pagerData.orientation,
        })
      );
      window.ChessNotation.renderExplainableText(caption, frame.captionHe || "", notationExplanations);
      indicator.innerHTML =
        frames.length > 1 ? '<bdi dir="ltr">' + (idx + 1) + "/" + frames.length + "</bdi>" : "";
      prevBtn.disabled = idx === 0;
      nextBtn.disabled = idx === frames.length - 1;
      replayBtn.disabled = idx === 0;
    }

    prevBtn.addEventListener("click", function () {
      if (idx > 0) {
        idx -= 1;
        renderFrame();
      }
    });
    nextBtn.addEventListener("click", function () {
      if (idx < frames.length - 1) {
        idx += 1;
        renderFrame();
      }
    });
    replayBtn.addEventListener("click", function () {
      idx = 0;
      renderFrame();
    });

    wrap.appendChild(indicator);
    wrap.appendChild(boardHost);
    wrap.appendChild(caption);
    wrap.appendChild(navRow);
    renderFrame();
    return wrap;
  }

  // WP24C item 23: shared by every free-play step that can offer it --
  // returns the painter; `actions` is the row the bonus sits above.
  function bonusDefensePainter(built, actions) {
    const B = window.ChessTutorBoard;
    // WP24B item C: an unscored "try the other defense" bonus -- the
    // offer/board/solved views all share one wrap, repainted in place
    // as the bonus state advances. Never touches `completed`/score
    // above; this is purely additive.
    let bonusDefenseEl = null;
    function paintBonusDefense(bonusContent) {
      if (!bonusDefenseEl) {
        bonusDefenseEl = document.createElement("div");
        bonusDefenseEl.className = "bonus-defense-wrap";
        built.panel.insertBefore(bonusDefenseEl, actions);
      }
      bonusDefenseEl.innerHTML = "";
      const prompt = document.createElement("p");
      prompt.className = "bonus-defense-prompt";
      window.ChessNotation.renderExplainableText(
        prompt,
        bonusContent.started ? bonusContent.instructionHe : bonusContent.promptHe,
        content.notationExplanations
      );
      bonusDefenseEl.appendChild(prompt);

      if (!bonusContent.started) {
        const startBtn = document.createElement("button");
        startBtn.type = "button";
        startBtn.className = "secondary-button";
        startBtn.textContent = "נסו את ההגנה השנייה";
        startBtn.addEventListener("click", async function () {
          startBtn.disabled = true;
          const result = await postLesson("/session/" + num + "/lesson/guided/bonus_start", {});
          if (handledStale(result)) return;
          if (result.status !== 200 || !result.json.applied) {
            startBtn.disabled = false;
            return;
          }
          paintBonusDefense({
            promptHe: bonusContent.promptHe, instructionHe: bonusContent.instructionHe,
            started: true, fen: result.json.fen, lastMove: result.json.lastMove, done: false,
          });
        });
        bonusDefenseEl.appendChild(startBtn);
        return;
      }

      if (bonusContent.done) {
        bonusDefenseEl.appendChild(
          buildAidsBoard({ boardFen: bonusContent.fen, lastMove: bonusContent.lastMove, orientation: orientation })
        );
        return;
      }

      // One interactive move, no reply/hints/targets -- the bonus
      // task is always exactly one ply (find the mate right now).
      const boardWrap = document.createElement("div");
      boardWrap.className = "chess-board bonus-defense-board";
      bonusDefenseEl.appendChild(boardWrap);
      const bonusSquares = B.buildGrid(boardWrap, "לוח הגנה שנייה", orientation);
      let bonusFen = bonusContent.fen;
      let bonusSelected = null;
      let bonusDone = false;
      const bonusFeedback = document.createElement("p");
      bonusFeedback.className = "lesson-task-feedback";
      bonusFeedback.setAttribute("role", "status");
      bonusFeedback.setAttribute("aria-live", "polite");

      function bonusRender() {
        B.renderPieces(bonusSquares, B.parseFenBoard(bonusFen));
        Object.values(bonusSquares).forEach(function (btn) {
          btn.querySelectorAll(".cue").forEach(function (c) {
            c.remove();
          });
          btn.classList.remove("is-selected");
        });
        if (bonusContent.lastMove) {
          const fromBtn = B.squareButton(bonusSquares, bonusContent.lastMove.from);
          const toBtn = B.squareButton(bonusSquares, bonusContent.lastMove.to);
          if (fromBtn) B.addCue(fromBtn, "cue-lastmove");
          if (toBtn) B.addCue(toBtn, "cue-lastmove");
        }
      }
      bonusRender();

      function bonusDeselect() {
        if (bonusSelected) B.squareButton(bonusSquares, bonusSelected).classList.remove("is-selected");
        bonusSelected = null;
      }

      async function submitBonusMove(fromSq, toSq) {
        const result = await postLesson("/session/" + num + "/lesson/guided/bonus_move", { from: fromSq, to: toSq });
        if (handledStale(result)) return;
        if (result.status === 409 && result.json && result.json.legal === false) {
          bonusFeedback.textContent = "זה לא מהלך חוקי כאן -- נסו שוב.";
          playSound("corrective");
          return;
        }
        if (result.status !== 200) {
          showSaveError(bonusDefenseEl, "שמירת המהלך נכשלה. נסו שוב.");
          return;
        }
        const body = result.json;
        if (body.wrongTask) {
          window.ChessNotation.renderExplainableText(bonusFeedback, body.message_he || "", content.notationExplanations);
          playSound("corrective");
          bonusFen = body.fen;
          bonusRender();
          return;
        }
        bonusFen = body.fen;
        bonusContent.lastMove = { from: fromSq, to: toSq };
        bonusDone = true;
        bonusRender();
        playSound("success_chime");
        window.ChessNotation.renderExplainableText(bonusFeedback, body.message_he || "", content.notationExplanations);
      }

      boardWrap.addEventListener("click", function (event) {
        if (bonusDone) return;
        const btn = event.target.closest(".square");
        if (!btn) return;
        const square = btn.dataset.square;
        if (square === bonusSelected) {
          bonusDeselect();
          return;
        }
        const piece = B.parseFenBoard(bonusFen)[square];
        const turn = B.sideToMove(bonusFen);
        if (piece && piece.color === turn) {
          if (bonusSelected) B.squareButton(bonusSquares, bonusSelected).classList.remove("is-selected");
          bonusSelected = square;
          B.squareButton(bonusSquares, bonusSelected).classList.add("is-selected");
          return;
        }
        if (bonusSelected) {
          const from = bonusSelected;
          bonusDeselect();
          submitBonusMove(from, square);
        }
      });

      bonusDefenseEl.appendChild(bonusFeedback);
    }
    return paintBonusDefense;
  }

  function primaryButton(label) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "primary-button";
    btn.textContent = label;
    return btn;
  }

  function buildLessonLayout(boardClass) {
    const layoutEl = document.createElement("div");
    layoutEl.className = "lesson-layout";

    const boardCol = document.createElement("div");
    boardCol.className = "lesson-board-col";
    const boardWrap = document.createElement("div");
    boardWrap.className = "lesson-board-wrap";
    const boardDiv = document.createElement("div");
    boardDiv.className = boardClass;
    boardWrap.appendChild(boardDiv);
    boardCol.appendChild(boardWrap);

    const messageEl = document.createElement("p");
    messageEl.className = "lesson-board-message";
    messageEl.setAttribute("role", "status");
    messageEl.setAttribute("aria-live", "polite");
    boardCol.appendChild(messageEl);

    const panelEl = document.createElement("div");
    panelEl.className = "lesson-panel";
    // WP11 #5: "1/5".."5/5" for the practice subchapter's five scored
    // items -- distinct from any instruction-card pager.
    if (bootstrap.practiceProgress) {
      const progress = document.createElement("p");
      progress.className = "practice-progress";
      progress.innerHTML =
        "תרגיל " +
        '<bdi dir="ltr">' +
        bootstrap.practiceProgress.index +
        "/" +
        bootstrap.practiceProgress.total +
        "</bdi>";
      panelEl.appendChild(progress);
    }
    const bishop = buildBishopGuide();
    panelEl.appendChild(bishop);

    layoutEl.appendChild(boardCol);
    layoutEl.appendChild(panelEl);

    const refitBoard = fitBoardSquare(boardCol, boardWrap);

    const sideEl = document.createElement("p");
    const historyEl = document.createElement("ol");

    return {
      layout: layoutEl, boardDiv: boardDiv, panel: panelEl, bishop: bishop,
      sideEl: sideEl, historyEl: historyEl, messageEl: messageEl, refitBoard: refitBoard,
    };
  }

  function lessonActions() {
    const actions = document.createElement("div");
    actions.className = "lesson-actions";
    return actions;
  }

  // WP8B request 7: a semantic, two-column Hebrew piece-value table --
  // each piece's existing SVG and a row of small decorative pips are
  // purely illustrative (aria-hidden) so assistive technology reads each
  // piece's name and value exactly once, not three times over.
  //
  // WP9A item 6: the `<td>` itself keeps native table-cell display (a
  // previous version set `display: flex` directly on the cell, which
  // overrides its table-cell box and breaks row alignment between the
  // two columns -- see css/board.css). Icon/text and value/pips
  // alignment is done by an inner inline-flex wrapper instead.
  function buildMaterialTable(rows) {
    const table = document.createElement("table");
    table.className = "material-table";
    const thead = document.createElement("thead");
    const headRow = document.createElement("tr");
    const pieceHeader = document.createElement("th");
    pieceHeader.scope = "col";
    pieceHeader.textContent = "כלי";
    const valueHeader = document.createElement("th");
    valueHeader.scope = "col";
    valueHeader.textContent = "נקודות";
    headRow.appendChild(pieceHeader);
    headRow.appendChild(valueHeader);
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement("tbody");
    rows.forEach(function (row) {
      const tr = document.createElement("tr");

      const pieceCell = document.createElement("td");
      pieceCell.className = "material-piece-cell";
      const pieceInner = document.createElement("span");
      pieceInner.className = "material-piece-inner";
      const icon = document.createElement("img");
      icon.src = assetUrl("../img/pieces/w" + row.piece + ".svg");
      icon.alt = "";
      icon.setAttribute("aria-hidden", "true");
      icon.className = "material-piece-icon";
      pieceInner.appendChild(icon);
      pieceInner.appendChild(document.createTextNode(row.label_he));
      pieceCell.appendChild(pieceInner);
      tr.appendChild(pieceCell);

      const valueCell = document.createElement("td");
      valueCell.className = "material-value-cell";
      const valueInner = document.createElement("span");
      valueInner.className = "material-value-inner";
      valueInner.appendChild(document.createTextNode(String(row.value)));
      const pips = document.createElement("span");
      pips.className = "material-pips";
      pips.setAttribute("aria-hidden", "true");
      for (let i = 0; i < row.value; i++) {
        const pip = document.createElement("span");
        pip.className = "material-pip";
        pips.appendChild(pip);
      }
      valueInner.appendChild(pips);
      valueCell.appendChild(valueInner);
      tr.appendChild(valueCell);

      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    return table;
  }

  async function advanceOrShowError(panelEl, btn) {
    btn.disabled = true;
    const result = await postLesson("/session/" + num + "/lesson/advance", { from_step: step });
    if (handledStale(result)) return;
    if (result.status !== 200) {
      showSaveError(panelEl, "שמירת ההתקדמות נכשלה. נסו שוב.");
      btn.disabled = false;
      return;
    }
    location.reload();
  }

  // --- Step renderers ------------------------------------------------------

  function renderIntro(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();

    const B = window.ChessTutorBoard;
    // WP13: a worked-example replay (or a static highlight-only card)
    // needs a different board per card index -- see
    // app/static/js/curriculum.js's identical comment.
    let introSquares = null;
    function paintIntroBoard(idx) {
      if (!introSquares) return;
      const fen = (content.cardBoardFens && content.cardBoardFens[String(idx)]) || content.boardFen;
      const lastMove = (content.cardLastMoves && content.cardLastMoves[String(idx)]) || content.lastMove;
      Object.values(introSquares).forEach(function (btn) {
        btn.querySelectorAll(".cue").forEach(function (c) {
          c.remove();
        });
        btn.classList.remove("is-selected");
      });
      B.renderPieces(introSquares, B.parseFenBoard(fen));
      if (lastMove) {
        const fromBtn = B.squareButton(introSquares, lastMove.from);
        const toBtn = B.squareButton(introSquares, lastMove.to);
        if (fromBtn) B.addCue(fromBtn, "cue-lastmove");
        if (toBtn) B.addCue(toBtn, "cue-lastmove");
      }
      (content.highlightSquares || []).forEach(function (sq) {
        const btn = B.squareButton(introSquares, sq);
        if (btn) B.addCue(btn, "cue-highlight");
      });
      // WP14 items 17-19: a per-card attack arrow, cleared the instant
      // a different card is shown.
      B.clearArrow(built.boardDiv);
      const revealDiagonal = content.cardRevealDiagonals && content.cardRevealDiagonals[String(idx)];
      if (revealDiagonal) {
        B.drawArrow(built.boardDiv, introSquares, revealDiagonal.from, revealDiagonal.to);
      }
    }

    if (content.cardBoardFens || content.highlightSquares) {
      introSquares = B.buildGrid(built.boardDiv, "לוח משחק", orientation);
      paintIntroBoard(0);
    } else if (content.boardFen) {
      window.ChessTutorBoard.initChess(built.boardDiv, {
        initialFen: content.boardFen,
        sideEl: built.sideEl,
        historyEl: built.historyEl,
        messageEl: built.messageEl,
        lastMove: content.lastMove,
        orientation: orientation,
      }).lock();
    }

    // WP23 item 26 (and a latent WP22-era gap this also fixes, e.g.
    // STEP_BLUNDER_OUTRO's own `reveal_diagonal`): an unconditional
    // reveal -- not gated by a find-task or any per-card index, shown
    // for the whole step -- works for either board-building path above
    // via a plain DOM lookup (both populate `.square[data-square]`).
    function allDomSquares() {
      const map = {};
      built.boardDiv.querySelectorAll(".square[data-square]").forEach(function (btn) {
        map[btn.dataset.square] = btn;
      });
      return map;
    }
    if (content.revealDiagonal) {
      B.drawArrow(built.boardDiv, allDomSquares(), content.revealDiagonal.from, content.revealDiagonal.to, true);
    }
    (content.revealDiagonals || []).forEach(function (d) {
      B.drawArrow(built.boardDiv, allDomSquares(), d.from, d.to, true);
    });

    const hasFindSquare = "found" in content;
    let alreadyFound = hasFindSquare && !!content.found;
    // WP8A request 3: "המשך לשלב הבא" additionally requires every
    // required bubble to have been displayed, in order -- `content.found`
    // alone (the old rule) let a find-square intro's button appear the
    // instant it was correct, and a plain reading-only intro's button was
    // never hidden at all. `alreadyFound` is kept as a defensive fallback
    // for state that somehow has `found` without `viewed`.
    let viewed = !!content.viewed || alreadyFound;
    let viewedSent = viewed;
    let findUnlocked = viewed;

    const taskFeedback = document.createElement("p");
    taskFeedback.className = "lesson-task-feedback";
    taskFeedback.setAttribute("role", "status");
    taskFeedback.setAttribute("aria-live", "polite");
    if (alreadyFound) window.ChessNotation.renderExplainableText(taskFeedback, content.foundMessageHe, content.notationExplanations);

    const actions = lessonActions();
    const continueBtn = primaryButton("המשך לשלב הבא");
    function updateContinueVisibility() {
      continueBtn.hidden = !viewed || (hasFindSquare && !alreadyFound);
    }
    updateContinueVisibility();
    continueBtn.addEventListener("click", function () {
      advanceOrShowError(built.panel, continueBtn);
    });
    actions.appendChild(continueBtn);

    let demoMarkEl = null;
    function clearDemoMark() {
      if (demoMarkEl) {
        demoMarkEl.remove();
        demoMarkEl = null;
      }
    }
    function showDemoMark(square) {
      clearDemoMark();
      const btn = built.boardDiv.querySelector('.square[data-square="' + square + '"]');
      if (!btn) return;
      const cue = document.createElement("span");
      cue.className = "cue cue-demo";
      btn.appendChild(cue);
      demoMarkEl = cue;
    }

    // WP10 #1-2: a visual-only sample of a piece already on the board
    // (e.g. the white king shown beneath the bishop's bubble on the
    // "find the king" card) -- shown only while its own card index is
    // on screen, never a click target; only choosing a board square
    // answers the question. Mirrors the demo-mark mechanic above.
    let samplePieceEl = null;
    function clearSamplePiece() {
      if (samplePieceEl) {
        samplePieceEl.remove();
        samplePieceEl = null;
      }
    }
    function showSamplePiece() {
      clearSamplePiece();
      const wrap = document.createElement("div");
      wrap.className = "sample-piece";
      const img = document.createElement("img");
      img.src = window.ChessTutorBoard.pieceImageUrl(content.samplePiece.color, content.samplePiece.type);
      img.alt = content.samplePieceAltHe || "";
      wrap.appendChild(img);
      // Directly beneath the bishop's bubble -- inserted right after
      // it in the DOM regardless of what else has already been
      // appended to the panel by this point.
      built.panel.insertBefore(wrap, built.bishop.nextSibling);
      samplePieceEl = wrap;
    }

    // WP9A item 9: an intro step can promise a hint with no board task
    // of its own -- shown the same way a drill/play_task's hint
    // already is, present for the whole step by default.
    // WP15 item 1: built *before* the pager below so its own
    // onCardChange can gate visibility by card index -- mirrors
    // app/static/js/curriculum.js's identical restructuring.
    let hintBtn = null;
    let hintText = null;
    let hintRevealed = false;
    function updateHintVisibility(idx) {
      if (!hintBtn) return;
      const gated = content.hintActiveCardIndex !== undefined && content.hintActiveCardIndex !== null;
      const active = !gated || idx === content.hintActiveCardIndex;
      hintBtn.hidden = !active;
      hintText.hidden = !active || !hintRevealed;
    }
    if (content.hintHe) {
      hintBtn = document.createElement("button");
      hintBtn.type = "button";
      hintBtn.className = "secondary-button";
      hintBtn.textContent = "רמז";
      hintText = document.createElement("p");
      hintText.className = "lesson-hint-text";
      hintText.hidden = true;
      window.ChessNotation.renderExplainableText(hintText, content.hintHe, content.notationExplanations);
      hintBtn.addEventListener("click", function () {
        hintRevealed = true;
        hintText.hidden = false;
        hintBtn.disabled = true;
      });
    }

    const pager = buildPager(content.cardsHe, {
      startAtLast: viewed,
      onCardChange: function (idx) {
        registerAidUnlock(step, idx);
        paintIntroBoard(idx);
        updateHintVisibility(idx);
        if (content.samplePiece) {
          if (idx === content.samplePieceCardIndex) showSamplePiece();
          else clearSamplePiece();
        }
        if (content.demoSquare) {
          if (idx === content.demoSquareCardIndex) showDemoMark(content.demoSquare);
          else clearDemoMark();
        }
        // WP23B §C.1: mirrors app/static/js/curriculum.js's identical
        // comment exactly -- a latent gap this also fixes.
        if (content.cardRevealDiagonals && !introSquares) {
          B.clearArrow(built.boardDiv);
          const diagonal = content.cardRevealDiagonals[String(idx)];
          if (diagonal) B.drawArrow(built.boardDiv, allDomSquares(), diagonal.from, diagonal.to);
        }
      },
      onLastReached: function () {
        findUnlocked = true;
        viewed = true;
        updateContinueVisibility();
        if (!viewedSent) {
          viewedSent = true;
          markViewed(step);
        }
      },
    });
    pager.setSpeak(function (text) {
      built.bishop.say(text, content.notationExplanations);
    });

    // WP8B request 7: directly beneath the bishop's speech, throughout
    // the whole step (not toggled per-card like the demo mark above).
    if (content.materialTable) {
      built.panel.appendChild(buildMaterialTable(content.materialTable));
    }

    // WP9A item 10: the pager sits above the bishop's bubble, in a
    // stable top band of the panel -- its position never depends on
    // what else the step renders below it (a table, a hint, a bottom
    // action).
    built.panel.insertBefore(pager, built.bishop);

    if (hintBtn) {
      built.panel.appendChild(hintBtn);
      built.panel.appendChild(hintText);
    }

    built.panel.appendChild(taskFeedback);
    built.panel.appendChild(actions);

    if (hasFindSquare) {
      function domSquares() {
        const map = {};
        built.boardDiv.querySelectorAll(".square[data-square]").forEach(function (btn) {
          map[btn.dataset.square] = btn;
        });
        return map;
      }
      function showFoundRevealDiagonal(diagonal) {
        if (diagonal) {
          B.drawArrow(built.boardDiv, domSquares(), diagonal.from, diagonal.to);
        }
      }
      // WP22 §G item 1: a plural sibling of the singular reveal above.
      function showFoundRevealDiagonals(diagonals) {
        (diagonals || []).forEach(function (d, idx) {
          B.drawArrow(built.boardDiv, domSquares(), d.from, d.to, idx > 0);
        });
      }
      // WP24 §G item 1: the rule-of-the-square overlay, same once-found
      // gating as the arrow reveals above.
      function showFoundRevealSquareRegion(region) {
        if (region) {
          B.drawSquareRegion(built.boardDiv, domSquares(), region.from, region.to);
        }
      }
      function submitFind(square) {
        if (!findUnlocked || alreadyFound || !square) return;
        postLesson("/session/" + num + "/lesson/find", { square: square }).then(function (result) {
          if (handledStale(result)) return;
          if (result.status !== 200) {
            showSaveError(built.panel, "שמירת הניסיון נכשלה. נסו שוב.");
            return;
          }
          window.ChessNotation.renderExplainableText(taskFeedback, result.json.message_he, content.notationExplanations);
          if (result.json.correct && !alreadyFound) {
            alreadyFound = true;
            updateContinueVisibility();
            // WP22 §I item 2: a whole-file click target has no single
            // "the" square to mark -- highlight every square of the
            // found file instead of just the one actually clicked.
            if (content.findFile) {
              Object.keys(domSquares())
                .filter(function (sq) {
                  return sq[0] === content.findFile;
                })
                .forEach(function (sq) {
                  const fileBtn = built.boardDiv.querySelector('.square[data-square="' + sq + '"]');
                  if (fileBtn) fileBtn.classList.add("is-selected");
                });
            } else {
              const btn = built.boardDiv.querySelector('.square[data-square="' + square + '"]');
              if (btn) btn.classList.add("is-selected", "square-success-flash");
            }
            if (content.foundSound) playSound(content.foundSound);
            // WP13: the live response carries its own reveal data.
            showFoundRevealDiagonal(result.json.found_reveal_diagonal);
            showFoundRevealDiagonals(result.json.found_reveal_diagonals);
            showFoundRevealSquareRegion(result.json.found_reveal_square_region);
          } else if (!result.json.correct) {
            playSound("corrective");
          }
        });
      }
      if (alreadyFound && content.findSquare) {
        const foundBtn = built.boardDiv.querySelector('.square[data-square="' + content.findSquare + '"]');
        if (foundBtn) foundBtn.classList.add("is-selected");
        showFoundRevealDiagonal(content.foundRevealDiagonal);
        showFoundRevealDiagonals(content.foundRevealDiagonals);
        showFoundRevealSquareRegion(content.foundRevealSquareRegion);
      } else if (alreadyFound && content.findFile) {
        Object.keys(domSquares())
          .filter(function (sq) {
            return sq[0] === content.findFile;
          })
          .forEach(function (sq) {
            const fileBtn = built.boardDiv.querySelector('.square[data-square="' + sq + '"]');
            if (fileBtn) fileBtn.classList.add("is-selected");
          });
        showFoundRevealDiagonal(content.foundRevealDiagonal);
        showFoundRevealDiagonals(content.foundRevealDiagonals);
        showFoundRevealSquareRegion(content.foundRevealSquareRegion);
      }
      built.boardDiv.addEventListener("click", function (event) {
        const btn = event.target.closest(".square");
        if (btn) submitFind(btn.dataset.square);
      });
      built.boardDiv.addEventListener("keydown", function (event) {
        if (event.key !== "Enter" && event.key !== " ") return;
        const btn = event.target.closest(".square");
        if (btn) submitFind(btn.dataset.square);
      });
    }

    root.appendChild(built.layout);
    built.refitBoard();
  }

  function renderDrill(root) {
    const built = buildLessonLayout("drill-board");
    root.appendChild(built.layout);
    built.refitBoard();

    const hasProgress =
      content.state.history.length > 1 || content.state.illegal_attempts > 0 || content.state.reached;
    // WP8A request 3: `content.viewed` (curriculum_runner.js's own small
    // checkpoint) is the authoritative "already unlocked" signal --
    // `hasProgress` is kept only as a defensive fallback. Once true, the
    // drill starts fully playable and the pager jumps straight to the
    // last card -- "a successful replay starts immediately on the
    // playable card," and resuming never re-locks an already-unlocked
    // exercise.
    const alreadyUnlocked = !!content.viewed || hasProgress;
    let viewedSent = !!content.viewed;

    // Built before the pager (not after, as in the upstream Flask app's
    // original ordering): when `alreadyUnlocked` is true, `buildPager`'s
    // own `setSpeak()` call below renders synchronously at the last card
    // and fires `onLastReached` immediately -- a `const drillInstance`
    // declared further down would still be in its temporal dead zone at
    // that point and throw. Harmless-looking reorder, no behavior change
    // otherwise: nothing here reads the pager or anything built after it.
    const drillInstance = window.ChessTutorBoard.initDrill(built.boardDiv, {
      fixture: step,
      initialState: content.state,
      messageEl: built.messageEl,
      moveUrl: "/session/" + num + "/lesson/drill/move",
      moveExtra: function () {
        return { attempt_id: attemptId };
      },
      orientation: orientation,
    });
    if (!alreadyUnlocked) drillInstance.lock();

    // WP11 #1-2: "מהלכים שבוצעו" is now hidden entirely during reading
    // and selection-only preview, revealed (at zero) the instant the
    // drill becomes genuinely playable -- built *before* the pager for
    // the same temporal-dead-zone reason `drillInstance` above is.
    const moveCounter = document.createElement("div");
    moveCounter.className = "lesson-move-counter";
    moveCounter.setAttribute("role", "status");
    moveCounter.setAttribute("aria-live", "polite");
    moveCounter.hidden = !alreadyUnlocked;
    // Two separate rows, each with its own trailing "label: value"
    // glued together via a single non-breaking span (see board.css's
    // `.nowrap-tail`) so a digit can never land alone on its own line.
    function renderLabelValueRow(rowEl, labelHe, value) {
      rowEl.innerHTML = "";
      const words = labelHe.split(" ");
      const lastWord = words.pop();
      if (words.length) rowEl.appendChild(document.createTextNode(words.join(" ") + " "));
      const tail = document.createElement("span");
      tail.className = "nowrap-tail";
      tail.innerHTML = lastWord + "&nbsp;" + '<bdi dir="ltr">' + value + "</bdi>";
      rowEl.appendChild(tail);
    }
    const moveCountRow = document.createElement("p");
    moveCountRow.className = "lesson-move-counter-row";
    const minMovesRow = document.createElement("p");
    minMovesRow.className = "lesson-move-counter-row";
    minMovesRow.hidden = true;
    const retryNudgeRow = document.createElement("p");
    retryNudgeRow.className = "lesson-move-counter-row lesson-move-counter-retry";
    retryNudgeRow.hidden = true;
    retryNudgeRow.textContent = "נסו שוב והגיעו במספר מהלכים נמוך יותר!";
    moveCounter.appendChild(moveCountRow);
    moveCounter.appendChild(minMovesRow);
    moveCounter.appendChild(retryNudgeRow);
    function renderMoveCounter(moveCount, reached, minMoves) {
      renderLabelValueRow(moveCountRow, "מהלכים שבוצעו:", moveCount);
      const showMin = reached && typeof minMoves === "number";
      minMovesRow.hidden = !showMin;
      if (showMin) renderLabelValueRow(minMovesRow, "מספר מהלכים מינימלי אפשרי:", minMoves);
      retryNudgeRow.hidden = !(showMin && moveCount > minMoves);
    }
    renderMoveCounter(content.moveCount || 0, content.state.reached, content.minMoves);

    const pager = buildPager(content.cardsHe, {
      startAtLast: alreadyUnlocked,
      onCardChange: function (idx) {
        // WP8A request 1: the card that explicitly invites inspecting
        // legal moves unlocks selection-only preview immediately, before
        // the drill becomes fully playable on the final card. Never
        // downgrades an already-(preview-or-fully-)unlocked drill.
        if (alreadyUnlocked) return;
        if (content.previewCardIndex !== undefined && content.previewCardIndex !== null) {
          if (idx === content.previewCardIndex) drillInstance.previewUnlock();
        }
      },
      onLastReached: function () {
        drillInstance.unlock();
        // WP11 #1-2: "show zero as soon as the task becomes playable"
        // -- a no-op once already unlocked (resume/replay), the one
        // real reveal on a genuine first entry.
        moveCounter.hidden = false;
        if (!viewedSent) {
          viewedSent = true;
          markViewed(step);
        }
      },
    });
    pager.setSpeak(function (text) {
      built.bishop.say(text, content.notationExplanations);
    });
    // WP9A item 10: see renderIntro's identical comment.
    built.panel.insertBefore(pager, built.bishop);

    // WP10 #3: unavailable until the learner deliberately restarts
    // this exercise at least once (`content.hintUnlocked`, set only by
    // a successful drill/reset) -- hidden entirely rather than merely
    // disabled, so "the hint button is unavailable" is literal.
    const hintBtn = document.createElement("button");
    hintBtn.type = "button";
    hintBtn.className = "secondary-button";
    hintBtn.textContent = "רמז";
    hintBtn.hidden = !content.hintUnlocked;
    const hintText = document.createElement("p");
    hintText.className = "lesson-hint-text";
    hintText.hidden = true;
    window.ChessNotation.renderExplainableText(hintText, content.hintHe || "", content.notationExplanations);
    hintBtn.addEventListener("click", function () {
      hintText.hidden = false;
      hintBtn.disabled = true;
    });
    built.panel.appendChild(hintBtn);
    built.panel.appendChild(hintText);

    // WP10 #4/WP11 #1-2: built above (before the pager) -- only
    // appended here, at its established position in the panel.
    built.panel.appendChild(moveCounter);

    const taskFeedback = document.createElement("p");
    taskFeedback.className = "lesson-task-feedback";
    taskFeedback.setAttribute("role", "status");
    taskFeedback.setAttribute("aria-live", "polite");
    built.panel.appendChild(taskFeedback);

    const actions = lessonActions();

    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "secondary-button";
    function updateResetLabel(reached) {
      resetBtn.textContent = reached ? "תרגלו שוב" : "התחילו מחדש";
    }
    updateResetLabel(content.state.reached);
    let currentRun = typeof content.run === "number" ? content.run : 1;
    resetBtn.addEventListener("click", async function () {
      resetBtn.disabled = true;
      const result = await postLesson("/session/" + num + "/lesson/drill/reset", { from_run: currentRun });
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(built.panel, "האיפוס נכשל. נסו שוב.");
        resetBtn.disabled = false;
        return;
      }
      location.reload();
    });

    const continueBtn = primaryButton("המשך לשלב הבא");
    continueBtn.hidden = !content.state.reached;
    continueBtn.addEventListener("click", function () {
      advanceOrShowError(built.panel, continueBtn);
    });

    actions.appendChild(resetBtn);
    actions.appendChild(continueBtn);
    built.panel.appendChild(actions);
    let suppressMoveCue = false;
    // WP10 #4: the minimum is revealed by the server only on the
    // response that actually reaches the target (see drillMove's own
    // `min_moves`) -- never present in `content.minMoves` before then.
    let revealedMinMoves = content.minMoves;
    drillInstance.onAction(function (action) {
      if (action.type === "legal_move") {
        suppressMoveCue = false;
        setTimeout(function () {
          if (!suppressMoveCue) playSound(action.cue || "move");
        }, 0);
      }
      if (action.type === "target_reached") {
        suppressMoveCue = true;
        continueBtn.hidden = false;
        updateResetLabel(true);
        playSound(action.cue || "success_chime");
        if (typeof action.min_moves === "number") revealedMinMoves = action.min_moves;
      }
      if (action.type === "legal_move" || action.type === "target_reached") {
        const state = drillInstance.getState();
        renderMoveCounter(state.history.length - 1, state.reached, revealedMinMoves);
      }
      if (action.type === "illegal_attempt") {
        playSound(action.cue || "corrective");
      }
      if (action.type === "wrong_task") {
        window.ChessNotation.renderExplainableText(taskFeedback, action.message_he || "", content.notationExplanations);
        playSound(action.cue || "corrective");
      }
    });
  }

  function renderPredict(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();
    window.ChessTutorBoard.initChess(built.boardDiv, {
      initialFen: content.fen,
      sideEl: built.sideEl,
      historyEl: built.historyEl,
      messageEl: built.messageEl,
      lastMove: content.lastMove,
      orientation: orientation,
    }).lock();
    built.bishop.say(content.promptHe, content.notationExplanations);
    // WP23 item 7: an unscored context ring (e.g. "that's the queen
    // we're asking about"), shown unconditionally -- not an answer, so
    // never gated.
    if (content.circleSquare) {
      const shim = {};
      shim[content.circleSquare] = built.boardDiv.querySelector('.square[data-square="' + content.circleSquare + '"]');
      window.ChessTutorBoard.drawCircles(built.boardDiv, shim, [content.circleSquare]);
    }

    let chosen = null;
    const optionsDiv = document.createElement("div");
    optionsDiv.className = "pilot-options";
    content.options.forEach(function (opt) {
      const btn = document.createElement("button");
      btn.type = "button";
      window.ChessNotation.renderExplainableText(btn, opt.label_he, content.notationExplanations);
      btn.addEventListener("click", function () {
        chosen = opt.id;
        Array.from(optionsDiv.children).forEach(function (b) {
          b.classList.remove("option-chosen");
        });
        btn.classList.add("option-chosen");
      });
      optionsDiv.appendChild(btn);
    });
    built.panel.appendChild(optionsDiv);

    const submitBtn = primaryButton("שלחו תשובה");
    submitBtn.addEventListener("click", async function () {
      if (!chosen) return;
      submitBtn.disabled = true;
      const result = await postLesson("/session/" + num + "/lesson/predict", { option_id: chosen });
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(built.panel, "שליחת התשובה נכשלה. נסו שוב.");
        submitBtn.disabled = false;
        return;
      }
      location.reload();
    });
    built.panel.appendChild(submitBtn);
  }

  function renderExplain(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();
    window.ChessTutorBoard.initChess(built.boardDiv, {
      initialFen: content.fen,
      sideEl: built.sideEl,
      historyEl: built.historyEl,
      messageEl: built.messageEl,
      lastMove: content.lastMove,
      orientation: orientation,
    }).lock();
    built.bishop.say(content.promptHe, content.notationExplanations);
    // WP23 item 7: see renderPredict's identical comment.
    if (content.circleSquare) {
      const shim = {};
      shim[content.circleSquare] = built.boardDiv.querySelector('.square[data-square="' + content.circleSquare + '"]');
      window.ChessTutorBoard.drawCircles(built.boardDiv, shim, [content.circleSquare]);
    }

    const chosenNote = document.createElement("p");
    chosenNote.className = "pilot-move-note";
    chosenNote.appendChild(document.createTextNode("התשובה שנבחרה: "));
    const targetSpan = document.createElement("span");
    // WP8B request 4: the resolved Hebrew label (curriculum_runner.js's
    // own lookup against the original prediction options), not the
    // internal ID -- falls back to the raw value only if somehow no
    // label was resolved.
    const chosenLabel =
      content.chosenTargetLabel !== undefined && content.chosenTargetLabel !== null
        ? content.chosenTargetLabel
        : content.chosenTarget;
    window.ChessNotation.renderExplainableText(targetSpan, String(chosenLabel), content.notationExplanations);
    chosenNote.appendChild(targetSpan);
    built.panel.appendChild(chosenNote);

    let chosen = null;
    const optionsDiv = document.createElement("div");
    optionsDiv.className = "pilot-options";
    content.options.forEach(function (opt) {
      const btn = document.createElement("button");
      btn.type = "button";
      window.ChessNotation.renderExplainableText(btn, opt.text_he, content.notationExplanations);
      btn.addEventListener("click", function () {
        chosen = opt.id;
        Array.from(optionsDiv.children).forEach(function (b) {
          b.classList.remove("option-chosen");
        });
        btn.classList.add("option-chosen");
      });
      optionsDiv.appendChild(btn);
    });
    built.panel.appendChild(optionsDiv);

    const submitBtn = primaryButton("שלחו תשובה");
    submitBtn.addEventListener("click", async function () {
      if (!chosen) return;
      submitBtn.disabled = true;
      const result = await postLesson("/session/" + num + "/lesson/explain", { option_id: chosen });
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(built.panel, "שליחת התשובה נכשלה. נסו שוב.");
        submitBtn.disabled = false;
        return;
      }
      try {
        sessionStorage.setItem("chessTutorJustSubmittedFeedback", "1");
      } catch (err) {
        // Private browsing / storage blocked: the feedback page simply
        // stays silent on this load, same as any other restore.
      }
      location.reload();
    });
    built.panel.appendChild(submitBtn);
  }

  function renderFeedback(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();

    // WP8B request 5: render and announce the review once, in the
    // bishop's own speech bubble -- no separate, duplicate feedback box.
    built.bishop.say(content.feedbackHe, content.notationExplanations);
    built.bishop.setTone(content.predictCorrect && content.explainCorrect ? "correct" : "neutral");

    let justSubmittedFeedback = false;
    try {
      justSubmittedFeedback = sessionStorage.getItem("chessTutorJustSubmittedFeedback") === "1";
      sessionStorage.removeItem("chessTutorJustSubmittedFeedback");
    } catch (err) {
      // Storage blocked: stays silent, same as any other restore.
    }
    if (justSubmittedFeedback) {
      // WP14 items 5-6: two independent predictions never get the
      // negative/corrective cue -- only a positive one when both
      // happen to be right, otherwise silence.
      if (content.predictCorrect && content.explainCorrect) {
        playSound("success_chime");
      } else if (!content.neutralFeedback) {
        playSound("corrective");
      }
    }

    window.ChessTutorBoard.initChess(built.boardDiv, {
      initialFen: content.revealFen,
      sideEl: built.sideEl,
      historyEl: built.historyEl,
      messageEl: built.messageEl,
      lastMove: content.lastMove,
      orientation: orientation,
    }).lock();

    // WP11 #5 item 2: a rule reflection with no move to reveal instead
    // marks a fixed square pair (e.g. the bishop's own diagonal to f1)
    // with the same arrow primitive an opponent reply's own arrow
    // already uses -- a shim squares map (just the two named squares)
    // rather than threading initChess's own internal one out of it.
    if (content.revealDiagonal) {
      const squaresShim = {};
      [content.revealDiagonal.from, content.revealDiagonal.to].forEach(function (sq) {
        squaresShim[sq] = built.boardDiv.querySelector('.square[data-square="' + sq + '"]');
      });
      window.ChessTutorBoard.drawArrow(
        built.boardDiv, squaresShim, content.revealDiagonal.from, content.revealDiagonal.to
      );
    }

    // WP23 item 7: carried through this feedback phase's own pre-
    // reveal frame (the queen is still actually there) and cleared the
    // instant the reveal sequence's first ply (the capture) is paged
    // into -- `clearCircles`/`drawCircles` is a separate overlay from
    // the arrow above, so neither one clears the other.
    let circleShown = !!content.circleSquare;
    function paintCircle() {
      window.ChessTutorBoard.clearCircles(built.boardDiv);
      if (!circleShown || !content.circleSquare) return;
      const shim = {};
      shim[content.circleSquare] = built.boardDiv.querySelector(
        '.square[data-square="' + content.circleSquare + '"]'
      );
      window.ChessTutorBoard.drawCircles(built.boardDiv, shim, [content.circleSquare]);
    }
    paintCircle();

    if (content.revealSan) {
      const revealNote = document.createElement("p");
      revealNote.className = "pilot-move-note";
      revealNote.appendChild(document.createTextNode("המהלך הנכון: "));
      const token = document.createElement("span");
      token.textContent = content.revealSan;
      revealNote.appendChild(token);
      built.panel.appendChild(revealNote);
      window.ChessNotation.attachToken(token, function () {
        return content.revealExplanationHe;
      });
    }

    // WP18: "allow inspecting the two captures in sequence" -- a small
    // forward/back sub-pager over a fixed list of positions, reusing
    // the exact same read-only board primitives the aids panel's own
    // board pages already use, plus the ordinary lesson card pager.
    if (content.revealMoveSequence && content.revealMoveSequence.length) {
      const seqWrap = document.createElement("div");
      seqWrap.className = "reveal-sequence";
      const seqBoardWrap = document.createElement("div");
      seqBoardWrap.className = "aids-board-wrap";
      const seqBoardDiv = document.createElement("div");
      seqBoardDiv.className = "chess-board aids-board";
      seqBoardWrap.appendChild(seqBoardDiv);
      // WP19 #15: Black at bottom, like the main board for this
      // subchapter, and (these miniatures only) no coordinate labels.
      const seqSquares = window.ChessTutorBoard.buildGrid(seqBoardDiv, "רצף המהלכים לעיון", orientation, true);
      const seqNote = document.createElement("p");
      seqNote.className = "pilot-move-note";

      let lastSeqIdx = 0;
      function renderSeqStep(idx) {
        lastSeqIdx = idx;
        const step = content.revealMoveSequence[idx];
        const boardMap = window.ChessTutorBoard.parseFenBoard(step.fen);
        window.ChessTutorBoard.renderPieces(seqSquares, boardMap);
        // WP24B item 1: this caption's own SAN token is clickable too
        // (the brief's own named Chapter 2 "consecutive miniature
        // captions" regression) -- the step's server-computed
        // `explanationHe` (see curriculum_runner.js's
        // `revealMoveSequence`), not the page-level
        // `content.notationExplanations` registry, since a second,
        // later sequence step can reuse the same SAN under a
        // different explanation (e.g. a different capturer).
        window.ChessNotation.renderExplainableText(seqNote, "המהלך: " + step.san, { [step.san]: step.explanationHe });
        // WP23 item 7: "clear it when captured" -- the first ply of
        // the main line already *is* the capture, so paging to or past
        // it (idx 0+) drops the ring for good.
        if (idx >= 0) {
          circleShown = false;
          paintCircle();
        }
      }

      const seqPager = buildPager(
        content.revealMoveSequence.map(function (s) { return s.san; }),
        { onCardChange: renderSeqStep }
      );
      seqPager.setSpeak(function () {}); // no bishop speech for this inline sub-board
      seqWrap.appendChild(seqBoardWrap);
      seqWrap.appendChild(seqNote);
      seqWrap.appendChild(seqPager);
      built.panel.appendChild(seqWrap);

      // WP23 item 29: "show ...Nf6 Qxf7#, return to the same position
      // after ...Nf6, then show Bxf7+ separately" -- an independent
      // alternate single-ply continuation from the same post-common
      // position, toggled without disturbing the main pager's own
      // position.
      if (content.revealMoveAltBranch && content.revealMoveAltBranch.length) {
        let showingAlt = false;
        const altBtn = document.createElement("button");
        altBtn.type = "button";
        altBtn.className = "secondary-button";
        altBtn.textContent = "הראו גם את " + content.revealMoveAltBranch[0].san;
        altBtn.addEventListener("click", function () {
          showingAlt = !showingAlt;
          if (showingAlt) {
            const alt = content.revealMoveAltBranch[0];
            window.ChessTutorBoard.renderPieces(seqSquares, window.ChessTutorBoard.parseFenBoard(alt.fen));
            window.ChessNotation.renderExplainableText(seqNote, "המהלך: " + alt.san, { [alt.san]: alt.explanationHe });
            altBtn.textContent = "חזרו ל-" + content.revealMoveSequence[0].san;
          } else {
            renderSeqStep(lastSeqIdx);
            altBtn.textContent = "הראו גם את " + content.revealMoveAltBranch[0].san;
          }
        });
        seqWrap.appendChild(altBtn);
      }
    }

    const actions = lessonActions();

    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "secondary-button";
    retryBtn.textContent = "ניסיון נוסף";
    retryBtn.addEventListener("click", async function () {
      retryBtn.disabled = true;
      const result = await postLesson("/session/" + num + "/lesson/retry", {});
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(built.panel, "לא הצלחנו להתחיל ניסיון נוסף. נסו שוב.");
        retryBtn.disabled = false;
        return;
      }
      location.reload();
    });

    const finishBtn = primaryButton(content.isFinal ? "סיום היחידה" : "המשך לשלב הבא");
    finishBtn.addEventListener("click", async function () {
      finishBtn.disabled = true;
      const result = await postLesson("/session/" + num + "/lesson/complete", {});
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(built.panel, "לא הצלחנו להמשיך. נסו שוב.");
        finishBtn.disabled = false;
        return;
      }
      location.reload();
    });

    actions.appendChild(retryBtn);
    actions.appendChild(finishBtn);
    built.panel.appendChild(actions);
  }

  function renderChoiceReflection(root) {
    if (step.endsWith("_feedback")) return renderFeedback(root);
    if (step.endsWith("_explain")) return renderExplain(root);
    return renderPredict(root);
  }

  // WP13: the knight/bishop "what does it control" explorer -- either
  // a `required_squares` inspect card or a `preview_pairs` branch-
  // preview card. See app/static/js/curriculum.js's identical
  // renderer -- same shape, ported 1:1, only the sendEvent telemetry
  // call (not present in this pilot) is dropped.
  // WP16 item 1: the מקרא (miniArrowSample/miniCueSwatch/buildMiniLegend
  // and their call site below) is removed outright -- mirrors
  // app/static/js/curriculum.js's identical removal.
  function renderPieceInspector(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();

    const B = window.ChessTutorBoard;
    const squares = B.buildGrid(built.boardDiv, "לוח משחק", orientation);
    B.renderPieces(squares, B.parseFenBoard(content.boardFen));

    const requiredSquares = content.requiredSquares || [];
    const previewPairs = content.previewPairs || {};
    const inspected = {};
    (content.inspected || []).forEach(function (sq) {
      inspected[sq] = true;
    });
    const previewed = {};
    (content.previewed || []).forEach(function (sq) {
      previewed[sq] = true;
    });
    let allDone = requiredSquares.length ? !!content.allInspected : !!content.allPreviewed;

    let viewed = !!content.viewed;
    let viewedSent = viewed;

    const controlNote = document.createElement("p");
    controlNote.className = "lesson-task-feedback";
    controlNote.setAttribute("role", "status");
    controlNote.setAttribute("aria-live", "polite");

    function clearControlMarks() {
      Object.values(squares).forEach(function (btn) {
        btn.querySelectorAll(".cue-control, .cue-protected").forEach(function (c) {
          c.remove();
        });
      });
    }

    function paintControl(control, originSquare) {
      clearControlMarks();
      control.forEach(function (entry) {
        const btn = B.squareButton(squares, entry.square);
        if (!btn) return;
        B.addCue(btn, entry.protected ? "cue-protected" : "cue-control");
      });
      if (originSquare) {
        const originBtn = B.squareButton(squares, originSquare);
        if (originBtn) originBtn.classList.add("is-selected");
      }
    }

    const pager = buildPager(content.cardsHe, {
      startAtLast: viewed,
      onLastReached: function () {
        viewed = true;
        if (!viewedSent) {
          viewedSent = true;
          markViewed(step);
        }
      },
    });
    pager.setSpeak(function (text) {
      built.bishop.say(text, content.notationExplanations);
    });
    built.panel.insertBefore(pager, built.bishop);

    if (content.hintHe) {
      const hintBtn = document.createElement("button");
      hintBtn.type = "button";
      hintBtn.className = "secondary-button";
      hintBtn.textContent = "רמז";
      const hintText = document.createElement("p");
      hintText.className = "lesson-hint-text";
      hintText.hidden = true;
      window.ChessNotation.renderExplainableText(hintText, content.hintHe, content.notationExplanations);
      hintBtn.addEventListener("click", function () {
        hintText.hidden = false;
        hintBtn.disabled = true;
      });
      built.panel.appendChild(hintBtn);
      built.panel.appendChild(hintText);
    }

    const actions = lessonActions();
    const continueBtn = primaryButton("המשך לשלב הבא");
    function updateContinueVisibility() {
      continueBtn.hidden = !viewed || !allDone;
    }
    updateContinueVisibility();
    continueBtn.addEventListener("click", function () {
      advanceOrShowError(built.panel, continueBtn);
    });

    if (requiredSquares.length) {
      built.boardDiv.addEventListener("click", function (event) {
        const btn = event.target.closest(".square");
        if (!btn) return;
        const square = btn.dataset.square;
        postLesson("/session/" + num + "/lesson/inspect", { square: square }).then(function (result) {
          if (handledStale(result)) return;
          if (result.status !== 200) return;
          paintControl(result.json.control, square);
          inspected[square] = true;
          if (requiredSquares.every(function (sq) {
            return inspected[sq];
          })) {
            allDone = true;
            updateContinueVisibility();
          }
        });
      });
    }

    const previewTotal = Object.values(previewPairs).reduce(function (n, arr) {
      return n + arr.length;
    }, 0);
    Object.keys(previewPairs).forEach(function (fromSq) {
      const row = document.createElement("div");
      row.className = "piece-inspector-preview-row";
      previewPairs[fromSq].forEach(function (toSq) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "secondary-button";
        btn.textContent = "בדקו את " + toSq;
        if (previewed[toSq]) btn.classList.add("is-explored");
        btn.addEventListener("click", function () {
          postLesson("/session/" + num + "/lesson/preview", { from: fromSq, to: toSq }).then(function (result) {
            if (handledStale(result)) return;
            if (result.status !== 200) return;
            B.drawArrow(built.boardDiv, squares, fromSq, toSq);
            paintControl(result.json.control, toSq);
            if (!previewed[toSq]) {
              previewed[toSq] = true;
              btn.classList.add("is-explored");
            }
            if (result.json.allPreviewed) {
              allDone = true;
              updateContinueVisibility();
            }
          });
        });
        row.appendChild(btn);
      });
      built.panel.appendChild(row);
    });

    built.panel.appendChild(controlNote);
    actions.appendChild(continueBtn);
    built.panel.appendChild(actions);
  }

  // WP22 §D/§E: a tap-to-toggle board-selection task -- mirrors
  // app/static/js/curriculum.js's identically-named renderer exactly
  // (minus the event-logging calls removed from this pilot entirely).
  function renderMultiSelect(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();

    const B = window.ChessTutorBoard;
    let fen = content.fen;
    const squares = B.buildGrid(built.boardDiv, "לוח משחק", orientation);
    B.renderPieces(squares, B.parseFenBoard(fen));

    let selected = {};
    (content.selected || []).forEach(function (sq) {
      selected[sq] = true;
    });
    let completed = !!content.completed;
    let viewed = !!content.viewed;
    let viewedSent = viewed;
    // WP23B §B: mirrors app/static/js/curriculum.js's identical comment
    // exactly.
    let cardIdx = viewed ? content.cardsHe.length - 1 : 0;
    function isOnLastCard() {
      return cardIdx === content.cardsHe.length - 1;
    }
    let hintBtn = null;
    // WP24D item 2: an opened hint that starts with its own "רמז:" takes
    // the button's place, so the word is on screen once.
    let hintNamesItself = false;
    let submitBtn = null;
    function updateGateVisibility() {
      const onLast = isOnLastCard();
      if (submitBtn) submitBtn.hidden = completed || !onLast;
      if (hintBtn) hintBtn.hidden = !onLast || hintNamesItself;
    }

    function redrawSelection() {
      B.clearCues(squares);
      Object.keys(selected).forEach(function (sq) {
        const btn = B.squareButton(squares, sq);
        if (btn) btn.classList.add("is-selected");
      });
    }
    redrawSelection();

    function drawDecorations() {
      if (completed) {
        if (content.revealFen) {
          fen = content.revealFen;
          B.renderPieces(squares, B.parseFenBoard(fen));
        }
        // WP24D item 1: one arrow per selected square, all at once.
        (content.revealDiagonals || []).forEach(function (d, i) {
          B.drawArrow(built.boardDiv, squares, d.from, d.to, i > 0);
        });
      } else if (content.displayArrow) {
        B.drawArrow(built.boardDiv, squares, content.displayArrow.from, content.displayArrow.to);
      }
    }
    drawDecorations();

    const pager = buildPager(content.cardsHe, {
      startAtLast: viewed,
      onCardChange: function (idx) {
        cardIdx = idx;
        updateGateVisibility();
      },
      onLastReached: function () {
        viewed = true;
        updateGateVisibility();
        if (!viewedSent) {
          viewedSent = true;
          markViewed(step);
        }
      },
    });
    pager.setSpeak(function (text) {
      built.bishop.say(text, content.notationExplanations);
    });
    built.panel.insertBefore(pager, built.bishop);

    if (content.hintHe) {
      hintBtn = document.createElement("button");
      hintBtn.type = "button";
      hintBtn.className = "secondary-button";
      hintBtn.textContent = "רמז";
      const hintText = document.createElement("p");
      hintText.className = "lesson-hint-text";
      hintText.hidden = true;
      window.ChessNotation.renderExplainableText(hintText, content.hintHe, content.notationExplanations);
      hintBtn.addEventListener("click", function () {
        hintText.hidden = false;
        hintBtn.disabled = true;
        hintNamesItself = content.hintHe.startsWith("רמז:");
        updateGateVisibility();
      });
      built.panel.appendChild(hintBtn);
      built.panel.appendChild(hintText);
    }

    const feedback = document.createElement("p");
    feedback.className = "lesson-task-feedback";
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");
    if (completed && content.successMessageHe) {
      window.ChessNotation.renderExplainableText(feedback, content.successMessageHe, content.notationExplanations);
    }
    built.panel.appendChild(feedback);

    const actions = lessonActions();
    submitBtn = document.createElement("button");
    submitBtn.type = "button";
    submitBtn.className = "secondary-button";
    submitBtn.textContent = "סיימתי";
    updateGateVisibility();

    const continueBtn = primaryButton("המשך לשלב הבא");
    continueBtn.hidden = !completed || !viewed;

    submitBtn.addEventListener("click", async function () {
      if (!isOnLastCard()) return;
      submitBtn.disabled = true;
      const result = await postLesson("/session/" + num + "/lesson/multiselect/submit", {});
      submitBtn.disabled = false;
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(built.panel, "השליחה נכשלה. נסו שוב.");
        return;
      }
      window.ChessNotation.renderExplainableText(feedback, result.json.message_he || "", content.notationExplanations);
      if (result.json.completed) {
        completed = true;
        playSound("success_chime");
        submitBtn.hidden = true;
        content.revealFen = result.json.revealFen;
        content.revealDiagonals = result.json.revealDiagonals;
        drawDecorations();
        continueBtn.hidden = !viewed;
      } else {
        playSound("corrective");
      }
    });
    continueBtn.addEventListener("click", function () {
      advanceOrShowError(built.panel, continueBtn);
    });
    actions.appendChild(submitBtn);
    actions.appendChild(continueBtn);
    built.panel.appendChild(actions);

    built.boardDiv.addEventListener("click", function (event) {
      if (completed || !isOnLastCard()) return;
      const btn = event.target.closest(".square");
      if (!btn) return;
      const square = btn.dataset.square;
      postLesson("/session/" + num + "/lesson/multiselect/toggle", { square: square }).then(function (result) {
        if (handledStale(result)) return;
        if (result.status !== 200) return;
        if (result.json.rejected) {
          // WP23 items 13/16: a rejected click (wrong color, under the
          // deferred-grading policy) still gets its own message, but
          // never the corrective sound -- "no correctness cues...
          // during selection."
          window.ChessNotation.renderExplainableText(feedback, result.json.message_he || "", content.notationExplanations);
          if (!content.deferredGrading) playSound("corrective");
          return;
        }
        // WP23 item 13: "each edit clears stale feedback."
        feedback.innerHTML = "";
        selected = {};
        (result.json.selected || []).forEach(function (sq) {
          selected[sq] = true;
        });
        redrawSelection();
        if (!content.deferredGrading) playSound("move");
      });
    });
  }

  // WP13: a one-part scored multiple-choice question with no separate
  // reason/explain phase.
  // WP14 items 12-13: a small check/cross glyph for a single_choice
  // option, once answered.
  function singleChoiceIcon(isCorrect) {
    const icon = document.createElement("span");
    icon.className = "single-choice-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = isCorrect
      ? '<svg viewBox="0 0 24 24" width="100%" height="100%"><path d="M4 12.5l4.5 4.5L20 5.5" ' +
        'fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
      : '<svg viewBox="0 0 24 24" width="100%" height="100%"><path d="M5 5l14 14M19 5L5 19" ' +
        'fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round"/></svg>';
    return icon;
  }

  function renderSingleChoice(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();

    const B = window.ChessTutorBoard;
    let boardSquares = null;
    // WP23 item 1: once answered, some steps show the actual resulting
    // board (e.g. the knight physically on c6, b8 empty) rather than
    // the pre-answer one -- regardless of which option was chosen.
    const initialBoardFen = (content.answered && content.answeredBoardFen) || content.boardFen;
    if (content.boardFen) {
      boardSquares = B.buildGrid(built.boardDiv, "לוח משחק", orientation);
      B.renderPieces(boardSquares, B.parseFenBoard(initialBoardFen));
      (content.highlightSquares || []).forEach(function (sq) {
        const btn = B.squareButton(boardSquares, sq);
        if (btn) B.addCue(btn, "cue-highlight");
      });
      // WP19 #36/37: shown only once answered -- reload/resume path.
      if (content.revealDiagonal) {
        B.drawArrow(built.boardDiv, boardSquares, content.revealDiagonal.from, content.revealDiagonal.to);
      }
      // WP22 §I item 1: a plural sibling of the field above.
      (content.revealDiagonals || []).forEach(function (d, i) {
        B.drawArrow(built.boardDiv, boardSquares, d.from, d.to, i > 0 || Boolean(content.revealDiagonal));
      });
      // WP24 §G: the rule-of-the-square overlay, same withheld-until-
      // answered convention.
      if (content.revealSquareRegion) {
        B.drawSquareRegion(built.boardDiv, boardSquares, content.revealSquareRegion.from, content.revealSquareRegion.to);
      }
    }

    // WP14 items 12-13: the question lives in the bishop bubble,
    // shown on first paint -- not a separate prompt paragraph.
    built.bishop.say(content.promptHe, content.notationExplanations);

    // WP24B item 32: a small, read-only "what if the board looked like
    // this instead" diagram below the bubble -- the main board above
    // (the real exercise position) stays exactly as it is; this is a
    // second, independent, static diagram, always shown (never gated
    // on `answered`, unlike every other field here).
    if (content.miniatureBoardFen) {
      const miniWrap = document.createElement("div");
      miniWrap.className = "inline-miniature";
      miniWrap.appendChild(
        buildAidsBoard({
          boardFen: content.miniatureBoardFen, lastMove: content.miniatureLastMove, orientation: orientation,
        })
      );
      built.panel.appendChild(miniWrap);
    }

    const feedback = document.createElement("p");
    feedback.className = "lesson-task-feedback";
    feedback.setAttribute("role", "status");
    feedback.setAttribute("aria-live", "polite");

    let answered = !!content.answered;
    let chosenOptionId = content.chosenOptionId || null;
    let acceptedOptionId = content.acceptedOptionId || null;
    if (answered && content.feedbackHe) {
      window.ChessNotation.renderExplainableText(feedback, content.feedbackHe, content.notationExplanations);
    }

    let viewedSent = !!content.viewed;
    const optionsRow = document.createElement("div");
    optionsRow.className = "lesson-options-row";
    const buttons = {};

    function markButtons() {
      if (!acceptedOptionId) return;
      Object.keys(buttons).forEach(function (id) {
        const btn = buttons[id];
        btn.querySelectorAll(".single-choice-icon").forEach(function (el) {
          el.remove();
        });
        const isCorrect = id === acceptedOptionId;
        btn.classList.remove("is-correct-choice", "is-incorrect-choice");
        btn.classList.add(isCorrect ? "is-correct-choice" : "is-incorrect-choice");
        btn.appendChild(singleChoiceIcon(isCorrect));
        btn.setAttribute(
          "aria-label",
          btn.dataset.labelHe + (isCorrect ? " -- תשובה נכונה" : " -- תשובה שגויה")
        );
      });
    }

    (content.options || []).forEach(function (opt) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "secondary-button";
      window.ChessNotation.renderExplainableText(btn, opt.label_he, content.notationExplanations);
      btn.dataset.labelHe = opt.label_he;
      if (answered && opt.id === chosenOptionId) btn.classList.add("is-selected");
      btn.addEventListener("click", function () {
        if (answered) return;
        postLesson("/session/" + num + "/lesson/single_choice/submit", { option_id: opt.id }).then(function (result) {
          if (handledStale(result)) return;
          if (result.status !== 200) return;
          answered = true;
          chosenOptionId = opt.id;
          acceptedOptionId = result.json.accepted_option_id || acceptedOptionId;
          btn.classList.add("is-selected");
          window.ChessNotation.renderExplainableText(feedback, result.json.feedback_he || "", content.notationExplanations);
          playSound(result.json.cue || (result.json.correct ? "success_chime" : "corrective"));
          markButtons();
          // WP23 item 1: swap to the actual resulting board the instant
          // it's answered -- live path.
          if (result.json.answered_board_fen && boardSquares) {
            B.renderPieces(boardSquares, B.parseFenBoard(result.json.answered_board_fen));
          }
          // WP19 #36/37: shown only once answered -- live path.
          if (result.json.reveal_diagonal && boardSquares) {
            B.drawArrow(built.boardDiv, boardSquares, result.json.reveal_diagonal.from, result.json.reveal_diagonal.to);
          }
          // WP22 §I item 1: a plural sibling of the field above.
          if (boardSquares) {
            (result.json.reveal_diagonals || []).forEach(function (d, i) {
              B.drawArrow(built.boardDiv, boardSquares, d.from, d.to, i > 0 || Boolean(result.json.reveal_diagonal));
            });
          }
          if (result.json.reveal_square_region && boardSquares) {
            B.drawSquareRegion(
              built.boardDiv, boardSquares, result.json.reveal_square_region.from, result.json.reveal_square_region.to
            );
          }
          updateContinueVisibility();
        });
      });
      buttons[opt.id] = btn;
      optionsRow.appendChild(btn);
    });
    built.panel.appendChild(optionsRow);
    built.panel.appendChild(feedback);
    markButtons();

    const actions = lessonActions();
    const continueBtn = primaryButton("המשך לשלב הבא");
    function updateContinueVisibility() {
      continueBtn.hidden = !answered;
    }
    updateContinueVisibility();
    continueBtn.addEventListener("click", function () {
      if (!viewedSent) {
        viewedSent = true;
        markViewed(step);
      }
      advanceOrShowError(built.panel, continueBtn);
    });
    actions.appendChild(continueBtn);
    built.panel.appendChild(actions);
  }

  // WP13: one continuous multi-turn board (the castling-prep mini
  // sequence and the full four-move guided opening).
  function renderGuidedGame(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();

    const B = window.ChessTutorBoard;
    let fen = content.fen;
    let lastMove = content.lastMove || null;
    // WP19 #17: the one fork-reveal arrow still relevant to the
    // current turn -- null for every pre-existing guided_game step.
    let revealDiagonal = content.revealDiagonal || null;
    // WP24 §G/§H: the sticky rule-of-the-square overlay -- null for
    // every pre-existing guided_game step.
    let revealSquareRegion = content.revealSquareRegion || null;
    let completed = !!content.completed;
    let viewed = !!content.viewed;
    let viewedSent = viewed;

    // WP23 item 35: a step can opt out of the generic "**נסו בעצמכם**.
    // " instruction prefix entirely -- every other guided_game step
    // keeps it, unaffected.
    const tryYourselfPrefix = content.noTryYourselfPrefix ? "" : "**נסו בעצמכם**. ";
    // WP14 items 21-23/30: the task instruction lives once, in the
    // bishop bubble -- no separate "under-bubble" paragraph duplicating
    // the identical text.
    function setInstruction(text, skipPrefix) {
      built.bishop.say((skipPrefix ? "" : tryYourselfPrefix) + (text || ""), content.notationExplanations);
    }
    // WP14 item 4: bold throughout, including this dynamically
    // populated instruction.
    setInstruction(content.instructionHe || "");

    // WP23 item 36: an unscored, open-reflection gate -- the board
    // stays locked and the actionable instruction stays hidden behind
    // "הצגת תשובה" until clicked (never gated by `noTryYourselfPrefix`,
    // which only concerns the ordinary prefix above). A turn with no
    // gate at all (every pre-existing guided_game step) leaves this
    // null and nothing below ever runs.
    let revealGate = content.revealGate || null;
    let revealGateLocked = !!(revealGate && !revealGate.revealed);
    const revealGateBtn = document.createElement("button");
    revealGateBtn.type = "button";
    revealGateBtn.className = "secondary-button";
    revealGateBtn.textContent = "הצגת תשובה";
    revealGateBtn.hidden = true;
    function updateRevealGateUi() {
      revealGateBtn.hidden = !revealGateLocked;
      if (revealGate && revealGate.revealed) {
        setInstruction(revealGate.answerTextHe || content.instructionHe || "");
        (revealGate.answerDiagonals || []).forEach(function (d, i) {
          B.drawArrow(built.boardDiv, squares, d.from, d.to, i > 0);
        });
      }
    }
    revealGateBtn.addEventListener("click", async function () {
      revealGateBtn.disabled = true;
      const result = await postLesson("/session/" + num + "/lesson/guided/reveal", {});
      if (handledStale(result)) return;
      if (result.status !== 200 || !result.json.applied) {
        revealGateBtn.disabled = false;
        return;
      }
      revealGate = { revealed: true, answerTextHe: result.json.answerTextHe, answerDiagonals: result.json.answerDiagonals };
      revealGateLocked = false;
      updateRevealGateUi();
    });
    built.panel.appendChild(revealGateBtn);
    // Not called yet here: `updateRevealGateUi`'s own "already
    // revealed" branch draws arrows against `squares`, which isn't
    // declared until after the board is built below -- the initial
    // call is deferred to right after the first `render()`.

    const hintBtn = document.createElement("button");
    hintBtn.type = "button";
    hintBtn.className = "secondary-button";
    hintBtn.textContent = "רמז";
    hintBtn.hidden = !content.hintUnlocked;
    const hintText = document.createElement("p");
    hintText.className = "lesson-hint-text";
    hintText.hidden = true;
    hintBtn.addEventListener("click", function () {
      hintText.hidden = false;
      hintBtn.disabled = true;
    });
    function setHint(text) {
      if (text) {
        window.ChessNotation.renderExplainableText(hintText, text, content.notationExplanations);
      } else {
        hintText.innerHTML = "";
      }
      hintBtn.hidden = !text || !content.hintUnlocked;
      hintText.hidden = true;
      hintBtn.disabled = false;
    }
    setHint(content.hintHe);
    built.panel.appendChild(hintBtn);
    built.panel.appendChild(hintText);

    const taskFeedback = document.createElement("p");
    taskFeedback.className = "lesson-task-feedback";
    taskFeedback.setAttribute("role", "status");
    taskFeedback.setAttribute("aria-live", "polite");
    built.panel.appendChild(taskFeedback);

    // WP24B item 35: a wrong-task message's own small, static reminder
    // diagram -- rebuilt (or cleared) on every submission, so it never
    // survives into a later turn or a different wrong attempt ("never
    // duplicate or leak miniatures across steps").
    const wrongTaskMiniatureWrap = document.createElement("div");
    wrongTaskMiniatureWrap.className = "inline-miniature";
    built.panel.appendChild(wrongTaskMiniatureWrap);
    function showWrongTaskMiniature(boardFen, lastMoveField) {
      wrongTaskMiniatureWrap.innerHTML = "";
      if (!boardFen) return;
      wrongTaskMiniatureWrap.appendChild(buildAidsBoard({ boardFen: boardFen, lastMove: lastMoveField, orientation: orientation }));
    }

    // WP24B item 25: the counterfactual pager lives right under the
    // final success message, never inside the real board -- built
    // once, the first time a pager is actually available (live
    // completion or a resumed already-completed attempt).
    let postSuccessPagerBuilt = false;
    function showPostSuccessPager(pagerData) {
      if (!pagerData || postSuccessPagerBuilt) return;
      postSuccessPagerBuilt = true;
      // WP24C item 2: paragraph, then diagram, then the action row --
      // live completion and a refresh build the same order.
      built.panel.insertBefore(buildPostSuccessPager(pagerData, content.notationExplanations), actions);
    }

    // WP24C: the current turn's own controls when it is not a board move
    // (see /lesson/guided/stage) and its optional replay diagram.
    let stage = content.stage || null;
    let turnIndex = content.turnIndex || 0;
    let failed = !!content.failed;
    let displayArrows = content.displayArrows || [];
    const stageWrap = document.createElement("div");
    stageWrap.className = "guided-stage";
    built.panel.appendChild(stageWrap);
    if (content.messageHe) {
      window.ChessNotation.renderExplainableText(taskFeedback, content.messageHe, content.notationExplanations);
    }

    const actions = lessonActions();
    const resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "secondary-button";
    resetBtn.textContent = failed ? "נסו שוב" : "התחילו מחדש";
    let currentRun = typeof content.run === "number" ? content.run : 1;
    resetBtn.addEventListener("click", async function () {
      resetBtn.disabled = true;
      // WP24C: nothing still pending may play on into the new run.
      cancelStageTimer();
      resetting = true;
      const result = await postLesson("/session/" + num + "/lesson/guided/reset", { from_run: currentRun });
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(built.panel, "האיפוס נכשל. נסו שוב.");
        resetBtn.disabled = false;
        resetting = false;
        renderStage();
        return;
      }
      location.reload();
    });
    const continueBtn = primaryButton("המשך לשלב הבא");
    continueBtn.hidden = !completed;
    // WP14 item 24: "preserve audio" -- see
    // app/static/js/curriculum.js's identical pendingSuccessAudio.
    let pendingSuccessAudio = null;
    continueBtn.addEventListener("click", async function () {
      continueBtn.disabled = true;
      if (pendingSuccessAudio) await pendingSuccessAudio;
      advanceOrShowError(built.panel, continueBtn);
    });
    actions.appendChild(resetBtn);
    actions.appendChild(continueBtn);
    built.panel.appendChild(actions);
    if (completed && content.postSuccessPager) showPostSuccessPager(content.postSuccessPager);

    const squares = B.buildGrid(built.boardDiv, "לוח משחק", orientation);
    let selected = null;
    let focusSquare = "a1";
    // WP14 items 21-23/30: visibly mark the current turn's exercise
    // targets (e.g. c4/b5) -- cleared the instant the move is applied.
    let targetSquares = content.targetSquares || [];
    // WP24B item 14: a static arrow shown for as long as the current
    // turn names one -- cleared automatically once a later turn's own
    // entry doesn't (see curriculum_runner.py's identical field).
    let displayArrow = content.displayArrow || null;
    // WP14 item 24: true only during the teaching pause between the
    // learner's own move and the opponent's staged reply.
    let locked = false;
    // WP24C: one submission at a time -- held from the click until its
    // whole playback (including any delayed reply) is on screen, so a
    // double click can never submit twice.
    let busy = false;
    let resetting = false;
    let stageTimer = null;

    function paintLastMove() {
      if (!lastMove) return;
      const fromBtn = B.squareButton(squares, lastMove.from);
      const toBtn = B.squareButton(squares, lastMove.to);
      if (fromBtn) B.addCue(fromBtn, "cue-lastmove");
      if (toBtn) B.addCue(toBtn, "cue-lastmove");
    }

    function paintTargetSquares() {
      targetSquares.forEach(function (sq) {
        const btn = B.squareButton(squares, sq);
        if (btn) B.addCue(btn, "cue-highlight");
      });
    }

    function drawStandingArrows() {
      displayArrows.forEach(function (d, i) {
        B.drawArrow(built.boardDiv, squares, d.from, d.to, i > 0 || !!displayArrow);
      });
    }

    function render() {
      B.clearArrow(built.boardDiv);
      B.clearSquareRegion(built.boardDiv);
      const boardMap = B.parseFenBoard(fen);
      B.renderPieces(squares, boardMap);
      Object.values(squares).forEach(function (btn) {
        btn.querySelectorAll(".cue").forEach(function (c) {
          c.remove();
        });
        btn.classList.remove("is-selected");
      });
      paintLastMove();
      paintTargetSquares();
      if (revealSquareRegion) {
        B.drawSquareRegion(built.boardDiv, squares, revealSquareRegion.from, revealSquareRegion.to);
      }
      if (displayArrow) B.drawArrow(built.boardDiv, squares, displayArrow.from, displayArrow.to);
      drawStandingArrows();
      if (revealDiagonal) {
        B.drawArrow(built.boardDiv, squares, revealDiagonal.from, revealDiagonal.to, !!displayArrow || displayArrows.length > 0);
      }
    }
    render();
    // WP23 item 36: see the reveal-gate button's own comment above --
    // deferred until `squares` exists.
    updateRevealGateUi();

    // WP14 item 32: selecting always owns the on-board highlight
    // directly (there is no async legal-moves fetch in this guided-
    // game shape to race against), so a friendly-piece switch just
    // moves it -- immediately, synchronously -- instead of the old
    // code's only move: treat any second click as a destination and
    // fire a doomed move request.
    function select(square) {
      if (selected) B.squareButton(squares, selected).classList.remove("is-selected");
      selected = square;
      B.squareButton(squares, selected).classList.add("is-selected");
    }

    function deselect() {
      if (selected) B.squareButton(squares, selected).classList.remove("is-selected");
      selected = null;
      B.clearArrow(built.boardDiv);
      // WP24C: the turn's own arrows are part of its instruction, not a
      // leftover -- selecting a piece must not wipe them.
      drawStandingArrows();
    }

    function wait(ms) {
      return new Promise(function (resolve) {
        setTimeout(resolve, ms);
      });
    }

    // WP14 item 24: show the accepted learner move first, start the
    // ~750ms teaching pause from its visible render, then show the
    // opponent's move with its own last-move marks and arrow -- see
    // app/static/js/curriculum.js's identical function.
    async function playStaged(body, learnerFrom, learnerTo, learnerCue) {
      fen = body.learnerFen || body.fen;
      lastMove = { from: learnerFrom, to: learnerTo };
      displayArrows = [];
      render();
      // WP19 #17: "After Nd5 display arrows toward Bb6 and Qf6" --
      // shown immediately on the learner's own move, before the
      // pause, alongside the generic last-move highlight.
      (body.revealDiagonals || []).forEach(function (diag, i) {
        B.drawArrow(built.boardDiv, squares, diag.from, diag.to, i > 0);
      });
      // WP24 §G/§H: shown the instant the learner's own move renders,
      // same as revealDiagonals above -- re-derived for the pawn's new
      // square each turn.
      if (body.revealSquareRegion) {
        revealSquareRegion = body.revealSquareRegion;
        B.drawSquareRegion(built.boardDiv, squares, body.revealSquareRegion.from, body.revealSquareRegion.to);
      }
      const learnerDone = playSoundToEnd(learnerCue);

      if (!body.opponentMove) {
        return { audioDone: learnerDone };
      }

      locked = true;
      const pauseMs = body.pauseMs || 750;
      await wait(pauseMs);
      locked = false;
      fen = body.fen;
      lastMove = { from: body.opponentMove.from, to: body.opponentMove.to };
      targetSquares = body.nextTargetSquares || [];
      displayArrow = body.nextDisplayArrow || null;
      displayArrows = body.nextDisplayArrows || [];
      // WP19 #17: "Clear the obsolete arrow toward f6" -- a move can
      // name the one reveal arrow that survives the reply, replacing
      // the generic opponent-move arrow every other guided_game step
      // still draws by default.
      revealDiagonal = body.replyKeepDiagonal || null;
      revealSquareRegion = body.replyKeepSquareRegion || null;
      render();
      if (!body.replyKeepDiagonal && !displayArrows.length) {
        B.drawArrow(built.boardDiv, squares, body.opponentMove.from, body.opponentMove.to);
      }
      const opponentDone = playSoundToEnd(pickMoveCue(body.opponentMove));
      // Wrapped, exactly like renderPlayTask's: awaiting this function
      // must not wait for the sound -- the next turn (and its feedback)
      // is live the moment the position is on the board.
      return { audioDone: Promise.all([learnerDone, opponentDone]) };
    }

    async function submitMove(fromSq, toSq, promotion) {
      const result = await postLesson(
        "/session/" + num + "/lesson/guided/move",
        { from: fromSq, to: toSq, promotion: promotion || null }
      );
      if (handledStale(result)) return;
      // WP14 item 32: a legal-but-wrong-task move (handled below, via
      // `wrongTask`) and a genuinely illegal destination are distinct
      // server outcomes (409 + `legal: false` for the latter) -- both
      // are a normal part of play, neither one a save/persistence
      // failure, so neither should land on the generic error path.
      if (result.status === 409 && result.json && result.json.legal === false) {
        // Pre-existing stray `sendEvent` call removed here -- this
        // pilot collects no analytics at all (see this file's own
        // header), and the undefined reference was throwing before
        // the feedback text below ever got set, found while verifying
        // WP23 item 36's own "Kd2 illegal after Nf3+" case live.
        taskFeedback.textContent = "זה לא מהלך חוקי כאן -- נסו שוב.";
        playSound("corrective");
        return;
      }
      if (result.status !== 200) {
        showSaveError(built.panel, "שמירת המהלך נכשלה. נסו שוב.");
        return;
      }
      const body = result.json;
      if (body.wrongTask) {
        window.ChessNotation.renderExplainableText(taskFeedback, body.message_he || "", content.notationExplanations);
        // A wrong-task reply always names the position it left untouched.
        showWrongTaskMiniature(body.wrongTaskMiniatureBoardFen, body.wrongTaskMiniatureLastMove);
        playSound("corrective");
        fen = body.fen;
        render();
        return;
      }
      showWrongTaskMiniature(null);
      // WP14 item 24: when there is no opponent reply (e.g. the guided
      // opening's own final castling turn), targetSquares still needs
      // updating for the next turn even with no pause to stage it
      // after -- playStaged only updates it itself on the reply branch.
      if (!body.opponentMove) {
        targetSquares = body.nextTargetSquares || [];
        displayArrow = body.nextDisplayArrow || null;
      }
      // WP14 item 24: a single clear cue -- a completing move never
      // also plays its own plain "move" cue (mirrors renderPlayTask's
      // identical learnerCue choice).
      const { audioDone } = await playStaged(body, fromSq, toSq, body.completed ? "success_chime" : "move");
      turnIndex = body.turnIndex;
      failed = !!body.failed;
      if (!body.opponentMove && (body.nextDisplayArrows || []).length) {
        displayArrows = body.nextDisplayArrows;
        render();
      }
      window.ChessNotation.renderExplainableText(taskFeedback, body.messageHe || "", content.notationExplanations);
      completed = !!body.completed;
      if (completed) {
        pendingSuccessAudio = audioDone;
        continueBtn.hidden = false;
        showPostSuccessPager(body.postSuccessPager);
      } else if (failed) {
        // WP24C item 19: the final board stays on screen; only the
        // manual retry goes on from here.
        playSound("corrective");
        resetBtn.textContent = "נסו שוב";
        setHint(null);
      } else {
        // WP23 item 36: the next turn can itself open behind a reveal
        // gate -- every pre-existing turn transition has none, and
        // `nextRevealGate` is simply null.
        revealGate = body.nextRevealGate || null;
        revealGateLocked = !!revealGate;
        setInstruction(body.nextInstructionHe || "");
        updateRevealGateUi();
        setHint(body.nextHintHe);
        stage = body.stage || null;
        content.turnPager = body.turnPager || null;
        renderStage();
      }
    }

    // --- WP24C: staged turns ------------------------------------------------

    function cancelStageTimer() {
      if (stageTimer !== null) clearTimeout(stageTimer);
      stageTimer = null;
    }

    function stageButton(label, onClick) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "secondary-button";
      window.ChessNotation.renderExplainableText(btn, label, content.notationExplanations);
      btn.addEventListener("click", onClick);
      return btn;
    }

    function choiceRow(options, chosenId, onChoose) {
      const row = document.createElement("div");
      row.className = "lesson-options-row";
      options.forEach(function (opt) {
        const btn = stageButton(opt.label_he, function () {
          if (chosenId === null) onChoose(opt.id);
        });
        btn.dataset.optionId = opt.id;
        if (chosenId !== null) {
          btn.setAttribute("aria-disabled", "true");
          if (opt.id === chosenId) btn.classList.add("is-selected");
        }
        row.appendChild(btn);
      });
      return row;
    }

    function scheduleStage(ms) {
      stageTimer = setTimeout(function () {
        stageTimer = null;
        // Never play on behind an open notation explanation.
        if (window.ChessNotation.isOpen()) scheduleStage(500);
        else submitStage({});
      }, ms);
    }

    function renderStage() {
      cancelStageTimer();
      stageWrap.innerHTML = "";
      if (!stage || completed || failed) return;
      if (content.turnPager) {
        stageWrap.appendChild(buildPostSuccessPager(content.turnPager, content.notationExplanations));
      }
      if (stage.kind === "continue") {
        if (typeof stage.autoMs === "number") {
          scheduleStage(stage.autoMs);
        } else {
          const nextBtn = stageButton(stage.labelHe, function () {
            submitStage({});
          });
          nextBtn.classList.add("guided-stage-next");
          stageWrap.appendChild(nextBtn);
        }
      } else if (stage.kind === "choice") {
        stageWrap.appendChild(choiceRow(stage.options, stage.chosenMove || null, function (id) {
          submitStage({ option_id: id });
        }));
        if (stage.chosenMove) {
          if (stage.reasonPromptHe) {
            const prompt = document.createElement("p");
            prompt.className = "lesson-prompt";
            window.ChessNotation.renderExplainableText(prompt, stage.reasonPromptHe, content.notationExplanations);
            stageWrap.appendChild(prompt);
          }
          const reasons = choiceRow(stage.reasons, null, function (id) {
            submitStage({ option_id: id });
          });
          reasons.classList.add("guided-stage-reasons");
          stageWrap.appendChild(reasons);
        }
      }
    }

    // The server's own content is the one source for what is on screen
    // after a staged turn -- identical to what a refresh would show.
    function applyStageContent(next, keepMoveArrow) {
      fen = next.fen;
      lastMove = next.lastMove || null;
      turnIndex = next.turnIndex;
      completed = !!next.completed;
      displayArrow = next.displayArrow || null;
      displayArrows = next.displayArrows || [];
      revealDiagonal = next.revealDiagonal || null;
      revealSquareRegion = next.revealSquareRegion || null;
      targetSquares = next.targetSquares || [];
      stage = next.stage || null;
      content.turnPager = next.turnPager || null;
      render();
      if (keepMoveArrow && !displayArrows.length && lastMove) {
        B.drawArrow(built.boardDiv, squares, lastMove.from, lastMove.to);
      }
      setInstruction(next.instructionHe || "");
      setHint(next.hintHe);
      if (completed) {
        pendingSuccessAudio = playSoundToEnd("success_chime");
        continueBtn.hidden = false;
        showPostSuccessPager(next.postSuccessPager);
      }
      renderStage();
    }

    async function playPlies(plies, gapMs) {
      displayArrows = [];
      displayArrow = null;
      for (const ply of plies) {
        fen = ply.fen;
        lastMove = { from: ply.from, to: ply.to };
        render();
        B.drawArrow(built.boardDiv, squares, ply.from, ply.to);
        playSound(pickMoveCue(ply));
        await wait(gapMs);
      }
    }

    async function submitStage(extra) {
      if (busy || resetting) return;
      busy = true;
      cancelStageTimer();
      try {
        const result = await postLesson(
          "/session/" + num + "/lesson/guided/stage",
          Object.assign({ turn_index: turnIndex, run: currentRun }, extra)
        );
        if (resetting || handledStale(result)) return;
        if (result.status !== 200) {
          showSaveError(built.panel, "שמירת המהלך נכשלה. נסו שוב.");
          // An automatic turn falls back to a button the learner can retry.
          if (stage && stage.kind === "continue") stage = Object.assign({}, stage, { autoMs: null });
          renderStage();
          return;
        }
        const body = result.json;
        if (!body.applied) {
          location.reload();
          return;
        }
        function say(text) {
          window.ChessNotation.renderExplainableText(taskFeedback, text || "", content.notationExplanations);
        }
        if (body.consequence) {
          stageWrap.innerHTML = "";
          say("");
          await playPlies(body.consequence, 750);
          say(body.messageHe);
          playSound("corrective");
          stageWrap.appendChild(stageButton("נסו שוב", function () {
            say("");
            applyStageContent(body.content);
          }));
          return;
        }
        if (body.plies.length) {
          stageWrap.innerHTML = "";
          say("");
          await playPlies(body.plies, 750);
          if (resetting) return;
        } else if (body.correct === false) {
          playSound("corrective");
        }
        applyStageContent(body.content, body.plies.length > 0);
        say(body.messageHe);
      } finally {
        busy = false;
      }
    }

    async function submitMoveOnce(fromSq, toSq, promotion) {
      if (busy || resetting) return;
      busy = true;
      try {
        await submitMove(fromSq, toSq, promotion);
      } finally {
        busy = false;
      }
    }

    function activate(square) {
      if (completed || failed || locked || busy || resetting || revealGateLocked) return;
      if (stage) {
        // The board is frozen on a staged turn, except to answer "which
        // square" with one click.
        if (stage.kind === "find") submitStage({ square: square });
        return;
      }
      if (square === selected) {
        deselect();
        return;
      }
      const piece = B.parseFenBoard(fen)[square];
      const turn = B.sideToMove(fen);
      if (piece && piece.color === turn) {
        select(square);
        return;
      }
      if (selected) {
        const from = selected;
        deselect();
        // WP24 §G/§H: mirrors app/static/js/curriculum.js's identical
        // addition exactly -- guided_game has no server-computed
        // legal-destinations map to carry a `promotion` flag, so a
        // pawn reaching the back rank is detected directly from the
        // board itself.
        const destRank = square[1];
        if (destRank === "1" || destRank === "8") {
          const movingPiece = B.parseFenBoard(fen)[from];
          if (movingPiece && movingPiece.type.toUpperCase() === "P") {
            B.openPromotionModal(movingPiece.color, function (code) {
              submitMoveOnce(from, square, code);
            });
            return;
          }
        }
        submitMoveOnce(from, square, null);
      }
    }

    built.boardDiv.addEventListener("click", function (event) {
      const btn = event.target.closest(".square");
      if (!btn) return;
      focusSquare = btn.dataset.square;
      B.setRovingFocus(squares, focusSquare);
      activate(focusSquare);
    });
    built.boardDiv.addEventListener("keydown", function (event) {
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
      if (arrows[event.key]) {
        event.preventDefault();
        focusSquare = B.moveFocus(squares, focusSquare, arrows[event.key][0], arrows[event.key][1], orientation);
        B.setRovingFocus(squares, focusSquare);
        B.squareButton(squares, focusSquare).focus();
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate(focusSquare);
      }
    });
    B.setRovingFocus(squares, focusSquare);
    renderStage();

    if (!viewedSent) {
      viewedSent = true;
      markViewed(step);
    }
  }

  function renderDone(root) {
    const wrap = document.createElement("div");
    wrap.className = "lesson-done";
    const bishop = buildBishopGuide();
    bishop.say(content.messageHe, content.notationExplanations);
    wrap.appendChild(bishop);

    const actions = lessonActions();
    actions.classList.add("lesson-done-actions");
    const actionBtn = primaryButton(content.isSessionFinish ? "סיום המפגש" : content.continueLabelHe || "המשך");
    actionBtn.addEventListener("click", async function () {
      actionBtn.disabled = true;
      const url = content.isSessionFinish
        ? "/session/" + num + "/lesson/finish_session"
        : "/session/" + num + "/lesson/advance";
      const body = content.isSessionFinish ? {} : { from_step: step };
      const result = await postLesson(url, body);
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(wrap, "הפעולה נכשלה. נסו שוב.");
        actionBtn.disabled = false;
        return;
      }
      location.reload();
    });
    actions.appendChild(actionBtn);
    wrap.appendChild(actions);

    const backLink = document.querySelector(".lesson-back-link");
    if (backLink) backLink.classList.add("is-emphasized");
    root.appendChild(wrap);
  }

  function renderPlayTask(root) {
    const built = buildLessonLayout("chess-board");
    root.appendChild(built.layout);
    built.refitBoard();

    const B = window.ChessTutorBoard;
    let fen = content.fen;
    let selected = null;
    let destinations = {};
    // WP14 item 32: see board.js's initChess for the identical fix --
    // this closure duplicates the same select/destinations/activate
    // shape, so it carries the same stale-response race and needs the
    // same guard.
    let selectionToken = 0;
    let lastMove = content.lastMove || null;
    let terminal = content.terminal || null;
    let gameOver = !!content.completed || !!terminal;
    const hasProgress = content.run > 1 || content.completed || !!terminal;
    // WP8A request 3: `content.viewed` is the authoritative "cards
    // already read" signal -- `hasProgress` stays as a defensive
    // fallback.
    const alreadyUnlocked = !!content.viewed || hasProgress;
    let viewedSent = !!content.viewed;
    let locked = terminal ? true : !alreadyUnlocked;
    // WP9A item 2: the play_task counterpart of a drill's own preview
    // card (WP8A request 1) -- while `locked` and the pager is showing
    // the declared preview card, selecting the piece still works (see
    // `activate()` below), but a destination click is a no-op.
    let previewOnly = false;
    // WP23 item 3: a step can hide its own restart/hint controls
    // entirely while an early bubble (e.g. 1/2) is on screen, and gate
    // restart specifically on a genuine move attempt having happened
    // (not merely piece-selection, a hint open, or paging) once past
    // it -- scoped to steps that opt in via `gateControlsUntilCardIndex`.
    const gateIdx = content.gateControlsUntilCardIndex;
    let cardIdx = alreadyUnlocked ? content.cardsHe.length - 1 : 0;
    let attempted = !!content.attempted;
    // WP23B §C.2: mirrors app/static/js/curriculum.js's identical
    // comment exactly -- guards against the pager's synchronous first
    // callback firing before `squares`/`render` exist yet.
    let boardReady = false;
    // Declared (not yet built) before the pager below -- its own
    // `setSpeak()` call renders synchronously, which can fire
    // `onCardChange` (and so `updateControlsVisibility`) before either
    // button exists yet; both checks below simply no-op until then.
    let hintBtn = null;
    let resetBtn = null;
    function updateControlsVisibility() {
      const pastGate = gateIdx === undefined || gateIdx === null || cardIdx >= gateIdx;
      if (hintBtn) hintBtn.hidden = !pastGate || !content.hintUnlocked;
      if (resetBtn) resetBtn.hidden = !pastGate || !attempted;
    }

    const pager = buildPager(content.cardsHe, {
      startAtLast: alreadyUnlocked,
      onCardChange: function (idx) {
        cardIdx = idx;
        registerAidUnlock(step, idx);
        updateControlsVisibility();
        updateBoardForCard(idx);
        if (alreadyUnlocked || terminal) return;
        if (content.previewCardIndex !== undefined && content.previewCardIndex !== null) {
          previewOnly = idx === content.previewCardIndex;
        }
      },
      onLastReached: function () {
        if (!terminal) {
          locked = false;
          previewOnly = false;
        }
        updateBoardForCard(cardIdx);
        if (!viewedSent) {
          viewedSent = true;
          markViewed(step);
        }
      },
    });
    pager.setSpeak(function (text) {
      built.bishop.say(text, content.notationExplanations);
    });
    // WP9A item 10: see renderIntro's identical comment.
    built.panel.insertBefore(pager, built.bishop);

    if (content.hintHe) {
      hintBtn = document.createElement("button");
      hintBtn.type = "button";
      hintBtn.className = "secondary-button";
      hintBtn.textContent = "רמז";
      // WP10 #3: see renderDrill's identical comment -- hidden, not
      // merely disabled, until a successful play/reset.
      hintBtn.hidden = !content.hintUnlocked;
      const hintText = document.createElement("p");
      hintText.className = "lesson-hint-text";
      hintText.hidden = true;
      window.ChessNotation.renderExplainableText(hintText, content.hintHe, content.notationExplanations);
      hintBtn.addEventListener("click", function () {
        hintText.hidden = false;
        hintBtn.disabled = true;
      });
      built.panel.appendChild(hintBtn);
      built.panel.appendChild(hintText);
    }

    // WP24B item 31: "מהלכים שבוצעו", starting at 0 -- only shown for
    // a step that actually opts into the move-limited free-play
    // mechanism (`maxWhiteMoves` set); every other play_task step
    // leaves this null and shows nothing. Updated only from a live
    // move's own `ownMoveCount` (never from a hint, reload, or replay
    // -- a reload/resume already reads the persisted count via
    // `content.ownMoveCount` once, here, and a replay's own fresh
    // bootstrap after /lesson/play/reset starts this whole render over
    // at 0, since the server itself clears the counter on reset).
    let ownMoveCounterEl = null;
    if (content.maxWhiteMoves) {
      ownMoveCounterEl = document.createElement("p");
      ownMoveCounterEl.className = "own-move-counter";
      built.panel.appendChild(ownMoveCounterEl);
    }
    function setOwnMoveCount(n) {
      if (!ownMoveCounterEl) return;
      ownMoveCounterEl.innerHTML = 'מהלכים שבוצעו: <bdi dir="ltr">' + n + "</bdi>";
    }
    setOwnMoveCount(content.ownMoveCount || 0);

    const taskFeedback = document.createElement("p");
    taskFeedback.className = "lesson-task-feedback";
    taskFeedback.setAttribute("role", "status");
    taskFeedback.setAttribute("aria-live", "polite");
    if (terminal && content.terminalMessageHe) {
      window.ChessNotation.renderExplainableText(taskFeedback, content.terminalMessageHe, content.notationExplanations);
    } else if (content.completed && content.successMessageHe) {
      window.ChessNotation.renderExplainableText(taskFeedback, content.successMessageHe, content.notationExplanations);
    }
    built.panel.appendChild(taskFeedback);

    const actions = lessonActions();
    resetBtn = document.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "secondary-button";
    resetBtn.textContent = terminal ? "נסו שוב" : "התחילו מחדש";
    let currentRun = typeof content.run === "number" ? content.run : 1;
    resetBtn.addEventListener("click", async function () {
      resetBtn.disabled = true;
      const result = await postLesson("/session/" + num + "/lesson/play/reset", { from_run: currentRun });
      if (handledStale(result)) return;
      if (result.status !== 200) {
        showSaveError(built.panel, "האיפוס נכשל. נסו שוב.");
        resetBtn.disabled = false;
        return;
      }
      location.reload();
    });
    // WP23 item 3: apply the real gate now that both buttons actually
    // exist (the pager's own synchronous first render, above, ran this
    // same check while they were still null and simply no-opped).
    updateControlsVisibility();
    const continueBtn = primaryButton("המשך לשלב הבא");
    // WP23 item 32: Continue stays hidden until the chained then-find
    // sub-stage (if this step has one) is also satisfied.
    continueBtn.hidden = !content.completed || (!!content.thenFindSquare && !content.thenFound);
    // WP12 #4: see app/static/js/curriculum.js's identical comment --
    // Continue itself is never gated on the pending success cue; only
    // the actual advance (a full-page reload) waits for it, so a
    // prompt click still lets the cue finish once.
    let pendingSuccessAudio = null;
    continueBtn.addEventListener("click", async function () {
      continueBtn.disabled = true;
      if (pendingSuccessAudio) await pendingSuccessAudio;
      advanceOrShowError(built.panel, continueBtn);
    });
    actions.appendChild(resetBtn);
    actions.appendChild(continueBtn);
    built.panel.appendChild(actions);
    const paintBonusDefense = bonusDefensePainter(built, actions);
    if (content.bonusDefense) paintBonusDefense(content.bonusDefense);

    const squares = B.buildGrid(built.boardDiv, "לוח משחק", orientation);
    boardReady = true;
    let focusSquare = "a1";

    function clearLastMoveCues() {
      Object.values(squares).forEach(function (btn) {
        btn.querySelectorAll(".cue-lastmove").forEach(function (c) {
          c.remove();
        });
      });
    }

    function paintLastMove() {
      if (!lastMove) return;
      const fromBtn = B.squareButton(squares, lastMove.from);
      const toBtn = B.squareButton(squares, lastMove.to);
      if (fromBtn) B.addCue(fromBtn, "cue-lastmove");
      if (toBtn) B.addCue(toBtn, "cue-lastmove");
    }

    function render() {
      const boardMap = B.parseFenBoard(fen);
      B.renderPieces(squares, boardMap);
      Object.entries(squares).forEach(function (entry) {
        entry[1].setAttribute("aria-label", B.squareAriaLabel(entry[0], boardMap));
      });
      clearLastMoveCues();
      paintLastMove();
    }

    // WP23B §C.2: mirrors app/static/js/curriculum.js's identical
    // comment exactly.
    function updateBoardForCard(idx) {
      if (!boardReady) return;
      const preview = content.cardBoardFens && content.cardBoardFens[String(idx)];
      if (locked && preview) {
        fen = preview;
        lastMove = (content.cardLastMoves && content.cardLastMoves[String(idx)]) || null;
      } else {
        fen = content.fen;
        lastMove = content.lastMove || null;
      }
      render();
    }

    function redrawCues() {
      B.clearCues(squares);
      if (selected) {
        B.squareButton(squares, selected).classList.add("is-selected");
        Object.keys(destinations).forEach(function (sq) {
          B.addCue(B.squareButton(squares, sq), destinations[sq].capture ? "cue-ring" : "cue-dot");
        });
      }
      paintLastMove();
    }

    async function select(square) {
      const token = ++selectionToken;
      // Selection transfers immediately -- the highlight moves and the
      // old destinations are cleared before the network round-trip for
      // the newly-selected piece's own legal moves even starts.
      selected = square;
      destinations = {};
      redrawCues();
      const data = await B.postJson("/preview/api/chess/legal-moves", { fen: fen, square: square });
      if (token !== selectionToken) return; // superseded by a later select()/deselect()
      data.destinations.forEach(function (d) {
        destinations[d.square] = { capture: d.capture, promotion: d.promotion };
      });
      redrawCues();
    }

    function deselect() {
      selectionToken++;
      selected = null;
      destinations = {};
      redrawCues();
    }

    function wait(ms) {
      return new Promise(function (resolve) {
        setTimeout(resolve, ms);
      });
    }

    function drawRevealDiagonal() {
      if (content.revealDiagonal) {
        B.drawArrow(built.boardDiv, squares, content.revealDiagonal.from, content.revealDiagonal.to);
      }
      // WP18 item 5: "show both arrows at once" (the fork double-
      // attack's own two targets) -- each after the first drawn with
      // keepExisting so it adds to, rather than replaces, the one(s)
      // already there.
      if (content.revealDiagonals) {
        content.revealDiagonals.forEach(function (diag, i) {
          B.drawArrow(built.boardDiv, squares, diag.from, diag.to, i > 0 || Boolean(content.revealDiagonal));
        });
      }
      // WP23 item 6: a red target ring, alongside whichever arrow(s)
      // were just drawn above -- a separate overlay, never clears them.
      if (content.revealCircle) {
        B.drawCircles(built.boardDiv, squares, [content.revealCircle.square]);
      }
      // WP14 items 15-16: the blue control mark alongside the arrow.
      if (content.revealControlSquare) {
        const btn = B.squareButton(squares, content.revealControlSquare);
        if (btn) B.addCue(btn, "cue-control");
      }
    }

    // WP23 item 32: a completed move can chain into a second, click-
    // to-find sub-stage on this same resulting board before Continue
    // appears -- reuses /lesson/find (now also accepted for a
    // play_task with `then_find_square`), same found/wrong-message
    // shape as an ordinary intro find-task.
    let thenFindPending = !!content.thenFindSquare && !content.thenFound;
    let thenFound = !!content.thenFound;
    async function submitThenFind(square) {
      if (!thenFindPending || thenFound) return;
      const result = await postLesson("/session/" + num + "/lesson/find", { square: square });
      if (handledStale(result)) return;
      if (result.status !== 200) return;
      window.ChessNotation.renderExplainableText(taskFeedback, result.json.message_he || "", content.notationExplanations);
      if (result.json.correct) {
        thenFound = true;
        const btn = B.squareButton(squares, square);
        if (btn) btn.classList.add("is-selected", "square-success-flash");
        playSound("success_chime");
        continueBtn.hidden = false;
      } else {
        playSound("corrective");
      }
    }

    // WP14 item 2: "keep the failed landing visible for inspection" --
    // the real attacker's arrow on a frozen safe_square miss, shown on
    // first arrival and identically on a resumed/refreshed terminal
    // state (see curriculum_runner.js's own terminalArrow field).
    function drawTerminalArrow() {
      if (!content.terminalArrow) return;
      B.drawArrow(built.boardDiv, squares, content.terminalArrow.from, content.terminalArrow.to);
    }

    // WP12 #4: resolves as soon as the final visual state is on screen
    // (immediately for a completing move with no reply; right after
    // the staged reply/arrow for one with a reply) -- never gated on
    // any cue actually finishing. It hands back the still-pending cue-
    // completion promise(s) in an `audioDone` field -- *not* as its
    // own return value, since an `async function` that directly
    // returns a thenable has the caller's own `await` follow it too
    // (the exact bug this fix removes). See app/static/js/
    // curriculum.js's identical function.
    async function playStaged(body, learnerFrom, learnerTo, learnerCue) {
      fen = body.learnerFen || body.fen;
      lastMove = { from: learnerFrom, to: learnerTo };
      // WP14 items 17-19: the learner's own attack arrow, visible
      // during the pause before the opponent's own reply arrow
      // (drawArrow below) replaces it.
      if (body.learnerAttackArrow) {
        B.drawArrow(built.boardDiv, squares, body.learnerAttackArrow.from, body.learnerAttackArrow.to);
      } else {
        B.clearArrow(built.boardDiv);
      }
      render();
      const learnerDone = playSoundToEnd(learnerCue);

      if (!body.opponentMove) {
        return { audioDone: learnerDone };
      }

      const pauseMs = body.pauseMs || 750;
      await wait(pauseMs);
      fen = body.fen;
      lastMove = { from: body.opponentMove.from, to: body.opponentMove.to };
      render();
      B.drawArrow(built.boardDiv, squares, body.opponentMove.from, body.opponentMove.to);
      const opponentDone = playSoundToEnd(pickMoveCue(body.opponentMove));
      return { audioDone: Promise.all([learnerDone, opponentDone]) };
    }

    // WP24C: one submission at a time, held until its whole playback is
    // on screen -- a double click or a click during the opponent's
    // delayed reply can neither submit twice nor move the wrong side.
    let busy = false;
    async function submitMoveOnce(toSquare, promotion) {
      if (busy) return;
      busy = true;
      try {
        await submitMove(toSquare, promotion);
      } finally {
        busy = false;
      }
    }

    async function submitMove(toSquare, promotion) {
      const fromSquare = selected;
      const result = await postLesson("/session/" + num + "/lesson/play/move", {
        from: fromSquare,
        to: toSquare,
        promotion: promotion || null,
      });
      deselect();
      // WP23 item 3: a submitted move attempt (legal-wrong, illegal, or
      // completing) is what unhides the gated controls -- regardless
      // of which branch below this call turns out to be.
      if (!attempted) {
        attempted = true;
        updateControlsVisibility();
      }
      if (handledStale(result)) return;
      if (result.status === 409 && result.json && result.json.legal === false) {
        taskFeedback.textContent = "זה לא מהלך חוקי כאן -- נסו שוב.";
        playSound("corrective");
        return;
      }
      if (result.status !== 200) {
        showSaveError(built.panel, "שליחת המהלך נכשלה. נסו שוב.");
        return;
      }
      const body = result.json;

      if (body.wrongTask) {
        window.ChessNotation.renderExplainableText(taskFeedback, body.message_he || "", content.notationExplanations);
        playSound("corrective");
        return;
      }

      setOwnMoveCount(body.ownMoveCount || 0);

      if (body.terminal) {
        locked = true;
        await playStaged(body, fromSquare, toSquare, pickMoveCue({ check: body.check, capture: body.capture }));
        // WP22 §F item 2 ("prevent_mate"): a terminal outcome can carry
        // its own short, already-resolved further sequence -- animated
        // ply by ply, ending on the same frozen `fen` the response/
        // resume already agree on. Mirrors app/static/js/curriculum.js's
        // identical addition exactly.
        for (const ply of body.consequenceSequence || []) {
          await wait(600);
          fen = ply.fen;
          lastMove = { from: ply.from, to: ply.to };
          render();
          playSound(pickMoveCue({ check: ply.check, checkmate: ply.checkmate, capture: ply.capture }));
        }
        gameOver = true;
        terminal = body.terminal;
        resetBtn.textContent = "נסו שוב";
        window.ChessNotation.renderExplainableText(taskFeedback, body.message_he || "", content.notationExplanations);
        content.terminalArrow = body.terminalArrow || null;
        drawTerminalArrow();
        playSound("corrective");
        return;
      }

      const learnerCue = body.completed
        ? body.checkmate ? "checkmate" : "success_chime"
        : pickMoveCue({ check: body.check, capture: body.capture });
      // WP12 #4: resolves the instant the final visual state is on
      // screen; never waits for the cue itself.
      const { audioDone } = await playStaged(body, fromSquare, toSquare, learnerCue);

      if (body.completed) {
        gameOver = true;
        window.ChessNotation.renderExplainableText(taskFeedback, body.successMessageHe || "", content.notationExplanations);
        content.revealDiagonal = body.revealDiagonal || null;
        content.revealDiagonals = body.revealDiagonals || null;
        content.revealCircle = body.revealCircle || null;
        content.revealControlSquare = body.revealControlSquare || null;
        drawRevealDiagonal();
        // The first success render enables Continue immediately; the
        // actual advance (a full-page reload) is the one place that
        // still needs the cue to finish -- see its click handler above.
        pendingSuccessAudio = audioDone;
        // WP23 item 32: a chained then-find sub-stage (if this step has
        // one) withholds Continue until it too is satisfied.
        content.thenFindSquare = body.thenFindSquare || null;
        thenFindPending = !!content.thenFindSquare;
        thenFound = false;
        continueBtn.hidden = thenFindPending;
        if (body.bonusDefense) paintBonusDefense(body.bonusDefense);
        return;
      }

      let msg = "שיחקתם " + body.san + ".";
      if (body.opponentMove) msg += " היריב שיחק " + body.opponentMove.san + ".";
      window.ChessNotation.renderExplainableText(taskFeedback, msg, content.notationExplanations);
    }

    async function activate(square) {
      // WP9A item 2: on the preview card, selection still works (below)
      // but `locked` stays true until the final card.
      if (busy || gameOver || (locked && !previewOnly)) return;
      const boardMap = B.parseFenBoard(fen);
      const turn = B.sideToMove(fen);
      const piece = boardMap[square];

      if (selected === null) {
        if (piece && piece.color === turn) await select(square);
        return;
      }
      if (square === selected) {
        deselect();
        return;
      }
      if (piece && piece.color === turn) {
        await select(square);
        return;
      }
      if (destinations[square]) {
        // WP9A item 2: a destination click on the preview card leaves
        // the piece in place and creates no move, illegal-attempt, or
        // retry record.
        if (previewOnly) return;
        if (destinations[square].promotion) {
          B.openPromotionModal(turn, function (code) {
            submitMoveOnce(square, code);
          });
        } else {
          await submitMoveOnce(square, null);
        }
        return;
      }
      deselect();
    }

    built.boardDiv.addEventListener("click", function (event) {
      const btn = event.target.closest(".square");
      if (!btn) return;
      focusSquare = btn.dataset.square;
      B.setRovingFocus(squares, focusSquare);
      // WP23 item 32: once the move itself is done, a chained then-
      // find click takes over instead of the ordinary move-activation
      // path (which would otherwise just no-op on a completed task).
      if (thenFindPending && !thenFound) {
        submitThenFind(focusSquare);
        return;
      }
      activate(focusSquare);
    });
    built.boardDiv.addEventListener("keydown", function (event) {
      if (thenFindPending && !thenFound && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        submitThenFind(focusSquare);
        return;
      }
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
      if (arrows[event.key]) {
        event.preventDefault();
        focusSquare = B.moveFocus(squares, focusSquare, arrows[event.key][0], arrows[event.key][1], orientation);
        B.setRovingFocus(squares, focusSquare);
        B.squareButton(squares, focusSquare).focus();
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate(focusSquare);
      }
    });

    B.setRovingFocus(squares, focusSquare);
    updateBoardForCard(cardIdx);
    if (content.completed) drawRevealDiagonal();
    if (terminal) drawTerminalArrow();
  }

  const RENDERERS = {
    intro: renderIntro,
    drill: renderDrill,
    choice_reflection: renderChoiceReflection,
    done: renderDone,
    play_task: renderPlayTask,
    piece_inspector: renderPieceInspector,
    single_choice: renderSingleChoice,
    guided_game: renderGuidedGame,
    multi_select: renderMultiSelect,
  };

  const renderer = RENDERERS[kind];
  if (renderer) {
    renderer(root);
  } else {
    const p = document.createElement("p");
    p.textContent = "תוכן הפרק אינו זמין בגרסה זו.";
    root.appendChild(p);
  }
})();
