/* Chess and drill board rendering, selection, keyboard navigation and
   the observable action interface for WP4 (see docs/work-packages/
   WP03-report.md, section "Handoff to research instrumentation").

   Both modes always ask the server (chess_engine.py / drill_engine.py,
   via /preview/api/...) what is legal before highlighting or applying
   anything -- there is no second, client-side chess-rules
   implementation that could ever disagree with it.
*/
import { postJson as localPostJson } from "./local_api.js";

window.ChessTutorBoard = (function () {
  "use strict";

  const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
  // Staunton-style piece artwork (cburnett, by Colin M.L. Burnett,
  // GPLv2+ -- see THIRD_PARTY_NOTICES.md), bundled locally under
  // img/pieces/. Every piece shares the same 45x45 coordinate system,
  // so a single element size keeps the artist's own relative
  // proportions (king/queen taller, pawn smaller) intact automatically.
  // Resolved relative to this module's own URL (not root-absolute) so
  // the pilot still works when published under a GitHub Pages subpath
  // (e.g. yoavmp.github.io/chess-tutor-pilot/), not just at a site root.
  const PIECE_IMAGE_BASE = new URL("../img/pieces/", import.meta.url).href;
  function pieceImageUrl(color, type) {
    return PIECE_IMAGE_BASE + (color === "white" ? "w" : "b") + type + ".svg";
  }
  const PIECE_LABEL_HE = { K: "מלך", Q: "מלכה", R: "צריח", B: "רץ", N: "פרש", P: "רגלי" };
  const COLOR_LABEL_HE = { white: "לבן", black: "שחור" };
  const PROMOTION_CHOICES = [
    ["q", "מלכה", "Q"],
    ["r", "צריח", "R"],
    ["b", "רץ", "B"],
    ["n", "פרש", "N"],
  ];

  const actionLog = [];
  let nextInstanceId = 1;

  function emit(instance, action) {
    const entry = Object.assign({ instanceId: instance.id, mode: instance.mode, t: Date.now() }, action);
    actionLog.push(entry);
    instance.listeners.forEach(function (cb) {
      cb(entry);
    });
  }

  // Delegates to local_api.js: this static pilot has no server, so
  // every "request" is a local function call against curriculum_runner.js
  // state (see js/local_api.js's own header comment).
  const postJson = localPostJson;

  function parseFenBoard(fen) {
    const placement = fen.split(" ")[0];
    const rows = placement.split("/");
    const board = {};
    rows.forEach(function (row, rowIndex) {
      const rank = 8 - rowIndex;
      let file = 0;
      for (const ch of row) {
        if (/\d/.test(ch)) {
          file += parseInt(ch, 10);
          continue;
        }
        const color = ch === ch.toUpperCase() ? "white" : "black";
        board[FILES[file] + rank] = { color: color, type: ch.toUpperCase() };
        file += 1;
      }
    });
    return board;
  }

  function sideToMove(fen) {
    return fen.split(" ")[1] === "w" ? "white" : "black";
  }

  function isDarkSquare(fileIdx, rank) {
    return (fileIdx + rank - 1) % 2 === 0;
  }

  // WP10 #15: the board's own visual layout, independent of every
  // other concept here -- selection, cues, arrows and aria labels are
  // all keyed by algebraic square name (e.g. `squares["e4"]`), not by
  // screen position, so this is the *only* place orientation actually
  // matters for rendering. "white" (the pre-WP10 default) draws rank 8
  // at the top and file a on the left, exactly as before; "black"
  // draws the board rotated 180 degrees -- rank 1 at the top, file h
  // on the left, so the lower-left square is h8 (matching the brief's
  // own example). Coordinate labels move with it: the rank label
  // always sits on the visually-leftmost column of its row, the file
  // label always on the visually-bottom row -- not hardcoded to file
  // a / rank 1, which only happen to be those columns/rows in
  // "white"'s own layout.
  function _orientedRanksAndFiles(orientation) {
    if (orientation === "black") {
      return { ranks: [1, 2, 3, 4, 5, 6, 7, 8], files: [7, 6, 5, 4, 3, 2, 1, 0] };
    }
    return { ranks: [8, 7, 6, 5, 4, 3, 2, 1], files: [0, 1, 2, 3, 4, 5, 6, 7] };
  }

  // WP19 #15: `hideCoordinates` suppresses the rank/file labels below
  // -- used only by the defense-comparison question's own "...Qxg5,
  // hxg5" miniature sub-pager boards, never the main board or an aids
  // page, both of which keep coordinates exactly as before (the
  // parameter defaults to showing them, so every existing caller is
  // unaffected). Mirrors app/static/js/board.js exactly.
  function buildGrid(container, ariaLabel, orientation, hideCoordinates) {
    container.innerHTML = "";
    container.setAttribute("role", "grid");
    container.setAttribute("aria-label", ariaLabel);
    const squares = {};
    const oriented = _orientedRanksAndFiles(orientation);
    oriented.ranks.forEach(function (rank, rowIdx) {
      oriented.files.forEach(function (fi, colIdx) {
        const square = FILES[fi] + rank;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "square " + (isDarkSquare(fi, rank) ? "square-dark" : "square-light");
        btn.dataset.square = square;
        btn.tabIndex = -1;
        btn.setAttribute("role", "gridcell");
        if (!hideCoordinates && colIdx === 0) {
          const rankLabel = document.createElement("span");
          rankLabel.className = "coord-label coord-rank";
          rankLabel.textContent = String(rank);
          btn.appendChild(rankLabel);
        }
        if (!hideCoordinates && rowIdx === oriented.ranks.length - 1) {
          const fileLabel = document.createElement("span");
          fileLabel.className = "coord-label coord-file";
          fileLabel.textContent = FILES[fi];
          btn.appendChild(fileLabel);
        }
        container.appendChild(btn);
        squares[square] = btn;
      });
    });
    return squares;
  }

  function squareButton(squares, square) {
    return squares[square] || null;
  }

  function setRovingFocus(squares, square) {
    Object.values(squares).forEach(function (btn) {
      btn.tabIndex = -1;
    });
    const target = squareButton(squares, square);
    if (target) {
      target.tabIndex = 0;
    }
  }

  function clearCues(squares) {
    Object.values(squares).forEach(function (btn) {
      btn.classList.remove("is-selected");
      btn.querySelectorAll(".cue").forEach(function (cue) {
        cue.remove();
      });
    });
  }

  function addCue(btn, className) {
    const cue = document.createElement("span");
    cue.className = "cue " + className;
    btn.appendChild(cue);
  }

  function addCheckmark(btn) {
    const badge = document.createElement("span");
    badge.className = "cue cue-checkmark";
    badge.setAttribute("aria-hidden", "true");
    badge.innerHTML =
      '<svg viewBox="0 0 24 24" width="100%" height="100%" aria-hidden="true">' +
      '<path d="M4 12.5l4.5 4.5L20 5.5" fill="none" stroke="currentColor" stroke-width="3.5" ' +
      'stroke-linecap="round" stroke-linejoin="round"/></svg>';
    btn.appendChild(badge);
  }

  function renderPieces(squares, boardMap) {
    Object.entries(squares).forEach(function ([square, btn]) {
      let pieceEl = btn.querySelector(".piece-glyph");
      if (pieceEl) pieceEl.remove();
      const piece = boardMap[square];
      if (!piece) return;
      pieceEl = document.createElement("span");
      pieceEl.className = "piece-glyph";
      const img = document.createElement("img");
      img.src = pieceImageUrl(piece.color, piece.type);
      img.alt = "";
      img.draggable = false;
      img.setAttribute("aria-hidden", "true");
      pieceEl.appendChild(img);
      btn.appendChild(pieceEl);
    });
  }

  function squareAriaLabel(square, boardMap) {
    const piece = boardMap[square];
    const base = "משבצת " + square;
    if (!piece) return base + ", פנויה";
    return base + ", " + PIECE_LABEL_HE[piece.type] + " " + COLOR_LABEL_HE[piece.color];
  }

  // WP10 #15: `dx`/`dy` are expressed in on-screen directions (the
  // caller always maps ArrowRight to dx=+1, ArrowUp to dy=+1, etc.).
  // In "white"'s layout that already matches increasing file/rank
  // directly; in "black"'s rotated layout both axes are reversed
  // (file h, not a, is on screen-left; rank 1, not 8, is at the top),
  // so a single sign flip is all keyboard navigation needs --
  // selection/cues/arrows never touch orientation at all, since they
  // are keyed by algebraic square name regardless of where that
  // square is drawn.
  function moveFocus(squares, current, dx, dy, orientation) {
    const sign = orientation === "black" ? -1 : 1;
    const [fileIdx, rank] = [FILES.indexOf(current[0]), parseInt(current[1], 10)];
    const nf = fileIdx + dx * sign;
    const nr = rank + dy * sign;
    if (nf < 0 || nf > 7 || nr < 1 || nr > 8) return current;
    return FILES[nf] + nr;
  }

  function openPromotionModal(colorForGlyph, onChoose) {
    const backdrop = document.createElement("div");
    backdrop.className = "modal-backdrop";
    const card = document.createElement("div");
    card.className = "modal-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    const title = document.createElement("h3");
    title.textContent = "לאיזה כלי להכתיר את הרגלי?";
    card.appendChild(title);
    const choices = document.createElement("div");
    choices.className = "promotion-choices";
    PROMOTION_CHOICES.forEach(function ([code, label, pieceType]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("aria-label", label);
      const img = document.createElement("img");
      img.src = pieceImageUrl(colorForGlyph, pieceType);
      img.alt = "";
      img.setAttribute("aria-hidden", "true");
      btn.appendChild(img);
      btn.addEventListener("click", function () {
        document.body.removeChild(backdrop);
        onChoose(code);
      });
      choices.appendChild(btn);
    });
    card.appendChild(choices);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);
    choices.querySelector("button").focus();
  }

  function appendHistoryEntry(instance, historyEl, label, san, explanation) {
    const li = document.createElement("li");
    const span = document.createElement("span");
    span.textContent = label ? label + " " : "";
    li.appendChild(span);
    const token = document.createElement("span");
    token.textContent = san;
    li.appendChild(token);
    historyEl.appendChild(li);
    window.ChessNotation.attachToken(
      token,
      function () {
        return explanation;
      },
      function () {
        emit(instance, { type: "notation_open", token: san });
      }
    );
    historyEl.scrollTop = historyEl.scrollHeight;
  }

  // --- Normal two-sided chess demo -----------------------------------

  function initChess(container, opts) {
    const instance = {
      id: nextInstanceId++,
      mode: "chess",
      listeners: [],
      locked: false,
      onAction: function (cb) {
        instance.listeners.push(cb);
      },
      lock: function () {
        instance.locked = true;
      },
      unlock: function () {
        instance.locked = false;
      },
    };

    const moveUrl = opts.moveUrl || "/preview/api/chess/move";
    const sideEl = opts.sideEl;
    const historyEl = opts.historyEl;
    const messageEl = opts.messageEl;
    let learnerColor = opts.learnerColor || "white";
    // WP10 #15: which side is drawn at the bottom -- orthogonal to
    // `learnerColor` above (a live two-player game's own "whose turn"
    // status line), and to every other concept here; see buildGrid's
    // own comment.
    const orientation = opts.orientation || "white";

    let fen = opts.initialFen;
    let selected = null;
    let destinations = {}; // square -> {capture, promotion}
    // WP14 item 32: bumped by every select()/deselect() so a slow
    // legal-moves response from a superseded selection (e.g. the
    // learner clicked a second friendly piece before the first
    // square's fetch returned) is discarded instead of clobbering the
    // destinations of whichever piece is actually selected now.
    let selectionToken = 0;
    let gameOver = false;
    let focusSquare = "e1";
    let moveHistory = []; // [{san, explanation}], mirrors the history list in the DOM
    // WP8A request 2: the actual last-made move's own origin/destination,
    // shown as a tint behind the pieces -- set once at init for a
    // read-only demonstration board (this module is never asked to
    // change it in place; every caller that needs a different lastMove
    // re-renders a fresh instance, e.g. curriculum.js's predict/explain/
    // feedback pages, each its own full page load).
    let lastMove = opts.lastMove || null;

    const squares = buildGrid(container, "לוח שחמט", orientation);
    render();
    setRovingFocus(squares, focusSquare);

    function paintLastMove() {
      Object.values(squares).forEach(function (btn) {
        btn.querySelectorAll(".cue-lastmove").forEach(function (c) {
          c.remove();
        });
      });
      if (!lastMove) return;
      const fromBtn = squareButton(squares, lastMove.from);
      const toBtn = squareButton(squares, lastMove.to);
      if (fromBtn) addCue(fromBtn, "cue-lastmove");
      if (toBtn) addCue(toBtn, "cue-lastmove");
    }

    function render() {
      const boardMap = parseFenBoard(fen);
      renderPieces(squares, boardMap);
      Object.entries(squares).forEach(function ([square, btn]) {
        btn.setAttribute("aria-label", squareAriaLabel(square, boardMap));
      });
      const turn = sideToMove(fen);
      sideEl.textContent = "תור " + COLOR_LABEL_HE[turn] + " (הלומד משחק ב" + COLOR_LABEL_HE[learnerColor] + ")";
      paintLastMove();
    }

    function redrawCues(boardMap) {
      clearCues(squares);
      if (selected) {
        squareButton(squares, selected).classList.add("is-selected");
        Object.entries(destinations).forEach(function ([square, info]) {
          const btn = squareButton(squares, square);
          addCue(btn, info.capture ? "cue-ring" : "cue-dot");
        });
      }
      paintLastMove();
    }

    async function select(square) {
      const token = ++selectionToken;
      // Selection (and the highlight that shows it) transfers the
      // instant the click is handled -- never waits on the network --
      // so a friendly-piece switch removes the old highlight
      // immediately, before the new square's legal moves are even
      // requested.
      selected = square;
      destinations = {};
      redrawCues();
      const data = await postJson("/preview/api/chess/legal-moves", { fen: fen, square: square });
      if (token !== selectionToken) return; // superseded by a later select()/deselect()
      data.destinations.forEach(function (d) {
        destinations[d.square] = { capture: d.capture, promotion: d.promotion };
      });
      redrawCues();
      emit(instance, { type: "select", square: square });
    }

    function deselect() {
      selectionToken++;
      selected = null;
      destinations = {};
      redrawCues();
    }

    async function finishMove(toSquare, promotion) {
      const fromSquare = selected;
      let result;
      try {
        const extra = typeof opts.moveExtra === "function" ? opts.moveExtra() : {};
        result = await postJson(
          moveUrl,
          Object.assign({ fen: fen, from: fromSquare, to: toSquare, promotion: promotion || null }, extra)
        );
      } catch (err) {
        emit(instance, { type: "illegal_attempt", from: fromSquare, to: toSquare });
        deselect();
        return;
      }
      fen = result.fen;
      deselect();
      render();
      moveHistory.push({ san: result.san, explanation: result.explanation });
      appendHistoryEntry(instance, historyEl, null, result.san, result.explanation);
      emit(instance, {
        type: "legal_move",
        from: fromSquare,
        to: toSquare,
        san: result.san,
        piece: result.piece,
        color: result.color,
      });
      if (result.checkmate) {
        gameOver = true;
        messageEl.textContent = "שח ומט. המשחק הסתיים.";
      } else if (result.stalemate) {
        gameOver = true;
        messageEl.textContent = "פט. המשחק הסתיים בשוויון.";
      } else if (result.game_over) {
        gameOver = true;
        messageEl.textContent = "המשחק הסתיים.";
      } else if (result.check) {
        messageEl.textContent = "שח!";
      } else {
        messageEl.textContent = "";
      }
      if (typeof opts.onMoveCommitted === "function") opts.onMoveCommitted(result);
    }

    async function activate(square) {
      if (gameOver || instance.locked) return;
      const boardMap = parseFenBoard(fen);
      const turn = sideToMove(fen);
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
        if (destinations[square].promotion) {
          const movingColor = turn;
          openPromotionModal(movingColor, function (code) {
            emit(instance, { type: "promotion_choice", square: square, piece: code });
            finishMove(square, code);
          });
        } else {
          await finishMove(square, null);
        }
        return;
      }
      emit(instance, { type: "illegal_attempt", from: selected, to: square });
    }

    container.addEventListener("click", function (event) {
      const btn = event.target.closest(".square");
      if (!btn) return;
      focusSquare = btn.dataset.square;
      setRovingFocus(squares, focusSquare);
      activate(focusSquare);
    });

    container.addEventListener("keydown", function (event) {
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
      if (arrows[event.key]) {
        event.preventDefault();
        const [dx, dy] = arrows[event.key];
        focusSquare = moveFocus(squares, focusSquare, dx, dy, orientation);
        setRovingFocus(squares, focusSquare);
        squareButton(squares, focusSquare).focus();
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate(focusSquare);
      }
    });

    function rebuildHistoryDom() {
      historyEl.innerHTML = "";
      moveHistory.forEach(function (entry) {
        appendHistoryEntry(instance, historyEl, null, entry.san, entry.explanation);
      });
    }

    instance.getState = function () {
      return { fen: fen, learnerColor: learnerColor, history: moveHistory.slice() };
    };
    instance.restoreState = async function (state) {
      fen = state.fen;
      learnerColor = state.learnerColor || learnerColor;
      moveHistory = (state.history || []).slice();
      rebuildHistoryDom();
      deselect();
      render();
      const status = await postJson("/preview/api/chess/status", { fen: fen });
      gameOver = status.game_over;
      if (status.checkmate) messageEl.textContent = "שח ומט. המשחק הסתיים.";
      else if (status.stalemate) messageEl.textContent = "פט. המשחק הסתיים בשוויון.";
      else if (status.game_over) messageEl.textContent = "המשחק הסתיים.";
      else if (status.check) messageEl.textContent = "שח!";
      else messageEl.textContent = "";
    };
    instance.setLearnerColor = function (color) {
      learnerColor = color;
      render();
    };
    instance.reset = function () {
      fen = opts.initialFen;
      gameOver = false;
      moveHistory = [];
      historyEl.innerHTML = "";
      messageEl.textContent = "";
      deselect();
      render();
      emit(instance, { type: "reset" });
    };

    return instance;
  }

  // --- Movement-to-target drill ---------------------------------------

  function initDrill(container, opts) {
    const instance = {
      id: nextInstanceId++,
      mode: "drill",
      listeners: [],
      locked: false,
      // WP8A request 1: a third state between locked and fully playable
      // -- selecting the one piece shows its real legal destinations
      // (the same engine call as play), but activating a destination has
      // no effect at all: no move, no illegal-attempt, no retry. Only
      // `unlock()` (the final card) clears it; `previewUnlock()` never
      // overrides an already-active `unlock()` (see curriculum.js, which
      // never calls previewUnlock once a step is already fully unlocked).
      previewOnly: false,
      onAction: function (cb) {
        instance.listeners.push(cb);
      },
      lock: function () {
        instance.locked = true;
        instance.previewOnly = false;
      },
      unlock: function () {
        instance.locked = false;
        instance.previewOnly = false;
      },
      previewUnlock: function () {
        if (!instance.locked) return; // already fully (or preview-) unlocked -- never downgrade
        instance.locked = false;
        instance.previewOnly = true;
      },
    };

    const messageEl = opts.messageEl;
    const fixture = opts.fixture;
    const moveUrl = opts.moveUrl || "/preview/api/drill/move";
    const orientation = opts.orientation || "white";

    let state = opts.initialState;
    let selected = null;
    let destinations = [];

    const squares = buildGrid(container, "תרגיל תנועה", orientation);
    let focusSquare = state.position;
    render();
    setRovingFocus(squares, focusSquare);

    // Obstacles, then any still-uncaptured `capturable` pieces, then
    // finally the learner's own piece -- in that order, so that once
    // the piece actually moves onto a capturable square (a capture),
    // its own glyph naturally overwrites/replaces the captured one on
    // that same square, exactly like a real chess capture (WP6 A4:
    // "keep the target visible without hiding the capturable pawn;
    // remove it on success").
    function boardMapFromState() {
      const map = {};
      state.obstacles.forEach(function (sq) {
        map[sq] = { color: state.obstacle_color || "black", type: "P" };
      });
      (state.capturable || []).forEach(function (sq) {
        map[sq] = { color: "black", type: "P" };
      });
      map[state.position] = { color: state.color || "white", type: state.piece };
      return map;
    }

    // The target square shows exactly one of: the target icon (not yet
    // reached) or the small checkmark badge (reached) -- never both, and
    // never nothing. Called from every render path (including restoring
    // an already-completed drill) so the correct end state is always
    // idempotent; the one-shot flash animation and screen-reader
    // announcement are handled separately, only at the moment of a live
    // arrival (see activate()).
    function drawTargetCue() {
      const targetBtn = squareButton(squares, state.target);
      targetBtn.querySelectorAll(".cue-target, .cue-checkmark").forEach(function (c) {
        c.remove();
      });
      if (state.reached) {
        addCheckmark(targetBtn);
      } else {
        addCue(targetBtn, "cue-target");
      }
    }

    function render() {
      const boardMap = boardMapFromState();
      renderPieces(squares, boardMap);
      Object.entries(squares).forEach(function ([square, btn]) {
        btn.setAttribute("aria-label", squareAriaLabel(square, boardMap));
      });
      drawTargetCue();
      if (state.reached) messageEl.textContent = "הגעתם ליעד!";
    }

    function redrawCues() {
      clearCuesKeepTarget();
      if (selected) {
        squareButton(squares, selected).classList.add("is-selected");
        destinations.forEach(function (square) {
          addCue(squareButton(squares, square), "cue-dot");
        });
      }
      drawTargetCue();
    }

    function clearCuesKeepTarget() {
      Object.values(squares).forEach(function (btn) {
        btn.classList.remove("is-selected");
        btn.querySelectorAll(".cue").forEach(function (cue) {
          cue.remove();
        });
      });
    }

    async function select(square) {
      selected = square;
      const data = await postJson("/preview/api/drill/legal-moves", { state: state });
      destinations = data.destinations;
      redrawCues();
      emit(instance, { type: "select", square: square });
    }

    function deselect() {
      selected = null;
      destinations = [];
      redrawCues();
    }

    async function activate(square) {
      if (state.reached || instance.locked) return;
      if (selected === null) {
        if (square === state.position) await select(square);
        return;
      }
      if (square === selected) {
        deselect();
        return;
      }
      // WP8A request 1: on the preview card, activating a destination
      // (mouse, tap or keyboard) leaves the piece in place and registers
      // no move, error or retry -- the learner can only select the piece
      // to see its cues, never actually play it, until the final card.
      if (instance.previewOnly) return;
      // The drill has exactly one piece, so any other square is either a
      // legal destination or an illegal attempt -- the server (not a
      // client-side guess) decides which, via the same drill_engine
      // function the highlighted dots came from.
      const extra = typeof opts.moveExtra === "function" ? opts.moveExtra() : {};
      const data = await postJson(moveUrl, Object.assign({ state: state, destination: square }, extra));
      const justReached = data.actions.some(function (action) {
        return action.type === "target_reached";
      });
      state = data.state;
      data.actions.forEach(function (action) {
        emit(instance, action);
      });
      deselect();
      render();
      if (justReached) {
        const targetBtn = squareButton(squares, state.target);
        targetBtn.classList.add("square-success-flash");
        setTimeout(function () {
          targetBtn.classList.remove("square-success-flash");
        }, 1800);
      }
    }

    container.addEventListener("click", function (event) {
      const btn = event.target.closest(".square");
      if (!btn) return;
      focusSquare = btn.dataset.square;
      setRovingFocus(squares, focusSquare);
      activate(focusSquare);
    });

    container.addEventListener("keydown", function (event) {
      const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1] };
      if (arrows[event.key]) {
        event.preventDefault();
        const [dx, dy] = arrows[event.key];
        focusSquare = moveFocus(squares, focusSquare, dx, dy, orientation);
        setRovingFocus(squares, focusSquare);
        squareButton(squares, focusSquare).focus();
      } else if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate(focusSquare);
      }
    });

    instance.getState = function () {
      return state;
    };
    instance.restoreState = function (newState) {
      state = newState;
      deselect();
      render();
    };
    instance.reset = async function () {
      const data = await postJson("/preview/api/drill/new", { fixture: fixture });
      state = data.state;
      messageEl.textContent = "";
      Object.values(squares).forEach(function (btn) {
        btn.classList.remove("square-success-flash");
      });
      deselect();
      render();
      emit(instance, { type: "reset" });
    };

    return instance;
  }

  // WP7 items 23/26/27/29: a reusable, non-interactive overlay for the
  // last move's origin/destination (via the existing addCue/.cue
  // pattern -- callers just pick their own squares) and a static
  // directional arrow between two squares, layered over the board
  // without intercepting clicks or covering pieces. The arrow is
  // drawn once, not animated, so it already respects
  // prefers-reduced-motion by construction -- only the *timing* of
  // when it appears (the caller's own pause before calling this) is
  // ever motion-sensitive, not the mark itself.
  // WP20 §D: the shaft and head are one filled polygon, built in a
  // board-relative coordinate system (every length scaled from the
  // square's own measured size) rather than a fixed-pixel SVG
  // `<marker>` -- a marker's own width/height are independent of the
  // line it decorates, so the same arrow looked right on one board
  // size and wrong (oversized or tiny) on another (e.g. a tiny עזרים
  // miniature vs. the main lesson board). Measuring each square fresh
  // on every call, the same way the old marker-based version already
  // measured `fromRect`/`toRect`, means every board instance -- main
  // or miniature -- still gets its own correctly-scaled arrow with no
  // extra plumbing. Mirrors app/static/js/board.js exactly.
  const ARROW_SHAFT_RATIO = 0.055;
  const ARROW_HEAD_LENGTH_RATIO = 0.24;
  const ARROW_HEAD_WIDTH_RATIO = 0.21;
  const RING_RADIUS_RATIO = 0.45;
  const RING_STROKE_RATIO = 0.05;

  function _arrowPolygonPoints(x1, y1, x2, y2, square) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    if (length < 1) return null;
    const ux = dx / length;
    const uy = dy / length;
    const px = -uy; // perpendicular unit vector
    const py = ux;
    const shaftHalf = (square * ARROW_SHAFT_RATIO) / 2;
    const headLength = Math.min(square * ARROW_HEAD_LENGTH_RATIO, length);
    const headHalf = (square * ARROW_HEAD_WIDTH_RATIO) / 2;
    const shaftEndX = x2 - ux * headLength;
    const shaftEndY = y2 - uy * headLength;
    const pt = function (x, y, ox, oy) {
      return (x + ox) + "," + (y + oy);
    };
    return [
      pt(x1, y1, px * shaftHalf, py * shaftHalf),
      pt(shaftEndX, shaftEndY, px * shaftHalf, py * shaftHalf),
      pt(shaftEndX, shaftEndY, px * headHalf, py * headHalf),
      pt(x2, y2, 0, 0),
      pt(shaftEndX, shaftEndY, -px * headHalf, -py * headHalf),
      pt(shaftEndX, shaftEndY, -px * shaftHalf, -py * shaftHalf),
    ].join(" ");
  }

  function drawArrow(container, squares, fromSquare, toSquare, keepExisting) {
    // WP18 item 5: a castling aid page needs the king's *and* the
    // rook's own arrows visible at once -- `keepExisting` (default
    // false, every pre-existing call site unaffected) skips the
    // clear, so a second call adds a second arrow instead of
    // replacing the first.
    if (!keepExisting) clearArrow(container);
    const fromBtn = squareButton(squares, fromSquare);
    const toBtn = squareButton(squares, toSquare);
    if (!fromBtn || !toBtn) return;

    const svgNS = "http://www.w3.org/2000/svg";
    const containerRect = container.getBoundingClientRect();
    const fromRect = fromBtn.getBoundingClientRect();
    const toRect = toBtn.getBoundingClientRect();
    const square = fromRect.width;
    const x1 = fromRect.left + fromRect.width / 2 - containerRect.left;
    const y1 = fromRect.top + fromRect.height / 2 - containerRect.top;
    const x2 = toRect.left + toRect.width / 2 - containerRect.left;
    const y2 = toRect.top + toRect.height / 2 - containerRect.top;
    const points = _arrowPolygonPoints(x1, y1, x2, y2, square);
    if (!points) return; // zero-length: nothing to draw, not an invisible shape

    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "board-arrow-overlay");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 " + containerRect.width + " " + containerRect.height);
    svg.innerHTML = '<polygon points="' + points + '" class="board-arrow-shape"/>';
    container.appendChild(svg);
    return svg;
  }

  function clearArrow(container) {
    container.querySelectorAll(".board-arrow-overlay").forEach(function (el) {
      el.remove();
    });
  }

  // WP20 §D: thin red outline circles centered on one or more
  // occupied squares -- same board-relative measurement as
  // `drawArrow` above, its own overlay class so a page can show both
  // at once without either clearing the other. Mirrors
  // app/static/js/board.js exactly.
  function drawCircles(container, squares, squareList, keepExisting) {
    if (!keepExisting) clearCircles(container);
    if (!squareList || !squareList.length) return;
    const svgNS = "http://www.w3.org/2000/svg";
    const containerRect = container.getBoundingClientRect();
    let markup = "";
    squareList.forEach(function (sq) {
      const btn = squareButton(squares, sq);
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const square = rect.width;
      const cx = rect.left + rect.width / 2 - containerRect.left;
      const cy = rect.top + rect.height / 2 - containerRect.top;
      const radius = square * RING_RADIUS_RATIO;
      const strokeWidth = square * RING_STROKE_RATIO;
      markup +=
        '<circle cx="' + cx + '" cy="' + cy + '" r="' + radius + '" class="board-ring-shape" ' +
        'style="stroke-width:' + strokeWidth + 'px"/>';
    });
    if (!markup) return;
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "board-circle-overlay");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 " + containerRect.width + " " + containerRect.height);
    svg.innerHTML = markup;
    container.appendChild(svg);
    return svg;
  }

  function clearCircles(container) {
    container.querySelectorAll(".board-circle-overlay").forEach(function (el) {
      el.remove();
    });
  }

  // WP24 §G ("rule of the square"): a translucent square region spanning
  // from a pawn's own square to a diagonal corner on the promotion rank.
  // Mirrors app/static/js/board.js's `drawSquareRegion` exactly.
  function drawSquareRegion(container, squares, fromSquare, toSquare, keepExisting) {
    if (!keepExisting) clearSquareRegion(container);
    const fromBtn = squareButton(squares, fromSquare);
    const toBtn = squareButton(squares, toSquare);
    if (!fromBtn || !toBtn) return;
    const svgNS = "http://www.w3.org/2000/svg";
    const containerRect = container.getBoundingClientRect();
    const fromRect = fromBtn.getBoundingClientRect();
    const toRect = toBtn.getBoundingClientRect();
    const left = Math.min(fromRect.left, toRect.left) - containerRect.left;
    const right = Math.max(fromRect.right, toRect.right) - containerRect.left;
    const top = Math.min(fromRect.top, toRect.top) - containerRect.top;
    const bottom = Math.max(fromRect.bottom, toRect.bottom) - containerRect.top;
    const svg = document.createElementNS(svgNS, "svg");
    svg.setAttribute("class", "board-region-overlay");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("viewBox", "0 0 " + containerRect.width + " " + containerRect.height);
    svg.innerHTML =
      '<rect x="' + left + '" y="' + top + '" width="' + (right - left) + '" height="' + (bottom - top) +
      '" class="board-region-shape"/>';
    container.appendChild(svg);
    return svg;
  }

  function clearSquareRegion(container) {
    container.querySelectorAll(".board-region-overlay").forEach(function (el) {
      el.remove();
    });
  }

  function emitStandaloneNotationOpen(token) {
    actionLog.push({ instanceId: null, mode: "notation", type: "notation_open", token: token, t: Date.now() });
  }

  return {
    initChess: initChess,
    initDrill: initDrill,
    actionLog: actionLog,
    emitStandaloneNotationOpen: emitStandaloneNotationOpen,
    // WP6B: exposed so curriculum.js can build its own real, alternating-
    // turn "play_task" board (whose server response shape -- wrong-task/
    // retried/opponent-reply -- doesn't match initChess's own moveUrl
    // contract) without duplicating any of this rendering logic. Every
    // function below is pure/stateless with respect to the module itself
    // (no shared mutable state touched), so exposing them changes nothing
    // about initChess/initDrill's own existing behavior.
    FILES: FILES,
    parseFenBoard: parseFenBoard,
    sideToMove: sideToMove,
    buildGrid: buildGrid,
    squareButton: squareButton,
    setRovingFocus: setRovingFocus,
    clearCues: clearCues,
    addCue: addCue,
    addCheckmark: addCheckmark,
    renderPieces: renderPieces,
    squareAriaLabel: squareAriaLabel,
    moveFocus: moveFocus,
    openPromotionModal: openPromotionModal,
    postJson: postJson,
    drawArrow: drawArrow,
    clearArrow: clearArrow,
    drawCircles: drawCircles,
    clearCircles: clearCircles,
    drawSquareRegion: drawSquareRegion,
    clearSquareRegion: clearSquareRegion,
    pieceImageUrl: pieceImageUrl,
  };
})();
