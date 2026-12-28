# Chess blunders

Static site, no build step. GitHub Pages serves `main`, so a push publishes to https://jadenstock.github.io/chess-blunders/

- Run locally: `python3 -m http.server 8000` (opening the file directly won't load the engine).
- `app.js`: engine worker, game download, background scan, quiz. `vendor/` is third-party code, unmodified.
- Lichess and Chess.com refuse automated browsers (404 and 403), so automated tests need saved games. Check live requests in a normal browser.
- Chess scan: 15,000-node first pass on one or two workers, then a 250,000-node check; answers use their own engine.
- A position's chance of appearing = win chance lost x 0.5^(days/120) x 0.5^(rating gap/100, same time control).
- Use only exact engine scores; `lowerbound`/`upperbound` lines have cut-off moves.
- Keep it simple: no accounts, no server, no saved progress. Only the username is remembered, in the browser.
- Keep asset paths relative. When `app.js` or `style.css` changes, raise its `?v=` number in `index.html`.
- The page's security policy only allows requests to lichess.org and api.chess.com.
