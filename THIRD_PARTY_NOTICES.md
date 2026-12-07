# Third-party notices

This is a static site with no backend and no CDNs: everything it uses
is vendored into this repository and runs entirely in the browser.

| Component | Version | License | Used for |
|---|---|---|---|
| **chess.js** | 1.4.0 | **BSD-2-Clause** | normal-play chess rules: legal move generation, check/checkmate/stalemate, SAN (`vendor/chess.esm.js`, unmodified) |
| **cburnett piece artwork** | n/a (image asset) | **GPLv2-or-later** | the board's 12 piece SVGs (`img/pieces/`) |

## chess.js

<https://github.com/jhlywa/chess.js>, by Jeff Hlywa and contributors.
BSD-2-Clause (permissive) -- vendored unmodified as an ES module
(`vendor/chess.esm.js`) built from the published npm package, no
further dependencies of its own.

## Piece artwork: "cburnett"

The board's piece images (`img/pieces/*.svg`) are the **cburnett**
Staunton-style set by **Colin M.L. Burnett**, licensed
**GPLv2-or-later**, obtained from the Lichess "lila" project's own
bundled copy (`public/piece/cburnett/`,
<https://github.com/lichess-org/lila>) and vendored unmodified --
see `img/pieces/ATTRIBUTION.md`. This asset carries a stronger
copyleft than everything else here; it is included unmodified, in its
original (already-source) SVG form, with attribution kept alongside
it, which is what GPLv2+ requires for distributing an asset like this.

## Sound effects

`audio/*.wav` are short tones synthesized locally (Python's `wave`
module) for this project -- original work, no third-party license.

## Hebrew course content and app code

The curriculum text/positions, `js/curriculum_runner.js`,
`js/drill_engine.js`, `js/chess_engine.js`, `js/notation_explain.js`,
`js/board.js`, `js/curriculum.js`, `js/app.js`, `js/local_api.js`, and
`js/notation.js` are this project's own work.
