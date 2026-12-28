# Chess Rewind

Static site, no build step. GitHub Pages serves `main`, so a push publishes to https://jadenstock.github.io/chess-rewind/

- Read `WORKLOG.md` before starting, and add an entry before you stop.
- Run locally: `python3 -m http.server 8000` (opening the file directly won't load the engine).
- `app.js`: engine worker, game download, background scan, quiz. `vendor/` is third-party code, unmodified.
- Lichess and Chess.com refuse automated browsers (404 and 403), so automated tests need saved games. Check live requests in a normal browser.
- Chess scan: 15,000-node first pass on one or two workers, then a 250,000-node check; answers use their own engine.
- A position's chance of appearing = win chance lost^cost x 0.5^(days/recent) x 0.5^(rating gap/rating, same time control). Users change these in Advanced settings (`OPTIONS`, `DEFAULTS`).
- Endgame means at most 26 points of non-pawn material across both sides. Otherwise moves 1–10 are opening and later moves are middlegame.
- Shared links (`#p=position&m=move played&l=previous move`) must keep working, and never contain a username or game address.
- Use only exact engine scores; `lowerbound`/`upperbound` lines have cut-off moves.
- Keep it simple: no accounts, no server, no saved progress. The browser remembers the username, settings and 40 position fingerprints for variety. Scores are session-only and count first attempts.
- Keep asset paths relative. When `app.js` or `style.css` changes, raise its `?v=` number in `index.html`.
- Game requests go only to lichess.org and api.chess.com. GoatCounter receives the fixed page path and categorical events only on production. Never include user input, game metadata, moves, links or raw errors. Phase resets to Any on load.
- Feedback uses the dedicated Chess Rewind public form key and posts to https://api.web3forms.com/submit. Never attach chess data or send test email without permission.
