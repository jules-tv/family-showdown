# Family Showdown

A survey party game that runs on your Mac. Phones on the same Wi-Fi are the buzzers. No accounts, ads or internet.

## Start it

1. Open this folder in VS Code, then Terminal > New Terminal.
2. Run `node server.js`. If it says "command not found", install Node (LTS) from https://nodejs.org and open a new terminal.
3. If macOS asks about incoming connections, click Allow.
4. Open http://localhost:3333/host in Chrome or Safari and click Start.
5. Click "Open TV board" and drag that window to the TV. Double-click it for full screen.
   The TV must be a second display, not a mirror of your Mac. Your host screen shows the answers.
6. Phones scan the QR code and pick a team.

## Or run it on a server (Docker)

Every push to `main` builds `ghcr.io/jules-tv/family-showdown:latest`. The compose file and TrueNAS steps are in
https://github.com/jules-tv/family-showdown-docker. There, the host page asks for a PIN and works from any computer.

| Setting | What it does |
| --- | --- |
| `HOST_PIN` | PIN for the host page. Blank in Docker makes a random one and logs it. Blank on a Mac keeps the host page local only. |
| `PUBLIC_URL` | Address for the QR code, if the automatic one is wrong. |
| `DATA_DIR` | Folder for the saved game, plus `questions/` for your own packs (`/data` in Docker). |

## Play a round

1. Pick a pack (Kids, Grown-ups, Everyone, or a Christmas version) and a question.
2. Read it out and click "Show question, open buzzers". The first phone to buzz locks out the rest.
3. Click an answer to reveal it, or "Wrong answer" to pass to the other team.
4. Choose which team plays. Three wrong answers lets the other team steal.
5. Give the points to a team. A gold ring marks the usual next button.

Made a mistake? Undo steps back. Scores are saved, so you can restart the server safely.

## If phones can't connect

- The Mac and phones must be on the same Wi-Fi, and phones must not be using a VPN.
- Many venue and guest networks block devices from talking to each other. Fix: turn on one phone's Personal Hotspot and join the Mac and the other phones to it, then restart the server.
- Last resort: press A (red) and L (green) on the Mac keyboard as buzzers.
- Set Auto-Lock to Never on the buzzer phones so the screens stay on.

## Add questions

Edit any file in `questions/`, or add a new `.txt` file to make a new pack, then refresh the host page.

    # Pack title
    Question text | Best answer 40 | Second answer 25 | Third answer 10

Up to 8 answers. Put the points last. Points here are made up for the game, not real survey results.
