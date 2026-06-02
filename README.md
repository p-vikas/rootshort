# Chess Coach

A web-based chess game where you play against a computer opponent **and** a
built-in coach explains the game as it happens. For every position the coach
tells you:

- 🤖 **What the computer thought** — the move it played, *why* it played it,
  the line it expects to follow, and how it rates the position.
- 🧠 **How to think here** — a checklist tailored to the current position
  (checks, hanging pieces, targets, opening principles, and the universal
  "look at every check, capture and threat").
- 💡 **What you should play** — a concrete recommended move with plain-English
  reasoning. Hidden behind a button by default so you can think first, then
  reveal it (or turn on *Always show coach's move*).

It runs entirely in the browser — no server, no build step, no dependencies.

## Play it

Open `index.html` in any modern browser. Or serve the folder:

```bash
python3 -m http.server 8000
# then visit http://localhost:8000
```

### Controls

- **Play as** — choose White or Black (the board flips for Black).
- **Computer** — Beginner → Strong. Higher levels search deeper and play more
  accurately; lower levels occasionally pick a slightly weaker move so a
  learner can compete.
- **Always show coach's move** — reveal the recommendation automatically.
- Click a piece to see its legal moves (dots), click a destination to move.
  Pawn promotion shows a picker. *Show on board* highlights the coach's
  suggested move; *Play this move* makes it for you.

## How it works

The project is plain JavaScript split into four focused files under `src/`:

| File | Responsibility |
|------|----------------|
| `engine.js` | Full chess rules: legal move generation, castling, en passant, promotion, check / checkmate / stalemate, FEN, SAN. Verified with `perft` (matches reference node counts for the start position and the "Kiwipete" position). |
| `ai.js` | Position evaluation (material + piece-square tables) and a negamax search with alpha-beta pruning **and quiescence search** so it doesn't blunder material at the search horizon. |
| `coach.js` | The teaching layer. Turns engine output into human language: attacker/defender and hanging-piece analysis, move descriptions, the "what the computer thought" narrative, and the "how to think / what to play" guidance. |
| `app.js` | The UI: board rendering, click handling, the computer's turn, and the coach panels. Pure DOM, no framework. |

The same search powers both sides of the coaching: it scores the computer's
candidate moves *and* finds the recommendation for you, and it extracts the
principal variation so the coach can show the line each move is based on.

## Notes & limitations

This is a lightweight, fully client-side engine meant for **teaching**, not for
beating grandmasters. Its tactical horizon is limited by the search depth that
runs comfortably in a browser, so treat the recommendations as a strong club
player's advice rather than gospel. Threefold-repetition and insufficient-material
draws are not auto-detected (the 50-move rule and stalemate/checkmate are).
