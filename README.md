# Chess Rewind

Enter a Lichess or Chess.com username and practice positions you got wrong in real games: **https://jadenstock.github.io/chess-rewind/**

No account and no server. Your browser downloads your public games, finds the blunders with Stockfish and checks the move you try. After a miss you can play your opponent's reply to see why it fails. `teach.js` holds the rules behind the short explanations. They stay silent when no reason can be checked on the board.

The opening report (`openings.js`) finds your first slip in the first 12 moves of about 100 recent games, groups the games by opening and lets you practice those positions.

## What gets counted

GoatCounter receives one page view per load and separate action counts. The app skips these requests on local builds and when Global Privacy Control or Do Not Track is enabled. No analytics identifiers are stored by the app. The requests omit the referrer, URL parameters, game data and form contents.

- `start-*` counts manual, automatic and filter-triggered searches by provider. Each search that returns a puzzle gets one `ready-*` timing bucket. `feed-reached-*` counts searches that reached 5, 10 or 25 positions, including skips.
- `puzzle-own`, `puzzle-sample` and `puzzle-shared` count displayed puzzles. `solve-first` and `attempt-first-miss` together count puzzles with a graded first move. Hints are allowed. `solve-retry` counts recoveries and `attempt-retry-miss` counts each further miss.
- `attempt-original` and `attempt-repeat` can overlap. `reveal-direct` means Show me before a graded move. `reveal-after-try` means after a miss. Hint, skip, next, input method, game review and sharing actions have separate counts. Arrows, circles and stepping through lines count once per puzzle.
- `openings-report` and `openings-practice` count uses of the opening report. They never say which opening.
- Other categories cover settings, filters, opening panels, feedback outcomes and errors. A copied link does not imply it was sent. These are aggregate events, not a sequence of actions tied to a player.

## Credits and license

GPL-3.0 (see `LICENSE`), because it includes [Stockfish.js 19.0.1](https://github.com/nmrugg/stockfish.js) (GPL-3.0; source at that link). Also uses [chess.js](https://github.com/jhlywa/chess.js) (BSD-2-Clause, `vendor/chess.js-LICENSE`) and Colin M.L. Burnett's pieces from [Lichess](https://github.com/lichess-org/lila) (GPL-2.0-or-later).
