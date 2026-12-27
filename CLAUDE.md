# Family Showdown
Local party game. Plain Node (no dependencies), plain HTML/CSS/JS, no build step. Must work with no internet.
- `server.js`: all game rules and state (`actions`), automatic steps (`plan`), Fast Money (`fast*`), live updates over Server-Sent Events, saves to `saved-game.json`.
- `public/host.html`: host controls and soundboard. Shows answers, so only served to localhost or after the host PIN (`HOST_PIN`, `public/login.html`).
- `public/board.html`: TV screen. `public/buzz.html`: phone buzzer. Neither may ever be sent hidden answers.
- `public/speaker.html`: questions only, for the person reading them out. Needs the secret key from the host page; never send it unrevealed answers.
- `public/sounds.js`: synthesized sounds (Web Audio). `public/common.js`: shared helpers. `public/qrcode.js`: third-party library (MIT).
- `questions/*.txt`: one pack per file, format in README.md. `DATA_DIR/questions` adds or overrides packs.
- `Dockerfile`, `.github/workflows/docker.yml`: pushes to main publish `ghcr.io/jules-tv/family-showdown`. This repo is public, so never commit personal details or a real PIN. The `family-showdown-docker` repo holds `compose.yaml` and install steps.
Phones load over plain http, so secure-context browser features (wake lock, crypto.randomUUID) are unavailable there.
