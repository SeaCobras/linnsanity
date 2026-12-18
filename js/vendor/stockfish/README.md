# Stockfish (vendored)

- `stockfish-19-lite-single.js` / `.wasm` — Stockfish.js 19.0.2, lite single-threaded build
  (https://github.com/nmrugg/stockfish.js, npm package `stockfish@19.0.2`), unmodified.
- Stockfish is licensed GPL-3.0 (see `LICENSE.txt`). Source:
  https://github.com/official-stockfish/Stockfish and https://github.com/nmrugg/stockfish.js
- Single-threaded, so it needs no COOP/COEP headers. The `.wasm` must sit next to the `.js`.
