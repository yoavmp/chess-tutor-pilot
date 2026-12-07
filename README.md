# Chess Tutor -- static browser pilot

A free, static (no server, no database) pilot of Session 1 of the
Hebrew chess-tutor course: meet the pieces, move and capture, check and
escape, checkmate/stalemate, castling/promotion/en passant, material
value, and a playable mating finish -- entirely in the browser.

- **No participant IDs, no analytics, no timing, no event logs, no
  exports, no database calls.** The only state kept is what the lesson
  itself needs to stay playable (current step, drill/board position,
  reflection answers) -- held in `sessionStorage`, gone when the tab
  closes.
- **No server.** `js/curriculum_runner.js` is a client-side port of the
  real course's Flask route handlers; `js/chess_engine.js` wraps
  [chess.js](https://github.com/jhlywa/chess.js) for normal chess rules
  and `js/drill_engine.js` is a direct port of the movement-drill logic.
  See `js/local_api.js` for how `board.js`/`curriculum.js`'s existing
  `fetch` call sites were rewired to local function calls instead.
- **Password-gated, encrypted content.** `data/content.enc.json` is the
  course content (Hebrew text, fixtures) AES-GCM-encrypted behind the
  pilot password; `js/app.js` derives the decryption key from the
  entered password via PBKDF2 (Web Crypto). A wrong password simply
  fails to decrypt -- there is no separate password check anywhere, and
  the password itself is never stored in this repository.

## Building the encrypted content bundle

This repository intentionally does **not** contain the plaintext
course content or the build script that encrypts it -- only the
encrypted output (`data/content.enc.json`). The source of truth for
the course content is `chess_tutor`'s `app/curriculum.py` (a private
repository); rebuilding `data/content.enc.json` after a content change
requires that project's `build/curriculum_data.js` port and
`build/encrypt.mjs` script, run with `CHESS_TUTOR_PILOT_PASSWORD` set
to the pilot password, then copying the resulting `content.enc.json`
into this repo's `data/` folder.

## Attribution

See `THIRD_PARTY_NOTICES.md`.
