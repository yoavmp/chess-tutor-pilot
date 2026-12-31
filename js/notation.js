/* Shared Hebrew notation-token component: one popup, reused by every
   token on the page. Tapping/activating a token explains the specific
   item first, then shows the compact legend below it. Opening the
   popup never touches board state -- see board.js, which never calls
   into this file except to render the trigger spans. */
window.ChessNotation = (function () {
  "use strict";

  // WP24B item 17 ("RTL defect"): a pawn capture like "exf4" starts
  // with a file letter, not a piece letter, so without its own
  // alternative it fell through to the bare-square branch below,
  // which only isolates "f4" and leaves "ex" outside the LTR span --
  // in RTL context that renders as "f4ex" instead of "exf4".
  const COORD_RE = /(O-O-O|O-O|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|[a-h]x[a-h][1-8](?:=[QRBN])?[+#]?|[a-h][1-8](?:=[QRBN])?[+#]?)/g;

  function escapeHtml(text) {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }

  // WP9A item 5: the one, minimal, intentional emphasis marker content
  // strings are allowed to use ("**text**" -> a real <strong>, not just
  // a visual bold) -- applied to already-escaped text, so the content
  // itself never needs to carry raw HTML to be emphasized.
  function applyBoldMarkers(escapedText) {
    return escapedText.replace(/\*\*(.+?)\*\*/g, function (m, inner) {
      return "<strong>" + inner + "</strong>";
    });
  }

  function wrapLtrTokens(text) {
    return applyBoldMarkers(escapeHtml(text)).replace(COORD_RE, function (m) {
      return '<span dir="ltr">' + m + "</span>";
    });
  }

  let popupEl = null;
  let lastTrigger = null;

  function legendRowsHtml() {
    const legend = window.CHESS_TUTOR_LEGEND || [];
    return legend
      .map(function (row) {
        return "<tr><td>" + escapeHtml(row[0]) + "</td><td>" + wrapLtrTokens(row[1]) + "</td></tr>";
      })
      .join("");
  }

  function ensurePopup() {
    if (popupEl) return popupEl;
    popupEl = document.createElement("div");
    popupEl.className = "modal-backdrop";
    popupEl.hidden = true;
    popupEl.innerHTML =
      '<div class="modal-card" role="dialog" aria-modal="true" aria-labelledby="notation-popup-title">' +
      '<h3 id="notation-popup-title">הסבר על הסימון</h3>' +
      '<p class="notation-explanation" id="notation-popup-body"></p>' +
      '<div class="notation-legend"><table>' +
      legendRowsHtml() +
      "</table></div>" +
      '<button type="button" class="secondary-button modal-close">סגירה</button>' +
      "</div>";
    document.body.appendChild(popupEl);
    popupEl.addEventListener("click", function (event) {
      if (event.target === popupEl) close();
    });
    popupEl.querySelector(".modal-close").addEventListener("click", close);
    return popupEl;
  }

  function onDocKeydown(event) {
    if (event.key === "Escape") close();
  }

  function isOpen() {
    return !!(popupEl && !popupEl.hidden);
  }

  function open(triggerEl, explanationText) {
    ensurePopup();
    lastTrigger = triggerEl;
    popupEl.querySelector("#notation-popup-body").innerHTML = wrapLtrTokens(explanationText);
    popupEl.hidden = false;
    popupEl.querySelector(".modal-close").focus();
    document.addEventListener("keydown", onDocKeydown, true);
  }

  function close() {
    if (!isOpen()) return;
    popupEl.hidden = true;
    document.removeEventListener("keydown", onDocKeydown, true);
    if (lastTrigger && typeof lastTrigger.focus === "function") lastTrigger.focus();
  }

  // WP24B item 1 ("course-wide notation"): like `wrapLtrTokens`, but a
  // token present as a key in `explanations` ({san: explanation_he},
  // the step's own server-computed registry -- see app/notation.py's
  // `notation_map` in the lab) is marked for activation instead of
  // merely LTR-wrapped. Returns a plain HTML string (this module never
  // touches the DOM until `activateTokens` runs), so every existing
  // `el.innerHTML = wrapLtrTokens(text)` call site becomes
  // `renderExplainableText(el, text, explanations)` -- one mechanical
  // substitution, same two-step shape everywhere.
  function explainableWrapLtrTokens(text, explanations) {
    const expl = explanations || {};
    return applyBoldMarkers(escapeHtml(text)).replace(COORD_RE, function (m) {
      if (Object.prototype.hasOwnProperty.call(expl, m)) {
        return '<span dir="ltr" class="chess-token-pending" data-token="' + escapeHtml(m) + '">' + m + "</span>";
      }
      return '<span dir="ltr">' + m + "</span>";
    });
  }

  // Finds every not-yet-activated token `explainableWrapLtrTokens` just
  // inserted into `container` and wires it up via `attachToken` -- a
  // token whose text doesn't (or no longer) match a key in
  // `explanations` (e.g. a stale DOM fragment reused across renders)
  // is left exactly as `wrapLtrTokens` would have rendered it: inert.
  function activateTokens(container, explanations, onOpen) {
    const expl = explanations || {};
    container.querySelectorAll(".chess-token-pending").forEach(function (el) {
      const token = el.dataset.token;
      if (!Object.prototype.hasOwnProperty.call(expl, token)) return;
      el.classList.remove("chess-token-pending");
      attachToken(
        el,
        function () {
          return expl[token];
        },
        onOpen
      );
    });
  }

  // Convenience wrapper over the two steps above -- the one call site
  // pattern used throughout curriculum.js wherever rendered text may
  // contain explainable notation.
  function renderExplainableText(el, text, explanations, onOpen) {
    el.innerHTML = explainableWrapLtrTokens(text, explanations);
    activateTokens(el, explanations, onOpen);
  }

  function attachToken(el, getExplanation, onOpen) {
    el.classList.add("chess-token");
    el.setAttribute("dir", "ltr");
    el.setAttribute("role", "button");
    if (!el.hasAttribute("tabindex")) el.setAttribute("tabindex", "0");

    function activate(event) {
      // WP7 item 28: a legend trigger can sit inside a larger clickable
      // row (an answer-choice button); stopping propagation here is
      // what keeps opening the legend from also selecting/submitting
      // that row's own answer.
      if (event) event.stopPropagation();
      const text = getExplanation();
      if (typeof onOpen === "function") onOpen();
      open(el, text);
    }

    el.addEventListener("click", activate);
    el.addEventListener("keydown", function (event) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        activate(event);
      }
    });
  }

  return {
    wrapLtrTokens: wrapLtrTokens,
    attachToken: attachToken,
    explainableWrapLtrTokens: explainableWrapLtrTokens,
    activateTokens: activateTokens,
    renderExplainableText: renderExplainableText,
    open: open,
    close: close,
    isOpen: isOpen,
  };
})();
